import { ReadableStream } from 'node:stream/web';

import {
  getBrowserProbeBudget,
  probeSourcePlaybackUpstream,
  probeSourcePlaybackWithCache,
  sortSourcePreferenceResults,
} from '@/lib/source-preference';
import { SourcePreferenceResult } from '@/lib/types';

describe('cloudflare-first source preference', () => {
  const originalFetch = global.fetch;
  const originalCaches = (global as { caches?: unknown }).caches;
  const originalResponse = (global as { Response?: unknown }).Response;
  const originalRequest = (global as { Request?: unknown }).Request;

  class MockResponse {
    status: number;
    ok: boolean;
    headers: { get: (key: string) => string | null };
    private readonly bodyText: string;

    constructor(
      bodyText = '',
      init?: { status?: number; headers?: Record<string, string> }
    ) {
      this.status = init?.status ?? 200;
      this.ok = this.status >= 200 && this.status < 300;
      const normalizedHeaders = Object.fromEntries(
        Object.entries(init?.headers || {}).map(([key, value]) => [
          key.toLowerCase(),
          value,
        ])
      );
      this.headers = {
        get: (key: string) => normalizedHeaders[key.toLowerCase()] || null,
      };
      this.bodyText = bodyText;
    }

    async json(): Promise<unknown> {
      return JSON.parse(this.bodyText || 'null');
    }

    async text(): Promise<string> {
      return this.bodyText;
    }

    clone(): MockResponse {
      return new MockResponse(this.bodyText, {
        status: this.status,
        headers: Object.fromEntries(
          ['access-control-allow-origin', 'content-type', 'cache-control']
            .map((key) => [key, this.headers.get(key)])
            .filter((entry): entry is [string, string] => Boolean(entry[1]))
        ),
      });
    }
  }

  class MockRequest {
    url: string;
    method: string;

    constructor(url: string, init?: { method?: string }) {
      this.url = url;
      this.method = init?.method || 'GET';
    }
  }

  function hlsResponse(
    body: string,
    options: { status?: number; cors?: boolean } = {}
  ) {
    return new MockResponse(body, {
      status: options.status,
      headers: {
        'content-type': 'application/vnd.apple.mpegurl',
        ...(options.cors === false
          ? {}
          : { 'access-control-allow-origin': '*' }),
      },
    });
  }

  beforeEach(() => {
    (global as unknown as { Response?: typeof MockResponse }).Response =
      MockResponse;
    (global as unknown as { Request?: typeof MockRequest }).Request =
      MockRequest;
  });

  afterEach(() => {
    global.fetch = originalFetch;

    if (originalCaches === undefined) {
      delete (global as { caches?: unknown }).caches;
    } else {
      (global as { caches?: unknown }).caches = originalCaches;
    }

    if (originalResponse === undefined) {
      delete (global as { Response?: unknown }).Response;
    } else {
      (global as { Response?: unknown }).Response = originalResponse;
    }

    if (originalRequest === undefined) {
      delete (global as { Request?: unknown }).Request;
    } else {
      (global as { Request?: unknown }).Request = originalRequest;
    }

    jest.restoreAllMocks();
  });

  it('uses dynamic browser probe budgets for larger source sets', () => {
    expect(getBrowserProbeBudget(0)).toBe(0);
    expect(getBrowserProbeBudget(2)).toBe(2);
    expect(getBrowserProbeBudget(6)).toBe(3);
    expect(getBrowserProbeBudget(12)).toBe(4);
    expect(getBrowserProbeBudget(30)).toBe(5);
  });

  it('cancels response body work without caching an unavailable result', async () => {
    const controller = new AbortController();
    const response = hlsResponse('');
    let beginRead: () => void = () => undefined;
    const reading = new Promise<void>((resolve) => {
      beginRead = resolve;
    });
    const put = jest.fn();
    (global as { caches?: unknown }).caches = { default: { put } };
    global.fetch = jest.fn(async (_url, init) => {
      const signal = init?.signal;
      jest.spyOn(response, 'text').mockImplementation(
        () =>
          new Promise((_, reject) => {
            signal?.addEventListener(
              'abort',
              () => reject(new Error('aborted')),
              { once: true }
            );
            beginRead();
          })
      );
      return response as unknown as Response;
    });
    const pending = probeSourcePlaybackWithCache(
      'https://origin.example/video.m3u8',
      'https://app.example',
      { skipCacheRead: true, signal: controller.signal }
    );
    await reading;
    controller.abort();

    expect(await pending).toMatchObject({
      kind: 'unavailable',
      reason: 'aborted',
    });
    expect(put).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('hands completed cache writes to the request context without holding a verified result', async () => {
    const controller = new AbortController();
    const response = new MockResponse('', {
      headers: {
        'access-control-allow-origin': '*',
        'content-type': 'video/mp4',
      },
    });
    const cacheWrite = new Promise<void>(() => undefined);
    const put = jest.fn(() => cacheWrite);
    (global as { caches?: unknown }).caches = { default: { put } };
    global.fetch = jest.fn(async () => response as unknown as Response);
    const waitUntil = jest.fn();

    const result = await probeSourcePlaybackWithCache(
      'https://origin.example/video.mp4',
      'https://app.example',
      { skipCacheRead: true, signal: controller.signal, waitUntil }
    );

    expect(result.kind).toBe('direct');
    expect(waitUntil).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('sorts direct sources ahead of unavailable results', () => {
    const sorted = sortSourcePreferenceResults<SourcePreferenceResult>([
      {
        sourceKey: 'b',
        kind: 'direct',
        probeTimeMs: 180,
      },
      {
        sourceKey: 'a',
        kind: 'direct',
        probeTimeMs: 80,
      },
      {
        sourceKey: 'd',
        kind: 'unavailable',
        probeTimeMs: 10,
      },
    ]);

    expect(sorted.map((item) => item.sourceKey)).toEqual(['a', 'b', 'd']);
  });

  it('ignores pre-CORS cache entries and reuses fresh results', async () => {
    const cacheStore = new Map<string, Response>();
    const cache = {
      match: jest.fn(async (request: Request) => {
        const cached = cacheStore.get(request.url);
        return cached ? cached.clone() : undefined;
      }),
      put: jest.fn(async (request: Request, response: Response) => {
        cacheStore.set(request.url, response.clone());
      }),
    };

    (global as { caches?: unknown }).caches = {
      default: cache,
    };

    global.fetch = jest.fn().mockResolvedValue(
      new MockResponse('', {
        status: 200,
        headers: {
          'access-control-allow-origin': '*',
          'content-type': 'video/mp4',
        },
      })
    );

    const targetUrl = 'https://media.example.com/video.mp4';
    const origin = 'https://app.example.com';
    const oldCacheUrl = new URL(
      'https://source-probe-cache.invalid/edge-prefer'
    );
    oldCacheUrl.search = new URLSearchParams({
      v: 'v2',
      url: targetUrl,
      origin,
    }).toString();
    cacheStore.set(oldCacheUrl.href, new Response('{"kind":"proxy"}'));

    const first = await probeSourcePlaybackWithCache(targetUrl, origin);
    const second = await probeSourcePlaybackWithCache(targetUrl, origin);

    expect(first.kind).toBe('direct');
    expect(first.cacheState).toBe('miss');
    expect(second.kind).toBe('direct');
    expect(second.cacheState).toBe('hit');
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(cache.put).toHaveBeenCalledTimes(1);
  });

  it('marks upstream probes unavailable when fetch exceeds the probe timeout', async () => {
    jest.useFakeTimers();
    try {
      global.fetch = jest.fn((_url, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(
              new DOMException('This operation was aborted', 'AbortError')
            );
          });
        });
      }) as jest.MockedFunction<typeof fetch>;

      const resultPromise = probeSourcePlaybackWithCache(
        'https://media.example.com/video.mp4',
        'https://app.example.com',
        { timeoutMs: 1000 }
      );

      // 等缓存读取完成、上游请求启动后再推进超时。
      await Promise.resolve();
      expect(global.fetch).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(1000);

      await expect(resultPromise).resolves.toEqual(
        expect.objectContaining({
          kind: 'unavailable',
          cacheState: 'miss',
        })
      );
    } finally {
      jest.useRealTimers();
    }
  });

  describe('probe target validation', () => {
    it('rejects localhost without fetching upstream', async () => {
      global.fetch = jest.fn();

      const result = await probeSourcePlaybackWithCache(
        'http://localhost/video.mp4',
        'https://app.example.com'
      );

      expect(result).toEqual(
        expect.objectContaining({
          kind: 'unavailable',
          reason: 'Blocked host',
          cacheState: 'miss',
        })
      );
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('rejects RFC1918 private IPv4 without fetching upstream', async () => {
      global.fetch = jest.fn();

      const result = await probeSourcePlaybackWithCache(
        'http://10.0.0.5/video.mp4',
        'https://app.example.com'
      );

      expect(result).toEqual(
        expect.objectContaining({
          kind: 'unavailable',
          reason: 'Blocked host',
        })
      );
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('rejects cloud metadata hosts without fetching upstream', async () => {
      global.fetch = jest.fn();

      const result = await probeSourcePlaybackWithCache(
        'http://metadata.google.internal/computeMetadata/v1/',
        'https://app.example.com'
      );

      expect(result).toEqual(
        expect.objectContaining({
          kind: 'unavailable',
          reason: 'Blocked host',
        })
      );
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('rejects non-http URLs without fetching upstream', async () => {
      global.fetch = jest.fn();

      const result = await probeSourcePlaybackWithCache(
        'ftp://files.example.com/video.mp4',
        'https://app.example.com'
      );

      expect(result).toEqual(
        expect.objectContaining({
          kind: 'unavailable',
          reason: 'URL must use http or https',
        })
      );
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('rejects redirects to private hosts', async () => {
      global.fetch = jest.fn().mockResolvedValue(
        new MockResponse('', {
          status: 302,
          headers: {
            Location: 'http://127.0.0.1/internal',
          },
        })
      );

      const result = await probeSourcePlaybackWithCache(
        'https://media.example.com/video.mp4',
        'https://app.example.com'
      );

      expect(result).toEqual(
        expect.objectContaining({
          kind: 'unavailable',
          reason: 'Blocked redirect target: Blocked host',
        })
      );
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(global.fetch).toHaveBeenCalledWith(
        'https://media.example.com/video.mp4',
        expect.objectContaining({ redirect: 'manual' })
      );
    });

    it('rejects private nested playlist targets without fetching them', async () => {
      global.fetch = jest.fn().mockResolvedValue(
        new MockResponse('#EXTM3U\nhttp://127.0.0.1/segment.ts', {
          status: 200,
          headers: {
            'access-control-allow-origin': '*',
            'content-type': 'application/vnd.apple.mpegurl',
          },
        })
      );

      const result = await probeSourcePlaybackWithCache(
        'https://media.example.com/playlist.m3u8',
        'https://app.example.com'
      );

      expect(result).toEqual(
        expect.objectContaining({
          kind: 'unavailable',
          reason: 'Blocked host',
        })
      );
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('keeps successful public HLS and range probes', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(
          new MockResponse('#EXTM3U\nhttps://media.example.com/segment.ts', {
            status: 200,
            headers: {
              'access-control-allow-origin': '*',
              'content-type': 'application/vnd.apple.mpegurl',
            },
          })
        )
        .mockResolvedValueOnce(
          new MockResponse('', {
            status: 206,
            headers: {
              'access-control-allow-origin': '*',
            },
          })
        );

      const result = await probeSourcePlaybackWithCache(
        'https://media.example.com/playlist.m3u8',
        'https://app.example.com'
      );

      expect(result).toEqual(
        expect.objectContaining({
          kind: 'direct',
          upstreamStatus: 200,
        })
      );
      expect(global.fetch).toHaveBeenCalledTimes(2);
      expect(global.fetch).toHaveBeenNthCalledWith(
        1,
        'https://media.example.com/playlist.m3u8',
        expect.objectContaining({ redirect: 'manual' })
      );
      expect(global.fetch).toHaveBeenNthCalledWith(
        2,
        'https://media.example.com/segment.ts',
        expect.objectContaining({ redirect: 'manual' })
      );
    });

    it('follows a master playlist through its variant to the first media segment', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(
          hlsResponse(
            '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nvariant.m3u8'
          )
        )
        .mockResolvedValueOnce(hlsResponse('#EXTM3U\n#EXTINF:6,\nsegment.ts'))
        .mockResolvedValueOnce(
          new MockResponse('', {
            status: 206,
            headers: { 'access-control-allow-origin': '*' },
          })
        );

      const result = await probeSourcePlaybackWithCache(
        'https://media.example.com/master.m3u8',
        'https://app.example.com'
      );

      expect(result.kind).toBe('direct');
      expect(global.fetch).toHaveBeenCalledTimes(3);
      expect(global.fetch).toHaveBeenLastCalledWith(
        'https://media.example.com/segment.ts',
        expect.objectContaining({ redirect: 'manual' })
      );
    });

    it('marks a source unavailable when its variant loads but its segment fails', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(hlsResponse('#EXTM3U\nvariant.m3u8'))
        .mockResolvedValueOnce(hlsResponse('#EXTM3U\nsegment.ts'))
        .mockResolvedValueOnce(new MockResponse('', { status: 404 }));

      const result = await probeSourcePlaybackWithCache(
        'https://media.example.com/master-failing.m3u8',
        'https://app.example.com'
      );

      expect(result).toEqual(
        expect.objectContaining({
          kind: 'unavailable',
          reason: 'HLS 播放目标不可达: 404',
          upstreamStatus: 404,
        })
      );
    });

    it('does not mark an empty media playlist as playable', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValue(hlsResponse('#EXTM3U\n#EXT-X-ENDLIST'));

      const result = await probeSourcePlaybackWithCache(
        'https://media.example.com/empty.m3u8',
        'https://app.example.com'
      );

      expect(result).toEqual(
        expect.objectContaining({
          kind: 'unavailable',
          reason: '播放列表未包含可探测的媒体对象',
        })
      );
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it.each([0, 1, 2])(
      'rejects a reachable playlist when layer %i lacks CORS headers',
      async (blockedLayer) => {
        global.fetch = jest
          .fn()
          .mockResolvedValueOnce(
            hlsResponse('#EXTM3U\nvariant.m3u8', { cors: blockedLayer !== 0 })
          )
          .mockResolvedValueOnce(
            hlsResponse('#EXTM3U\nsegment.ts', { cors: blockedLayer !== 1 })
          )
          .mockResolvedValueOnce(
            new MockResponse('', {
              status: 206,
              headers:
                blockedLayer === 2
                  ? {}
                  : { 'access-control-allow-origin': '*' },
            })
          );

        const result = await probeSourcePlaybackWithCache(
          'https://media.example.com/master-cors.m3u8',
          'https://app.example.com'
        );

        expect(result).toMatchObject({
          kind: 'unavailable',
          reason: expect.stringContaining('CORS'),
        });
      }
    );

    it('stops cyclic playlists without refetching the same target', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(hlsResponse('#EXTM3U\nloop.m3u8'))
        .mockResolvedValueOnce(hlsResponse('#EXTM3U\nloop.m3u8'));

      const result = await probeSourcePlaybackWithCache(
        'https://media.example.com/master-loop.m3u8',
        'https://app.example.com'
      );

      expect(result).toEqual(
        expect.objectContaining({
          kind: 'unavailable',
          reason: '播放列表存在循环引用',
        })
      );
      expect(global.fetch).toHaveBeenCalledTimes(2);
    });

    it('stops playlist nesting at the fixed request budget', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(hlsResponse('#EXTM3U\nlevel-1.m3u8'))
        .mockResolvedValueOnce(hlsResponse('#EXTM3U\nlevel-2.m3u8'))
        .mockResolvedValueOnce(hlsResponse('#EXTM3U\nlevel-3.m3u8'))
        .mockResolvedValueOnce(hlsResponse('#EXTM3U\nsegment.ts'));

      const result = await probeSourcePlaybackWithCache(
        'https://media.example.com/master-deep.m3u8',
        'https://app.example.com'
      );

      expect(result).toEqual(
        expect.objectContaining({
          kind: 'unavailable',
          reason: '播放列表嵌套超过探测上限',
        })
      );
      expect(global.fetch).toHaveBeenCalledTimes(4);
    });
  });

  describe('measured HLS probing (widescreen resolution, mid-episode sampling, headroom)', () => {
    function buildMediaPlaylist(count: number, durationSec = 4): string {
      const lines = ['#EXTM3U', '#EXT-X-TARGETDURATION:6'];
      for (let i = 0; i < count; i += 1) {
        lines.push(`#EXTINF:${durationSec},`);
        lines.push(`seg-${i}.ts`);
      }
      lines.push('#EXT-X-ENDLIST');
      return lines.join('\n');
    }

    function createBinaryResponse(
      bytes: Uint8Array,
      init: { status?: number; headers?: Record<string, string> } = {}
    ): Response {
      const status = init.status ?? 206;
      const normalizedHeaders = Object.fromEntries(
        Object.entries({
          'access-control-allow-origin': '*',
          ...init.headers,
        }).map(([k, v]) => [k.toLowerCase(), v])
      );
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      });
      return {
        status,
        ok: status >= 200 && status < 300,
        headers: {
          get: (key: string) => normalizedHeaders[key.toLowerCase()] ?? null,
        },
        body,
      } as unknown as Response;
    }

    it('parses both width and height from master playlists and selects mid-episode segment when measureHls is true', async () => {
      const fetchMock = jest
        .fn()
        .mockResolvedValueOnce(
          hlsResponse(
            [
              '#EXTM3U',
              '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1920x816',
              'variant/index.m3u8',
            ].join('\n')
          )
        )
        .mockResolvedValueOnce(hlsResponse(buildMediaPlaylist(20, 5)))
        .mockResolvedValueOnce(
          createBinaryResponse(new Uint8Array(64 * 1024), {
            status: 206,
            headers: {
              'Content-Range': 'bytes 0-262143/1000000',
              'Content-Length': '262144',
            },
          })
        );
      global.fetch = fetchMock;

      const result = await probeSourcePlaybackUpstream(
        'https://media.example.com/master.m3u8',
        'https://app.example.com',
        { measureHls: true }
      );

      // 20 segments -> floor(20 * 0.15) = 3; total requests = 3 (1 root + 2 nested <= 3)
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        'https://media.example.com/master.m3u8',
        'https://media.example.com/variant/index.m3u8',
        'https://media.example.com/variant/seg-3.ts',
      ]);
      expect(result.kind).toBe('direct');
      expect(result.qualityLabel).toBe('1080p');
      expect(result.hlsMetrics?.resolutionWidth).toBe(1920);
      expect(result.hlsMetrics?.resolutionHeight).toBe(816);
      // 1,000,000 bytes * 8 / (5s * 1000) = 1600 kbps
      expect(result.hlsMetrics?.effectiveBitrateKbps).toBe(1600);
      expect(result.effectiveBitrateKbps).toBe(1600);
      expect(result.hlsMetrics?.headroomRatio).toBeGreaterThan(0);
      expect(result.headroomRatio).toBe(result.hlsMetrics?.headroomRatio);
    });

    it('caps mid-episode segment index at 30 for long playlists and keeps index 0 for short playlists or measureHls=false', async () => {
      const fetchLong = jest
        .fn()
        .mockResolvedValueOnce(hlsResponse(buildMediaPlaylist(300, 4)))
        .mockResolvedValueOnce(
          createBinaryResponse(new Uint8Array(100 * 1024), { status: 206 })
        );
      global.fetch = fetchLong;

      await probeSourcePlaybackUpstream(
        'https://media.example.com/long.m3u8',
        'https://app.example.com',
        { measureHls: true }
      );
      expect(fetchLong.mock.calls[1][0]).toBe(
        'https://media.example.com/seg-30.ts'
      );

      const fetchShort = jest
        .fn()
        .mockResolvedValueOnce(hlsResponse(buildMediaPlaylist(6, 4)))
        .mockResolvedValueOnce(
          createBinaryResponse(new Uint8Array(100 * 1024), { status: 206 })
        );
      global.fetch = fetchShort;

      await probeSourcePlaybackUpstream(
        'https://media.example.com/short.m3u8',
        'https://app.example.com',
        { measureHls: true }
      );
      expect(fetchShort.mock.calls[1][0]).toBe(
        'https://media.example.com/seg-0.ts'
      );

      const fetchFastPath = jest
        .fn()
        .mockResolvedValueOnce(hlsResponse(buildMediaPlaylist(40, 4)))
        .mockResolvedValueOnce(
          new MockResponse('', {
            status: 206,
            headers: { 'access-control-allow-origin': '*' },
          })
        );
      global.fetch = fetchFastPath;

      await probeSourcePlaybackUpstream(
        'https://media.example.com/fast.m3u8',
        'https://app.example.com',
        { measureHls: false }
      );
      expect(fetchFastPath.mock.calls[1][0]).toBe(
        'https://media.example.com/seg-0.ts'
      );
    });

    it('computes effectiveBitrateKbps from completed small segment bytes and floors headroomRatio against < 300 kbps anomalies', async () => {
      let now = 1000;
      jest.spyOn(Date, 'now').mockImplementation(() => now);

      // 75,000 bytes over 4s => 150 kbps (< 300 kbps anomaly floor); downloaded in 100ms => 6000 kbps
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(hlsResponse(buildMediaPlaylist(5, 4)))
        .mockImplementationOnce(async () => {
          now += 100;
          return createBinaryResponse(new Uint8Array(75_000), { status: 206 });
        });

      const result = await probeSourcePlaybackUpstream(
        'https://media.example.com/tiny.m3u8',
        'https://app.example.com',
        { measureHls: true }
      );

      expect(result.hlsMetrics?.firstSegmentSpeedKbps).toBe(6000);
      expect(result.hlsMetrics?.effectiveBitrateKbps).toBe(150);
      // 6000 / max(300, 150) = 20 (not 6000 / 150 = 40)
      expect(result.hlsMetrics?.headroomRatio).toBe(20);
      expect(result.headroomRatio).toBe(20);
    });

    it('computes effectiveBitrateKbps from Content-Length on 200 responses and returns null when #EXTINF duration <= 0.2s', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(hlsResponse(buildMediaPlaylist(10, 4)))
        .mockResolvedValueOnce(
          createBinaryResponse(new Uint8Array(300 * 1024), {
            status: 200,
            headers: { 'Content-Length': '1250000' },
          })
        );

      const okResult = await probeSourcePlaybackUpstream(
        'https://media.example.com/full.m3u8',
        'https://app.example.com',
        { measureHls: true }
      );
      // 1,250,000 * 8 / (4 * 1000) = 2500 kbps
      expect(okResult.hlsMetrics?.effectiveBitrateKbps).toBe(2500);
      expect(okResult.effectiveBitrateKbps).toBe(2500);

      global.fetch = jest
        .fn()
        .mockResolvedValueOnce(hlsResponse(buildMediaPlaylist(10, 0.15)))
        .mockResolvedValueOnce(
          createBinaryResponse(new Uint8Array(50 * 1024), {
            status: 200,
            headers: { 'Content-Length': '51200' },
          })
        );

      const shortDurResult = await probeSourcePlaybackUpstream(
        'https://media.example.com/micro.m3u8',
        'https://app.example.com',
        { measureHls: true }
      );
      expect(shortDurResult.hlsMetrics?.effectiveBitrateKbps).toBeNull();
      expect(shortDurResult.hlsMetrics?.headroomRatio).toBeNull();
      expect(shortDurResult.effectiveBitrateKbps).toBeUndefined();
      expect(shortDurResult.headroomRatio).toBeUndefined();
    });
  });
});
