import { getOptionalRequestContext } from '@cloudflare/next-on-pages';
import { NextResponse } from 'next/server';

import {
  getAvailableApiSitesFromConfig,
  getConfig,
  getSearchDownstreamMaxPageFromConfig,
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
import type { SearchResult } from '@/lib/types';

export const runtime = 'edge';

function getOptionalWaitUntil():
  | ((promise: Promise<unknown>) => void)
  | undefined {
  try {
    const ctx = getOptionalRequestContext()?.ctx;
    if (ctx && typeof ctx.waitUntil === 'function') {
      return (promise: Promise<unknown>) => ctx.waitUntil(promise);
    }
  } catch {
    // Non-Cloudflare runtime (Node / Docker / Jest)
  }

  return undefined;
}

function buildSearchCacheHeaders(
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

// 处理OPTIONS预检请求（OrionTV客户端需要）
export async function OPTIONS() {
  return handleOptionsRequest();
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const rawQuery = searchParams.get('q');
  const normalizedQuery = rawQuery ? normalizeSourceQuery(rawQuery) : '';

  if (!normalizedQuery) {
    const response = NextResponse.json(
      { results: [] },
      {
        headers: buildSearchCacheHeaders(
          SEARCH_CACHE_FRESH_TTL_SECONDS,
          SEARCH_CACHE_STALE_TTL_SECONDS,
          'bypass'
        ),
      }
    );
    return addCorsHeaders(response);
  }

  try {
    const config = await getConfig();
    const apiSites = getAvailableApiSitesFromConfig(config);
    const maxSearchPages = getSearchDownstreamMaxPageFromConfig(config);
    const sourceDataVersion = searchParams.get('v') || SOURCE_DATA_VERSION;
    const siteSetHash = computeSiteSetHash(apiSites);
    const cacheKey = buildSearchCacheKey({
      query: normalizedQuery,
      sourceDataVersion,
      siteSetHash,
      maxSearchPages,
      tier: 'full',
    });

    const waitUntil = getOptionalWaitUntil();
    const cacheResult = await getOrFetchSearchCache<SearchResult[]>({
      cacheKey,
      waitUntil,
      freshTtlSeconds: SEARCH_CACHE_FRESH_TTL_SECONDS,
      staleTtlSeconds: SEARCH_CACHE_STALE_TTL_SECONDS,
      fetcher: async () => {
        const results = await Promise.all(
          apiSites.map((site) =>
            searchFromApi(site, normalizedQuery, { maxSearchPages })
          )
        );
        return results.flat();
      },
    });

    const response = NextResponse.json(
      { results: cacheResult.value },
      {
        headers: buildSearchCacheHeaders(
          cacheResult.freshTtlSeconds,
          cacheResult.staleTtlSeconds,
          cacheResult.cacheStatus
        ),
      }
    );
    return addCorsHeaders(response);
  } catch {
    const response = NextResponse.json({ error: '搜索失败' }, { status: 500 });
    return addCorsHeaders(response);
  }
}
