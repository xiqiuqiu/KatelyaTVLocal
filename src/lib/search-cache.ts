import type { ApiSite } from '@/lib/config';
import { VOLATILE_MEDIA_QUERY_PARAM_RE } from '@/lib/episode-media-key';
import { normalizeSourceQuery, SOURCE_DATA_VERSION } from '@/lib/source-query';
import type { SearchResult } from '@/lib/types';

export const SEARCH_CACHE_FRESH_TTL_SECONDS = 60;
export const SEARCH_CACHE_STALE_TTL_SECONDS = 60;
export const SEARCH_CACHE_VOLATILE_MAX_FRESH_TTL_SECONDS = 60;
export const SEARCH_CACHE_MAX_LRU_ENTRIES = 100;
export const SEARCH_CACHE_MAX_LRU_BYTES = 8 * 1024 * 1024;
export const SEARCH_CACHE_CONTROL_HEADER =
  'public, max-age=60, s-maxage=60, stale-while-revalidate=60';

const SEARCH_CACHE_KEY_VERSION = 'sc1';
const SEARCH_CACHE_URL_ORIGIN = 'https://search-cache.invalid/v1';

export type SearchCacheTier = 'full' | 'tier1' | 'tier2';
export type SearchCacheStatus =
  | 'hit'
  | 'stale'
  | 'miss'
  | 'coalesced'
  | 'bypass';

export interface SearchCacheKeyParams {
  query: string;
  sourceDataVersion?: string;
  siteSetHash: string;
  maxSearchPages: number;
  tier: SearchCacheTier;
  siteKeys?: ReadonlyArray<string>;
}

export interface SearchCacheLookupOptions<T> {
  cacheKey: string;
  fetcher: () => Promise<T>;
  waitUntil?: (promise: Promise<unknown>) => void;
  freshTtlSeconds?: number;
  staleTtlSeconds?: number;
  now?: () => number;
  extractResults?: (value: T) => ReadonlyArray<Pick<SearchResult, 'episodes'>>;
  shouldCache?: (value: T) => boolean;
  cacheStorage?: Cache | null;
}

export interface SearchCacheResult<T> {
  value: T;
  cacheStatus: SearchCacheStatus;
  hasVolatileUrls: boolean;
  freshTtlSeconds: number;
  staleTtlSeconds: number;
}

interface SearchCacheEnvelope<T> {
  cacheKey: string;
  value: T;
  storedAt: number;
  freshUntil: number;
  staleUntil: number;
  hasVolatileUrls: boolean;
  freshTtlSeconds: number;
  staleTtlSeconds: number;
}

interface LruCacheEntry {
  envelope: SearchCacheEnvelope<unknown>;
  byteLength: number;
}

const lruCache = new Map<string, LruCacheEntry>();
let lruTotalBytes = 0;
let cacheGeneration = 0;

const inFlightRequests = new Map<string, Promise<SearchCacheResult<unknown>>>();
const swrRefreshes = new Map<string, Promise<void>>();

function fnv1a32(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function hashDeterministic128(input: string): string {
  return (
    fnv1a32(input, 0x811c9dc5) +
    fnv1a32(input, 0x9e3779b9) +
    fnv1a32(input, 0x85ebca6b) +
    fnv1a32(input, 0xc2b2ae35)
  );
}

function measureUtf8Bytes(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length * 2;
}

function getCloudflareCache(): Cache | null {
  const cacheApi = (
    globalThis as { caches?: CacheStorage & { default?: Cache } }
  ).caches;

  if (cacheApi?.default) {
    return cacheApi.default;
  }

  return null;
}

function buildEdgeCacheRequest(cacheKey: string): Request {
  const url = new URL(SEARCH_CACHE_URL_ORIGIN);
  url.searchParams.set('h', hashDeterministic128(cacheKey));
  return new Request(url.toString(), { method: 'GET' });
}

function defaultExtractResults(
  value: unknown
): ReadonlyArray<Pick<SearchResult, 'episodes'>> {
  if (Array.isArray(value)) {
    return value as ReadonlyArray<Pick<SearchResult, 'episodes'>>;
  }
  if (
    value &&
    typeof value === 'object' &&
    Array.isArray((value as { results?: unknown }).results)
  ) {
    return (value as { results: ReadonlyArray<Pick<SearchResult, 'episodes'>> })
      .results;
  }
  return [];
}

function deleteLruEntry(key: string): void {
  const existing = lruCache.get(key);
  if (!existing) return;
  lruCache.delete(key);
  lruTotalBytes = Math.max(0, lruTotalBytes - existing.byteLength);
}

function touchLruEntry(key: string): LruCacheEntry | null {
  const existing = lruCache.get(key);
  if (!existing) return null;
  lruCache.delete(key);
  lruCache.set(key, existing);
  return existing;
}

function setLruEntry(
  key: string,
  envelope: SearchCacheEnvelope<unknown>,
  byteLength: number
): void {
  deleteLruEntry(key);

  if (byteLength > SEARCH_CACHE_MAX_LRU_BYTES) {
    return;
  }

  while (
    lruCache.size >= SEARCH_CACHE_MAX_LRU_ENTRIES ||
    lruTotalBytes + byteLength > SEARCH_CACHE_MAX_LRU_BYTES
  ) {
    const oldestKey = lruCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    deleteLruEntry(oldestKey);
  }

  lruCache.set(key, { envelope, byteLength });
  lruTotalBytes += byteLength;
}

export function computeSiteSetHash(
  apiSites: ReadonlyArray<Pick<ApiSite, 'key' | 'api' | 'detail'>>
): string {
  const normalized = apiSites
    .map((site) => ({
      key: site.key,
      api: site.api,
      detail: site.detail || '',
    }))
    .sort((left, right) => {
      const keyCmp = left.key.localeCompare(right.key);
      if (keyCmp !== 0) return keyCmp;
      const apiCmp = left.api.localeCompare(right.api);
      if (apiCmp !== 0) return apiCmp;
      return left.detail.localeCompare(right.detail);
    });

  return hashDeterministic128(JSON.stringify(normalized));
}

export function buildSearchCacheKey(params: SearchCacheKeyParams): string {
  const normalizedQuery = normalizeSourceQuery(params.query);
  const version = (params.sourceDataVersion || SOURCE_DATA_VERSION).trim();
  const maxPages = Math.max(1, Math.floor(params.maxSearchPages || 1));
  const sortedSiteKeys =
    params.siteKeys && params.siteKeys.length > 0
      ? Array.from(
          new Set(params.siteKeys.map((key) => key.trim()).filter(Boolean))
        ).sort((a, b) => a.localeCompare(b))
      : [];
  const siteKeysPart =
    sortedSiteKeys.length > 0
      ? `s:${hashDeterministic128(sortedSiteKeys.join(','))}`
      : 's:all';

  return [
    SEARCH_CACHE_KEY_VERSION,
    version,
    params.tier,
    params.siteSetHash,
    `p${maxPages}`,
    siteKeysPart,
    normalizedQuery,
  ].join('|');
}

export function hasVolatileSignedMediaUrl(
  results: ReadonlyArray<Pick<SearchResult, 'episodes'>>
): boolean {
  for (let i = 0; i < results.length; i += 1) {
    const episodes = results[i]?.episodes;
    if (!Array.isArray(episodes)) continue;

    for (let j = 0; j < episodes.length; j += 1) {
      const episodeUrl = episodes[j];
      if (typeof episodeUrl !== 'string' || !episodeUrl.includes('?')) {
        continue;
      }

      try {
        const parsed = new URL(episodeUrl, 'https://relative.invalid/');
        const paramKeys = Array.from(parsed.searchParams.keys());
        for (let k = 0; k < paramKeys.length; k += 1) {
          if (VOLATILE_MEDIA_QUERY_PARAM_RE.test(paramKeys[k])) {
            return true;
          }
        }
      } catch {
        // Ignore unparseable episode URLs
      }
    }
  }

  return false;
}

export function resolveSearchCacheTtls(
  hasVolatileUrls: boolean,
  requestedFreshTtlSeconds?: number,
  requestedStaleTtlSeconds?: number
): { freshTtlSeconds: number; staleTtlSeconds: number } {
  const baseFresh = Number.isFinite(requestedFreshTtlSeconds)
    ? Math.max(0, Math.floor(requestedFreshTtlSeconds as number))
    : SEARCH_CACHE_FRESH_TTL_SECONDS;
  const baseStale = Number.isFinite(requestedStaleTtlSeconds)
    ? Math.max(0, Math.floor(requestedStaleTtlSeconds as number))
    : SEARCH_CACHE_STALE_TTL_SECONDS;

  const maxFresh = hasVolatileUrls
    ? SEARCH_CACHE_VOLATILE_MAX_FRESH_TTL_SECONDS
    : SEARCH_CACHE_FRESH_TTL_SECONDS;

  return {
    freshTtlSeconds: Math.min(baseFresh, maxFresh),
    staleTtlSeconds: Math.min(baseStale, SEARCH_CACHE_STALE_TTL_SECONDS),
  };
}

export function buildSearchCacheControlHeader(
  freshTtlSeconds = SEARCH_CACHE_FRESH_TTL_SECONDS,
  staleTtlSeconds = SEARCH_CACHE_STALE_TTL_SECONDS
): string {
  const fresh = Math.max(0, Math.floor(freshTtlSeconds));
  const stale = Math.max(0, Math.floor(staleTtlSeconds));
  return `public, max-age=${fresh}, s-maxage=${fresh}, stale-while-revalidate=${stale}`;
}

export function invalidateSearchCache(): void {
  cacheGeneration += 1;
  lruCache.clear();
  lruTotalBytes = 0;
  inFlightRequests.clear();
  swrRefreshes.clear();
}

export function getSearchCacheStats(): {
  entryCount: number;
  totalBytes: number;
  inFlightCount: number;
  swrRefreshCount: number;
} {
  return {
    entryCount: lruCache.size,
    totalBytes: lruTotalBytes,
    inFlightCount: inFlightRequests.size,
    swrRefreshCount: swrRefreshes.size,
  };
}

async function readEdgeCacheEnvelope<T>(
  cache: Cache | null,
  cacheKey: string
): Promise<SearchCacheEnvelope<T> | null> {
  if (!cache) return null;

  try {
    const matched = await cache.match(buildEdgeCacheRequest(cacheKey));
    if (!matched) return null;

    const envelope = (await matched
      .json()
      .catch(() => null)) as SearchCacheEnvelope<T> | null;
    if (
      !envelope ||
      envelope.cacheKey !== cacheKey ||
      typeof envelope.freshUntil !== 'number' ||
      typeof envelope.staleUntil !== 'number'
    ) {
      return null;
    }

    return envelope;
  } catch {
    return null;
  }
}

function writeEdgeCacheEnvelope(
  cache: Cache | null,
  cacheKey: string,
  serializedEnvelope: string,
  totalTtlSeconds: number,
  waitUntil?: (promise: Promise<unknown>) => void
): Promise<void> {
  if (!cache || totalTtlSeconds <= 0) {
    return Promise.resolve();
  }

  try {
    const putPromise = cache
      .put(
        buildEdgeCacheRequest(cacheKey),
        new Response(serializedEnvelope, {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': `public, max-age=${totalTtlSeconds}`,
          },
        })
      )
      .catch(() => undefined);

    if (waitUntil) {
      waitUntil(putPromise);
      return Promise.resolve();
    }

    return putPromise;
  } catch {
    return Promise.resolve();
  }
}

async function fetchAndStore<T>(
  options: SearchCacheLookupOptions<T>,
  cache: Cache | null,
  now: () => number
): Promise<SearchCacheResult<T>> {
  const startedGeneration = cacheGeneration;
  const value = await options.fetcher();
  const extract = options.extractResults ?? defaultExtractResults;
  const results = extract(value);
  const hasVolatileUrls = hasVolatileSignedMediaUrl(results);
  const { freshTtlSeconds, staleTtlSeconds } = resolveSearchCacheTtls(
    hasVolatileUrls,
    options.freshTtlSeconds,
    options.staleTtlSeconds
  );

  const shouldCache = options.shouldCache ? options.shouldCache(value) : true;

  if (
    shouldCache &&
    startedGeneration === cacheGeneration &&
    freshTtlSeconds + staleTtlSeconds > 0
  ) {
    const storedAt = now();
    const envelope: SearchCacheEnvelope<T> = {
      cacheKey: options.cacheKey,
      value,
      storedAt,
      freshUntil: storedAt + freshTtlSeconds * 1000,
      staleUntil: storedAt + (freshTtlSeconds + staleTtlSeconds) * 1000,
      hasVolatileUrls,
      freshTtlSeconds,
      staleTtlSeconds,
    };

    const serialized = JSON.stringify(envelope);
    const byteLength = measureUtf8Bytes(serialized);

    setLruEntry(options.cacheKey, envelope, byteLength);
    await writeEdgeCacheEnvelope(
      cache,
      options.cacheKey,
      serialized,
      freshTtlSeconds + staleTtlSeconds,
      options.waitUntil
    );
  }

  return {
    value,
    cacheStatus: 'miss',
    hasVolatileUrls,
    freshTtlSeconds,
    staleTtlSeconds,
  };
}

function triggerSwrRefresh<T>(
  options: SearchCacheLookupOptions<T>,
  cache: Cache | null,
  now: () => number
): void {
  if (
    inFlightRequests.has(options.cacheKey) ||
    swrRefreshes.has(options.cacheKey)
  ) {
    return;
  }

  const refreshWork = fetchAndStore(options, cache, now)
    .then(() => undefined)
    .catch(() => undefined)
    .finally(() => {
      if (swrRefreshes.get(options.cacheKey) === refreshWork) {
        swrRefreshes.delete(options.cacheKey);
      }
    });

  swrRefreshes.set(options.cacheKey, refreshWork);

  if (options.waitUntil) {
    options.waitUntil(refreshWork);
  }
}

export async function getOrFetchSearchCache<T>(
  options: SearchCacheLookupOptions<T>
): Promise<SearchCacheResult<T>> {
  const now = options.now ?? Date.now;
  const cache =
    options.cacheStorage !== undefined
      ? options.cacheStorage
      : getCloudflareCache();
  const nowMs = now();

  // 1. Check in-isolate LRU cache first.
  const lruHit = touchLruEntry(options.cacheKey);
  if (lruHit) {
    const envelope = lruHit.envelope as SearchCacheEnvelope<T>;
    if (nowMs < envelope.freshUntil) {
      return {
        value: envelope.value,
        cacheStatus: 'hit',
        hasVolatileUrls: envelope.hasVolatileUrls,
        freshTtlSeconds: envelope.freshTtlSeconds,
        staleTtlSeconds: envelope.staleTtlSeconds,
      };
    }

    if (nowMs < envelope.staleUntil) {
      triggerSwrRefresh(options, cache, now);
      return {
        value: envelope.value,
        cacheStatus: 'stale',
        hasVolatileUrls: envelope.hasVolatileUrls,
        freshTtlSeconds: envelope.freshTtlSeconds,
        staleTtlSeconds: envelope.staleTtlSeconds,
      };
    }

    deleteLruEntry(options.cacheKey);
  }

  // 2. Coalesce concurrent requests already in-flight before hitting Edge Cache / upstream.
  const existingInFlight = inFlightRequests.get(options.cacheKey);
  if (existingInFlight) {
    const shared = (await existingInFlight) as SearchCacheResult<T>;
    return {
      ...shared,
      cacheStatus: 'coalesced',
    };
  }

  // 3. Check Cloudflare Edge caches.default when available.
  if (cache) {
    const edgeEnvelope = await readEdgeCacheEnvelope<T>(
      cache,
      options.cacheKey
    );
    if (edgeEnvelope) {
      if (nowMs < edgeEnvelope.staleUntil) {
        const serialized = JSON.stringify(edgeEnvelope);
        setLruEntry(
          options.cacheKey,
          edgeEnvelope,
          measureUtf8Bytes(serialized)
        );
      }

      if (nowMs < edgeEnvelope.freshUntil) {
        return {
          value: edgeEnvelope.value,
          cacheStatus: 'hit',
          hasVolatileUrls: edgeEnvelope.hasVolatileUrls,
          freshTtlSeconds: edgeEnvelope.freshTtlSeconds,
          staleTtlSeconds: edgeEnvelope.staleTtlSeconds,
        };
      }

      if (nowMs < edgeEnvelope.staleUntil) {
        triggerSwrRefresh(options, cache, now);
        return {
          value: edgeEnvelope.value,
          cacheStatus: 'stale',
          hasVolatileUrls: edgeEnvelope.hasVolatileUrls,
          freshTtlSeconds: edgeEnvelope.freshTtlSeconds,
          staleTtlSeconds: edgeEnvelope.staleTtlSeconds,
        };
      }
    }

    // Re-check singleflight after async Edge Cache lookup.
    const racedInFlight = inFlightRequests.get(options.cacheKey);
    if (racedInFlight) {
      const shared = (await racedInFlight) as SearchCacheResult<T>;
      return {
        ...shared,
        cacheStatus: 'coalesced',
      };
    }
  }

  const work = fetchAndStore(options, cache, now).finally(() => {
    if (inFlightRequests.get(options.cacheKey) === work) {
      inFlightRequests.delete(options.cacheKey);
    }
  });

  inFlightRequests.set(
    options.cacheKey,
    work as Promise<SearchCacheResult<unknown>>
  );

  return work;
}
