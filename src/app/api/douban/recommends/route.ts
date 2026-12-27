import { NextResponse } from 'next/server';

import { getCacheTime } from '@/lib/config';
import { parseDoubanRexxarRecommendations } from '@/lib/douban-also-liked';
import { deriveDoubanGenreTag } from '@/lib/douban-genre-tag';
import { parseDoubanSubjectSuggest } from '@/lib/douban-subject-suggest';
import {
  type DoubanResolvedSubject,
  pickBestDoubanSearchSubject,
  stripDoubanQuerySuffix,
} from '@/lib/douban-subtitle';
import type { DoubanItem } from '@/lib/types';

export const runtime = 'edge';

export type DoubanRecommendsResult = {
  code: number;
  message: string;
  alsoLiked: DoubanItem[];
  genreFallback: DoubanItem[];
  resolvedSubject?: DoubanResolvedSubject;
};

interface DoubanApiResponse {
  subjects: Array<{
    id: string;
    title: string;
    cover: string;
    rate: string;
  }>;
}

const DOUBAN_FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
  Referer: 'https://movie.douban.com/',
};

async function fetchDoubanSubjects(
  type: 'movie' | 'tv',
  tag: string,
  pageSize: number
): Promise<DoubanItem[]> {
  const target = `https://movie.douban.com/j/search_subjects?type=${type}&tag=${encodeURIComponent(
    tag
  )}&sort=recommend&page_limit=${pageSize}&page_start=0`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  try {
    const response = await fetch(target, {
      signal: controller.signal,
      headers: {
        ...DOUBAN_FETCH_HEADERS,
        Accept: 'application/json, text/plain, */*',
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }

    const doubanData = (await response.json()) as DoubanApiResponse;
    return (doubanData.subjects || []).map((item) => ({
      id: item.id,
      title: item.title,
      poster: item.cover,
      rate: item.rate,
      year: '',
    }));
  } finally {
    clearTimeout(timeoutId);
  }
}

async function fetchAlsoLiked(
  doubanId: number,
  type: 'movie' | 'tv'
): Promise<DoubanItem[]> {
  // Rexxar JSON — subject HTML is challenge-walled for server fetchers.
  const target = `https://m.douban.com/rexxar/api/v2/${type}/${doubanId}/recommendations`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  try {
    const response = await fetch(target, {
      signal: controller.signal,
      headers: {
        ...DOUBAN_FETCH_HEADERS,
        Accept: 'application/json, text/plain, */*',
        Origin: 'https://movie.douban.com',
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }

    const payload: unknown = await response.json();
    return parseDoubanRexxarRecommendations(payload);
  } finally {
    clearTimeout(timeoutId);
  }
}

async function resolveViaRexxarSearch(
  title: string,
  year: string | undefined,
  preferKind: 'movie' | 'tv'
): Promise<DoubanResolvedSubject | null> {
  const queryTitle = stripDoubanQuerySuffix(title) || title;
  const target = `https://m.douban.com/rexxar/api/v2/search/subjects?q=${encodeURIComponent(
    queryTitle
  )}&type=movie&start=0&count=6`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  try {
    const response = await fetch(target, {
      signal: controller.signal,
      headers: {
        ...DOUBAN_FETCH_HEADERS,
        Accept: 'application/json, text/plain, */*',
        Origin: 'https://movie.douban.com',
      },
    });

    if (!response.ok) {
      return null;
    }

    const payload: unknown = await response.json();
    return pickBestDoubanSearchSubject(payload, {
      title,
      year,
      preferKind,
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function resolveViaSubjectSuggest(title: string): Promise<number | null> {
  const queryTitle = stripDoubanQuerySuffix(title) || title;
  const target = `https://movie.douban.com/j/subject_suggest?q=${encodeURIComponent(
    queryTitle
  )}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  try {
    const response = await fetch(target, {
      signal: controller.signal,
      headers: {
        ...DOUBAN_FETCH_HEADERS,
        Accept: 'application/json, text/plain, */*',
      },
    });

    if (!response.ok) {
      return null;
    }

    const payload: unknown = await response.json();
    return parsePositiveDoubanId(parseDoubanSubjectSuggest(payload));
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Cold-start: resolve a Douban subject from title via rexxar search first
 * (avoids subject_suggest rate limits and enriches kind/year/regions/genres),
 * gracefully falling back to subject_suggest when rexxar returns nothing.
 */
async function resolveDoubanSubjectFromTitle(
  title: string,
  year: string | undefined,
  preferKind: 'movie' | 'tv'
): Promise<{
  doubanId: number | null;
  resolvedSubject: DoubanResolvedSubject | null;
}> {
  const resolvedSubject = await resolveViaRexxarSearch(title, year, preferKind);
  if (resolvedSubject) {
    const id = parsePositiveDoubanId(resolvedSubject.id);
    if (id) {
      return { doubanId: id, resolvedSubject };
    }
  }

  const fallbackId = await resolveViaSubjectSuggest(title);
  return { doubanId: fallbackId, resolvedSubject: null };
}

function emptyResult(message: string): DoubanRecommendsResult {
  return {
    code: 200,
    message,
    alsoLiked: [],
    genreFallback: [],
  };
}

async function cachedJson(body: DoubanRecommendsResult) {
  const cacheTime = await getCacheTime();
  return NextResponse.json(body, {
    headers: {
      'Cache-Control': `public, max-age=${cacheTime}, s-maxage=${cacheTime}`,
      'CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
      'Vercel-CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
    },
  });
}

function parsePositiveDoubanId(raw: string | null): number | null {
  if (!raw?.trim()) return null;
  const id = Number.parseInt(raw, 10);
  if (!Number.isFinite(id) || id <= 0) return null;
  return id;
}

function parseFourDigitYearParam(raw: string | null): string | undefined {
  if (!raw?.trim()) return undefined;
  const match = raw.trim().match(/^(\d{4})$/) || raw.trim().match(/(\d{4})/);
  return match?.[1];
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const title = searchParams.get('title')?.trim() || '';
  const year = parseFourDigitYearParam(searchParams.get('year'));
  const vodClass = searchParams.get('class');
  const typeParam = searchParams.get('type') || 'movie';
  const pageSize = parseInt(searchParams.get('pageSize') || '16', 10);
  const providedDoubanId = parsePositiveDoubanId(searchParams.get('doubanId'));

  if (!title) {
    return NextResponse.json({ error: '缺少必要参数: title' }, { status: 400 });
  }

  if (!['tv', 'movie'].includes(typeParam)) {
    return NextResponse.json(
      { error: 'type 参数必须是 tv 或 movie' },
      { status: 400 }
    );
  }

  if (pageSize < 1 || pageSize > 100) {
    return NextResponse.json(
      { error: 'pageSize 必须在 1-100 之间' },
      { status: 400 }
    );
  }

  const genreTag = deriveDoubanGenreTag(vodClass);
  const mediaType = typeParam as 'movie' | 'tv';

  try {
    let doubanId: number | null = providedDoubanId;
    let resolvedSubject: DoubanResolvedSubject | null = null;

    if (!doubanId) {
      const resolved = await resolveDoubanSubjectFromTitle(
        title,
        year,
        mediaType
      );
      doubanId = resolved.doubanId;
      resolvedSubject = resolved.resolvedSubject;
    }

    if (!genreTag && !doubanId) {
      return cachedJson(emptyResult('无可推荐题材'));
    }

    const alsoLikedKind = resolvedSubject?.kind ?? mediaType;
    const [alsoLikedResult, genreResult] = await Promise.allSettled([
      doubanId
        ? fetchAlsoLiked(doubanId, alsoLikedKind)
        : Promise.resolve([] as DoubanItem[]),
      genreTag
        ? fetchDoubanSubjects(mediaType, genreTag, pageSize)
        : Promise.resolve([] as DoubanItem[]),
    ]);

    const alsoLiked =
      alsoLikedResult.status === 'fulfilled' ? alsoLikedResult.value : [];
    const genreFallback =
      genreResult.status === 'fulfilled' ? genreResult.value : [];

    // Genre-only path: preserve previous hard failure when the sole tier fails.
    // With a resolved subject id, subject-page failure degrades to genre (or empty).
    if (!doubanId && genreResult.status === 'rejected') {
      throw genreResult.reason;
    }

    return cachedJson({
      code: 200,
      message: '获取成功',
      alsoLiked,
      genreFallback,
      ...(resolvedSubject ? { resolvedSubject } : {}),
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: '获取豆瓣推荐失败',
        details: (error as Error).message,
      },
      { status: 500 }
    );
  }
}
