import type { AiFindDebugContext } from '@/lib/ai-find/debug';
import { logAiFindDebug, sanitizeAiFindDebugText } from '@/lib/ai-find/debug';
import { API_CONFIG, ApiSite, getConfig } from '@/lib/config';
import { normalizeSourceQuery } from '@/lib/source-query';
import type { SearchResult } from '@/lib/types';
import { cleanHtmlTags } from '@/lib/utils';

interface ApiSearchItem {
  vod_id: string;
  vod_name: string;
  vod_pic: string;
  vod_remarks?: string;
  vod_play_url?: string;
  vod_class?: string;
  vod_year?: string;
  vod_content?: string;
  vod_douban_id?: number;
  vod_douban_score?: number | string;
  type_name?: string;
}

export interface SearchFromApiOptions {
  debugContext?: AiFindDebugContext;
  maxSearchPages?: number;
  redirect?: RequestRedirect;
  signal?: AbortSignal;
}

const DOWNSTREAM_SEARCH_PAGE_TIMEOUT_MS = 8000;

function createLinkedTimeoutController(
  timeoutMs: number,
  externalSignal?: AbortSignal
): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  if (!controller.signal.aborted) {
    timeoutId = setTimeout(() => {
      controller.abort();
    }, timeoutMs);
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

interface ParsedPlayUrlEntry {
  title: string;
  url: string;
}

function parsePlayUrlGroups(value?: string | null): ParsedPlayUrlEntry[][] {
  if (typeof value !== 'string') return [];
  return value.split('$$$').map((group) =>
    group
      .split('#')
      .map((episode) => {
        const dollarIndex = episode.indexOf('$');
        const rawTitle =
          dollarIndex >= 0 ? episode.slice(0, dollarIndex).trim() : '';
        const candidate =
          dollarIndex >= 0
            ? episode.slice(dollarIndex + 1).trim()
            : episode.trim();
        const url = candidate.replace(/\s+\([^)]*\)\s*$/, '');
        try {
          const parsed = new URL(url);
          return /^https?:$/.test(parsed.protocol) && !/\s/.test(url)
            ? { title: rawTitle, url }
            : null;
        } catch {
          return null;
        }
      })
      .filter((entry): entry is ParsedPlayUrlEntry => entry !== null)
  );
}

function selectPlaylistGroup(
  groups: ParsedPlayUrlEntry[][]
): ParsedPlayUrlEntry[] {
  let selected: ParsedPlayUrlEntry[] = [];
  let playlistCount = 0;
  for (const group of groups) {
    const playlists = group.filter((entry) =>
      /\.m3u8$/i.test(new URL(entry.url).pathname)
    );
    if (playlists.length > playlistCount) {
      selected = group;
      playlistCount = playlists.length;
    }
  }
  return selected;
}

function extractEpisodesAndTitles(entries: ParsedPlayUrlEntry[]): {
  episodes: string[];
  episode_titles?: string[];
} {
  const seenUrls = new Set<string>();
  const episodes: string[] = [];
  const titles: string[] = [];

  for (const entry of entries) {
    if (seenUrls.has(entry.url)) {
      continue;
    }
    seenUrls.add(entry.url);
    episodes.push(entry.url);
    titles.push(entry.title);
  }

  const hasAnyTitle = titles.some((title) => title.length > 0);
  return hasAnyTitle ? { episodes, episode_titles: titles } : { episodes };
}

export function normalizeDoubanScore(
  value?: number | string | null
): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const score = typeof value === 'number' ? value : Number.parseFloat(value);
  if (!Number.isFinite(score) || score <= 0 || score > 10) return undefined;
  return score.toFixed(1);
}

function toSearchResult(item: ApiSearchItem, apiSite: ApiSite): SearchResult {
  const { episodes, episode_titles } = extractEpisodesAndTitles(
    selectPlaylistGroup(parsePlayUrlGroups(item.vod_play_url))
  );
  return {
    id: item.vod_id.toString(),
    title: item.vod_name.trim().replace(/\s+/g, ' '),
    poster: item.vod_pic,
    episodes,
    ...(episode_titles ? { episode_titles } : {}),
    source: apiSite.key,
    source_name: apiSite.name,
    class: item.vod_class,
    year: item.vod_year ? item.vod_year.match(/\d{4}/)?.[0] || '' : 'unknown',
    desc: cleanHtmlTags(item.vod_content || ''),
    type_name: item.type_name,
    douban_id: item.vod_douban_id,
    rate: normalizeDoubanScore(item.vod_douban_score),
  };
}

function normalizeSearchFromApiOptions(
  options?: AiFindDebugContext | SearchFromApiOptions
): SearchFromApiOptions {
  if (!options) {
    return {};
  }

  if (
    'maxSearchPages' in options ||
    'debugContext' in options ||
    'redirect' in options ||
    'signal' in options
  ) {
    return options as SearchFromApiOptions;
  }

  return {
    debugContext: options as AiFindDebugContext,
  };
}

export async function searchFromApi(
  apiSite: ApiSite,
  query: string,
  options?: AiFindDebugContext | SearchFromApiOptions
): Promise<SearchResult[]> {
  query = normalizeSourceQuery(query);
  if (!query) return [];
  const startedAt = Date.now();
  const { debugContext, maxSearchPages, redirect, signal } =
    normalizeSearchFromApiOptions(options);

  if (signal?.aborted) {
    return [];
  }

  logAiFindDebug({
    context: debugContext,
    event: 'downstream search started',
    details: {
      query: sanitizeAiFindDebugText(query),
      sourceKey: apiSite.key,
      sourceName: apiSite.name,
    },
  });

  try {
    const apiBaseUrl = apiSite.api;
    const apiUrl =
      apiBaseUrl + API_CONFIG.search.path + encodeURIComponent(query);
    const apiName = apiSite.name;

    // 添加超时处理（同时关联外部 AbortSignal，确保取消时无监听器或定时器泄漏）
    const firstPageAbort = createLinkedTimeoutController(
      DOWNSTREAM_SEARCH_PAGE_TIMEOUT_MS,
      signal
    );

    let data: { pagecount?: number; list?: ApiSearchItem[] } | null = null;
    try {
      const response = await fetch(apiUrl, {
        redirect,
        headers: API_CONFIG.search.headers,
        signal: firstPageAbort.signal,
      });

      if (!response.ok) {
        logAiFindDebug({
          context: debugContext,
          event: 'downstream search non-ok response',
          details: {
            query: sanitizeAiFindDebugText(query),
            sourceKey: apiSite.key,
            sourceName: apiName,
            status: response.status,
            durationMs: Date.now() - startedAt,
          },
        });

        return [];
      }

      data = await response.json();
    } finally {
      firstPageAbort.cleanup();
    }

    if (
      !data ||
      !data.list ||
      !Array.isArray(data.list) ||
      data.list.length === 0
    ) {
      logAiFindDebug({
        context: debugContext,
        event: 'downstream search empty response',
        details: {
          query: sanitizeAiFindDebugText(query),
          sourceKey: apiSite.key,
          sourceName: apiName,
          durationMs: Date.now() - startedAt,
        },
      });

      return [];
    }
    // 处理第一页结果
    const results = data.list.map((item: ApiSearchItem) =>
      toSearchResult(item, apiSite)
    );

    const MAX_SEARCH_PAGES: number =
      maxSearchPages ?? (await getConfig()).SiteConfig.SearchDownstreamMaxPage;

    // 获取总页数
    const pageCount = data.pagecount || 1;
    // 确定需要获取的额外页数
    const pagesToFetch = Math.min(pageCount - 1, MAX_SEARCH_PAGES - 1);

    // 如果有额外页数且未被外部取消，获取更多页的结果
    if (pagesToFetch > 0 && !signal?.aborted) {
      const additionalPagePromises = [];

      for (let page = 2; page <= pagesToFetch + 1; page++) {
        const pageUrl =
          apiBaseUrl +
          API_CONFIG.search.pagePath
            .replace('{query}', encodeURIComponent(query))
            .replace('{page}', page.toString());

        const pagePromise = (async () => {
          if (signal?.aborted) {
            return [];
          }
          const pageAbort = createLinkedTimeoutController(
            DOWNSTREAM_SEARCH_PAGE_TIMEOUT_MS,
            signal
          );
          try {
            const pageResponse = await fetch(pageUrl, {
              redirect,
              headers: API_CONFIG.search.headers,
              signal: pageAbort.signal,
            });

            if (!pageResponse.ok) {
              logAiFindDebug({
                context: debugContext,
                event: 'downstream extra page non-ok response',
                details: {
                  query: sanitizeAiFindDebugText(query),
                  sourceKey: apiSite.key,
                  sourceName: apiName,
                  page,
                  status: pageResponse.status,
                },
              });

              return [];
            }

            const pageData = await pageResponse.json();

            if (!pageData || !pageData.list || !Array.isArray(pageData.list)) {
              logAiFindDebug({
                context: debugContext,
                event: 'downstream extra page empty response',
                details: {
                  query: sanitizeAiFindDebugText(query),
                  sourceKey: apiSite.key,
                  sourceName: apiName,
                  page,
                },
              });

              return [];
            }

            return pageData.list.map((item: ApiSearchItem) =>
              toSearchResult(item, apiSite)
            );
          } catch (error) {
            logAiFindDebug({
              context: debugContext,
              event: 'downstream extra page failed',
              details: {
                query: sanitizeAiFindDebugText(query),
                sourceKey: apiSite.key,
                sourceName: apiName,
                page,
                errorMessage:
                  error instanceof Error
                    ? error.message
                    : 'Unknown extra page failure',
              },
            });

            return [];
          } finally {
            pageAbort.cleanup();
          }
        })();

        additionalPagePromises.push(pagePromise);
      }

      // 等待所有额外页的结果
      const additionalResults = await Promise.all(additionalPagePromises);

      // 合并所有页的结果
      additionalResults.forEach((pageResults) => {
        if (pageResults.length > 0) {
          results.push(...pageResults);
        }
      });
    }

    logAiFindDebug({
      context: debugContext,
      event: 'downstream search completed',
      details: {
        query: sanitizeAiFindDebugText(query),
        sourceKey: apiSite.key,
        sourceName: apiName,
        resultCount: results.length,
        pageCount,
        fetchedExtraPages: pagesToFetch,
        durationMs: Date.now() - startedAt,
      },
    });

    return results;
  } catch (error) {
    logAiFindDebug({
      context: debugContext,
      event: 'downstream search failed',
      details: {
        query: sanitizeAiFindDebugText(query),
        sourceKey: apiSite.key,
        sourceName: apiSite.name,
        durationMs: Date.now() - startedAt,
        errorMessage:
          error instanceof Error ? error.message : 'Unknown downstream failure',
      },
    });

    return [];
  }
}

// 匹配 m3u8 链接的正则
const M3U8_PATTERN = /(https?:\/\/[^"'\s#$<>]+?\.m3u8(?:\?[^"'\s#$<>]*)?)/g;

export async function getDetailFromApi(
  apiSite: ApiSite,
  id: string,
  redirect?: RequestRedirect
): Promise<SearchResult> {
  if (apiSite.detail) {
    return handleSpecialSourceDetail(id, apiSite, redirect);
  }

  const detailUrl = `${apiSite.api}${API_CONFIG.detail.path}${id}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  const response = await fetch(detailUrl, {
    redirect,
    headers: API_CONFIG.detail.headers,
    signal: controller.signal,
  });

  clearTimeout(timeoutId);

  if (!response.ok) {
    throw new Error(`详情请求失败: ${response.status}`);
  }

  const data = await response.json();

  if (
    !data ||
    !data.list ||
    !Array.isArray(data.list) ||
    data.list.length === 0
  ) {
    throw new Error('获取到的详情内容无效');
  }

  const videoDetail = data.list[0];
  const groups = parsePlayUrlGroups(videoDetail.vod_play_url);
  const playlists = selectPlaylistGroup(groups);
  const selectedEntries = playlists.length > 0 ? playlists : groups[0] || [];
  let { episodes, episode_titles } = extractEpisodesAndTitles(selectedEntries);

  // 如果播放源为空，则尝试从内容中解析 m3u8
  if (episodes.length === 0 && videoDetail.vod_content) {
    const matches = videoDetail.vod_content.match(M3U8_PATTERN) || [];
    episodes = matches.map((link: string) => link.replace(/^\$/, ''));
    episode_titles = undefined;
  }

  return {
    id: id.toString(),
    title: videoDetail.vod_name,
    poster: videoDetail.vod_pic,
    episodes,
    ...(episode_titles ? { episode_titles } : {}),
    source: apiSite.key,
    source_name: apiSite.name,
    class: videoDetail.vod_class,
    year: videoDetail.vod_year
      ? videoDetail.vod_year.match(/\d{4}/)?.[0] || ''
      : 'unknown',
    desc: cleanHtmlTags(videoDetail.vod_content),
    type_name: videoDetail.type_name,
    douban_id: videoDetail.vod_douban_id,
    rate: normalizeDoubanScore(videoDetail.vod_douban_score),
  };
}

async function handleSpecialSourceDetail(
  id: string,
  apiSite: ApiSite,
  redirect?: RequestRedirect
): Promise<SearchResult> {
  const detailUrl = `${apiSite.detail}/index.php/vod/detail/id/${id}.html`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  const response = await fetch(detailUrl, {
    redirect,
    headers: API_CONFIG.detail.headers,
    signal: controller.signal,
  });

  clearTimeout(timeoutId);

  if (!response.ok) {
    throw new Error(`详情页请求失败: ${response.status}`);
  }

  const html = await response.text();
  let matches: string[] = [];

  if (apiSite.key === 'ffzy') {
    const ffzyPattern =
      /\$(https?:\/\/[^"'\s#$<>]+?\/\d{8}\/\d+_[a-f0-9]+\/index\.m3u8(?:\?[^"'\s#$<>]*)?)/g;
    matches = html.match(ffzyPattern) || [];
  }

  if (matches.length === 0) {
    matches = html.match(M3U8_PATTERN) || [];
  }

  // 去重并清理链接前缀
  matches = Array.from(new Set(matches)).map((link: string) => {
    return link.replace(/^\$/, '');
  });

  // 提取标题
  const titleMatch = html.match(/<h1[^>]*>([^<]+)<\/h1>/);
  const titleText = titleMatch ? titleMatch[1].trim() : '';

  // 提取描述
  const descMatch = html.match(
    /<div[^>]*class=["']sketch["'][^>]*>([\s\S]*?)<\/div>/
  );
  const descText = descMatch ? cleanHtmlTags(descMatch[1]) : '';

  // 提取封面
  const coverMatch = html.match(/(https?:\/\/[^"'\s]+?\.jpg)/g);
  const coverUrl = coverMatch ? coverMatch[0].trim() : '';

  // 提取年份
  const yearMatch = html.match(/>(\d{4})</);
  const yearText = yearMatch ? yearMatch[1] : 'unknown';

  return {
    id,
    title: titleText,
    poster: coverUrl,
    episodes: matches,
    source: apiSite.key,
    source_name: apiSite.name,
    class: '',
    year: yearText,
    desc: descText,
    type_name: '',
    douban_id: 0,
  };
}
