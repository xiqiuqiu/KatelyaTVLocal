import { ReadableStream as WebReadableStream } from 'stream/web';

import type { AdminConfig } from '@/lib/admin.types';
import { getConfig } from '@/lib/config';
import { searchFromApi } from '@/lib/downstream';
import { invalidateSearchCache } from '@/lib/search-cache';
import {
  invalidateSiteTierCache,
  readSiteTierScores,
} from '@/lib/source-ranking/site-tier';
import type { SearchResult } from '@/lib/types';

if (typeof global.ReadableStream === 'undefined') {
  (
    global as unknown as { ReadableStream: typeof WebReadableStream }
  ).ReadableStream = WebReadableStream;
}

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
  signal?: AbortSignal;

  constructor(
    input: string,
    init?: {
      method?: string;
      headers?: Record<string, string>;
      signal?: AbortSignal;
    }
  ) {
    this.url = input;
    this.method = init?.method || 'GET';
    this.headers = new MockHeaders(init?.headers);
    this.signal = init?.signal;
  }
}

class MockResponse {
  status: number;
  headers: MockHeaders;
  body: ReadableStream<Uint8Array> | null;

  constructor(
    private readonly payload: unknown,
    init?: { status?: number; headers?: Record<string, string> | MockHeaders }
  ) {
    this.status = init?.status ?? 200;
    this.headers =
      init?.headers instanceof MockHeaders
        ? init.headers
        : new MockHeaders(init?.headers);
    this.body =
      payload &&
      typeof (payload as ReadableStream<Uint8Array>).getReader === 'function'
        ? (payload as ReadableStream<Uint8Array>)
        : null;
  }

  async json(): Promise<unknown> {
    return this.payload;
  }

  static json(
    payload: unknown,
    init?: { status?: number; headers?: Record<string, string> }
  ) {
    return new MockResponse(payload, init);
  }
}

(global as unknown as { Request?: typeof MockRequest }).Request = MockRequest;
(global as unknown as { Headers?: typeof MockHeaders }).Headers = MockHeaders;
(global as unknown as { Response?: typeof MockResponse }).Response =
  MockResponse;

jest.mock(
  '@cloudflare/next-on-pages',
  () => ({
    getOptionalRequestContext: jest.fn(() => undefined),
  }),
  { virtual: true }
);

jest.mock('next/server', () => ({
  NextResponse: {
    json: (
      payload: unknown,
      init?: { status?: number; headers?: Record<string, string> }
    ) => new MockResponse(payload, init),
  },
}));

jest.mock('@/lib/config', () => {
  const actual = jest.requireActual('@/lib/config');
  return {
    ...actual,
    getConfig: jest.fn(),
  };
});

jest.mock('@/lib/downstream', () => ({
  searchFromApi: jest.fn(),
}));

jest.mock('@/lib/source-ranking/site-tier', () => {
  const actual = jest.requireActual('@/lib/source-ranking/site-tier');
  return {
    ...actual,
    readSiteTierScores: jest.fn(),
  };
});

import { GET, OPTIONS } from './route';

function createConfig(siteCount = 24): AdminConfig {
  return {
    SiteConfig: {
      SiteName: 'TestTV',
      Announcement: '',
      SearchDownstreamMaxPage: 5,
      SiteInterfaceCacheTime: 7200,
      ImageProxy: '',
      DoubanProxy: '',
      PlaybackDebugEnabled: false,
    },
    UserConfig: {
      AllowRegister: false,
      Users: [],
    },
    SourceConfig: Array.from({ length: siteCount }, (_, i) => ({
      key: `site-${i + 1}`,
      name: `Site ${i + 1}`,
      api: `https://site-${i + 1}.example/api.php`,
      from: 'config' as const,
      disabled: false,
    })),
  };
}

function makeResult(source: string, id: string): SearchResult {
  return {
    id,
    title: '三体',
    poster: '',
    episodes: [`https://${source}.example/${id}.m3u8`],
    source,
    source_name: source,
    year: '2023',
  };
}

async function readNdjsonStream(
  response: Response
): Promise<Array<Record<string, unknown>>> {
  const reader = response.body?.getReader();
  if (!reader) return [];
  const decoder = new TextDecoder();
  let text = '';
  let done = false;
  while (!done) {
    const chunk = await reader.read();
    done = chunk.done;
    if (chunk.value) {
      text += decoder.decode(chunk.value, { stream: true });
    }
  }
  text += decoder.decode();
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('GET /api/search/tiered', () => {
  beforeEach(() => {
    invalidateSearchCache();
    invalidateSiteTierCache();
    jest.clearAllMocks();
    jest.mocked(getConfig).mockResolvedValue(createConfig(24));
    jest.mocked(readSiteTierScores).mockResolvedValue(new Map());
  });

  it('handles OPTIONS preflight and rejects invalid tier', async () => {
    const opt = await OPTIONS();
    expect(opt.status).toBe(200);
    expect(opt.headers.get('access-control-allow-origin')).toBe('*');

    const bad = await GET(
      new Request(
        'https://example.com/api/search/tiered?q=test&tier=3'
      ) as unknown as Request
    );
    expect(bad.status).toBe(400);
  });

  it('tier=1 selects top ranked sites, enforces maxSearchPages=1, caches 60s+60s SWR, and returns remainingSiteKeys', async () => {
    jest.mocked(readSiteTierScores).mockResolvedValue(
      new Map([
        [
          'site-10',
          {
            siteKey: 'site-10',
            score: 98,
            sampleCount: 10,
            unavailableRate: 0,
            updatedAt: 1000,
          },
        ],
        [
          'site-7',
          {
            siteKey: 'site-7',
            score: 92,
            sampleCount: 5,
            unavailableRate: 0,
            updatedAt: 1000,
          },
        ],
      ])
    );

    jest.mocked(searchFromApi).mockImplementation(async (site) => {
      return [makeResult(site.key, '1')];
    });

    const response = await GET(
      new Request(
        'https://example.com/api/search/tiered?q=%E4%B8%89%E4%BD%93&tier=1&limit=3'
      ) as unknown as Request
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe(
      'public, max-age=60, s-maxage=60, stale-while-revalidate=60'
    );
    expect(response.headers.get('access-control-allow-origin')).toBe('*');

    const body = (await response.json()) as {
      results: SearchResult[];
      tier1SiteKeys: string[];
      remainingSiteKeys: string[];
      tier2ChunkSize: number;
      totalSites: number;
      timedOut: boolean;
      cacheStatus: string;
    };

    expect(body.tier1SiteKeys).toEqual(['site-10', 'site-7', 'site-1']);
    expect(body.remainingSiteKeys).toHaveLength(21);
    expect(body.tier2ChunkSize).toBe(15);
    expect(body.totalSites).toBe(24);
    expect(body.timedOut).toBe(false);
    expect(body.cacheStatus).toBe('miss');
    expect(body.results).toHaveLength(3);

    // Every Tier-1 call uses maxSearchPages: 1 and an AbortSignal
    expect(searchFromApi).toHaveBeenCalledTimes(3);
    jest.mocked(searchFromApi).mock.calls.forEach(([, , opts]) => {
      expect(opts).toEqual(
        expect.objectContaining({
          maxSearchPages: 1,
          signal: expect.any(AbortSignal),
        })
      );
    });

    // Repeat request hits short cache
    const cachedRes = await GET(
      new Request(
        'https://example.com/api/search/tiered?q=%E4%B8%89%E4%BD%93&tier=1&limit=3'
      ) as unknown as Request
    );
    const cachedBody = (await cachedRes.json()) as { cacheStatus: string };
    expect(cachedBody.cacheStatus).toBe('hit');
    expect(searchFromApi).toHaveBeenCalledTimes(3);
  });

  it('tier=1 aborts slow sites at deadlineMs and returns fast results with timedOut=true', async () => {
    let slowSignal: AbortSignal | undefined;

    jest.mocked(searchFromApi).mockImplementation((site, _q, opts) => {
      const signal = (opts as { signal?: AbortSignal })?.signal;
      if (site.key === 'site-1') {
        return Promise.resolve([makeResult('site-1', 'fast')]);
      }
      slowSignal = signal;
      return new Promise<SearchResult[]>((resolve) => {
        signal?.addEventListener('abort', () => resolve([]), { once: true });
      });
    });

    const response = await GET(
      new Request(
        'https://example.com/api/search/tiered?q=%E4%B8%89%E4%BD%93&tier=1&limit=2&deadlineMs=400'
      ) as unknown as Request
    );

    const body = (await response.json()) as {
      results: SearchResult[];
      timedOut: boolean;
      timedOutSiteKeys: string[];
      remainingSiteKeys: string[];
    };

    expect(body.timedOut).toBe(true);
    expect(body.results).toEqual([makeResult('site-1', 'fast')]);
    expect(body.timedOutSiteKeys).toEqual(['site-2']);
    expect(body.remainingSiteKeys[0]).toBe('site-2');
    expect(body.remainingSiteKeys).not.toContain('site-1');
    expect(slowSignal?.aborted).toBe(true);
  });

  it('tier=1 merges timedOutSiteKeys to the front of remainingSiteKeys (deduped) and skips caching empty timed-out payloads', async () => {
    jest.mocked(getConfig).mockResolvedValue(createConfig(6));

    // Case 1: site-1 returns fast, site-2 fails fast, site-3 times out -> only site-3 is retried at front of remainingSiteKeys
    jest.mocked(searchFromApi).mockImplementation((site, _q, opts) => {
      const signal = (opts as { signal?: AbortSignal })?.signal;
      if (site.key === 'site-1') {
        return Promise.resolve([makeResult('site-1', 'fast')]);
      }
      if (site.key === 'site-2') {
        return Promise.reject(new Error('upstream error'));
      }
      return new Promise<SearchResult[]>((resolve) => {
        signal?.addEventListener('abort', () => resolve([]), { once: true });
      });
    });

    const partialRes = await GET(
      new Request(
        'https://example.com/api/search/tiered?q=%E4%B8%89%E4%BD%93&tier=1&limit=3&deadlineMs=400'
      ) as unknown as Request
    );
    const partialBody = (await partialRes.json()) as {
      results: SearchResult[];
      tier1SiteKeys: string[];
      timedOutSiteKeys: string[];
      remainingSiteKeys: string[];
      timedOut: boolean;
    };

    expect(partialBody.tier1SiteKeys).toEqual(['site-1', 'site-2', 'site-3']);
    expect(partialBody.timedOut).toBe(true);
    expect(partialBody.timedOutSiteKeys).toEqual(['site-3']);
    expect(partialBody.remainingSiteKeys).toEqual([
      'site-3',
      'site-4',
      'site-5',
      'site-6',
    ]);
    expect(new Set(partialBody.remainingSiteKeys).size).toBe(
      partialBody.remainingSiteKeys.length
    );

    // Case 2: all Tier-1 sites time out with empty results -> should NOT be cached
    invalidateSearchCache();
    jest.clearAllMocks();
    jest.mocked(getConfig).mockResolvedValue(createConfig(4));
    jest.mocked(readSiteTierScores).mockResolvedValue(new Map());
    jest.mocked(searchFromApi).mockImplementation((_site, _q, opts) => {
      const signal = (opts as { signal?: AbortSignal })?.signal;
      return new Promise<SearchResult[]>((resolve) => {
        signal?.addEventListener('abort', () => resolve([]), { once: true });
      });
    });

    const emptyTimeoutRes1 = await GET(
      new Request(
        'https://example.com/api/search/tiered?q=%E7%A9%BA%E8%B6%85%E6%97%B6&tier=1&limit=2&deadlineMs=400'
      ) as unknown as Request
    );
    const emptyTimeoutBody1 = (await emptyTimeoutRes1.json()) as {
      results: SearchResult[];
      timedOut: boolean;
      timedOutSiteKeys: string[];
      remainingSiteKeys: string[];
      cacheStatus: string;
    };

    expect(emptyTimeoutBody1.timedOut).toBe(true);
    expect(emptyTimeoutBody1.results).toEqual([]);
    expect(emptyTimeoutBody1.timedOutSiteKeys).toEqual(['site-1', 'site-2']);
    expect(emptyTimeoutBody1.remainingSiteKeys).toEqual([
      'site-1',
      'site-2',
      'site-3',
      'site-4',
    ]);

    // Second identical request must re-invoke searchFromApi (not served from cache)
    jest
      .mocked(searchFromApi)
      .mockImplementation(async (site) => [makeResult(site.key, 'recovered')]);
    const recoveredRes = await GET(
      new Request(
        'https://example.com/api/search/tiered?q=%E7%A9%BA%E8%B6%85%E6%97%B6&tier=1&limit=2&deadlineMs=400'
      ) as unknown as Request
    );
    const recoveredBody = (await recoveredRes.json()) as {
      results: SearchResult[];
      timedOut: boolean;
      timedOutSiteKeys: string[];
      cacheStatus: string;
    };

    expect(recoveredBody.cacheStatus).toBe('miss');
    expect(recoveredBody.timedOut).toBe(false);
    expect(recoveredBody.timedOutSiteKeys).toEqual([]);
    expect(recoveredBody.results).toHaveLength(2);
  });

  it('tier=1 rotates the exploration slot hourly based on Date.now() without losing sites', async () => {
    const HOUR_MS = 60 * 60 * 1000;
    const baseHour = 480_000 * HOUR_MS; // 480_000 % 3 === 0

    jest.mocked(getConfig).mockResolvedValue(createConfig(8));
    jest.mocked(readSiteTierScores).mockResolvedValue(
      new Map([
        [
          'site-1',
          {
            siteKey: 'site-1',
            score: 95,
            sampleCount: 5,
            unavailableRate: 0,
            updatedAt: 1000,
          },
        ],
        [
          'site-2',
          {
            siteKey: 'site-2',
            score: 90,
            sampleCount: 5,
            unavailableRate: 0,
            updatedAt: 1000,
          },
        ],
        [
          'site-3',
          {
            siteKey: 'site-3',
            score: 85,
            sampleCount: 5,
            unavailableRate: 0,
            updatedAt: 1000,
          },
        ],
        [
          'site-4',
          {
            siteKey: 'site-4',
            score: 80,
            sampleCount: 5,
            unavailableRate: 0,
            updatedAt: 1000,
          },
        ],
        [
          'site-5',
          {
            siteKey: 'site-5',
            score: 75,
            sampleCount: 4,
            unavailableRate: 0,
            updatedAt: 1000,
          },
        ],
        [
          'site-8',
          {
            siteKey: 'site-8',
            score: 5,
            sampleCount: 4,
            unavailableRate: 100,
            updatedAt: 1000,
          },
        ],
      ])
    );
    jest
      .mocked(searchFromApi)
      .mockImplementation(async (site) => [makeResult(site.key, '1')]);

    const nowSpy = jest.spyOn(Date, 'now');
    const allConfiguredKeys = Array.from(
      { length: 8 },
      (_, idx) => `site-${idx + 1}`
    );

    try {
      const expectedSlots = ['site-5', 'site-6', 'site-7', 'site-5'];
      const observedSlots: string[] = [];

      for (
        let hourOffset = 0;
        hourOffset < expectedSlots.length;
        hourOffset++
      ) {
        nowSpy.mockReturnValue(baseHour + hourOffset * HOUR_MS + 1000);

        const response = await GET(
          new Request(
            'https://example.com/api/search/tiered?q=%E4%B8%89%E4%BD%93&tier=1&limit=5'
          ) as unknown as Request
        );
        expect(response.status).toBe(200);

        const body = (await response.json()) as {
          tier1SiteKeys: string[];
          remainingSiteKeys: string[];
          totalSites: number;
        };

        expect(body.tier1SiteKeys.length).toBeLessThanOrEqual(5);
        expect(body.tier1SiteKeys).toEqual([
          'site-1',
          'site-2',
          'site-3',
          'site-4',
          expectedSlots[hourOffset],
        ]);
        expect(body.tier1SiteKeys).not.toContain('site-8');
        expect(body.totalSites).toBe(8);

        const combined = [...body.tier1SiteKeys, ...body.remainingSiteKeys];
        expect(combined).toHaveLength(8);
        expect(new Set(combined).size).toBe(8);
        expect([...combined].sort()).toEqual([...allConfiguredKeys].sort());

        observedSlots.push(body.tier1SiteKeys[4]);
      }

      expect(observedSlots).toEqual(expectedSlots);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('tier=2 stream=1 clamps sites <= 18, emits NDJSON batches + done line with streaming headers', async () => {
    const requestedKeys = Array.from({ length: 22 }, (_, i) => `site-${i + 1}`);
    requestedKeys.push('unknown-site', 'site-1'); // duplicate & unknown

    jest.mocked(searchFromApi).mockImplementation(async (site) => {
      return [makeResult(site.key, 'v1')];
    });

    const response = await GET(
      new Request(
        `https://example.com/api/search/tiered?q=%E4%B8%89%E4%BD%93&tier=2&sites=${requestedKeys.join(
          ','
        )}&maxPages=5&stream=1`
      ) as unknown as Request
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(
      'application/x-ndjson; charset=utf-8'
    );
    expect(response.headers.get('cache-control')).toBe(
      'no-store, no-transform'
    );
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    expect(response.headers.get('access-control-allow-origin')).toBe('*');

    const events = await readNdjsonStream(response);

    // Clamped to <= 18 sites and maxPages clamped to <= 2
    expect(searchFromApi).toHaveBeenCalledTimes(18);
    jest.mocked(searchFromApi).mock.calls.forEach(([, , opts]) => {
      expect(opts).toEqual(
        expect.objectContaining({
          maxSearchPages: 2,
          signal: expect.any(AbortSignal),
        })
      );
    });

    const batchEvents = events.filter((e) => e.type === 'batch');
    const doneEvent = events.find((e) => e.type === 'done');

    expect(batchEvents.length).toBeGreaterThanOrEqual(1);
    const allResults = batchEvents.flatMap((e) => e.results as SearchResult[]);
    expect(allResults).toHaveLength(18);
    expect(doneEvent).toEqual({
      type: 'done',
      completedSiteKeys: expect.any(Array),
      totalResults: 18,
    });
    expect((doneEvent?.completedSiteKeys as string[]).length).toBe(18);
  });

  it('tier=2 stream=1 aborts downstream fetches cleanly on client disconnect', async () => {
    const requestAbort = new AbortController();
    const downstreamSignals: AbortSignal[] = [];

    jest.mocked(searchFromApi).mockImplementation((_site, _q, opts) => {
      const signal = (opts as { signal?: AbortSignal })?.signal;
      if (signal) downstreamSignals.push(signal);
      return new Promise<SearchResult[]>((resolve) => {
        signal?.addEventListener('abort', () => resolve([]), { once: true });
      });
    });

    const response = await GET(
      new Request(
        'https://example.com/api/search/tiered?q=%E4%B8%89%E4%BD%93&tier=2&sites=site-1,site-2&stream=1',
        { signal: requestAbort.signal }
      ) as unknown as Request
    );

    expect(downstreamSignals).toHaveLength(2);
    expect(downstreamSignals.every((s) => !s.aborted)).toBe(true);

    requestAbort.abort();
    expect(downstreamSignals.every((s) => s.aborted)).toBe(true);

    // Cancel stream consumer cleanly
    await response.body?.cancel();
  });

  it('tier=2 stream=0 returns plain JSON with CORS headers', async () => {
    jest
      .mocked(searchFromApi)
      .mockImplementation(async (site) => [makeResult(site.key, 'plain')]);

    const response = await GET(
      new Request(
        'https://example.com/api/search/tiered?q=%E4%B8%89%E4%BD%93&tier=2&sites=site-6,site-7&stream=0'
      ) as unknown as Request
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(await response.json()).toEqual({
      results: [makeResult('site-6', 'plain'), makeResult('site-7', 'plain')],
      completedSiteKeys: ['site-6', 'site-7'],
      totalResults: 2,
    });
  });
});
