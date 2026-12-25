import type {
  FragmentLoaderContext,
  HlsConfig,
  Loader,
  LoaderCallbacks,
  LoaderConfiguration,
  LoaderContext,
  LoaderStats,
} from 'hls.js';

import type { EpisodeAdSkipConfig } from './ad-skip-window';
import { getHlsAdSkipWindowKey } from './hls-ad-skip';
import { createHlsResumeFragmentLoader } from './hls-resume-fragment-loader';
import {
  type NextEpisodePrewarmIdentity,
  computeEffectiveRemainingSeconds,
  createNextEpisodePrewarmController,
  createPrewarmAwareLoaderClass,
  NEXT_EPISODE_PREWARM_DESKTOP_MAX_BYTES,
  NEXT_EPISODE_PREWARM_MOBILE_MAX_BYTES,
  parseMediaPlaylistFirstAsset,
  resolveNextEpisodePrewarmPolicy,
  selectMasterVariantUrl,
  shouldStartNextEpisodePrewarm,
  tryServePrewarmedHlsRequest,
} from './next-episode-prewarm';

function createMockStats(): LoaderStats {
  return {
    aborted: false,
    loaded: 0,
    retry: 0,
    total: 0,
    chunkCount: 0,
    bwEstimate: 0,
    loading: { start: 0, first: 0, end: 0 },
    parsing: { start: 0, end: 0 },
    buffering: { start: 0, first: 0, end: 0 },
  };
}

function createTextResponse(
  body: string,
  options: {
    url?: string;
    status?: number;
    headers?: Record<string, string>;
  } = {}
): Response {
  const status = options.status ?? 200;
  const headerMap = new Map<string, string>();
  Object.entries(options.headers ?? {}).forEach(([k, v]) => {
    headerMap.set(k.toLowerCase(), v);
  });
  return {
    ok: status >= 200 && status < 300,
    status,
    url: options.url ?? '',
    headers: {
      get: (name: string) => headerMap.get(name.toLowerCase()) ?? null,
    } as Headers,
    text: async () => body,
    arrayBuffer: async () => new TextEncoder().encode(body).buffer,
    body: null,
  } as unknown as Response;
}

function createStreamingBinaryResponse(
  chunks: Uint8Array[],
  options: {
    url?: string;
    status?: number;
    contentLength?: number;
    onCancel?: () => void;
    onChunkRead?: (chunkIndex: number) => Promise<void> | void;
  } = {}
): Response {
  const status = options.status ?? 200;
  let index = 0;
  const headers = new Map<string, string>();
  if (options.contentLength !== undefined) {
    headers.set('content-length', String(options.contentLength));
  }

  const body = {
    cancel: jest.fn(async () => {
      options.onCancel?.();
    }),
    getReader: () => ({
      read: async () => {
        if (index >= chunks.length) {
          return { done: true as const, value: undefined };
        }
        const current = index;
        index += 1;
        await options.onChunkRead?.(current);
        return { done: false as const, value: chunks[current] };
      },
      cancel: jest.fn(async () => {
        options.onCancel?.();
      }),
      releaseLock: jest.fn(),
    }),
  };

  return {
    ok: status >= 200 && status < 300,
    status,
    url: options.url ?? '',
    headers: {
      get: (name: string) => headers.get(name.toLowerCase()) ?? null,
    } as Headers,
    body,
    arrayBuffer: async () => {
      const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
      const out = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        out.set(c, offset);
        offset += c.byteLength;
      }
      return out.buffer;
    },
  } as unknown as Response;
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

describe('resolveNextEpisodePrewarmPolicy (Decision 2A)', () => {
  it('returns off when saveData is true regardless of runtime', () => {
    expect(
      resolveNextEpisodePrewarmPolicy({
        runtime: 'desktop-hlsjs',
        connection: { saveData: true, type: 'wifi', effectiveType: '4g' },
      })
    ).toEqual({
      mode: 'off',
      maxSegmentBytes: 0,
      reason: 'save-data',
    });
  });

  it('auto-downgrades to manifest-only on cellular or slow connections while keeping desktop 3g/wifi on L2a', () => {
    expect(
      resolveNextEpisodePrewarmPolicy({
        runtime: 'android-hlsjs',
        connection: { type: 'cellular', effectiveType: '4g' },
      })
    ).toEqual({
      mode: 'manifest-only',
      maxSegmentBytes: 0,
      reason: 'cellular-or-slow',
    });

    expect(
      resolveNextEpisodePrewarmPolicy({
        runtime: 'desktop-hlsjs',
        connection: { type: 'cellular', effectiveType: '4g' },
      })
    ).toEqual({
      mode: 'manifest-only',
      maxSegmentBytes: 0,
      reason: 'cellular-or-slow',
    });

    for (const effectiveType of ['slow-2g', '2g', '3g']) {
      expect(
        resolveNextEpisodePrewarmPolicy({
          runtime: 'android-hlsjs',
          connection: { effectiveType },
        })
      ).toEqual({
        mode: 'manifest-only',
        maxSegmentBytes: 0,
        reason: 'cellular-or-slow',
      });
    }

    for (const effectiveType of ['slow-2g', '2g']) {
      expect(
        resolveNextEpisodePrewarmPolicy({
          runtime: 'desktop-hlsjs',
          connection: { effectiveType },
        })
      ).toEqual({
        mode: 'manifest-only',
        maxSegmentBytes: 0,
        reason: 'cellular-or-slow',
      });
    }

    // Chromium on desktop Wi-Fi often reports effectiveType='3g' with type=undefined
    // on cross-border CDNs; keep desktop L2a active unless cellular or <=2g.
    expect(
      resolveNextEpisodePrewarmPolicy({
        runtime: 'desktop-hlsjs',
        connection: { effectiveType: '3g', saveData: false },
      })
    ).toEqual({
      mode: 'first-segment',
      maxSegmentBytes: NEXT_EPISODE_PREWARM_DESKTOP_MAX_BYTES,
      reason: 'normal',
    });

    expect(
      resolveNextEpisodePrewarmPolicy({
        runtime: 'desktop-hlsjs',
        connection: { type: 'wifi', effectiveType: '3g' },
      })
    ).toEqual({
      mode: 'first-segment',
      maxSegmentBytes: NEXT_EPISODE_PREWARM_DESKTOP_MAX_BYTES,
      reason: 'normal',
    });
  });

  it('uses 6MB desktop cap and 4MB mobile/iOS MMS cap on normal connections or missing NetworkInformation', () => {
    expect(
      resolveNextEpisodePrewarmPolicy({
        runtime: 'desktop-hlsjs',
        connection: { type: 'wifi', effectiveType: '4g' },
      })
    ).toEqual({
      mode: 'first-segment',
      maxSegmentBytes: NEXT_EPISODE_PREWARM_DESKTOP_MAX_BYTES,
      reason: 'normal',
    });

    expect(
      resolveNextEpisodePrewarmPolicy({
        runtime: 'apple-hlsjs',
        connection: undefined,
      })
    ).toEqual({
      mode: 'first-segment',
      maxSegmentBytes: NEXT_EPISODE_PREWARM_MOBILE_MAX_BYTES,
      reason: 'normal',
    });

    expect(
      resolveNextEpisodePrewarmPolicy({
        runtime: 'android-hlsjs',
        connection: null,
      })
    ).toEqual({
      mode: 'first-segment',
      maxSegmentBytes: NEXT_EPISODE_PREWARM_MOBILE_MAX_BYTES,
      reason: 'normal',
    });
  });
});

describe('computeEffectiveRemainingSeconds & shouldStartNextEpisodePrewarm (Decision 4A)', () => {
  it('computes effective remaining time with tail ad windows and outro boundary', () => {
    // Plain duration countdown
    expect(
      computeEffectiveRemainingSeconds({
        currentTime: 1170,
        duration: 1200,
      })
    ).toBe(30);

    // Tail ad window ending within 15s of duration pulls effectiveEnd earlier
    expect(
      computeEffectiveRemainingSeconds({
        currentTime: 1110,
        duration: 1200,
        adSkipWindows: [
          { startTimeSeconds: 500, endTimeSeconds: 530 }, // mid-roll, ignored
          { startTimeSeconds: 1160, endTimeSeconds: 1200 },
          { startTimeSeconds: 1130, endTimeSeconds: 1188 }, // earliest tail ad
        ],
      })
    ).toBe(20);

    // outroStartSec earlier than tailAdStartSec wins via min()
    expect(
      computeEffectiveRemainingSeconds({
        currentTime: 1100,
        duration: 1200,
        adSkipWindows: [{ startTimeSeconds: 1150, endTimeSeconds: 1195 }],
        outroStartSec: 1120,
      })
    ).toBe(20);

    // Boundaries <= currentTime are ignored
    expect(
      computeEffectiveRemainingSeconds({
        currentTime: 1140,
        duration: 1200,
        adSkipWindows: [{ startTimeSeconds: 1130, endTimeSeconds: 1195 }],
        outroStartSec: 1120,
      })
    ).toBe(60);

    // Observe-tier tail ad window does not auto-skip, so it does not shorten remaining time
    expect(
      computeEffectiveRemainingSeconds({
        currentTime: 1110,
        duration: 1200,
        adSkipWindows: [
          {
            startTimeSeconds: 1130,
            endTimeSeconds: 1195,
            trustTier: 'observe',
          },
        ],
      })
    ).toBe(90);
  });

  it('triggers only when effectiveRemaining <= 25s, forwardBuffer >= 12s, and playback is healthy', () => {
    const base = {
      currentTime: 1176,
      duration: 1200,
      forwardBufferSeconds: 14,
      isPaused: false,
      isCriticalWindowActive: false,
      hasNextEpisode: true,
    };

    expect(shouldStartNextEpisodePrewarm(base)).toBe(true);
    expect(shouldStartNextEpisodePrewarm({ ...base, currentTime: 1174 })).toBe(
      false
    );
    expect(
      shouldStartNextEpisodePrewarm({ ...base, forwardBufferSeconds: 11.9 })
    ).toBe(false);
    expect(shouldStartNextEpisodePrewarm({ ...base, isPaused: true })).toBe(
      false
    );
    expect(
      shouldStartNextEpisodePrewarm({ ...base, isCriticalWindowActive: true })
    ).toBe(false);
    expect(
      shouldStartNextEpisodePrewarm({ ...base, hasNextEpisode: false })
    ).toBe(false);

    // Tail ad triggers prewarm earlier even when raw duration - currentTime is 90s
    expect(
      shouldStartNextEpisodePrewarm({
        ...base,
        currentTime: 1110,
        adSkipWindows: [{ startTimeSeconds: 1130, endTimeSeconds: 1190 }],
      })
    ).toBe(true);
  });
});

describe('selectMasterVariantUrl', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=300000,URI="iframes.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
    '360p/index.m3u8',
    '#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=1800000,BANDWIDTH=2400000,RESOLUTION=1280x720',
    '720p/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,AVERAGE-BANDWIDTH=4200000,RESOLUTION=1920x1080',
    'https://cdn-alt.example/1080p/index.m3u8',
  ].join('\n');

  it('picks highest variant whose bandwidth <= bandwidthEstimateBps using AVERAGE-BANDWIDTH when present', () => {
    expect(
      selectMasterVariantUrl(
        master,
        'https://cdn.example/ep2/master.m3u8',
        2_000_000
      )
    ).toBe('https://cdn.example/ep2/720p/index.m3u8');

    expect(
      selectMasterVariantUrl(
        master,
        'https://cdn.example/ep2/master.m3u8',
        4_500_000
      )
    ).toBe('https://cdn-alt.example/1080p/index.m3u8');
  });

  it('falls back to lowest variant when no variant fits under bandwidthEstimateBps', () => {
    expect(
      selectMasterVariantUrl(
        master,
        'https://cdn.example/ep2/master.m3u8',
        400_000
      )
    ).toBe('https://cdn.example/ep2/360p/index.m3u8');
  });

  it('returns null when no #EXT-X-STREAM-INF exists', () => {
    expect(
      selectMasterVariantUrl(
        '#EXTM3U\n#EXTINF:4.0,\nseg0.ts',
        'https://cdn.example/ep2/index.m3u8',
        2_000_000
      )
    ).toBeNull();
  });
});

describe('parseMediaPlaylistFirstAsset', () => {
  it('extracts AES-128 key and first media segment resolved relative to levelResponseUrl', () => {
    const media = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:6',
      '#EXT-X-KEY:METHOD=AES-128,URI="../keys/ep2.key",IV=0x00000000000000000000000000000001',
      '#EXTINF:5.0,',
      'seg-000.ts',
      '#EXTINF:5.0,',
      'seg-001.ts',
    ].join('\n');

    expect(
      parseMediaPlaylistFirstAsset(
        media,
        'https://cdn.example/video/ep2/720p/index.m3u8'
      )
    ).toEqual({
      key: {
        method: 'AES-128',
        url: 'https://cdn.example/video/ep2/keys/ep2.key',
      },
      segment: {
        url: 'https://cdn.example/video/ep2/720p/seg-000.ts',
      },
    });
  });

  it('extracts fMP4 #EXT-X-MAP and #EXT-X-BYTERANGE for first segment', () => {
    const media = [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-MAP:URI="init.mp4",BYTERANGE="720@0"',
      '#EXTINF:4.0,',
      '#EXT-X-BYTERANGE:1024@720',
      'media.m4s',
    ].join('\n');

    expect(
      parseMediaPlaylistFirstAsset(media, 'https://cdn.example/ep2/index.m3u8')
    ).toEqual({
      map: {
        url: 'https://cdn.example/ep2/init.mp4',
        byteRange: { rangeStart: 0, rangeEnd: 720 },
      },
      segment: {
        url: 'https://cdn.example/ep2/media.m4s',
        byteRange: { rangeStart: 720, rangeEnd: 1744 },
      },
    });
  });

  it('clears key when METHOD=NONE overrides earlier key', () => {
    const media = [
      '#EXTM3U',
      '#EXT-X-KEY:METHOD=AES-128,URI="old.key"',
      '#EXT-X-KEY:METHOD=NONE',
      '#EXTINF:4.0,',
      'plain-0.ts',
    ].join('\n');

    expect(
      parseMediaPlaylistFirstAsset(media, 'https://cdn.example/ep2/index.m3u8')
    ).toEqual({
      segment: {
        url: 'https://cdn.example/ep2/plain-0.ts',
      },
    });
  });
});

describe('NextEpisodePrewarmController', () => {
  const identity: NextEpisodePrewarmIdentity = {
    contentKey: 'show-1',
    sourceKey: 'src-a',
    episodeIndex: 1,
    directUrl: 'https://origin.example/ep2/master.m3u8',
  };

  const masterText = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=1200000',
    'low/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000',
    'high/index.m3u8',
  ].join('\n');

  const mediaWithAdAndKey = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:6',
    '#EXT-X-KEY:METHOD=AES-128,URI="enc.key"',
    '#EXTINF:5.0,',
    'seg-000.ts',
    '#EXTINF:5.0,',
    'seg-001.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXT-X-CUE-OUT:DURATION=10',
    '#EXTINF:5.0,',
    'https://ads.example/ad-0.ts',
    '#EXTINF:5.0,',
    'https://ads.example/ad-1.ts',
    '#EXT-X-CUE-IN',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:5.0,',
    'seg-002.ts',
  ].join('\n');

  it('completes L2a prewarm, caches ad-skip D1 result, tracks real timings, and evicts single-use entries cleanly', async () => {
    let wallNow = 100_000;
    let perfClock = 1_000;
    const keyBytes = new Uint8Array(16).fill(0xab);
    const segBytes = new Uint8Array(2048).fill(0xcd);
    const fetchedUrls: string[] = [];

    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url === 'https://origin.example/ep2/master.m3u8') {
        perfClock += 40; // TTFB
        return {
          ...createTextResponse(masterText, {
            url: 'https://cdn.example/ep2/master.m3u8',
          }),
          text: async () => {
            perfClock += 15; // download
            return masterText;
          },
        } as unknown as Response;
      }
      if (url === 'https://cdn.example/ep2/high/index.m3u8') {
        perfClock += 50;
        return {
          ...createTextResponse(mediaWithAdAndKey, {
            url: 'https://cdn.example/ep2/high/index.m3u8',
          }),
          text: async () => {
            perfClock += 20;
            return mediaWithAdAndKey;
          },
        } as unknown as Response;
      }
      if (url === 'https://cdn.example/ep2/high/enc.key') {
        perfClock += 30;
        return createStreamingBinaryResponse([keyBytes], {
          url: 'https://cdn.example/ep2/high/enc.key',
          contentLength: 16,
          onChunkRead: () => {
            perfClock += 10;
          },
        });
      }
      if (url === 'https://cdn.example/ep2/high/seg-000.ts') {
        perfClock += 120; // realTtfbMs = 120
        return createStreamingBinaryResponse([segBytes], {
          url: 'https://edge.example/ep2/high/seg-000.ts',
          contentLength: 2048,
          onChunkRead: () => {
            perfClock += 250; // realDownloadMs = 250
          },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as unknown as typeof fetch;

    const d1Config: EpisodeAdSkipConfig = {
      source: 'src-a',
      id: 'show-1',
      episodeIndex: 1,
      windows: [],
      updated_time: 99_000,
    };
    const fetchAdSkipConfig = jest.fn(async () => d1Config);

    const controller = createNextEpisodePrewarmController({
      ttlMs: 50_000,
      nowMs: () => wallNow,
      perfNow: () => perfClock,
    });

    const result = await controller.startPrewarm({
      identity,
      mode: 'first-segment',
      maxSegmentBytes: NEXT_EPISODE_PREWARM_DESKTOP_MAX_BYTES,
      bandwidthEstimateBps: 3_500_000,
      fetchImpl: fetchMock,
      fetchAdSkipConfig,
    });

    expect(result.status).toBe('completed');
    expect(result.degradedToManifestOnly).toBe(false);
    expect(result.fetchedResources).toEqual([
      'manifest',
      'level',
      'key',
      'segment',
    ]);
    expect(fetchedUrls).toEqual([
      'https://origin.example/ep2/master.m3u8',
      'https://cdn.example/ep2/high/index.m3u8',
      'https://cdn.example/ep2/high/enc.key',
      'https://cdn.example/ep2/high/seg-000.ts',
    ]);
    expect(fetchAdSkipConfig).toHaveBeenCalledTimes(1);
    expect(controller.getRetainedBinaryBytes()).toBe(16 + 2048);

    // Ad-skip result is pre-analyzed and carries D1 config + matching signature
    const adSkip = controller.peekAdSkipResult(identity);
    expect(adSkip).not.toBeNull();
    expect(adSkip?.mergedConfig).toBe(d1Config);
    expect(adSkip?.skipWindows.length).toBeGreaterThan(0);
    expect(adSkip?.signature).toBe(
      adSkip?.skipWindows.map(getHlsAdSkipWindowKey).join('|')
    );
    expect(controller.consumeAdSkipResult(identity)).toBe(adSkip);
    expect(controller.peekAdSkipResult(identity)).toBeNull();

    // Duplicate startPrewarm for same fresh identity is skipped (zero extra fetches)
    const duplicate = await controller.startPrewarm({
      identity,
      mode: 'first-segment',
      maxSegmentBytes: NEXT_EPISODE_PREWARM_DESKTOP_MAX_BYTES,
      bandwidthEstimateBps: 3_500_000,
      fetchImpl: fetchMock,
      fetchAdSkipConfig,
    });
    expect(duplicate.status).toBe('skipped');
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // Consume all 4 resources once; single-use eviction frees 100% of memory
    const manifestHit = controller.consumeResource(identity.directUrl);
    expect(manifestHit?.responseUrl).toBe(
      'https://cdn.example/ep2/master.m3u8'
    );
    expect(controller.consumeResource(identity.directUrl)).toBeNull();

    const levelHit = controller.consumeResource(
      'https://cdn.example/ep2/high/index.m3u8'
    );
    expect(levelHit?.kind).toBe('level');

    const keyHit = controller.consumeResource(
      'https://cdn.example/ep2/high/enc.key',
      { rangeStart: 0, rangeEnd: 0, responseType: 'arraybuffer' }
    );
    expect(keyHit?.byteLength).toBe(16);

    const segHit = controller.consumeResource(
      'https://cdn.example/ep2/high/seg-000.ts',
      { rangeStart: 0, rangeEnd: 0, responseType: 'arraybuffer' }
    );
    expect(segHit?.responseUrl).toBe(
      'https://edge.example/ep2/high/seg-000.ts'
    );
    expect(segHit?.realTtfbMs).toBe(120);
    expect(segHit?.realDownloadMs).toBe(250);
    expect(segHit?.byteLength).toBe(2048);

    // Zero retained bytes once consumed
    expect(controller.getRetainedBytes()).toBe(0);
    expect(controller.getRetainedBinaryBytes()).toBe(0);

    wallNow += 1000;
    expect(
      controller.consumeResource('https://cdn.example/ep2/high/seg-000.ts')
    ).toBeNull();
  });

  it('runs L1 manifest-only mode without fetching key or segment', async () => {
    const fetchedUrls: string[] = [];
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchedUrls.push(url);
      return createTextResponse(mediaWithAdAndKey, { url });
    }) as unknown as typeof fetch;

    const controller = createNextEpisodePrewarmController();
    const res = await controller.startPrewarm({
      identity: {
        ...identity,
        directUrl: 'https://cdn.example/ep2/direct.m3u8',
      },
      mode: 'manifest-only',
      maxSegmentBytes: 0,
      fetchImpl: fetchMock,
    });

    expect(res.status).toBe('completed');
    expect(fetchedUrls).toEqual(['https://cdn.example/ep2/direct.m3u8']);
    expect(controller.getRetainedBinaryBytes()).toBe(0);
    expect(controller.getRetainedBytes()).toBeGreaterThan(0);
  });

  it('cancels stream and degrades to L1 when Content-Length exceeds maxSegmentBytes', async () => {
    let cancelCalled = false;
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('.m3u8')) {
        return createTextResponse(mediaWithAdAndKey, { url });
      }
      if (url.endsWith('.key')) {
        return createStreamingBinaryResponse([new Uint8Array(16)], {
          url,
          contentLength: 16,
        });
      }
      return createStreamingBinaryResponse([new Uint8Array(1024)], {
        url,
        contentLength: 7 * 1024 * 1024, // 7MB > 6MB desktop cap
        onCancel: () => {
          cancelCalled = true;
        },
      });
    }) as unknown as typeof fetch;

    const controller = createNextEpisodePrewarmController();
    const directIdentity = {
      ...identity,
      directUrl: 'https://cdn.example/ep2/direct.m3u8',
    };
    const res = await controller.startPrewarm({
      identity: directIdentity,
      mode: 'first-segment',
      maxSegmentBytes: 6 * 1024 * 1024,
      fetchImpl: fetchMock,
    });

    expect(res.status).toBe('degraded-manifest-only');
    expect(res.degradedToManifestOnly).toBe(true);
    expect(cancelCalled).toBe(true);
    expect(controller.getRetainedBinaryBytes()).toBe(0);
    // Manifest and ad-skip data remain intact
    expect(controller.peekAdSkipResult(directIdentity)).not.toBeNull();
    expect(controller.consumeResource(directIdentity.directUrl)).not.toBeNull();
    expect(controller.getRetainedBytes()).toBe(0);
  });

  it('cancels ReadableStream mid-transfer when streamed chunks exceed maxSegmentBytes without Content-Length', async () => {
    let cancelCalled = false;
    let chunksRead = 0;
    const chunkA = new Uint8Array(600);
    const chunkB = new Uint8Array(600);
    const chunkC = new Uint8Array(600);

    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('.m3u8')) {
        return createTextResponse('#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n', { url });
      }
      return createStreamingBinaryResponse([chunkA, chunkB, chunkC], {
        url,
        onChunkRead: () => {
          chunksRead += 1;
        },
        onCancel: () => {
          cancelCalled = true;
        },
      });
    }) as unknown as typeof fetch;

    const controller = createNextEpisodePrewarmController();
    const directIdentity = {
      ...identity,
      directUrl: 'https://cdn.example/ep2/chunked.m3u8',
    };

    const res = await controller.startPrewarm({
      identity: directIdentity,
      mode: 'first-segment',
      maxSegmentBytes: 1000, // chunkA (600) OK, chunkB (1200 > 1000) cancels before chunkC!
      fetchImpl: fetchMock,
    });

    expect(res.status).toBe('degraded-manifest-only');
    expect(res.degradedToManifestOnly).toBe(true);
    expect(cancelCalled).toBe(true);
    expect(chunksRead).toBe(2);
    expect(controller.getRetainedBinaryBytes()).toBe(0);
    expect(controller.consumeResource(directIdentity.directUrl)).not.toBeNull();
  });

  it('enforces 50s TTL on cached resources and ad-skip results', async () => {
    let now = 50_000;
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      return createTextResponse(mediaWithAdAndKey, { url });
    }) as unknown as typeof fetch;

    const controller = createNextEpisodePrewarmController({
      ttlMs: 50_000,
      nowMs: () => now,
    });
    const directIdentity = {
      ...identity,
      directUrl: 'https://cdn.example/ep2/ttl.m3u8',
    };

    await controller.startPrewarm({
      identity: directIdentity,
      mode: 'manifest-only',
      maxSegmentBytes: 0,
      fetchImpl: fetchMock,
    });

    // At exactly 50_000ms -> still fresh
    now = 100_000;
    expect(controller.peekAdSkipResult(directIdentity)).not.toBeNull();

    // At 50_001ms -> expired
    now = 100_001;
    expect(controller.peekAdSkipResult(directIdentity)).toBeNull();
    expect(controller.consumeResource(directIdentity.directUrl)).toBeNull();
  });

  it('clears all retained bytes immediately on external abort, supersession, or abortAndClear', async () => {
    const abortController = new AbortController();
    let releaseSegFetch!: () => void;
    const segGate = new Promise<void>((resolve) => {
      releaseSegFetch = resolve;
    });

    const fetchMock = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('.m3u8')) {
          return createTextResponse(
            '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k.key"\n#EXTINF:4.0,\ns0.ts\n',
            { url }
          );
        }
        if (url.endsWith('.key')) {
          return createStreamingBinaryResponse([new Uint8Array(16)], {
            url,
            contentLength: 16,
          });
        }
        await segGate;
        if (init?.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        return createStreamingBinaryResponse([new Uint8Array(512)], { url });
      }
    ) as unknown as typeof fetch;

    const controller = createNextEpisodePrewarmController();
    const directIdentity = {
      ...identity,
      directUrl: 'https://cdn.example/ep2/abort.m3u8',
    };

    const runPromise = controller.startPrewarm({
      identity: directIdentity,
      mode: 'first-segment',
      maxSegmentBytes: 1024 * 1024,
      signal: abortController.signal,
      fetchImpl: fetchMock,
    });

    // Wait until manifest & key are fetched and segment fetch is awaiting segGate
    await flushMicrotasks();
    expect(controller.getRetainedBinaryBytes()).toBe(16);

    abortController.abort('buffering-preempt');
    // Immediately drops all partial ArrayBuffers (0B retained) synchronously on abort
    expect(controller.getRetainedBytes()).toBe(0);
    expect(controller.getRetainedBinaryBytes()).toBe(0);

    releaseSegFetch();
    const res = await runPromise;
    expect(res.status).toBe('aborted');
    expect(controller.getRetainedBytes()).toBe(0);

    // Also verify explicit abortAndClear
    const clearController = createNextEpisodePrewarmController();
    await clearController.startPrewarm({
      identity: directIdentity,
      mode: 'manifest-only',
      maxSegmentBytes: 0,
      fetchImpl: jest.fn(async (input: RequestInfo | URL) =>
        createTextResponse('#EXTM3U\n#EXTINF:4.0,\ns0.ts\n', {
          url: String(input),
        })
      ) as unknown as typeof fetch,
    });
    expect(clearController.getRetainedBytes()).toBeGreaterThan(0);
    clearController.abortAndClear('manual-episode-switch');
    expect(clearController.getRetainedBytes()).toBe(0);
    expect(clearController.getState()).toMatchObject({
      status: 'idle',
      lastAbortReason: 'manual-episode-switch',
    });
  });

  it('swallows HTTP/network/CORS errors silently without ever throwing (ADR 0007)', async () => {
    const controller = createNextEpisodePrewarmController();
    const res = await controller.startPrewarm({
      identity,
      mode: 'first-segment',
      maxSegmentBytes: 1024 * 1024,
      fetchImpl: jest.fn(async () => {
        throw new TypeError('Failed to fetch (CORS)');
      }) as unknown as typeof fetch,
    });

    expect(res.status).toBe('failed');
    expect(controller.getRetainedBytes()).toBe(0);
  });

  it('sends Range header and matches byteRange for fMP4 map + byterange first segment', async () => {
    const receivedRanges: Record<string, string | undefined> = {};
    const fmp4Media = [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-MAP:URI="init.mp4",BYTERANGE="100@0"',
      '#EXTINF:4.0,',
      '#EXT-X-BYTERANGE:300@100',
      'frag.m4s',
    ].join('\n');

    const fetchMock = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const headers = init?.headers as Record<string, string> | undefined;
        receivedRanges[url] = headers?.Range;
        if (url.endsWith('.m3u8')) {
          return createTextResponse(fmp4Media, { url });
        }
        if (url.endsWith('init.mp4')) {
          return createStreamingBinaryResponse([new Uint8Array(100)], { url });
        }
        return createStreamingBinaryResponse([new Uint8Array(300)], { url });
      }
    ) as unknown as typeof fetch;

    const controller = createNextEpisodePrewarmController();
    const res = await controller.startPrewarm({
      identity: {
        ...identity,
        directUrl: 'https://cdn.example/fmp4/index.m3u8',
      },
      mode: 'first-segment',
      maxSegmentBytes: 1024 * 1024,
      fetchImpl: fetchMock,
    });

    expect(res.status).toBe('completed');
    expect(receivedRanges['https://cdn.example/fmp4/init.mp4']).toBe(
      'bytes=0-99'
    );
    expect(receivedRanges['https://cdn.example/fmp4/frag.m4s']).toBe(
      'bytes=100-399'
    );

    // Mismatched range misses; exact hls.js exclusive rangeEnd hits
    expect(
      controller.consumeResource('https://cdn.example/fmp4/frag.m4s', {
        rangeStart: 0,
        rangeEnd: 100,
      })
    ).toBeNull();
    const hit = controller.consumeResource(
      'https://cdn.example/fmp4/frag.m4s',
      {
        rangeStart: 100,
        rangeEnd: 400,
      }
    );
    expect(hit?.byteLength).toBe(300);
  });
});

describe('tryServePrewarmedHlsRequest & createPrewarmAwareLoaderClass', () => {
  it('back-dates stats.loading accurately so ABR & hlsThroughputRef have zero distortion and delivers via microtask', async () => {
    let perfClock = 500;
    const segPayload = new Uint8Array(500_000);
    const controller = createNextEpisodePrewarmController({
      nowMs: () => 10_000,
      perfNow: () => perfClock,
    });

    await controller.startPrewarm({
      identity: {
        contentKey: 'show-1',
        sourceKey: 'src-a',
        episodeIndex: 1,
        directUrl: 'https://cdn.example/ep2/index.m3u8',
      },
      mode: 'first-segment',
      maxSegmentBytes: 2 * 1024 * 1024,
      fetchImpl: jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('.m3u8')) {
          return createTextResponse('#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n', {
            url,
          });
        }
        perfClock += 120; // realTtfbMs = 120
        return createStreamingBinaryResponse([segPayload], {
          url: 'https://edge.example/ep2/seg0.ts',
          onChunkRead: () => {
            perfClock += 250; // realDownloadMs = 250
          },
        });
      }) as unknown as typeof fetch,
    });

    const stats = createMockStats();
    const onSuccess = jest.fn();
    const context: LoaderContext = {
      url: 'https://cdn.example/ep2/seg0.ts',
      responseType: 'arraybuffer',
      rangeStart: 0,
      rangeEnd: 0,
    };

    const served = tryServePrewarmedHlsRequest({
      controller,
      context,
      stats,
      nowMs: 10_000,
      callbacks: {
        onSuccess,
        onError: jest.fn(),
        onTimeout: jest.fn(),
      },
    });

    expect(served).toBe(true);
    // Not delivered synchronously
    expect(onSuccess).not.toHaveBeenCalled();

    // Verify back-dated timing invariants
    expect(stats.loading.end).toBe(10_000);
    expect(stats.loading.first).toBe(9_750);
    expect(stats.loading.start).toBe(9_630);
    expect(stats.loaded).toBe(500_000);
    expect(stats.total).toBe(500_000);
    expect(stats.bwEstimate).toBe((500_000 * 8000) / 250);
    // Exact match with hlsThroughputRef formula: (loaded * 8000) / (end - first)
    expect(
      (stats.loaded * 8000) / (stats.loading.end - stats.loading.first)
    ).toBe(16_000_000);

    await flushMicrotasks();
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://edge.example/ep2/seg0.ts',
      }),
      stats,
      context,
      undefined
    );
  });

  it('does not invoke onSuccess if aborted before microtask delivery', async () => {
    const controller = createNextEpisodePrewarmController({
      nowMs: () => 5000,
    });
    await controller.startPrewarm({
      identity: {
        contentKey: 'c1',
        sourceKey: 's1',
        episodeIndex: 1,
        directUrl: 'https://cdn.example/ep2/index.m3u8',
      },
      mode: 'manifest-only',
      maxSegmentBytes: 0,
      fetchImpl: jest.fn(async (input: RequestInfo | URL) =>
        createTextResponse('#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n', {
          url: String(input),
        })
      ) as unknown as typeof fetch,
    });

    const stats = createMockStats();
    const onSuccess = jest.fn();
    const served = tryServePrewarmedHlsRequest({
      controller,
      context: {
        url: 'https://cdn.example/ep2/index.m3u8',
        responseType: 'text',
      },
      stats,
      nowMs: 5000,
      callbacks: {
        onSuccess,
        onError: jest.fn(),
        onTimeout: jest.fn(),
      },
    });

    expect(served).toBe(true);
    stats.aborted = true;
    await flushMicrotasks();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('composes cleanly via createPrewarmAwareLoaderClass for both CustomHlsJsLoader and fLoader', async () => {
    const controller = createNextEpisodePrewarmController({
      nowMs: () => 1000,
    });
    await controller.startPrewarm({
      identity: {
        contentKey: 'c1',
        sourceKey: 's1',
        episodeIndex: 1,
        directUrl: 'https://cdn.example/ep2/index.m3u8',
      },
      mode: 'first-segment',
      maxSegmentBytes: 1024 * 1024,
      fetchImpl: jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('.m3u8')) {
          return createTextResponse('#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n', {
            url,
          });
        }
        return createStreamingBinaryResponse([new Uint8Array(64)], { url });
      }) as unknown as typeof fetch,
    });

    const superLoadSpy = jest.fn();
    class FakeBaseLoader implements Loader<LoaderContext> {
      context: LoaderContext | null = null;
      stats: LoaderStats = createMockStats();
      readonly config: HlsConfig;
      constructor(config: HlsConfig) {
        this.config = config;
      }
      load(
        context: LoaderContext,
        config: LoaderConfiguration,
        callbacks: LoaderCallbacks<LoaderContext>
      ): void {
        superLoadSpy(context, config, callbacks);
      }
      abort(): void {
        this.stats.aborted = true;
      }
      destroy(): void {
        this.context = null;
      }
    }

    const onPrewarmHit = jest.fn();
    const PrewarmLoader = createPrewarmAwareLoaderClass(
      FakeBaseLoader,
      () => controller,
      {
        onPrewarmHit,
        getPerfNowMs: () => 1000,
        getTtlNowMs: () => 1000,
      }
    );

    // 1) Manifest request hits prewarm and skips super.load
    const manifestLoader = new PrewarmLoader({} as HlsConfig);
    const onManifestSuccess = jest.fn();
    manifestLoader.load(
      { url: 'https://cdn.example/ep2/index.m3u8', responseType: 'text' },
      {} as LoaderConfiguration,
      {
        onSuccess: onManifestSuccess,
        onError: jest.fn(),
        onTimeout: jest.fn(),
      }
    );
    expect(superLoadSpy).not.toHaveBeenCalled();
    await flushMicrotasks();
    expect(onManifestSuccess).toHaveBeenCalledTimes(1);
    expect(onPrewarmHit).toHaveBeenCalledWith(
      expect.objectContaining({ resourceKind: 'manifest' })
    );

    // 2) Second request for same single-use URL misses and delegates to super.load
    const secondLoader = new PrewarmLoader({} as HlsConfig);
    secondLoader.load(
      { url: 'https://cdn.example/ep2/index.m3u8', responseType: 'text' },
      {} as LoaderConfiguration,
      {
        onSuccess: jest.fn(),
        onError: jest.fn(),
        onTimeout: jest.fn(),
      }
    );
    expect(superLoadSpy).toHaveBeenCalledTimes(1);

    // 3) Composed with createHlsResumeFragmentLoader (fLoader) serves prewarmed first segment
    const ResumePrewarmLoader = createPrewarmAwareLoaderClass(
      createHlsResumeFragmentLoader(FakeBaseLoader, 0, jest.fn()),
      () => controller,
      { getPerfNowMs: () => 1000, getTtlNowMs: () => 1000 }
    );
    const fragLoader = new ResumePrewarmLoader({} as HlsConfig);
    const onFragSuccess = jest.fn();
    fragLoader.load(
      {
        url: 'https://cdn.example/ep2/seg0.ts',
        responseType: 'arraybuffer',
        rangeStart: 0,
        rangeEnd: 0,
      } as FragmentLoaderContext,
      {} as LoaderConfiguration,
      {
        onSuccess: onFragSuccess,
        onError: jest.fn(),
        onTimeout: jest.fn(),
      }
    );
    expect(superLoadSpy).toHaveBeenCalledTimes(1);
    await flushMicrotasks();
    expect(onFragSuccess).toHaveBeenCalledTimes(1);
    expect(controller.getRetainedBytes()).toBe(0);
  });

  it('aborts pending prewarmed loader delivery via loader.abort() and triggers onAbort without calling onSuccess', async () => {
    const controller = createNextEpisodePrewarmController({
      nowMs: () => 2000,
    });
    await controller.startPrewarm({
      identity: {
        contentKey: 'c1',
        sourceKey: 's1',
        episodeIndex: 2,
        directUrl: 'https://cdn.example/ep3/index.m3u8',
      },
      mode: 'manifest-only',
      maxSegmentBytes: 0,
      fetchImpl: jest.fn(async (input: RequestInfo | URL) =>
        createTextResponse('#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n', {
          url: String(input),
        })
      ) as unknown as typeof fetch,
    });

    class MinimalLoader implements Loader<LoaderContext> {
      context: LoaderContext | null = null;
      stats: LoaderStats = createMockStats();
      readonly config: HlsConfig;
      constructor(config: HlsConfig) {
        this.config = config;
      }
      load(): void {
        this.stats.loaded = 0;
      }
      abort(): void {
        this.stats.aborted = true;
      }
      destroy(): void {
        this.context = null;
      }
    }

    const PrewarmLoader = createPrewarmAwareLoaderClass(
      MinimalLoader,
      () => controller,
      { getPerfNowMs: () => 2000, getTtlNowMs: () => 2000 }
    );
    const loader = new PrewarmLoader({} as HlsConfig);
    const onSuccess = jest.fn();
    const onAbort = jest.fn();

    loader.load(
      { url: 'https://cdn.example/ep3/index.m3u8', responseType: 'text' },
      {} as LoaderConfiguration,
      {
        onSuccess,
        onError: jest.fn(),
        onTimeout: jest.fn(),
        onAbort,
      }
    );

    loader.abort();
    await flushMicrotasks();

    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(loader.stats.aborted).toBe(true);
  });

  it('clamps zero realDownloadMs to 1ms so bwEstimate is finite and survives fetchAdSkipConfig errors', async () => {
    const controller = createNextEpisodePrewarmController({
      nowMs: () => 5_000,
      perfNow: () => 1_000, // constant clock -> 0ms TTFB & 0ms download
    });

    const res = await controller.startPrewarm({
      identity: {
        contentKey: 'c1',
        sourceKey: 's1',
        episodeIndex: 3,
        directUrl: 'https://cdn.example/ep4/index.m3u8',
      },
      mode: 'first-segment',
      maxSegmentBytes: 1024 * 1024,
      fetchImpl: jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('.m3u8')) {
          return createTextResponse('#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n', {
            url,
          });
        }
        return createStreamingBinaryResponse([new Uint8Array(1000)], { url });
      }) as unknown as typeof fetch,
      fetchAdSkipConfig: jest.fn(async () => {
        throw new Error('D1 transient failure');
      }),
    });

    expect(res.status).toBe('completed');
    const stats = createMockStats();
    const served = tryServePrewarmedHlsRequest({
      controller,
      context: {
        url: 'https://cdn.example/ep4/seg0.ts',
        responseType: 'arraybuffer',
      },
      stats,
      nowMs: 5_000,
      callbacks: {
        onSuccess: jest.fn(),
        onError: jest.fn(),
        onTimeout: jest.fn(),
      },
    });
    expect(served).toBe(true);
    expect(stats.loading.end - stats.loading.first).toBe(1);
    expect(Number.isFinite(stats.bwEstimate)).toBe(true);
    expect(stats.bwEstimate).toBe(1000 * 8000);
  });

  it('supersedes an in-flight prewarm when a new identity starts and retains only the new slot', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstAborted = false;

    const controller = createNextEpisodePrewarmController();
    const firstRun = controller.startPrewarm({
      identity: {
        contentKey: 'c1',
        sourceKey: 's1',
        episodeIndex: 1,
        directUrl: 'https://cdn.example/ep1/index.m3u8',
      },
      mode: 'manifest-only',
      maxSegmentBytes: 0,
      fetchImpl: jest.fn(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          init?.signal?.addEventListener('abort', () => {
            firstAborted = true;
          });
          await firstGate;
          return createTextResponse('#EXTM3U\n#EXTINF:4.0,\nold.ts\n', {
            url: 'https://cdn.example/ep1/index.m3u8',
          });
        }
      ) as unknown as typeof fetch,
    });

    const secondRun = controller.startPrewarm({
      identity: {
        contentKey: 'c1',
        sourceKey: 's2',
        episodeIndex: 2,
        directUrl: 'https://cdn.example/ep2/index.m3u8',
      },
      mode: 'manifest-only',
      maxSegmentBytes: 0,
      fetchImpl: jest.fn(async (input: RequestInfo | URL) =>
        createTextResponse('#EXTM3U\n#EXTINF:4.0,\nnew.ts\n', {
          url: String(input),
        })
      ) as unknown as typeof fetch,
    });

    expect(firstAborted).toBe(true);
    releaseFirst();

    const [r1, r2] = await Promise.all([firstRun, secondRun]);
    expect(r1.status).toBe('aborted');
    expect(r2.status).toBe('completed');
    expect(
      controller.consumeResource('https://cdn.example/ep1/index.m3u8')
    ).toBeNull();
    expect(
      controller.consumeResource('https://cdn.example/ep2/index.m3u8')
    ).not.toBeNull();
    expect(controller.getRetainedBytes()).toBe(0);
  });

  it('fetches seg0 in parallel with D1 ad-skip lookup and preserves manifests on freezeManifestsForTargetSwitch', async () => {
    let releaseAdSkip!: () => void;
    const adSkipGate = new Promise<void>((resolve) => {
      releaseAdSkip = resolve;
    });
    let seg0StartedWhileAdSkipPending = false;
    let seg0Aborted = false;
    let resolveSeg0Entered!: () => void;
    const seg0Entered = new Promise<void>((resolve) => {
      resolveSeg0Entered = resolve;
    });

    const identity: NextEpisodePrewarmIdentity = {
      contentKey: 'c-par',
      sourceKey: 's1',
      episodeIndex: 1,
      directUrl: 'https://cdn.example/par/master.m3u8',
    };
    const masterText = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=1500000',
      'level.m3u8',
    ].join('\n');
    const levelText = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:4',
      '#EXTINF:4.0,',
      'seg0.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');

    const controller = createNextEpisodePrewarmController();
    const runPromise = controller.startPrewarm({
      identity,
      mode: 'first-segment',
      maxSegmentBytes: 4 * 1024 * 1024,
      bandwidthEstimateBps: 5_000_000,
      fetchAdSkipConfig: async () => {
        await adSkipGate;
        return null;
      },
      fetchImpl: jest.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith('master.m3u8')) {
            return createTextResponse(masterText, { url });
          }
          if (url.endsWith('level.m3u8')) {
            return createTextResponse(levelText, { url });
          }
          if (url.endsWith('seg0.ts')) {
            seg0StartedWhileAdSkipPending = true;
            resolveSeg0Entered();
            return await new Promise<Response>((_res, reject) => {
              init?.signal?.addEventListener('abort', () => {
                seg0Aborted = true;
                reject(new DOMException('Aborted', 'AbortError'));
              });
            });
          }
          throw new Error(`Unexpected URL ${url}`);
        }
      ) as unknown as typeof fetch,
    });

    await seg0Entered;
    expect(seg0StartedWhileAdSkipPending).toBe(true);

    // Switching into the exact target episode freezes already-fetched manifests
    // and cancels the slow seg0 fetch without wiping master/level/adSkip.
    expect(controller.freezeManifestsForTargetSwitch(identity)).toBe(true);
    expect(seg0Aborted).toBe(true);
    releaseAdSkip();
    await runPromise;

    expect(controller.getRetainedBinaryBytes()).toBe(0);
    expect(
      controller.consumeResource('https://cdn.example/par/master.m3u8')
    ).not.toBeNull();
    expect(
      controller.consumeResource('https://cdn.example/par/level.m3u8')
    ).not.toBeNull();
    expect(controller.consumeAdSkipResult(identity)).not.toBeNull();
  });
});
