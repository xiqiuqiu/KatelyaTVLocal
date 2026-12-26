import type { Favorite, PlayRecord } from '@/lib/db.client';
import {
  type RefreshSeriesEpisodesOptions,
  type SeriesDetailCacheEntry,
  type SeriesRefreshCandidate,
  type SeriesUpdateBadge,
  type SeriesWatchSummary,
  computeSeriesUpdateBadge,
  getCachedSeriesEpisodes,
  markSeriesUpdateSeen,
  refreshSeriesEpisodes,
  resolveSeriesWatchSummary,
  SERIES_BASELINE_MAX_ENTRIES,
  SERIES_DETAIL_CACHE_MAX_ENTRIES,
  SERIES_DETAIL_CACHE_STORAGE_KEY,
  SERIES_DETAIL_CACHE_TTL_MS,
  SERIES_REFRESH_MAX_CONCURRENCY,
  SERIES_REFRESH_MAX_ITEMS,
  SERIES_REFRESH_TIMEOUT_MS,
  SERIES_UPDATE_BASELINES_STORAGE_KEY,
} from '@/lib/series-updates';

export const FAVORITE_UPDATE_BASELINES_STORAGE_KEY =
  SERIES_UPDATE_BASELINES_STORAGE_KEY;
export const FAVORITE_DETAIL_CACHE_STORAGE_KEY =
  SERIES_DETAIL_CACHE_STORAGE_KEY;

export const FAVORITE_DETAIL_CACHE_TTL_MS = SERIES_DETAIL_CACHE_TTL_MS;
export const FAVORITE_DETAIL_CACHE_MAX_ENTRIES =
  SERIES_DETAIL_CACHE_MAX_ENTRIES;
export const FAVORITE_BASELINE_MAX_ENTRIES = SERIES_BASELINE_MAX_ENTRIES;
export const FAVORITE_REFRESH_MAX_ITEMS = SERIES_REFRESH_MAX_ITEMS;
export const FAVORITE_REFRESH_MAX_CONCURRENCY = SERIES_REFRESH_MAX_CONCURRENCY;
export const FAVORITE_REFRESH_TIMEOUT_MS = SERIES_REFRESH_TIMEOUT_MS;

export type FavoriteLike = Pick<
  Favorite,
  'title' | 'year' | 'total_episodes'
> & {
  search_title?: string;
};

export type FavoriteWatchSummary = SeriesWatchSummary;
export type FavoriteUpdateBadgeKind = SeriesUpdateBadge['kind'];
export type FavoriteUpdateBadge = SeriesUpdateBadge;
export type FavoriteDetailCacheEntry = SeriesDetailCacheEntry;
export type FavoriteRefreshCandidate = SeriesRefreshCandidate;
export type RefreshFavoriteEpisodesOptions = RefreshSeriesEpisodesOptions;

export interface ComputeFavoriteUpdateBadgeInput {
  favKey: string;
  fav: FavoriteLike;
  maxWatchedEpisode: number;
  fetchedEpisodes?: number | null;
  latestRecord?: Pick<PlayRecord, 'index' | 'play_time' | 'total_time'> | null;
  maxEpisodeRecord?: Pick<
    PlayRecord,
    'index' | 'play_time' | 'total_time'
  > | null;
}

/**
 * Matches direct `allPlayRecords[favKey]` as well as cross-source records
 * sharing the same watch-progress content key (`wp:contentKey#episodeIndex`
 * and legacy `source+id` keys).
 */
export function resolveFavoriteWatchSummary(
  favKey: string,
  fav: FavoriteLike,
  allPlayRecords: Record<string, PlayRecord>
): FavoriteWatchSummary {
  return resolveSeriesWatchSummary(
    {
      routeKey: favKey,
      title: fav.title,
      search_title: fav.search_title,
      year: fav.year,
      storedTotalEpisodes: fav.total_episodes,
    },
    allPlayRecords
  );
}

/**
 * Delegates to the unified M4 series update badge computation (1A + 2B + 3A).
 */
export function computeFavoriteUpdateBadge({
  favKey,
  fav,
  maxWatchedEpisode,
  fetchedEpisodes,
  latestRecord,
  maxEpisodeRecord,
}: ComputeFavoriteUpdateBadgeInput): FavoriteUpdateBadge | null {
  return computeSeriesUpdateBadge({
    routeKey: favKey,
    title: fav.title,
    search_title: fav.search_title,
    year: fav.year,
    storedTotalEpisodes: fav.total_episodes,
    fetchedEpisodes,
    maxWatchedEpisode,
    latestRecord,
    maxEpisodeRecord,
  });
}

/**
 * Advances the stored baseline for a favorite when the user opens it.
 */
export function markFavoriteUpdateSeen(
  favKey: string,
  latestEpisodes: number,
  identity?: Pick<FavoriteLike, 'title' | 'search_title' | 'year'>
): void {
  markSeriesUpdateSeen(
    {
      routeKey: favKey,
      title: identity?.title,
      search_title: identity?.search_title,
      year: identity?.year,
    },
    latestEpisodes
  );
}

export function getCachedFavoriteEpisodes(
  favKey: string,
  options?: { now?: () => number; ttlMs?: number }
): number | null {
  return getCachedSeriesEpisodes(favKey, options);
}

export async function refreshFavoriteEpisodes(
  candidates: readonly FavoriteRefreshCandidate[],
  options: RefreshFavoriteEpisodesOptions = {}
): Promise<Record<string, number>> {
  return refreshSeriesEpisodes(candidates, options);
}
