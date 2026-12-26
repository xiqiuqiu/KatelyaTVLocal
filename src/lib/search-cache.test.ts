import type { ApiSite } from '@/lib/config';
import {
  buildSearchCacheControlHeader,
  buildSearchCacheKey,
  computeSiteSetHash,
  getOrFetchSearchCache,
  getSearchCacheStats,
  hasVolatileSignedMediaUrl,
  invalidateSearchCache,
  resolveSearchCacheTtls,
  SEARCH_CACHE_FRESH_TTL_SECONDS,
  SEARCH_CACHE_MAX_LRU_BYTES,
  SEARCH_CACHE_MAX_LRU_ENTRIES,
  SEARCH_CACHE_STALE_TTL_SECONDS,
} from '@/lib/search-cache';
import type { SearchResult } from '@/lib/types';

function makeResult(id: string, episodes: string[] = []): SearchResult {
  return {
    id,
    title: `Title ${id}`,
    poster: '',
    episodes,
    source: 'site-a',
    source_name: 'Site A',
    year: '2026',
  };
}

class MockEdgeCache {
  private readonly store = new Map<string, string>();
  match = jest.fn(async (request: Request | string) => {
    const key = typeof request === 'string' ? request : request.url;
    const raw = this.store.get(key);
    if (!raw) return undefined;
    return {
      json: async () => JSON.parse(raw),
    } as unknown as Response;
  });

  put = jest.fn(async (request: Request | string, response: Response) => {
    const key = typeof request === 'string' ? request : request.url;
    const text =
      typeof response.text === 'function'
        ? await response.text()
        : JSON.stringify(await response.json());
    this.store.set(key, text);
  });
}

class SimpleMockRequest {
  url: string;
  method: string;

  constructor(url: string, init?: { method?: string }) {
    this.url = url;
    this.method = init?.method || 'GET';
  }
}

class SimpleMockResponse {
  private readonly bodyText: string;
  headers: Record<string, string>;

  constructor(body: string, init?: { headers?: Record<string, string> }) {
    this.bodyText = body;
    this.headers = init?.headers || {};
  }

  async text(): Promise<string> {
    return this.bodyText;
  }

  async json(): Promise<unknown> {
    return JSON.parse(this.bodyText);
  }
}

describe('search-cache', () => {
  const originalRequest = global.Request;
  const originalResponse = global.Response;

  beforeAll(() => {
    if (typeof global.Request === 'undefined') {
      (global as unknown as { Request: typeof SimpleMockRequest }).Request =
        SimpleMockRequest;
    }
    if (typeof global.Response === 'undefined') {
      (global as unknown as { Response: typeof SimpleMockResponse }).Response =
        SimpleMockResponse;
    }
  });

  afterAll(() => {
    (global as unknown as { Request?: typeof Request }).Request =
      originalRequest;
    (global as unknown as { Response?: typeof Response }).Response =
      originalResponse;
  });

  beforeEach(() => {
    invalidateSearchCache();
    jest.clearAllMocks();
  });

  it('computes deterministic siteSetHash independent of input order and sensitive to config changes', () => {
    const siteA: ApiSite = {
      key: 'alpha',
      name: 'Alpha',
      api: 'https://a.example/api',
      detail: 'https://a.example',
    };
    const siteB: ApiSite = {
      key: 'beta',
      name: 'Beta',
      api: 'https://b.example/api',
    };

    const hash1 = computeSiteSetHash([siteA, siteB]);
    const hash2 = computeSiteSetHash([siteB, siteA]);
    const hashChangedApi = computeSiteSetHash([
      { ...siteA, api: 'https://a2.example/api' },
      siteB,
    ]);
    const hashChangedDetail = computeSiteSetHash([
      { ...siteA, detail: 'https://a2.example' },
      siteB,
    ]);

    expect(hash1).toBe(hash2);
    expect(hash1).not.toBe(hashChangedApi);
    expect(hash1).not.toBe(hashChangedDetail);
  });

  it('builds canonical cache keys normalizing CJK spacing and siteKeys order', () => {
    const k1 = buildSearchCacheKey({
      query: '思想 验证 区域',
      sourceDataVersion: '2',
      siteSetHash: 'abc',
      maxSearchPages: 1,
      tier: 'tier1',
      siteKeys: ['beta', 'alpha', 'alpha'],
    });
    const k2 = buildSearchCacheKey({
      query: '思想验证区域',
      sourceDataVersion: '2',
      siteSetHash: 'abc',
      maxSearchPages: 1,
      tier: 'tier1',
      siteKeys: ['alpha', 'beta'],
    });
    const kDifferentTier = buildSearchCacheKey({
      query: '思想验证区域',
      sourceDataVersion: '2',
      siteSetHash: 'abc',
      maxSearchPages: 1,
      tier: 'full',
      siteKeys: ['alpha', 'beta'],
    });

    expect(k1).toBe(k2);
    expect(k1).not.toBe(kDifferentTier);
  });

  it('detects volatile signed media URLs and caps fresh TTL <= 60s', () => {
    expect(
      hasVolatileSignedMediaUrl([
        makeResult('1', [
          'https://cdn.example/1.m3u8?quality=1080p&id=42',
          'https://cdn.example/2.m3u8',
        ]),
      ])
    ).toBe(false);

    expect(
      hasVolatileSignedMediaUrl([
        makeResult('1', [
          'https://cdn.example/1.m3u8?sign=abc123&expires=1700000000',
        ]),
      ])
    ).toBe(true);

    expect(
      hasVolatileSignedMediaUrl([
        makeResult('1', ['https://cdn.example/1.m3u8?auth_key=xyz']),
      ])
    ).toBe(true);

    expect(resolveSearchCacheTtls(true, 7200, 300)).toEqual({
      freshTtlSeconds: SEARCH_CACHE_FRESH_TTL_SECONDS,
      staleTtlSeconds: SEARCH_CACHE_STALE_TTL_SECONDS,
    });
    expect(buildSearchCacheControlHeader()).toBe(
      'public, max-age=60, s-maxage=60, stale-while-revalidate=60'
    );
  });

  it('coalesces concurrent misses via singleflight and serves fresh hits from LRU', async () => {
    let nowMs = 10_000;
    let resolveFetch!: (value: SearchResult[]) => void;
    const fetcher = jest.fn(
      () =>
        new Promise<SearchResult[]>((resolve) => {
          resolveFetch = resolve;
        })
    );

    const p1 = getOrFetchSearchCache<SearchResult[]>({
      cacheKey: 'sf-key',
      fetcher,
      now: () => nowMs,
      cacheStorage: null,
    });
    const p2 = getOrFetchSearchCache<SearchResult[]>({
      cacheKey: 'sf-key',
      fetcher,
      now: () => nowMs,
      cacheStorage: null,
    });

    expect(fetcher).toHaveBeenCalledTimes(1);
    const payload = [makeResult('1', ['https://cdn.example/1.m3u8?token=t1'])];
    resolveFetch(payload);

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.cacheStatus).toBe('miss');
    expect(r2.cacheStatus).toBe('coalesced');
    expect(r1.hasVolatileUrls).toBe(true);
    expect(r1.value).toEqual(payload);
    expect(r2.value).toEqual(payload);

    // Within 60s fresh window -> direct LRU hit
    nowMs += 59_000;
    const r3 = await getOrFetchSearchCache<SearchResult[]>({
      cacheKey: 'sf-key',
      fetcher,
      now: () => nowMs,
      cacheStorage: null,
    });
    expect(r3.cacheStatus).toBe('hit');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('serves stale during SWR window (60s-120s), triggers single waitUntil refresh, and expires after 120s', async () => {
    let nowMs = 100_000;
    const waitUntilPromises: Promise<unknown>[] = [];
    const waitUntil = jest.fn((p: Promise<unknown>) => {
      waitUntilPromises.push(p);
    });

    const v1 = [makeResult('1', ['https://cdn.example/v1.m3u8'])];
    const v2 = [makeResult('2', ['https://cdn.example/v2.m3u8'])];
    const v3 = [makeResult('3', ['https://cdn.example/v3.m3u8'])];

    const fetcher = jest
      .fn<Promise<SearchResult[]>, []>()
      .mockResolvedValueOnce(v1)
      .mockResolvedValueOnce(v2)
      .mockResolvedValueOnce(v3);

    // t=0: miss -> stores v1
    const first = await getOrFetchSearchCache({
      cacheKey: 'swr-key',
      fetcher,
      waitUntil,
      now: () => nowMs,
      cacheStorage: null,
    });
    expect(first.cacheStatus).toBe('miss');
    expect(first.value).toEqual(v1);

    // t=70s: within 60s..120s stale window -> returns v1 immediately + schedules SWR refresh
    nowMs += 70_000;
    const staleRes1 = await getOrFetchSearchCache({
      cacheKey: 'swr-key',
      fetcher,
      waitUntil,
      now: () => nowMs,
      cacheStorage: null,
    });
    const staleRes2 = await getOrFetchSearchCache({
      cacheKey: 'swr-key',
      fetcher,
      waitUntil,
      now: () => nowMs,
      cacheStorage: null,
    });
    expect(staleRes1.cacheStatus).toBe('stale');
    expect(staleRes2.cacheStatus).toBe('stale');
    expect(staleRes1.value).toEqual(v1);
    // Deduplicated SWR refresh
    expect(waitUntil).toHaveBeenCalledTimes(1);

    await Promise.all(waitUntilPromises);

    // Next read sees refreshed v2 as fresh hit
    const afterRefresh = await getOrFetchSearchCache({
      cacheKey: 'swr-key',
      fetcher,
      waitUntil,
      now: () => nowMs + 1000,
      cacheStorage: null,
    });
    expect(afterRefresh.cacheStatus).toBe('hit');
    expect(afterRefresh.value).toEqual(v2);

    // Advance past 120s from v2 write -> hard miss fetches v3
    nowMs += 125_000;
    const expired = await getOrFetchSearchCache({
      cacheKey: 'swr-key',
      fetcher,
      waitUntil,
      now: () => nowMs,
      cacheStorage: null,
    });
    expect(expired.cacheStatus).toBe('miss');
    expect(expired.value).toEqual(v3);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('reads and writes Cloudflare Edge caches.default and falls back gracefully on errors', async () => {
    const edgeCache = new MockEdgeCache();
    let nowMs = 50_000;
    const waitUntilWork: Promise<unknown>[] = [];
    const waitUntil = (p: Promise<unknown>) => {
      waitUntilWork.push(p);
    };

    const fetcher = jest
      .fn<Promise<SearchResult[]>, []>()
      .mockResolvedValue([makeResult('edge-1')]);

    // Populate edge cache
    await getOrFetchSearchCache({
      cacheKey: 'edge-key',
      fetcher,
      waitUntil,
      now: () => nowMs,
      cacheStorage: edgeCache as unknown as Cache,
    });
    await Promise.all(waitUntilWork);
    expect(edgeCache.put).toHaveBeenCalledTimes(1);

    // Simulate cold isolate (clear LRU only) -> should hit edge cache without calling fetcher
    invalidateSearchCache();
    nowMs += 10_000;
    const fromEdge = await getOrFetchSearchCache({
      cacheKey: 'edge-key',
      fetcher,
      now: () => nowMs,
      cacheStorage: edgeCache as unknown as Cache,
    });
    expect(fromEdge.cacheStatus).toBe('hit');
    expect(fromEdge.value).toEqual([makeResult('edge-1')]);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Simulate CF Cache API throwing -> graceful fallback to fetcher + LRU
    const brokenCache = {
      match: jest.fn().mockRejectedValue(new Error('subrequest limit')),
      put: jest.fn().mockRejectedValue(new Error('subrequest limit')),
    } as unknown as Cache;

    const fallback = await getOrFetchSearchCache({
      cacheKey: 'broken-edge-key',
      fetcher,
      now: () => nowMs,
      cacheStorage: brokenCache,
    });
    expect(fallback.cacheStatus).toBe('miss');
    expect(fallback.value).toEqual([makeResult('edge-1')]);
  });

  it('enforces bounded LRU entry count (<= 100) and byte cap (<= 8MB)', async () => {
    for (let i = 0; i < SEARCH_CACHE_MAX_LRU_ENTRIES + 15; i += 1) {
      await getOrFetchSearchCache({
        cacheKey: `lru-entry-${i}`,
        fetcher: async () => [makeResult(String(i))],
        cacheStorage: null,
      });
    }

    expect(getSearchCacheStats().entryCount).toBe(SEARCH_CACHE_MAX_LRU_ENTRIES);

    // Oversized payload > 8MB should not be stored in LRU
    invalidateSearchCache();
    const hugeText = 'x'.repeat(SEARCH_CACHE_MAX_LRU_BYTES + 1024);
    await getOrFetchSearchCache({
      cacheKey: 'huge-entry',
      fetcher: async () => ({ huge: hugeText }),
      cacheStorage: null,
    });

    expect(getSearchCacheStats().entryCount).toBe(0);
    expect(getSearchCacheStats().totalBytes).toBe(0);
  });

  it('prevents an in-flight pre-invalidation fetch from writing stale data back after invalidateSearchCache', async () => {
    let resolveStale!: (value: SearchResult[]) => void;
    const stalePromise = getOrFetchSearchCache<SearchResult[]>({
      cacheKey: 'race-key',
      fetcher: () =>
        new Promise<SearchResult[]>((resolve) => {
          resolveStale = resolve;
        }),
      cacheStorage: null,
    });

    invalidateSearchCache();
    resolveStale([makeResult('stale')]);
    await stalePromise;

    expect(getSearchCacheStats().entryCount).toBe(0);
  });
});
