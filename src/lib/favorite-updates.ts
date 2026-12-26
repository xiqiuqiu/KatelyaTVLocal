import type { Favorite, PlayRecord } from '@/lib/db.client';
import {
  buildWatchProgressContentKey,
  parseWatchProgressStorageKey,
} from '@/lib/watch-progress';

export const FAVORITE_UPDATE_BASELINES_STORAGE_KEY =
  'katelyatv_favorite_update_baselines_v1';
export const FAVORITE_DETAIL_CACHE_STORAGE_KEY =
  'katelyatv_favorite_detail_cache_v1';

export const FAVORITE_DETAIL_CACHE_TTL_MS = 30 * 60 * 1000;
export const FAVORITE_DETAIL_CACHE_MAX_ENTRIES = 200;
export const FAVORITE_BASELINE_MAX_ENTRIES = 500;
export const FAVORITE_REFRESH_MAX_ITEMS = 24;
export const FAVORITE_REFRESH_MAX_CONCURRENCY = 3;
export const FAVORITE_REFRESH_TIMEOUT_MS = 6000;

export type FavoriteLike = Pick<
  Favorite,
  'title' | 'year' | 'total_episodes'
> & {
  search_title?: string;
};

export interface FavoriteWatchSummary {
  maxWatchedEpisode: number;
  latestEpisode?: number;
  latestTotalEpisodes: number;
}

export type FavoriteUpdateBadgeKind = 'unwatched-new' | 'updated';

export interface FavoriteUpdateBadge {
  kind: FavoriteUpdateBadgeKind;
  newCount: number;
  latestEpisodes: number;
  badgeText: string;
  ariaLabel: string;
}

export interface ComputeFavoriteUpdateBadgeInput {
  favKey: string;
  fav: FavoriteLike;
  maxWatchedEpisode: number;
  fetchedEpisodes?: number | null;
}

export interface FavoriteDetailCacheEntry {
  totalEpisodes: number;
  fetchedAt: number;
}

export interface FavoriteRefreshCandidate {
  favKey?: string;
  source: string;
  id: string;
  episodes: number;
}

export interface RefreshFavoriteEpisodesOptions {
  signal?: AbortSignal;
  concurrency?: number;
  maxItems?: number;
  timeoutMs?: number;
  ttlMs?: number;
  now?: () => number;
  fetchImpl?: typeof fetch;
  onResult?: (favKey: string, totalEpisodes: number) => void;
}

const memoryBaselines = new Map<string, number>();
const memoryDetailCache = new Map<string, FavoriteDetailCacheEntry>();

function normalizeNonNegativeInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  const floored = Math.floor(value);
  return floored > 0 ? floored : 0;
}

function normalizePositiveEpisode(value: unknown): number {
  return normalizeNonNegativeInt(value);
}

function getSafeLocalStorage(): Storage | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function readBaselinesMap(): Record<string, number> {
  const storage = getSafeLocalStorage();
  if (!storage) {
    return Object.fromEntries(memoryBaselines.entries());
  }

  try {
    const raw = storage.getItem(FAVORITE_UPDATE_BASELINES_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, number> = {};
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>
    )) {
      const normalized = normalizeNonNegativeInt(value);
      if (key && normalized > 0) {
        result[key] = normalized;
      }
    }
    return result;
  } catch {
    return Object.fromEntries(memoryBaselines.entries());
  }
}

function writeBaselinesMap(baselines: Record<string, number>): void {
  const entries = Object.entries(baselines).filter(
    ([key, value]) => Boolean(key) && normalizeNonNegativeInt(value) > 0
  );
  const trimmedEntries =
    entries.length > FAVORITE_BASELINE_MAX_ENTRIES
      ? entries.slice(entries.length - FAVORITE_BASELINE_MAX_ENTRIES)
      : entries;

  const storage = getSafeLocalStorage();
  if (!storage) {
    memoryBaselines.clear();
    for (const [key, value] of trimmedEntries) {
      memoryBaselines.set(key, value);
    }
    return;
  }

  try {
    storage.setItem(
      FAVORITE_UPDATE_BASELINES_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(trimmedEntries))
    );
  } catch {
    memoryBaselines.clear();
    for (const [key, value] of trimmedEntries) {
      memoryBaselines.set(key, value);
    }
  }
}

function readDetailCacheMap(
  nowMs: number,
  ttlMs: number
): Record<string, FavoriteDetailCacheEntry> {
  const filterEntries = (
    source: Array<[string, unknown]>
  ): Record<string, FavoriteDetailCacheEntry> => {
    const valid: Record<string, FavoriteDetailCacheEntry> = {};
    for (const [key, rawEntry] of source) {
      if (!key || !rawEntry || typeof rawEntry !== 'object') {
        continue;
      }
      const entry = rawEntry as Partial<FavoriteDetailCacheEntry>;
      const totalEpisodes = normalizeNonNegativeInt(entry.totalEpisodes);
      const fetchedAt =
        typeof entry.fetchedAt === 'number' && Number.isFinite(entry.fetchedAt)
          ? entry.fetchedAt
          : 0;
      if (totalEpisodes > 0 && fetchedAt > 0 && nowMs - fetchedAt < ttlMs) {
        valid[key] = { totalEpisodes, fetchedAt };
      }
    }
    return valid;
  };

  const storage = getSafeLocalStorage();
  if (!storage) {
    return filterEntries(Array.from(memoryDetailCache.entries()));
  }

  try {
    const raw = storage.getItem(FAVORITE_DETAIL_CACHE_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return filterEntries(Object.entries(parsed as Record<string, unknown>));
  } catch {
    return filterEntries(Array.from(memoryDetailCache.entries()));
  }
}

function writeDetailCacheEntry(
  favKey: string,
  totalEpisodes: number,
  fetchedAt: number,
  ttlMs: number
): void {
  const normalizedEpisodes = normalizeNonNegativeInt(totalEpisodes);
  if (!favKey || normalizedEpisodes <= 0) {
    return;
  }

  const current = readDetailCacheMap(fetchedAt, ttlMs);
  current[favKey] = { totalEpisodes: normalizedEpisodes, fetchedAt };

  const entries = Object.entries(current);
  if (entries.length > FAVORITE_DETAIL_CACHE_MAX_ENTRIES) {
    entries.sort(([, left], [, right]) => right.fetchedAt - left.fetchedAt);
    entries.length = FAVORITE_DETAIL_CACHE_MAX_ENTRIES;
  }

  const nextMap = Object.fromEntries(entries);
  const storage = getSafeLocalStorage();
  if (!storage) {
    memoryDetailCache.clear();
    for (const [key, value] of entries) {
      memoryDetailCache.set(key, value);
    }
    return;
  }

  try {
    storage.setItem(FAVORITE_DETAIL_CACHE_STORAGE_KEY, JSON.stringify(nextMap));
  } catch {
    memoryDetailCache.clear();
    for (const [key, value] of entries) {
      memoryDetailCache.set(key, value);
    }
  }
}

function buildFavoriteContentKeys(fav: FavoriteLike): Set<string> {
  const keys = new Set<string>();
  const primaryTitle = fav.search_title?.trim() || fav.title?.trim() || '';
  if (primaryTitle) {
    keys.add(
      buildWatchProgressContentKey({ title: primaryTitle, year: fav.year })
    );
  }
  const title = fav.title?.trim() || '';
  if (title) {
    keys.add(buildWatchProgressContentKey({ title, year: fav.year }));
  }
  return keys;
}

function recordMatchesContentKeys(
  key: string,
  record: PlayRecord,
  favoriteContentKeys: Set<string>
): boolean {
  if (favoriteContentKeys.size === 0) {
    return false;
  }

  const parsed = parseWatchProgressStorageKey(key);
  if (parsed && favoriteContentKeys.has(parsed.contentKey)) {
    return true;
  }

  const candidateTitles = [record.search_title, record.title];
  for (const rawTitle of candidateTitles) {
    const title = rawTitle?.trim();
    if (!title) {
      continue;
    }
    const contentKey = buildWatchProgressContentKey({
      title,
      year: record.year,
    });
    if (favoriteContentKeys.has(contentKey)) {
      return true;
    }
  }

  return false;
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
  let maxWatchedEpisode = 0;
  let latestEpisode: number | undefined;
  let latestSaveTime = -Infinity;
  let latestPlayTime = -Infinity;
  let latestTotalEpisodes = normalizeNonNegativeInt(fav.total_episodes);

  if (!allPlayRecords) {
    return {
      maxWatchedEpisode,
      latestEpisode,
      latestTotalEpisodes,
    };
  }

  const favoriteContentKeys = buildFavoriteContentKeys(fav);

  for (const [key, record] of Object.entries(allPlayRecords)) {
    if (!record) {
      continue;
    }

    const isMatched =
      key === favKey ||
      recordMatchesContentKeys(key, record, favoriteContentKeys);

    if (!isMatched) {
      continue;
    }

    latestTotalEpisodes = Math.max(
      latestTotalEpisodes,
      normalizeNonNegativeInt(record.total_episodes)
    );

    const episode = normalizePositiveEpisode(record.index);
    if (episode <= 0) {
      continue;
    }

    if (episode > maxWatchedEpisode) {
      maxWatchedEpisode = episode;
    }

    const saveTime =
      typeof record.save_time === 'number' && Number.isFinite(record.save_time)
        ? record.save_time
        : 0;
    const playTime =
      typeof record.play_time === 'number' && Number.isFinite(record.play_time)
        ? record.play_time
        : 0;

    const isNewer =
      latestEpisode === undefined ||
      saveTime > latestSaveTime ||
      (saveTime === latestSaveTime && playTime > latestPlayTime) ||
      (saveTime === latestSaveTime &&
        playTime === latestPlayTime &&
        episode > latestEpisode);

    if (isNewer) {
      latestEpisode = episode;
      latestSaveTime = saveTime;
      latestPlayTime = playTime;
    }
  }

  return {
    maxWatchedEpisode,
    latestEpisode,
    latestTotalEpisodes,
  };
}

/**
 * Noise-free update badge calculation with movie exclusion, regression guard,
 * watched-progress catchup, and first-rollout baseline protection.
 */
export function computeFavoriteUpdateBadge({
  favKey,
  fav,
  maxWatchedEpisode,
  fetchedEpisodes,
}: ComputeFavoriteUpdateBadgeInput): FavoriteUpdateBadge | null {
  const storedEpisodes = normalizeNonNegativeInt(fav.total_episodes);
  const fetched = normalizeNonNegativeInt(fetchedEpisodes);
  const effectiveLatest = Math.max(storedEpisodes, fetched);

  // Movies / single-episode titles never show an update badge.
  if (effectiveLatest <= 1) {
    return null;
  }

  const watched = normalizePositiveEpisode(maxWatchedEpisode);
  if (watched > 0) {
    if (effectiveLatest <= watched) {
      return null;
    }
    const newCount = effectiveLatest - watched;
    return {
      kind: 'unwatched-new',
      newCount,
      latestEpisodes: effectiveLatest,
      badgeText: `新 +${newCount} 集`,
      ariaLabel: `有 ${newCount} 集未看，更新至第 ${effectiveLatest} 集`,
    };
  }

  // Unwatched series: compare against stored baseline with first-rollout protection.
  if (!favKey) {
    return null;
  }

  const baselines = readBaselinesMap();
  const baseline = normalizeNonNegativeInt(baselines[favKey]);
  if (baseline <= 0) {
    baselines[favKey] = effectiveLatest;
    writeBaselinesMap(baselines);
    return null;
  }

  if (effectiveLatest <= baseline) {
    return null;
  }

  const newCount = effectiveLatest - baseline;
  return {
    kind: 'updated',
    newCount,
    latestEpisodes: effectiveLatest,
    badgeText: `更新至 ${effectiveLatest} 集`,
    ariaLabel: `新增 ${newCount} 集，更新至第 ${effectiveLatest} 集`,
  };
}

/**
 * Advances the stored baseline for an unwatched favorite when the user opens it.
 */
export function markFavoriteUpdateSeen(
  favKey: string,
  latestEpisodes: number
): void {
  const normalized = normalizeNonNegativeInt(latestEpisodes);
  if (!favKey || normalized <= 0) {
    return;
  }
  const baselines = readBaselinesMap();
  const existing = normalizeNonNegativeInt(baselines[favKey]);
  if (normalized > existing) {
    baselines[favKey] = normalized;
    writeBaselinesMap(baselines);
  }
}

export function getCachedFavoriteEpisodes(
  favKey: string,
  options?: { now?: () => number; ttlMs?: number }
): number | null {
  if (!favKey) {
    return null;
  }
  const nowMs = (options?.now ?? Date.now)();
  const ttlMs = options?.ttlMs ?? FAVORITE_DETAIL_CACHE_TTL_MS;
  const cache = readDetailCacheMap(nowMs, ttlMs);
  return cache[favKey]?.totalEpisodes ?? null;
}

function createLinkedTimeoutSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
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

  if (!controller.signal.aborted && timeoutMs > 0) {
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

/**
 * Low-concurrency on-demand refresh of multi-episode favorites via `/api/detail`
 * backed by a 30-minute localStorage TTL cache.
 */
export async function refreshFavoriteEpisodes(
  candidates: readonly FavoriteRefreshCandidate[],
  options: RefreshFavoriteEpisodesOptions = {}
): Promise<Record<string, number>> {
  const {
    signal,
    concurrency = FAVORITE_REFRESH_MAX_CONCURRENCY,
    maxItems = FAVORITE_REFRESH_MAX_ITEMS,
    timeoutMs = FAVORITE_REFRESH_TIMEOUT_MS,
    ttlMs = FAVORITE_DETAIL_CACHE_TTL_MS,
    now = Date.now,
    fetchImpl,
    onResult,
  } = options;

  if (signal?.aborted) {
    return {};
  }

  const cappedLimit = Math.max(
    0,
    Math.min(Math.floor(maxItems), FAVORITE_REFRESH_MAX_ITEMS)
  );
  if (cappedLimit === 0) {
    return {};
  }

  const deduped: Array<{ favKey: string; source: string; id: string }> = [];
  const seen = new Set<string>();
  for (const item of candidates) {
    if (deduped.length >= cappedLimit) {
      break;
    }
    if (normalizeNonNegativeInt(item.episodes) <= 1) {
      continue;
    }
    const source = item.source?.trim();
    const id = item.id?.trim();
    if (!source || !id) {
      continue;
    }
    const favKey = item.favKey || `${source}+${id}`;
    if (seen.has(favKey)) {
      continue;
    }
    seen.add(favKey);
    deduped.push({ favKey, source, id });
  }

  if (deduped.length === 0) {
    return {};
  }

  const results: Record<string, number> = {};
  const cache = readDetailCacheMap(now(), ttlMs);
  const toFetch: Array<{ favKey: string; source: string; id: string }> = [];

  for (const item of deduped) {
    const cached = cache[item.favKey];
    if (cached && cached.totalEpisodes > 0) {
      results[item.favKey] = cached.totalEpisodes;
      onResult?.(item.favKey, cached.totalEpisodes);
    } else {
      toFetch.push(item);
    }
  }

  if (toFetch.length === 0 || signal?.aborted) {
    return results;
  }

  const resolvedFetch =
    fetchImpl ??
    (typeof globalThis.fetch === 'function' ? globalThis.fetch : null);
  if (!resolvedFetch) {
    return results;
  }

  const safeConcurrency = Math.max(
    1,
    Math.min(Math.floor(concurrency), FAVORITE_REFRESH_MAX_CONCURRENCY)
  );
  const workerCount = Math.min(safeConcurrency, toFetch.length);
  let nextIndex = 0;

  const runWorker = async () => {
    while (nextIndex < toFetch.length && !signal?.aborted) {
      const current = toFetch[nextIndex];
      nextIndex += 1;

      const { signal: requestSignal, cleanup } = createLinkedTimeoutSignal(
        timeoutMs,
        signal
      );

      try {
        const url = `/api/detail?source=${encodeURIComponent(
          current.source
        )}&id=${encodeURIComponent(current.id)}`;
        const response = await resolvedFetch(url, { signal: requestSignal });
        if (!response.ok || signal?.aborted) {
          continue;
        }
        const payload = (await response.json()) as {
          episodes?: unknown;
        } | null;
        const episodes = payload?.episodes;
        const totalEpisodes = Array.isArray(episodes) ? episodes.length : 0;
        if (totalEpisodes > 0 && !signal?.aborted) {
          writeDetailCacheEntry(current.favKey, totalEpisodes, now(), ttlMs);
          results[current.favKey] = totalEpisodes;
          onResult?.(current.favKey, totalEpisodes);
        }
      } catch {
        // Swallow individual fetch/parse/abort errors gracefully.
      } finally {
        cleanup();
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}
