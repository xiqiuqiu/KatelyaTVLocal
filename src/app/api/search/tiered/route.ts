import { getOptionalRequestContext } from '@cloudflare/next-on-pages';
import { NextResponse } from 'next/server';

import {
  type ApiSite,
  getAvailableApiSitesFromConfig,
  getConfig,
} from '@/lib/config';
import { addCorsHeaders, handleOptionsRequest } from '@/lib/cors';
import { searchFromApi } from '@/lib/downstream';
import {
  buildSearchCacheControlHeader,
  buildSearchCacheKey,
  computeSiteSetHash,
  getOrFetchSearchCache,
  SEARCH_CACHE_FRESH_TTL_SECONDS,
  SEARCH_CACHE_STALE_TTL_SECONDS,
} from '@/lib/search-cache';
import { normalizeSourceQuery, SOURCE_DATA_VERSION } from '@/lib/source-query';
import {
  DEFAULT_TIER1_LIMIT,
  DEFAULT_TIER2_CHUNK_SIZE,
  MAX_TIER1_LIMIT,
  MAX_TIER2_CHUNK_SIZE,
  partitionSitesForTieredSearch,
  readSiteTierScores,
} from '@/lib/source-ranking/site-tier';
import type { SearchResult } from '@/lib/types';

export const runtime = 'edge';

const DEFAULT_TIER1_DEADLINE_MS = 1200;
const MIN_TIER1_DEADLINE_MS = 400;
const MAX_TIER1_DEADLINE_MS = 4000;
const MAX_TIER2_SITES_PER_INVOCATION = MAX_TIER2_CHUNK_SIZE;
const DEFAULT_TIER2_MAX_PAGES = 1;
const MAX_TIER2_MAX_PAGES = 2;
const TIER2_STREAM_FLUSH_DEBOUNCE_MS = 150;

interface Tier1CachedPayload {
  results: SearchResult[];
  timedOut: boolean;
  timedOutSiteKeys: string[];
}

function getOptionalRuntimeContext(): {
  env?: Record<string, unknown>;
  waitUntil?: (promise: Promise<unknown>) => void;
} {
  try {
    const context = getOptionalRequestContext();
    const env = (context?.env as Record<string, unknown>) || undefined;
    const ctx = context?.ctx;
    const waitUntil =
      ctx && typeof ctx.waitUntil === 'function'
        ? (promise: Promise<unknown>) => ctx.waitUntil(promise)
        : undefined;
    return { env, waitUntil };
  } catch {
    return {};
  }
}

function clampQueryInt(
  rawValue: string | null,
  fallback: number,
  min: number,
  max: number
): number {
  if (!rawValue) return fallback;
  const parsed = Number.parseInt(rawValue, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function buildShortCacheHeaders(
  freshTtlSeconds = SEARCH_CACHE_FRESH_TTL_SECONDS,
  staleTtlSeconds = SEARCH_CACHE_STALE_TTL_SECONDS,
  cacheStatus?: string
): Record<string, string> {
  const fresh = Math.max(0, Math.floor(freshTtlSeconds));
  const stale = Math.max(0, Math.floor(staleTtlSeconds));
  const cdnCacheControl = `public, s-maxage=${fresh}, stale-while-revalidate=${stale}`;

  return {
    'Cache-Control': buildSearchCacheControlHeader(fresh, stale),
    'CDN-Cache-Control': cdnCacheControl,
    'Vercel-CDN-Cache-Control': cdnCacheControl,
    ...(cacheStatus ? { 'X-Search-Cache': cacheStatus } : {}),
  };
}

function buildNdjsonStreamHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  };
}

async function runTier1SearchWithDeadline(
  tier1Sites: ReadonlyArray<ApiSite>,
  query: string,
  deadlineMs: number
): Promise<Tier1CachedPayload> {
  if (tier1Sites.length === 0) {
    return { results: [], timedOut: false, timedOutSiteKeys: [] };
  }

  const completedByIndex: SearchResult[][] = tier1Sites.map(() => []);
  const settledBeforeDeadline: boolean[] = tier1Sites.map(() => false);
  const deadlineController = new AbortController();
  let timedOut = false;
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null;

  const allSitesPromise = Promise.all(
    tier1Sites.map((site, index) =>
      searchFromApi(site, query, {
        maxSearchPages: 1,
        signal: deadlineController.signal,
      })
        .then((siteResults) => {
          if (!timedOut && !deadlineController.signal.aborted) {
            completedByIndex[index] = siteResults;
            settledBeforeDeadline[index] = true;
          }
        })
        .catch(() => {
          if (!timedOut && !deadlineController.signal.aborted) {
            completedByIndex[index] = [];
            settledBeforeDeadline[index] = true;
          }
        })
    )
  );

  const deadlinePromise = new Promise<void>((resolve) => {
    deadlineTimer = setTimeout(() => {
      timedOut = true;
      deadlineController.abort();
      resolve();
    }, deadlineMs);
  });

  try {
    await Promise.race([allSitesPromise, deadlinePromise]);
  } finally {
    if (deadlineTimer !== null) {
      clearTimeout(deadlineTimer);
      deadlineTimer = null;
    }
  }

  const timedOutSiteKeys: string[] = [];
  if (timedOut) {
    for (let i = 0; i < tier1Sites.length; i += 1) {
      if (!settledBeforeDeadline[i]) {
        timedOutSiteKeys.push(tier1Sites[i].key);
      }
    }
  }

  return {
    results: completedByIndex.flat(),
    timedOut,
    timedOutSiteKeys,
  };
}

function selectTier2Sites(
  apiSites: ReadonlyArray<ApiSite>,
  sitesParam: string | null
): ApiSite[] {
  if (!sitesParam) return [];

  const siteByKey = new Map<string, ApiSite>();
  for (let i = 0; i < apiSites.length; i += 1) {
    siteByKey.set(apiSites[i].key, apiSites[i]);
  }

  const selected: ApiSite[] = [];
  const seen = new Set<string>();
  const rawKeys = sitesParam.split(',');

  for (let i = 0; i < rawKeys.length; i += 1) {
    const key = rawKeys[i].trim();
    if (!key || seen.has(key)) continue;
    const site = siteByKey.get(key);
    if (!site) continue;
    seen.add(key);
    selected.push(site);
    if (selected.length >= MAX_TIER2_SITES_PER_INVOCATION) {
      break;
    }
  }

  return selected;
}

function createTier2NdjsonResponse(
  targetSites: ReadonlyArray<ApiSite>,
  query: string,
  maxPages: number,
  requestSignal?: AbortSignal
): Response {
  const encoder = new TextEncoder();

  if (!query || targetSites.length === 0) {
    const emptyDone = `${JSON.stringify({
      type: 'done',
      completedSiteKeys: [],
      totalResults: 0,
    })}\n`;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(emptyDone));
        controller.close();
      },
    });
    return addCorsHeaders(
      new Response(stream, {
        status: 200,
        headers: buildNdjsonStreamHeaders(),
      })
    );
  }

  const streamController = new AbortController();
  let closed = false;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  const onRequestAbort = () => {
    closed = true;
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    streamController.abort(requestSignal?.reason);
  };

  if (requestSignal) {
    if (requestSignal.aborted) {
      onRequestAbort();
    } else {
      requestSignal.addEventListener('abort', onRequestAbort, { once: true });
    }
  }

  const cleanupSignalListener = () => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (requestSignal) {
      requestSignal.removeEventListener('abort', onRequestAbort);
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const completedSiteKeys: string[] = [];
      let pendingSiteKeys: string[] = [];
      let pendingResults: SearchResult[] = [];
      let totalResults = 0;

      const safeEnqueueLine = (payload: unknown) => {
        if (closed || streamController.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`));
        } catch {
          closed = true;
          streamController.abort();
        }
      };

      const flushPending = () => {
        if (flushTimer !== null) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        if (closed || streamController.signal.aborted) return;
        if (pendingSiteKeys.length === 0 && pendingResults.length === 0) return;

        const batchSiteKeys = pendingSiteKeys;
        const batchResults = pendingResults;
        pendingSiteKeys = [];
        pendingResults = [];

        safeEnqueueLine({
          type: 'batch',
          siteKeys: batchSiteKeys,
          results: batchResults,
        });
      };

      const scheduleFlush = () => {
        if (flushTimer !== null || closed || streamController.signal.aborted) {
          return;
        }
        flushTimer = setTimeout(() => {
          flushTimer = null;
          flushPending();
        }, TIER2_STREAM_FLUSH_DEBOUNCE_MS);
      };

      const siteTasks = targetSites.map((site) =>
        searchFromApi(site, query, {
          maxSearchPages: maxPages,
          signal: streamController.signal,
        })
          .then((siteResults) => {
            if (closed || streamController.signal.aborted) return;
            completedSiteKeys.push(site.key);
            pendingSiteKeys.push(site.key);
            if (siteResults.length > 0) {
              pendingResults.push(...siteResults);
              totalResults += siteResults.length;
            }
            scheduleFlush();
          })
          .catch(() => {
            if (closed || streamController.signal.aborted) return;
            completedSiteKeys.push(site.key);
            pendingSiteKeys.push(site.key);
            scheduleFlush();
          })
      );

      void Promise.all(siteTasks)
        .then(() => {
          if (closed || streamController.signal.aborted) {
            return;
          }
          flushPending();
          safeEnqueueLine({
            type: 'done',
            completedSiteKeys,
            totalResults,
          });
          closed = true;
          try {
            controller.close();
          } catch {
            // Stream already closed or cancelled
          }
        })
        .finally(() => {
          cleanupSignalListener();
        });
    },
    cancel() {
      closed = true;
      cleanupSignalListener();
      streamController.abort();
    },
  });

  return addCorsHeaders(
    new Response(stream, {
      status: 200,
      headers: buildNdjsonStreamHeaders(),
    })
  );
}

export async function OPTIONS() {
  return handleOptionsRequest();
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const tierParam = searchParams.get('tier') || '1';

  if (tierParam !== '1' && tierParam !== '2') {
    return addCorsHeaders(
      NextResponse.json({ error: '无效的 tier 参数' }, { status: 400 })
    );
  }

  const rawQuery = searchParams.get('q') || '';
  const normalizedQuery = normalizeSourceQuery(rawQuery);
  const sourceDataVersion = searchParams.get('v') || SOURCE_DATA_VERSION;

  try {
    const config = await getConfig();
    const apiSites = getAvailableApiSitesFromConfig(config);
    const { env: runtimeEnv, waitUntil } = getOptionalRuntimeContext();

    if (tierParam === '2') {
      const targetSites = selectTier2Sites(apiSites, searchParams.get('sites'));
      const maxPages = clampQueryInt(
        searchParams.get('maxPages'),
        DEFAULT_TIER2_MAX_PAGES,
        1,
        MAX_TIER2_MAX_PAGES
      );
      const streamEnabled = searchParams.get('stream') !== '0';

      if (streamEnabled) {
        return createTier2NdjsonResponse(
          targetSites,
          normalizedQuery,
          maxPages,
          request.signal
        );
      }

      if (!normalizedQuery || targetSites.length === 0) {
        return addCorsHeaders(
          NextResponse.json(
            {
              results: [],
              completedSiteKeys: [],
              totalResults: 0,
            },
            {
              headers: {
                'Cache-Control': 'no-store',
              },
            }
          )
        );
      }

      const siteResults = await Promise.all(
        targetSites.map((site) =>
          searchFromApi(site, normalizedQuery, {
            maxSearchPages: maxPages,
            signal: request.signal,
          })
        )
      );
      const flattened = siteResults.flat();
      const completedSiteKeys = targetSites.map((site) => site.key);

      return addCorsHeaders(
        NextResponse.json(
          {
            results: flattened,
            completedSiteKeys,
            totalResults: flattened.length,
          },
          {
            headers: buildShortCacheHeaders(
              SEARCH_CACHE_FRESH_TTL_SECONDS,
              SEARCH_CACHE_STALE_TTL_SECONDS
            ),
          }
        )
      );
    }

    // Tier 1 (fast JSON early-return)
    const limit = clampQueryInt(
      searchParams.get('limit'),
      DEFAULT_TIER1_LIMIT,
      1,
      MAX_TIER1_LIMIT
    );
    const deadlineMs = clampQueryInt(
      searchParams.get('deadlineMs'),
      DEFAULT_TIER1_DEADLINE_MS,
      MIN_TIER1_DEADLINE_MS,
      MAX_TIER1_DEADLINE_MS
    );
    const tier2ChunkSize = clampQueryInt(
      searchParams.get('chunkSize'),
      DEFAULT_TIER2_CHUNK_SIZE,
      1,
      MAX_TIER2_CHUNK_SIZE
    );

    if (!normalizedQuery) {
      return addCorsHeaders(
        NextResponse.json(
          {
            results: [],
            tier1SiteKeys: [],
            timedOutSiteKeys: [],
            remainingSiteKeys: [],
            tier2ChunkSize,
            totalSites: apiSites.length,
            timedOut: false,
            cacheStatus: 'bypass',
          },
          {
            headers: buildShortCacheHeaders(
              SEARCH_CACHE_FRESH_TTL_SECONDS,
              SEARCH_CACHE_STALE_TTL_SECONDS,
              'bypass'
            ),
          }
        )
      );
    }

    const siteScores = await readSiteTierScores(apiSites, { env: runtimeEnv });
    const partition = partitionSitesForTieredSearch(apiSites, siteScores, {
      tier1Limit: limit,
      tier2ChunkSize,
      now: Date.now(),
    });
    const tier1SiteKeys = partition.tier1.map((site) => site.key);
    const baseRemainingSiteKeys = partition.tier2Chunks
      .flat()
      .map((site) => site.key);

    const siteSetHash = computeSiteSetHash(apiSites);
    const cacheKey = buildSearchCacheKey({
      query: normalizedQuery,
      sourceDataVersion,
      siteSetHash,
      maxSearchPages: 1,
      tier: 'tier1',
      siteKeys: tier1SiteKeys,
    });

    const cacheResult = await getOrFetchSearchCache<Tier1CachedPayload>({
      cacheKey,
      waitUntil,
      freshTtlSeconds: SEARCH_CACHE_FRESH_TTL_SECONDS,
      staleTtlSeconds: SEARCH_CACHE_STALE_TTL_SECONDS,
      extractResults: (payload) => payload.results,
      shouldCache: (payload) =>
        !(payload.timedOut && payload.results.length === 0),
      fetcher: () =>
        runTier1SearchWithDeadline(
          partition.tier1,
          normalizedQuery,
          deadlineMs
        ),
    });

    const timedOutSiteKeys = Array.isArray(cacheResult.value.timedOutSiteKeys)
      ? cacheResult.value.timedOutSiteKeys
      : [];
    const remainingSiteKeys: string[] = [];
    const seenRemaining = new Set<string>();
    for (let i = 0; i < timedOutSiteKeys.length; i += 1) {
      const key = timedOutSiteKeys[i];
      if (!key || seenRemaining.has(key)) continue;
      seenRemaining.add(key);
      remainingSiteKeys.push(key);
    }
    for (let i = 0; i < baseRemainingSiteKeys.length; i += 1) {
      const key = baseRemainingSiteKeys[i];
      if (!key || seenRemaining.has(key)) continue;
      seenRemaining.add(key);
      remainingSiteKeys.push(key);
    }

    const response = NextResponse.json(
      {
        results: cacheResult.value.results,
        tier1SiteKeys,
        timedOutSiteKeys,
        remainingSiteKeys,
        tier2ChunkSize,
        totalSites: apiSites.length,
        timedOut: cacheResult.value.timedOut,
        cacheStatus: cacheResult.cacheStatus,
      },
      {
        headers: buildShortCacheHeaders(
          cacheResult.freshTtlSeconds,
          cacheResult.staleTtlSeconds,
          cacheResult.cacheStatus
        ),
      }
    );

    return addCorsHeaders(response);
  } catch {
    return addCorsHeaders(
      NextResponse.json({ error: '搜索失败' }, { status: 500 })
    );
  }
}
