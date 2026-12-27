import { getOptionalRequestContext } from '@cloudflare/next-on-pages';

import {
  probeSourcePlaybackWithCache,
  readCachedSourceProbe,
} from '@/lib/source-preference';
import {
  persistOfflineProbeResult,
  probePlaybackForRanking,
} from '@/lib/source-ranking/probe';
import { readLatestSourceRanks } from '@/lib/source-ranking/read';
import { getSourceRankingRuntime } from '@/lib/source-ranking/runtime';
import { SOURCE_CORS_BLOCKED_REASON } from '@/lib/types';

type IncomingRequestCfProperties = Record<string, unknown>;
type ExecutionContext = Record<string, unknown>;

class MockHeaders {
  private readonly values = new Map<string, string>();

  constructor(init?: Record<string, string>) {
    Object.entries(init || {}).forEach(([key, value]) => {
      this.values.set(key.toLowerCase(), value);
    });
  }

  get(key: string) {
    return this.values.get(key.toLowerCase()) || null;
  }

  set(key: string, value: string) {
    this.values.set(key.toLowerCase(), value);
  }

  forEach(callback: (value: string, key: string) => void) {
    this.values.forEach((value, key) => callback(value, key));
  }
}

class MockRequest {
  url: string;
  method: string;
  headers: MockHeaders;
  private readonly bodyText: string;

  constructor(
    input: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string }
  ) {
    this.url = input;
    this.method = init?.method || 'GET';
    this.headers = new MockHeaders(init?.headers);
    this.bodyText = init?.body || '';
  }

  async json(): Promise<unknown> {
    return JSON.parse(this.bodyText || 'null');
  }
}

class MockResponse {
  status: number;
  headers: MockHeaders;

  constructor(private readonly payload: unknown, init?: { status?: number }) {
    this.status = init?.status ?? 200;
    this.headers = new MockHeaders();
  }

  async json(): Promise<unknown> {
    return this.payload;
  }

  static json(payload: unknown, init?: { status?: number }) {
    return new MockResponse(payload, init);
  }
}

(global as unknown as { Request?: typeof MockRequest }).Request = MockRequest;
(global as unknown as { Headers?: typeof MockHeaders }).Headers = MockHeaders;
(global as unknown as { Response?: typeof MockResponse }).Response =
  MockResponse;

let POST: (request: Request) => Promise<MockResponse>;

jest.mock(
  '@cloudflare/next-on-pages',
  () => ({
    getOptionalRequestContext: jest.fn(),
  }),
  { virtual: true }
);

jest.mock('next/server', () => ({
  NextResponse: {
    json: (payload: unknown, init?: { status?: number }) =>
      new MockResponse(payload, init),
  },
}));

jest.mock('@/lib/source-ranking/read', () => ({
  readLatestSourceRanks: jest.fn(),
}));

jest.mock('@/lib/source-ranking/probe', () => {
  const actual = jest.requireActual('@/lib/source-ranking/probe');
  return {
    ...actual,
    persistOfflineProbeResult: jest.fn(),
    probePlaybackForRanking: jest.fn(),
  };
});

jest.mock('@/lib/source-ranking/runtime', () => ({
  getSourceRankingRuntime: jest.fn(),
}));

jest.mock('@/lib/source-preference', () => {
  const actual = jest.requireActual('@/lib/source-preference');

  return {
    ...actual,
    probeSourcePlaybackWithCache: jest.fn(),
    readCachedSourceProbe: jest.fn(),
  };
});

describe('source preference route', () => {
  const mockedGetOptionalRequestContext =
    getOptionalRequestContext as jest.MockedFunction<
      typeof getOptionalRequestContext
    >;
  const mockedReadLatestSourceRanks =
    readLatestSourceRanks as jest.MockedFunction<typeof readLatestSourceRanks>;
  const mockedProbePlaybackForRanking =
    probePlaybackForRanking as jest.MockedFunction<
      typeof probePlaybackForRanking
    >;
  const mockedPersistOfflineProbeResult =
    persistOfflineProbeResult as jest.MockedFunction<
      typeof persistOfflineProbeResult
    >;
  const mockedGetSourceRankingRuntime =
    getSourceRankingRuntime as jest.MockedFunction<
      typeof getSourceRankingRuntime
    >;
  const mockedProbeSourcePlaybackWithCache =
    probeSourcePlaybackWithCache as jest.MockedFunction<
      typeof probeSourcePlaybackWithCache
    >;
  const mockedReadCachedSourceProbe =
    readCachedSourceProbe as jest.MockedFunction<typeof readCachedSourceProbe>;

  beforeAll(() => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    ({ POST } = require('@/app/api/source-preference/route'));
  });

  beforeEach(() => {
    mockedGetOptionalRequestContext.mockReturnValue({
      env: {
        DB: { prepare: jest.fn() },
      },
      cf: {} as IncomingRequestCfProperties,
      ctx: {} as ExecutionContext,
    });
    mockedGetSourceRankingRuntime.mockReturnValue({
      enabled: true,
      hasD1: true,
      fallbackToLive: true,
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
  });

  it('returns the verified startup source while a slower ranked source is still probing', async () => {
    jest.useFakeTimers();
    mockedReadLatestSourceRanks.mockResolvedValue([
      { sourceKey: 'slow', kind: 'direct', rankScore: 99, rankingSource: 'd1' },
    ]);
    mockedReadCachedSourceProbe.mockResolvedValue(null);
    let slowSignal: AbortSignal | undefined;
    mockedProbeSourcePlaybackWithCache.mockImplementation(
      (url, _origin, options) => {
        if (url.includes('/slow')) {
          slowSignal = options?.signal;
          return new Promise((resolve) => {
            setTimeout(
              () => resolve({ kind: 'unavailable', upstreamStatus: 403 }),
              4000
            );
          });
        }
        return Promise.resolve({ kind: 'direct', upstreamStatus: 200 });
      }
    );
    let result: MockResponse | undefined;
    const pending = POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        body: JSON.stringify({
          startupProbe: true,
          sources: [
            {
              sourceKey: 'slow',
              episodeUrl: 'https://media.example.com/slow.m3u8',
            },
            {
              sourceKey: 'fast',
              episodeUrl: 'https://media.example.com/fast.m3u8',
            },
            {
              sourceKey: 'alias',
              episodeUrl: 'https://media.example.com/fast.m3u8',
            },
          ],
        }),
      })
    ).then((response) => {
      result = response;
    });
    for (let index = 0; index < 40; index++) await Promise.resolve();

    expect(result).toBeDefined();
    await pending;
    expect(await result?.json()).toMatchObject({
      networkRegion: 'cn',
      results: [
        { sourceKey: 'slow', kind: 'unknown', rankScore: 99 },
        { sourceKey: 'alias', kind: 'direct' },
        { sourceKey: 'fast', kind: 'direct' },
      ],
    });
    expect(slowSignal?.aborted).toBe(true);
    expect(mockedProbeSourcePlaybackWithCache).toHaveBeenCalledTimes(2);
  });

  it('keeps probing when only a slower source can confirm direct playback', async () => {
    jest.useFakeTimers();
    mockedReadLatestSourceRanks.mockResolvedValue([
      {
        sourceKey: 'blocked',
        kind: 'direct',
        rankScore: 99,
        rankingSource: 'd1',
      },
    ]);
    mockedReadCachedSourceProbe.mockResolvedValue(null);
    mockedProbeSourcePlaybackWithCache.mockImplementation(
      (url) =>
        new Promise((resolve) => {
          const blocked = url.endsWith('/blocked.m3u8');
          setTimeout(
            () =>
              resolve(
                blocked
                  ? { kind: 'unavailable', upstreamStatus: 404 }
                  : { kind: 'direct', upstreamStatus: 200 }
              ),
            blocked ? 2000 : 2200
          );
        })
    );

    const pending = POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        body: JSON.stringify({
          startupProbe: true,
          sources: ['blocked', 'playable'].map((sourceKey) => ({
            sourceKey,
            episodeUrl: `https://media.example.com/${sourceKey}.m3u8`,
          })),
        }),
      })
    );
    for (let index = 0; index < 40; index++) await Promise.resolve();
    jest.advanceTimersByTime(2000);
    for (let index = 0; index < 40; index++) await Promise.resolve();
    jest.advanceTimersByTime(200);
    expect(await (await pending).json()).toMatchObject({
      orderedSourceKeys: ['playable', 'blocked'],
      results: [
        { sourceKey: 'playable', kind: 'direct' },
        { sourceKey: 'blocked', kind: 'unavailable', rankScore: 99 },
      ],
    });
  });

  it.each(['ranking', 'cache', 'upstream'])(
    'returns unknown or no verdict when %s misses the startup deadline',
    async (stalledStep) => {
      jest.useFakeTimers();
      const noResponse = new Promise<never>(() => undefined);
      mockedReadLatestSourceRanks.mockImplementation(() =>
        stalledStep === 'ranking'
          ? noResponse
          : Promise.resolve([
              {
                sourceKey: 'slow',
                kind: 'direct',
                rankScore: 99,
                rankingSource: 'd1',
              },
            ])
      );
      mockedReadCachedSourceProbe.mockImplementation((url) =>
        stalledStep === 'cache' && url.includes('/slow')
          ? noResponse
          : Promise.resolve(null)
      );
      let slowSignal: AbortSignal | undefined;
      mockedProbeSourcePlaybackWithCache.mockImplementation(
        (url, _, options) => {
          if (url.includes('/slow')) {
            slowSignal = options?.signal;
            return noResponse;
          }
          return Promise.resolve({ kind: 'unavailable', upstreamStatus: 404 });
        }
      );
      let result: MockResponse | undefined;
      const pending = POST(
        new Request('https://app.example.com/api/source-preference', {
          method: 'POST',
          body: JSON.stringify({
            startupProbe: true,
            sources: [
              {
                sourceKey: 'slow',
                episodeUrl: 'https://media.example.com/slow.m3u8',
              },
              {
                sourceKey: 'failed',
                episodeUrl: 'https://media.example.com/failed.m3u8',
              },
            ],
          }),
        })
      ).then((response) => {
        result = response;
      });
      for (let index = 0; index < 40; index++) await Promise.resolve();

      jest.advanceTimersByTime(2799);
      expect(result).toBeUndefined();
      jest.advanceTimersByTime(1);
      for (let index = 0; index < 40; index++) await Promise.resolve();
      expect(result).toBeDefined();
      await pending;
      expect(await result?.json()).toMatchObject({
        results:
          stalledStep === 'ranking'
            ? []
            : [
                { sourceKey: 'slow', kind: 'unknown', rankScore: 99 },
                {
                  sourceKey: 'failed',
                  kind: 'unavailable',
                  upstreamStatus: 404,
                },
              ],
      });
      expect(slowSignal?.aborted).toBe(
        stalledStep === 'upstream' ? true : undefined
      );
      expect(mockedPersistOfflineProbeResult).not.toHaveBeenCalled();
    }
  );

  it('retains the rank but uses the current episode probe to decide availability', async () => {
    mockedReadLatestSourceRanks.mockResolvedValue([
      {
        sourceKey: 'alpha',
        kind: 'direct',
        reason: '24h 快照优先直连',
        domain: 'alpha.example',
        rankScore: 93,
        updatedAt: 1710000000000,
        rankingSource: 'd1',
      },
    ]);
    mockedProbeSourcePlaybackWithCache
      .mockResolvedValueOnce({
        kind: 'unavailable',
        reason: SOURCE_CORS_BLOCKED_REASON,
        upstreamStatus: 200,
      })
      .mockResolvedValueOnce({
        kind: 'direct',
        reason: '可直连',
        domain: 'beta.example',
        probeTimeMs: 260,
        cacheState: 'miss',
      });

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://app.example.com',
        },
        body: JSON.stringify({
          allowLiveProbeFallback: true,
          sources: [
            {
              sourceKey: 'alpha',
              episodeUrl: 'https://alpha.example/1.m3u8',
            },
            {
              sourceKey: 'beta',
              episodeUrl: 'https://beta.example/1.m3u8',
            },
            {
              sourceKey: 'gamma',
              episodeUrl: null,
            },
          ],
        }),
      })
    );

    expect(mockedReadLatestSourceRanks).toHaveBeenCalledWith(
      expect.any(Object),
      ['alpha', 'beta', 'gamma'],
      '24h',
      expect.any(Number),
      { networkRegion: 'cn' }
    );
    expect(mockedProbeSourcePlaybackWithCache).toHaveBeenCalledTimes(2);
    expect(mockedProbeSourcePlaybackWithCache).toHaveBeenCalledWith(
      'https://alpha.example/1.m3u8',
      'https://app.example.com',
      { skipCacheRead: true }
    );
    expect(mockedProbeSourcePlaybackWithCache).toHaveBeenCalledWith(
      'https://beta.example/1.m3u8',
      'https://app.example.com',
      { skipCacheRead: true }
    );

    const payload = (await response.json()) as {
      rankingSource: string;
      confidence: string;
      orderedSourceKeys: string[];
      results: Array<Record<string, unknown>>;
    };

    expect(payload.rankingSource).toBe('mixed');
    expect(payload.confidence).toBe('medium');
    expect(payload.orderedSourceKeys).toEqual(['beta', 'alpha', 'gamma']);
    expect(payload.results).toEqual([
      expect.objectContaining({
        sourceKey: 'beta',
        kind: 'direct',
        rankingSource: 'live',
        probeTimeMs: 260,
      }),
      expect.objectContaining({
        sourceKey: 'alpha',
        kind: 'unavailable',
        reason: SOURCE_CORS_BLOCKED_REASON,
        rankingSource: 'live',
        rankScore: 93,
      }),
      expect.objectContaining({
        sourceKey: 'gamma',
        kind: 'unavailable',
        rankingSource: 'live',
        reason: '该播放源没有可用剧集',
      }),
    ]);
  });

  it('checks only two ranked URLs and treats an exhausted probe as unknown', async () => {
    const sources = ['first', 'second', 'third'].map((sourceKey) => ({
      sourceKey,
      episodeUrl: `https://media.example.com/${sourceKey}/new.m3u8`,
    }));
    mockedReadLatestSourceRanks.mockResolvedValue(
      sources.map(({ sourceKey }, index) => ({
        sourceKey,
        kind: 'unavailable',
        rankScore: 90 - index,
        rankingSource: 'd1',
      }))
    );
    mockedProbeSourcePlaybackWithCache
      .mockResolvedValueOnce({
        kind: 'unavailable',
        reason: 'Too many subrequests',
      })
      .mockResolvedValueOnce({ kind: 'direct' });

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        body: JSON.stringify({ sources }),
      })
    );

    expect(mockedProbeSourcePlaybackWithCache).toHaveBeenCalledTimes(2);
    expect(mockedPersistOfflineProbeResult).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toMatchObject({
      networkRegion: 'cn',
      results: [
        { sourceKey: 'first', kind: 'unknown', rankScore: 90 },
        { sourceKey: 'second', kind: 'direct', rankScore: 89 },
        { sourceKey: 'third', kind: 'unknown', rankScore: 88 },
      ],
    });
  });

  it('live-probes at most six distinct episode urls', async () => {
    mockedReadLatestSourceRanks.mockResolvedValue([]);
    mockedProbeSourcePlaybackWithCache.mockResolvedValue({
      kind: 'direct',
      reason: '直连',
      probeTimeMs: 100,
      cacheState: 'miss',
    });
    const sources = Array.from({ length: 8 }, (_, index) => ({
      sourceKey: `source-${index}`,
      episodeUrl:
        index === 6
          ? 'https://example.com/0.m3u8'
          : `https://example.com/${index}.m3u8`,
    }));

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ allowLiveProbeFallback: true, sources }),
      })
    );

    expect(response.status).toBe(200);
    expect(mockedProbeSourcePlaybackWithCache).toHaveBeenCalledTimes(6);
    const payload = (await response.json()) as {
      results: Array<{ sourceKey: string }>;
    };
    expect(payload.results.map((result) => result.sourceKey)).toEqual([
      'source-0',
      'source-1',
      'source-2',
      'source-3',
      'source-4',
      'source-5',
      'source-6',
    ]);
    expect(mockedProbeSourcePlaybackWithCache).not.toHaveBeenCalledWith(
      'https://example.com/6.m3u8',
      expect.anything()
    );
  });

  it('copies a probed episode url onto every source that shares it', async () => {
    mockedReadLatestSourceRanks.mockResolvedValue([]);
    mockedProbeSourcePlaybackWithCache.mockResolvedValue({
      kind: 'direct',
      reason: '直连',
      probeTimeMs: 80,
      cacheState: 'miss',
    });
    const sources = [
      { sourceKey: 'alpha', episodeUrl: 'https://example.com/shared.m3u8' },
      { sourceKey: 'beta', episodeUrl: 'https://example.com/shared.m3u8' },
      { sourceKey: 'gamma', episodeUrl: 'https://example.com/other.m3u8' },
    ];

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ allowLiveProbeFallback: true, sources }),
      })
    );

    expect(mockedProbeSourcePlaybackWithCache).toHaveBeenCalledTimes(2);
    const payload = (await response.json()) as {
      results: Array<{ sourceKey: string; kind: string }>;
    };
    expect(payload.results.map((result) => result.sourceKey).sort()).toEqual([
      'alpha',
      'beta',
      'gamma',
    ]);
    expect(
      payload.results.find((result) => result.sourceKey === 'beta')?.kind
    ).toBe('direct');
  });

  it('does not spend the live probe cap on cache hits', async () => {
    mockedReadLatestSourceRanks.mockResolvedValue([]);
    mockedReadCachedSourceProbe.mockImplementation(async (episodeUrl: string) =>
      episodeUrl.endsWith('/cached.m3u8')
        ? { kind: 'direct', reason: '缓存', cacheState: 'hit' }
        : null
    );
    mockedProbeSourcePlaybackWithCache.mockResolvedValue({
      kind: 'direct',
      reason: '可直连',
      cacheState: 'miss',
    });
    const sources = [
      ...Array.from({ length: 6 }, (_, index) => ({
        sourceKey: `cached-${index}`,
        episodeUrl: `https://example.com/${index}/cached.m3u8`,
      })),
      {
        sourceKey: 'fresh',
        episodeUrl: 'https://example.com/fresh.m3u8',
      },
    ];

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ allowLiveProbeFallback: true, sources }),
      })
    );

    expect(mockedProbeSourcePlaybackWithCache).toHaveBeenCalledTimes(1);
    const payload = (await response.json()) as {
      results: Array<{ sourceKey: string }>;
    };
    expect(payload.results.map((result) => result.sourceKey)).toContain(
      'fresh'
    );
  });

  it('does not live probe when fallback is disabled and d1 has no matching rank', async () => {
    mockedReadLatestSourceRanks.mockResolvedValue([]);

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://app.example.com',
        },
        body: JSON.stringify({
          allowLiveProbeFallback: false,
          sources: [
            {
              sourceKey: 'maotaizy-132249',
              episodeUrl: 'https://media.example/1.m3u8',
            },
          ],
        }),
      })
    );

    expect(mockedReadLatestSourceRanks).toHaveBeenCalledWith(
      expect.any(Object),
      ['maotaizy-132249'],
      '24h',
      expect.any(Number),
      { networkRegion: 'cn' }
    );
    expect(mockedProbeSourcePlaybackWithCache).not.toHaveBeenCalled();

    const payload = (await response.json()) as {
      rankingSource: string;
      confidence: string;
      orderedSourceKeys: string[];
      results: Array<Record<string, unknown>>;
    };

    expect(payload.rankingSource).toBe('d1');
    expect(payload.confidence).toBe('low');
    expect(payload.orderedSourceKeys).toEqual([]);
    expect(payload.results).toEqual([]);
  });

  it('keeps partial d1 ranks without probing missing sources when fallback is disabled', async () => {
    mockedReadLatestSourceRanks.mockResolvedValue([
      {
        sourceKey: 'alpha',
        kind: 'direct',
        reason: '7 天快照优先直连',
        domain: 'alpha.example',
        rankScore: 88,
        updatedAt: 1710000000000,
        rankingSource: 'd1',
      },
    ]);

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://app.example.com',
        },
        body: JSON.stringify({
          allowLiveProbeFallback: false,
          sources: [
            {
              sourceKey: 'alpha',
              episodeUrl: 'https://alpha.example/1.m3u8',
            },
            {
              sourceKey: 'beta',
              episodeUrl: 'https://beta.example/1.m3u8',
            },
          ],
        }),
      })
    );

    expect(mockedProbeSourcePlaybackWithCache).not.toHaveBeenCalled();

    const payload = (await response.json()) as {
      rankingSource: string;
      confidence: string;
      orderedSourceKeys: string[];
      results: Array<Record<string, unknown>>;
    };

    expect(payload.rankingSource).toBe('d1');
    expect(payload.confidence).toBe('medium');
    expect(payload.orderedSourceKeys).toEqual(['alpha']);
    expect(payload.results).toEqual([
      expect.objectContaining({
        sourceKey: 'alpha',
        kind: 'unknown',
        rankingSource: 'd1',
        rankScore: 88,
      }),
    ]);
  });

  it('fresh-probes missing backend speed for a visible bounded subset and persists metrics', async () => {
    mockedReadLatestSourceRanks.mockResolvedValue([
      {
        sourceKey: 'alpha',
        kind: 'direct',
        reason: 'ranked without speed',
        domain: 'alpha.example',
        rankScore: 90,
        updatedAt: 1710000000000,
        rankingSource: 'd1',
        speedLabel: null,
        speedKbps: null,
      },
      {
        sourceKey: 'beta',
        kind: 'direct',
        reason: 'ranked with speed',
        domain: 'beta.example',
        rankScore: 88,
        updatedAt: Date.now(),
        rankingSource: 'd1',
        speedLabel: '1.7 MB/s',
        speedUpdatedAt: Date.now(),
        speedKbps: 1700,
      },
    ]);
    mockedProbePlaybackForRanking.mockResolvedValue({
      kind: 'direct',
      reason: '后端首段探测通过',
      domain: 'alpha.example',
      probeTimeMs: 510,
      resolutionLabel: '1080p',
      firstSegmentLatencyMs: 230,
      firstSegmentSpeedKbps: 3600,
    });

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://app.example.com',
        },
        body: JSON.stringify({
          allowLiveProbeFallback: false,
          includeFreshProbeMetrics: true,
          sources: [
            {
              sourceKey: 'alpha',
              episodeUrl: 'https://alpha.example/1.m3u8',
              sourceName: 'Alpha 源',
              titleSample: '仙逆',
            },
            {
              sourceKey: 'beta',
              episodeUrl: 'https://beta.example/1.m3u8',
              sourceName: 'Beta 源',
              titleSample: '仙逆',
            },
          ],
        }),
      })
    );

    expect(mockedProbePlaybackForRanking).toHaveBeenCalledTimes(1);
    expect(mockedProbePlaybackForRanking).toHaveBeenCalledWith(
      'https://alpha.example/1.m3u8',
      'https://app.example.com'
    );
    expect(mockedPersistOfflineProbeResult).toHaveBeenCalledWith(
      expect.any(Object),
      expect.stringMatching(/^panel-/),
      {
        sourceKey: 'alpha',
        episodeUrl: 'https://alpha.example/1.m3u8',
        sourceName: 'Alpha 源',
        titleSample: '仙逆',
      },
      expect.objectContaining({
        kind: 'direct',
        firstSegmentSpeedKbps: 3600,
      }),
      expect.any(Number)
    );

    const payload = (await response.json()) as {
      results: Array<Record<string, unknown>>;
    };
    expect(payload.results).toEqual([
      expect.objectContaining({
        sourceKey: 'alpha',
        speedLabel: '439.5 KB/s',
        speedKbps: 3600,
        speedSource: 'backend',
        latencyMs: 230,
        pingTimeMs: 230,
      }),
      expect.objectContaining({
        sourceKey: 'beta',
        speedLabel: '1.7 MB/s',
        speedKbps: 1700,
      }),
    ]);
  });

  it('does not fresh-probe more than eight visible sources', async () => {
    const rankedSources = Array.from({ length: 10 }, (_, index) => ({
      sourceKey: `source-${index}`,
      kind: 'direct' as const,
      reason: 'ranked without speed',
      rankingSource: 'd1' as const,
      updatedAt: 1710000000000,
      speedKbps: null,
      speedLabel: null,
    }));
    mockedReadLatestSourceRanks.mockResolvedValue(rankedSources);
    mockedProbePlaybackForRanking.mockResolvedValue({
      kind: 'direct',
      probeTimeMs: 100,
      firstSegmentLatencyMs: 50,
      firstSegmentSpeedKbps: 1024,
    });

    await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://app.example.com',
        },
        body: JSON.stringify({
          allowLiveProbeFallback: false,
          includeFreshProbeMetrics: true,
          sources: rankedSources.map((source, index) => ({
            sourceKey: source.sourceKey,
            episodeUrl: `https://example.com/${index}.m3u8`,
          })),
        }),
      })
    );

    expect(mockedProbePlaybackForRanking).toHaveBeenCalledTimes(6);
  });

  it('deduplicates tokenized aliases by episodeMediaKey so they do not waste live probe slots', async () => {
    mockedReadLatestSourceRanks.mockResolvedValue([]);
    mockedReadCachedSourceProbe.mockResolvedValue(null);
    mockedProbeSourcePlaybackWithCache.mockResolvedValue({
      kind: 'direct',
      reason: '直连',
      probeTimeMs: 90,
      cacheState: 'miss',
    });

    const sources = [
      {
        sourceKey: 'signed-a',
        episodeUrl: 'https://cdn.example.com/ep1.m3u8?id=5&token=aaa&t=111',
      },
      {
        sourceKey: 'signed-b',
        episodeUrl: 'http://cdn.example.com/ep1.m3u8?id=5&token=bbb&t=222',
      },
      {
        sourceKey: 'distinct',
        episodeUrl: 'https://other.example.com/ep1.m3u8',
      },
    ];

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        body: JSON.stringify({ allowLiveProbeFallback: true, sources }),
      })
    );

    expect(mockedProbeSourcePlaybackWithCache).toHaveBeenCalledTimes(2);
    await expect(response.json()).resolves.toMatchObject({
      results: expect.arrayContaining([
        expect.objectContaining({ sourceKey: 'signed-a', kind: 'direct' }),
        expect.objectContaining({ sourceKey: 'signed-b', kind: 'direct' }),
        expect.objectContaining({ sourceKey: 'distinct', kind: 'direct' }),
      ]),
    });
  });

  it('checks up to 4 ranked sources when top-2 fail so warm-cache Episode 2+ does not collapse to unknown', async () => {
    const sources = ['r1', 'r2', 'r3', 'r4', 'r5'].map((sourceKey) => ({
      sourceKey,
      episodeUrl: `https://media.example.com/${sourceKey}/ep2.m3u8`,
    }));
    mockedReadLatestSourceRanks.mockResolvedValue(
      sources.map(({ sourceKey }, index) => ({
        sourceKey,
        kind: 'direct',
        rankScore: 95 - index,
        rankingSource: 'd1',
      }))
    );
    mockedReadCachedSourceProbe.mockResolvedValue(null);
    mockedProbeSourcePlaybackWithCache
      .mockResolvedValueOnce({ kind: 'unavailable', upstreamStatus: 410 })
      .mockResolvedValueOnce({ kind: 'unavailable', upstreamStatus: 404 })
      .mockResolvedValueOnce({ kind: 'unavailable', upstreamStatus: 503 })
      .mockResolvedValueOnce({ kind: 'direct', upstreamStatus: 200 });

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        body: JSON.stringify({ sources }),
      })
    );

    expect(mockedProbeSourcePlaybackWithCache).toHaveBeenCalledTimes(4);
    await expect(response.json()).resolves.toMatchObject({
      orderedSourceKeys: ['r4', 'r5', 'r1', 'r2', 'r3'],
      results: expect.arrayContaining([
        expect.objectContaining({
          sourceKey: 'r4',
          kind: 'direct',
          rankScore: 92,
        }),
        expect.objectContaining({
          sourceKey: 'r5',
          kind: 'unknown',
          rankScore: 91,
        }),
        expect.objectContaining({
          sourceKey: 'r1',
          kind: 'unavailable',
          rankScore: 95,
        }),
        expect.objectContaining({
          sourceKey: 'r2',
          kind: 'unavailable',
          rankScore: 94,
        }),
        expect.objectContaining({
          sourceKey: 'r3',
          kind: 'unavailable',
          rankScore: 93,
        }),
      ]),
    });
  });

  it('preserves D1 qualityLabel, stabilityScore, and speed/bitrate metrics when live probe reports a fake 480p header', async () => {
    const speedUpdatedAt = 1710000123000;
    mockedReadLatestSourceRanks.mockResolvedValue([
      {
        sourceKey: 'ruyi-6573',
        kind: 'direct',
        reason: '7 天快照优先直连',
        domain: 'old.ruyi.example',
        rankScore: 86.5,
        rankScoreWithoutCron: 64,
        stabilityScore: 84,
        qualityLabel: '720p',
        speedLabel: '1.8 MB/s',
        speedSource: 'feedback',
        speedUpdatedAt,
        speedPending: false,
        speedKbps: 14745,
        latencyMs: 185,
        pingTimeMs: 160,
        effectiveBitrateKbps: 2800,
        headroomRatio: 2.1,
        updatedAt: speedUpdatedAt,
        rankingSource: 'd1',
      },
    ]);
    mockedReadCachedSourceProbe.mockResolvedValue(null);
    mockedProbeSourcePlaybackWithCache.mockResolvedValue({
      kind: 'direct',
      reason: '播放列表和首个媒体片段可访问',
      domain: 'live.ruyi.example',
      upstreamStatus: 200,
      probeTimeMs: 310,
      cacheState: 'miss',
      qualityLabel: '480p',
    });

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        body: JSON.stringify({
          allowLiveProbeFallback: true,
          sources: [
            {
              sourceKey: 'ruyi-6573',
              episodeUrl: 'https://live.ruyi.example/6573/index.m3u8',
            },
          ],
        }),
      })
    );

    const payload = (await response.json()) as {
      results: Array<Record<string, unknown>>;
    };
    expect(payload.results).toEqual([
      expect.objectContaining({
        sourceKey: 'ruyi-6573',
        kind: 'direct',
        reason: '播放列表和首个媒体片段可访问',
        domain: 'live.ruyi.example',
        upstreamStatus: 200,
        probeTimeMs: 310,
        cacheState: 'miss',
        rankingSource: 'live',
        rankScore: 86.5,
        rankScoreWithoutCron: 64,
        qualityLabel: '720p',
        stabilityScore: 84,
        speedLabel: '1.8 MB/s',
        speedSource: 'feedback',
        speedUpdatedAt,
        speedPending: false,
        speedKbps: 14745,
        latencyMs: 185,
        pingTimeMs: 160,
        effectiveBitrateKbps: 2800,
        headroomRatio: 2.1,
      }),
    ]);
  });

  it('preserves D1 1080p qualityLabel and stabilityScore when media_direct live probe returns null qualityLabel', async () => {
    mockedReadLatestSourceRanks.mockResolvedValue([
      {
        sourceKey: 'direct-1080',
        kind: 'direct',
        reason: '历史直连',
        domain: 'cdn.direct.example',
        rankScore: 91,
        stabilityScore: 92,
        qualityLabel: '1080p',
        speedLabel: '2.4 MB/s',
        speedSource: 'backend',
        speedUpdatedAt: 1710000200000,
        speedPending: false,
        speedKbps: 19660,
        pingTimeMs: 140,
        latencyMs: 150,
        effectiveBitrateKbps: 4200,
        headroomRatio: 2.4,
        updatedAt: 1710000200000,
        rankingSource: 'd1',
      },
    ]);
    mockedReadCachedSourceProbe.mockResolvedValue(null);
    mockedProbeSourcePlaybackWithCache.mockResolvedValue({
      kind: 'direct',
      reason: '媒体地址可直接访问',
      domain: 'cdn.direct.example',
      upstreamStatus: 200,
      probeTimeMs: 190,
      cacheState: 'hit',
      qualityLabel: null,
    });

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        body: JSON.stringify({
          allowLiveProbeFallback: true,
          sources: [
            {
              sourceKey: 'direct-1080',
              episodeUrl: 'https://cdn.direct.example/ep1.mp4',
            },
          ],
        }),
      })
    );

    const payload = (await response.json()) as {
      results: Array<Record<string, unknown>>;
    };
    expect(payload.results).toEqual([
      expect.objectContaining({
        sourceKey: 'direct-1080',
        kind: 'direct',
        reason: '媒体地址可直接访问',
        domain: 'cdn.direct.example',
        upstreamStatus: 200,
        probeTimeMs: 190,
        cacheState: 'hit',
        qualityLabel: '1080p',
        stabilityScore: 92,
        speedLabel: '2.4 MB/s',
        speedSource: 'backend',
        speedPending: false,
        pingTimeMs: 140,
        latencyMs: 150,
        effectiveBitrateKbps: 4200,
        headroomRatio: 2.4,
      }),
    ]);
  });

  it('prefers live 4K qualityLabel over stale D1 2K or null while keeping D1 stabilityScore', async () => {
    mockedReadLatestSourceRanks.mockResolvedValue([
      {
        sourceKey: 'mdzy-2k',
        kind: 'direct',
        rankScore: 94,
        stabilityScore: 89,
        qualityLabel: '2K',
        speedLabel: '3.1 MB/s',
        speedSource: 'backend',
        speedPending: false,
        rankingSource: 'd1',
      },
      {
        sourceKey: 'mdzy-null',
        kind: 'direct',
        rankScore: 92,
        stabilityScore: 81,
        qualityLabel: null,
        rankingSource: 'd1',
      },
    ]);
    mockedReadCachedSourceProbe.mockResolvedValue(null);
    mockedProbeSourcePlaybackWithCache.mockResolvedValue({
      kind: 'direct',
      reason: '播放列表和首个媒体片段可访问',
      domain: 'cdn.mdzy.example',
      upstreamStatus: 200,
      probeTimeMs: 240,
      cacheState: 'miss',
      qualityLabel: '4K',
    });

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        body: JSON.stringify({
          allowLiveProbeFallback: true,
          sources: [
            {
              sourceKey: 'mdzy-2k',
              episodeUrl: 'https://cdn.mdzy.example/ep1/index.m3u8',
            },
            {
              sourceKey: 'mdzy-null',
              episodeUrl: 'https://cdn.mdzy.example/ep2/index.m3u8',
            },
          ],
        }),
      })
    );

    const payload = (await response.json()) as {
      results: Array<Record<string, unknown>>;
    };
    expect(payload.results).toEqual([
      expect.objectContaining({
        sourceKey: 'mdzy-2k',
        kind: 'direct',
        qualityLabel: '4K',
        stabilityScore: 89,
        speedLabel: '3.1 MB/s',
      }),
      expect.objectContaining({
        sourceKey: 'mdzy-null',
        kind: 'direct',
        qualityLabel: '4K',
        stabilityScore: 81,
      }),
    ]);
  });

  it('does not downgrade D1 qualityLabel during fresh-metrics probing when resolutionLabel is <= 480p or null, but upgrades to 4K', async () => {
    mockedReadLatestSourceRanks.mockResolvedValue([
      {
        sourceKey: 'ruyi-fresh',
        kind: 'direct',
        rankScore: 90,
        stabilityScore: 85,
        qualityLabel: '720p',
        speedLabel: null,
        speedKbps: null,
        effectiveBitrateKbps: 2600,
        headroomRatio: 1.9,
        updatedAt: 1710000000000,
        rankingSource: 'd1',
      },
      {
        sourceKey: 'direct-fresh',
        kind: 'direct',
        rankScore: 88,
        stabilityScore: 90,
        qualityLabel: '1080p',
        speedLabel: null,
        speedKbps: null,
        updatedAt: 1710000000000,
        rankingSource: 'd1',
      },
      {
        sourceKey: 'mdzy-fresh',
        kind: 'direct',
        rankScore: 86,
        stabilityScore: 87,
        qualityLabel: '2K',
        speedLabel: null,
        speedKbps: null,
        updatedAt: 1710000000000,
        rankingSource: 'd1',
      },
    ]);
    mockedProbePlaybackForRanking
      .mockResolvedValueOnce({
        kind: 'direct',
        reason: '后端首段探测通过',
        domain: 'ruyi.example',
        probeTimeMs: 420,
        resolutionLabel: '480p',
        firstSegmentLatencyMs: 210,
        firstSegmentSpeedKbps: 4096,
      })
      .mockResolvedValueOnce({
        kind: 'direct',
        reason: '媒体地址可直接访问',
        domain: 'direct.example',
        probeTimeMs: 180,
        resolutionLabel: null,
        firstSegmentLatencyMs: null,
        firstSegmentSpeedKbps: null,
      })
      .mockResolvedValueOnce({
        kind: 'direct',
        reason: '后端首段探测通过',
        domain: 'mdzy.example',
        probeTimeMs: 390,
        resolutionLabel: '4K',
        firstSegmentLatencyMs: 190,
        firstSegmentSpeedKbps: 8192,
      });

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        body: JSON.stringify({
          allowLiveProbeFallback: false,
          includeFreshProbeMetrics: true,
          sources: [
            {
              sourceKey: 'ruyi-fresh',
              episodeUrl: 'https://ruyi.example/1.m3u8',
            },
            {
              sourceKey: 'direct-fresh',
              episodeUrl: 'https://direct.example/1.mp4',
            },
            {
              sourceKey: 'mdzy-fresh',
              episodeUrl: 'https://mdzy.example/1.m3u8',
            },
          ],
        }),
      })
    );

    const payload = (await response.json()) as {
      results: Array<Record<string, unknown>>;
    };
    expect(payload.results).toEqual([
      expect.objectContaining({
        sourceKey: 'ruyi-fresh',
        qualityLabel: '720p',
        stabilityScore: 85,
        effectiveBitrateKbps: 2600,
        headroomRatio: 1.9,
        speedKbps: 4096,
      }),
      expect.objectContaining({
        sourceKey: 'direct-fresh',
        qualityLabel: '1080p',
        stabilityScore: 90,
      }),
      expect.objectContaining({
        sourceKey: 'mdzy-fresh',
        qualityLabel: '4K',
        stabilityScore: 87,
        speedKbps: 8192,
      }),
    ]);
  });

  it('downgrades CF 403/444 live probes to unknown and lets high-ranked CN sources compete with direct US sources', async () => {
    mockedReadLatestSourceRanks.mockResolvedValue([
      {
        sourceKey: 'ffzy-1',
        kind: 'unknown',
        rankScore: 86,
        routeProfile: 'cn-geofenced',
        rankingSource: 'd1',
      },
      {
        sourceKey: 'subo-2',
        kind: 'unknown',
        rankScore: 70,
        routeProfile: 'cn-geofenced',
        rankingSource: 'd1',
      },
      {
        sourceKey: 'us-slow',
        kind: 'direct',
        rankScore: 70,
        routeProfile: 'global',
        rankingSource: 'd1',
      },
      {
        sourceKey: 'dead-404',
        kind: 'direct',
        rankScore: 95,
        routeProfile: 'global',
        rankingSource: 'd1',
      },
    ]);
    mockedReadCachedSourceProbe.mockResolvedValue(null);
    mockedProbeSourcePlaybackWithCache.mockImplementation(async (url) => {
      if (url.includes('ffzy')) {
        return { kind: 'unavailable', upstreamStatus: 403, reason: 'HTTP 403' };
      }
      if (url.includes('subo')) {
        return { kind: 'unavailable', upstreamStatus: 444, reason: 'HTTP 444' };
      }
      if (url.includes('dead')) {
        return { kind: 'unavailable', upstreamStatus: 404, reason: 'HTTP 404' };
      }
      return { kind: 'direct', upstreamStatus: 200, reason: '可直连' };
    });

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-ipcountry': 'CN',
        },
        body: JSON.stringify({
          sources: [
            {
              sourceKey: 'dead-404',
              episodeUrl: 'https://dead.example/1.m3u8',
            },
            { sourceKey: 'ffzy-1', episodeUrl: 'https://ffzy.example/1.m3u8' },
            { sourceKey: 'subo-2', episodeUrl: 'https://subo.example/1.m3u8' },
            { sourceKey: 'us-slow', episodeUrl: 'https://us.example/1.m3u8' },
          ],
        }),
      })
    );

    const payload = (await response.json()) as {
      networkRegion: string;
      orderedSourceKeys: string[];
      results: Array<Record<string, unknown>>;
    };

    expect(payload.networkRegion).toBe('cn');
    // ffzy-1 (unknown, 86) beats us-slow (direct, 70),
    // us-slow (direct, 70) beats subo-2 (unknown, 70) on tie,
    // dead-404 (unavailable, 95) sorts last.
    expect(payload.orderedSourceKeys).toEqual([
      'ffzy-1',
      'us-slow',
      'subo-2',
      'dead-404',
    ]);
    expect(payload.results[0]).toMatchObject({
      sourceKey: 'ffzy-1',
      kind: 'unknown',
      reason: '服务端节点受限，待本机验证',
      upstreamStatus: 403,
    });
    expect(payload.results[2]).toMatchObject({
      sourceKey: 'subo-2',
      kind: 'unknown',
      reason: '服务端节点受限，待本机验证',
      upstreamStatus: 444,
    });
    expect(payload.results[3]).toMatchObject({
      sourceKey: 'dead-404',
      kind: 'unavailable',
      upstreamStatus: 404,
    });
  });

  it('S4 overseas mode prioritizes verified direct over unknown and passes overseas bucket to D1 read', async () => {
    mockedReadLatestSourceRanks.mockResolvedValue([
      {
        sourceKey: 'ffzy-1',
        kind: 'unknown',
        rankScore: 90,
        routeProfile: 'cn-geofenced',
        rankingSource: 'd1',
      },
      {
        sourceKey: 'global-us',
        kind: 'direct',
        rankScore: 60,
        routeProfile: 'global',
        rankingSource: 'd1',
      },
    ]);
    mockedReadCachedSourceProbe.mockResolvedValue(null);
    mockedProbeSourcePlaybackWithCache
      .mockResolvedValueOnce({ kind: 'unavailable', upstreamStatus: 403 })
      .mockResolvedValueOnce({ kind: 'direct', upstreamStatus: 200 });

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-ipcountry': 'US',
        },
        body: JSON.stringify({
          sources: [
            { sourceKey: 'ffzy-1', episodeUrl: 'https://ffzy.example/1.m3u8' },
            {
              sourceKey: 'global-us',
              episodeUrl: 'https://global.example/1.m3u8',
            },
          ],
        }),
      })
    );

    expect(mockedReadLatestSourceRanks).toHaveBeenCalledWith(
      expect.any(Object),
      ['ffzy-1', 'global-us'],
      '24h',
      expect.any(Number),
      { networkRegion: 'overseas' }
    );
    await expect(response.json()).resolves.toMatchObject({
      networkRegion: 'overseas',
      orderedSourceKeys: ['global-us', 'ffzy-1'],
      results: [
        expect.objectContaining({ sourceKey: 'global-us', kind: 'direct' }),
        expect.objectContaining({
          sourceKey: 'ffzy-1',
          kind: 'unknown',
          reason: '服务端节点受限，待本机验证',
        }),
      ],
    });
  });

  it('respects explicit payload networkRegion hint over cf-ipcountry header (rule-split user)', async () => {
    mockedReadLatestSourceRanks.mockResolvedValue([
      {
        sourceKey: 'zy360-1',
        kind: 'unknown',
        rankScore: 82,
        routeProfile: 'cn-direct',
        rankingSource: 'd1',
      },
    ]);

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-ipcountry': 'US',
        },
        body: JSON.stringify({
          networkRegion: 'cn',
          allowLiveProbeFallback: false,
          sources: [
            {
              sourceKey: 'zy360-1',
              episodeUrl: 'https://cdn.maowushi.com/1.m3u8',
            },
          ],
        }),
      })
    );

    expect(mockedReadLatestSourceRanks).toHaveBeenCalledWith(
      expect.any(Object),
      ['zy360-1'],
      '24h',
      expect.any(Number),
      { networkRegion: 'cn' }
    );
    await expect(response.json()).resolves.toMatchObject({
      networkRegion: 'cn',
      orderedSourceKeys: ['zy360-1'],
    });
  });

  it('ranks live-verified unranked direct above negative/evicted unavailable sources in CN mode', async () => {
    mockedReadLatestSourceRanks.mockResolvedValue([
      {
        sourceKey: 'dead-cn-1',
        kind: 'unavailable',
        rankScore: -38.33,
        reason: '近期失败',
        rankingSource: 'd1',
      },
    ]);
    mockedProbeSourcePlaybackWithCache.mockImplementation(async (url) => {
      if (url.includes('dead.example.com')) {
        return {
          kind: 'unavailable',
          upstreamStatus: 404,
          domain: 'dead.example.com',
          reason: 'HTTP 404',
        };
      }
      return {
        kind: 'direct',
        domain: 'fresh.example.com',
      };
    });

    const response = await POST(
      new Request('https://app.example.com/api/source-preference', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-ipcountry': 'CN',
        },
        body: JSON.stringify({
          sources: [
            {
              sourceKey: 'dead-cn-1',
              episodeUrl: 'https://dead.example.com/1.m3u8',
            },
            {
              sourceKey: 'fresh-live-2',
              episodeUrl: 'https://fresh.example.com/1.m3u8',
            },
          ],
        }),
      })
    );

    await expect(response.json()).resolves.toMatchObject({
      networkRegion: 'cn',
      orderedSourceKeys: ['fresh-live-2', 'dead-cn-1'],
      results: [
        expect.objectContaining({
          sourceKey: 'fresh-live-2',
          kind: 'direct',
        }),
        expect.objectContaining({
          sourceKey: 'dead-cn-1',
          kind: 'unavailable',
          rankScore: -38.33,
        }),
      ],
    });
  });
});
