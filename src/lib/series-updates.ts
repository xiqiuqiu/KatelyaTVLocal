import type { Favorite, PlayRecord } from '@/lib/db.client';
import { classifyEpisodeWatchRecord } from '@/lib/episode-watch-status';
import {
  buildWatchProgressContentKey,
  parseWatchProgressStorageKey,
} from '@/lib/watch-progress';

export const SERIES_UPDATE_BASELINES_STORAGE_KEY =
  'katelyatv_favorite_update_baselines_v1';
export const SERIES_DETAIL_CACHE_STORAGE_KEY =
  'katelyatv_favorite_detail_cache_v1';
export const SERIES_UPDATES_CHANGED_EVENT = 'katelyatv:series-updates-changed';

export const SERIES_DETAIL_CACHE_TTL_MS = 30 * 60 * 1000;
export const SERIES_DETAIL_CACHE_MAX_ENTRIES = 200;
export const SERIES_BASELINE_MAX_ENTRIES = 500;
export const SERIES_REFRESH_MAX_ITEMS = 24;
export const SERIES_REFRESH_MAX_CONCURRENCY = 3;
export const SERIES_REFRESH_TIMEOUT_MS = 6000;

const CONTENT_KEY_BASELINE_PREFIX = 'ck:';

export interface SeriesIdentity {
  routeKey?: string;
  contentKey?: string;
  title?: string;
  search_title?: string;
  year?: string;
}

export type SeriesLike = Pick<Favorite, 'title' | 'year' | 'total_episodes'> & {
  search_title?: string;
};

export interface SeriesWatchSummary {
  maxWatchedEpisode: number;
  latestEpisode?: number;
  latestRecord?: PlayRecord;
  maxEpisodeRecord?: PlayRecord;
  latestTotalEpisodes: number;
}

export type SeriesUpdateBadgeKind = 'updated';

export interface SeriesUpdateBadge {
  kind: SeriesUpdateBadgeKind;
  newCount: number;
  latestEpisodes: number;
  badgeText: string;
  ariaLabel: string;
  /**
   * User-approved ADR 0009 addendum (2B): when the user already finished the
   * previous frontier episode (`watched`) and newer episodes arrived, navigate
   * straight to `maxWatchedEpisode + 1`.
   */
  targetEpisode?: number;
}

export interface ComputeSeriesUpdateBadgeInput extends SeriesIdentity {
  storedTotalEpisodes: number;
  fetchedEpisodes?: number | null;
  maxWatchedEpisode: number;
  latestRecord?: Pick<PlayRecord, 'index' | 'play_time' | 'total_time'> | null;
  maxEpisodeRecord?: Pick<
    PlayRecord,
    'index' | 'play_time' | 'total_time'
  > | null;
}

export interface SeriesDetailCacheEntry {
  totalEpisodes: number;
  fetchedAt: number;
  contentKey?: string;
}

export interface SeriesRefreshCandidate {
  routeKey?: string;
  favKey?: string;
  contentKey?: string;
  source: string;
  id: string;
  episodes: number;
}

export interface RefreshSeriesEpisodesOptions {
  signal?: AbortSignal;
  concurrency?: number;
  maxItems?: number;
  timeoutMs?: number;
  ttlMs?: number;
  now?: () => number;
  fetchImpl?: typeof fetch;
  onResult?: (
    routeKey: string,
    totalEpisodes: number,
    contentKey?: string
  ) => void;
}

const memoryBaselines = new Map<string, number>();
const memoryDetailCache = new Map<string, SeriesDetailCacheEntry>();
const inFlightDetailFetches = new Map<string, Promise<number | null>>();

function normalizePositiveInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  const floored = Math.floor(value);
  return floored > 0 ? floored : 0;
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

export function emitSeriesUpdatesChanged(): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.dispatchEvent(new CustomEvent(SERIES_UPDATES_CHANGED_EVENT));
  } catch {
    // Ignore dispatch errors in restricted environments.
  }
}

export function subscribeToSeriesUpdates(listener: () => void): () => void {
  if (typeof window === 'undefined') {
    return () => undefined;
  }
  const handler = () => listener();
  window.addEventListener(SERIES_UPDATES_CHANGED_EVENT, handler);
  return () => {
    window.removeEventListener(SERIES_UPDATES_CHANGED_EVENT, handler);
  };
}

export function resolveSeriesContentKey(identity: SeriesIdentity): string {
  const explicit = identity.contentKey?.trim();
  if (explicit) {
    return explicit;
  }
  const primaryTitle =
    identity.search_title?.trim() || identity.title?.trim() || '';
  if (primaryTitle) {
    return buildWatchProgressContentKey({
      title: primaryTitle,
      year: identity.year,
    });
  }
  return '';
}

function getBaselineStorageKeys(identity: SeriesIdentity): {
  primaryKey: string;
  legacyKey: string;
} {
  const contentKey = resolveSeriesContentKey(identity);
  const legacyKey = identity.routeKey?.trim() || '';
  const primaryKey = contentKey
    ? `${CONTENT_KEY_BASELINE_PREFIX}${contentKey}`
    : legacyKey;
  return { primaryKey, legacyKey };
}

function readBaselinesMap(): Record<string, number> {
  const storage = getSafeLocalStorage();
  if (!storage) {
    return Object.fromEntries(memoryBaselines.entries());
  }

  try {
    const raw = storage.getItem(SERIES_UPDATE_BASELINES_STORAGE_KEY);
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
      const normalized = normalizePositiveInt(value);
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
    ([key, value]) => Boolean(key) && normalizePositiveInt(value) > 0
  );
  const trimmedEntries =
    entries.length > SERIES_BASELINE_MAX_ENTRIES
      ? entries.slice(entries.length - SERIES_BASELINE_MAX_ENTRIES)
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
      SERIES_UPDATE_BASELINES_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(trimmedEntries))
    );
  } catch {
    memoryBaselines.clear();
    for (const [key, value] of trimmedEntries) {
      memoryBaselines.set(key, value);
    }
  }
}

function readBaselineForIdentity(
  baselines: Record<string, number>,
  identity: SeriesIdentity
): number {
  const { primaryKey, legacyKey } = getBaselineStorageKeys(identity);
  const primaryVal = primaryKey
    ? normalizePositiveInt(baselines[primaryKey])
    : 0;
  const legacyVal = legacyKey ? normalizePositiveInt(baselines[legacyKey]) : 0;
  return Math.max(primaryVal, legacyVal);
}

/**
 * Seeds a baseline ONLY if no baseline has been recorded yet for this series.
 * Called before live `/api/detail` fetches return so brand-new devices can
 * still detect upstream episode growth (`fetched > storedTotal`) without
 * overwriting an older lower baseline that protects against backend cron updates.
 */
export function seedSeriesUpdateBaseline(
  identity: SeriesIdentity,
  storedTotalEpisodes: number
): void {
  const normalized = normalizePositiveInt(storedTotalEpisodes);
  if (normalized <= 1) {
    return;
  }
  const { primaryKey } = getBaselineStorageKeys(identity);
  if (!primaryKey) {
    return;
  }

  const baselines = readBaselinesMap();
  const existing = readBaselineForIdentity(baselines, identity);
  if (existing > 0) {
    // Migrate legacy routeKey baseline into canonical contentKey slot if missing.
    if (normalizePositiveInt(baselines[primaryKey]) < existing) {
      baselines[primaryKey] = existing;
      writeBaselinesMap(baselines);
    }
    return;
  }

  baselines[primaryKey] = normalized;
  writeBaselinesMap(baselines);
}

/**
 * Monotonically advances the seen baseline for a series (used when clicking an
 * updated card or when `/play` resolves/saves progress). Never regresses.
 */
export function markSeriesUpdateSeen(
  identity: SeriesIdentity | string,
  latestEpisodes: number
): void {
  const normalized = normalizePositiveInt(latestEpisodes);
  if (normalized <= 0) {
    return;
  }
  const resolvedIdentity: SeriesIdentity =
    typeof identity === 'string' ? { routeKey: identity } : identity;
  const { primaryKey, legacyKey } = getBaselineStorageKeys(resolvedIdentity);
  if (!primaryKey && !legacyKey) {
    return;
  }

  const baselines = readBaselinesMap();
  const existing = readBaselineForIdentity(baselines, resolvedIdentity);
  const nextValue = Math.max(existing, normalized);

  let changed = false;
  if (primaryKey && normalizePositiveInt(baselines[primaryKey]) < nextValue) {
    baselines[primaryKey] = nextValue;
    changed = true;
  }
  if (
    legacyKey &&
    legacyKey !== primaryKey &&
    normalizePositiveInt(baselines[legacyKey]) > 0 &&
    normalizePositiveInt(baselines[legacyKey]) < nextValue
  ) {
    baselines[legacyKey] = nextValue;
    changed = true;
  }

  if (changed) {
    writeBaselinesMap(baselines);
    emitSeriesUpdatesChanged();
  }
}

function readDetailCacheMap(
  nowMs: number,
  ttlMs: number
): Record<string, SeriesDetailCacheEntry> {
  const filterEntries = (
    source: Array<[string, unknown]>
  ): Record<string, SeriesDetailCacheEntry> => {
    const valid: Record<string, SeriesDetailCacheEntry> = {};
    for (const [key, rawEntry] of source) {
      if (!key || !rawEntry || typeof rawEntry !== 'object') {
        continue;
      }
      const entry = rawEntry as Partial<SeriesDetailCacheEntry>;
      const totalEpisodes = normalizePositiveInt(entry.totalEpisodes);
      const fetchedAt =
        typeof entry.fetchedAt === 'number' && Number.isFinite(entry.fetchedAt)
          ? entry.fetchedAt
          : 0;
      if (totalEpisodes > 0 && fetchedAt > 0 && nowMs - fetchedAt < ttlMs) {
        valid[key] = {
          totalEpisodes,
          fetchedAt,
          ...(typeof entry.contentKey === 'string' && entry.contentKey
            ? { contentKey: entry.contentKey }
            : {}),
        };
      }
    }
    return valid;
  };

  const storage = getSafeLocalStorage();
  if (!storage) {
    return filterEntries(Array.from(memoryDetailCache.entries()));
  }

  try {
    const raw = storage.getItem(SERIES_DETAIL_CACHE_STORAGE_KEY);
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
  routeKey: string,
  totalEpisodes: number,
  fetchedAt: number,
  ttlMs: number,
  contentKey?: string
): void {
  const normalizedEpisodes = normalizePositiveInt(totalEpisodes);
  if (!routeKey || normalizedEpisodes <= 0) {
    return;
  }

  const current = readDetailCacheMap(fetchedAt, ttlMs);
  current[routeKey] = {
    totalEpisodes: normalizedEpisodes,
    fetchedAt,
    ...(contentKey ? { contentKey } : {}),
  };

  const entries = Object.entries(current);
  if (entries.length > SERIES_DETAIL_CACHE_MAX_ENTRIES) {
    entries.sort(([, left], [, right]) => right.fetchedAt - left.fetchedAt);
    entries.length = SERIES_DETAIL_CACHE_MAX_ENTRIES;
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
    storage.setItem(SERIES_DETAIL_CACHE_STORAGE_KEY, JSON.stringify(nextMap));
  } catch {
    memoryDetailCache.clear();
    for (const [key, value] of entries) {
      memoryDetailCache.set(key, value);
    }
  }
}

export function getCachedSeriesEpisodes(
  identity: SeriesIdentity | string,
  options?: { now?: () => number; ttlMs?: number }
): number | null {
  const nowMs = (options?.now ?? Date.now)();
  const ttlMs = options?.ttlMs ?? SERIES_DETAIL_CACHE_TTL_MS;
  const cache = readDetailCacheMap(nowMs, ttlMs);

  const resolvedIdentity: SeriesIdentity =
    typeof identity === 'string' ? { routeKey: identity } : identity;
  const routeKey = resolvedIdentity.routeKey?.trim() || '';
  const contentKey = resolveSeriesContentKey(resolvedIdentity);

  let best = routeKey
    ? normalizePositiveInt(cache[routeKey]?.totalEpisodes)
    : 0;

  if (contentKey) {
    for (const entry of Object.values(cache)) {
      if (entry.contentKey === contentKey) {
        best = Math.max(best, normalizePositiveInt(entry.totalEpisodes));
      }
    }
  }

  return best > 0 ? best : null;
}

function buildIdentityContentKeys(identity: SeriesIdentity): Set<string> {
  const keys = new Set<string>();
  const explicit = identity.contentKey?.trim();
  if (explicit) {
    keys.add(explicit);
  }
  const primaryTitle =
    identity.search_title?.trim() || identity.title?.trim() || '';
  if (primaryTitle) {
    keys.add(
      buildWatchProgressContentKey({ title: primaryTitle, year: identity.year })
    );
  }
  const title = identity.title?.trim() || '';
  if (title) {
    keys.add(buildWatchProgressContentKey({ title, year: identity.year }));
  }
  return keys;
}

function recordMatchesContentKeys(
  key: string,
  record: PlayRecord,
  contentKeys: Set<string>
): boolean {
  if (contentKeys.size === 0) {
    return false;
  }

  const parsed = parseWatchProgressStorageKey(key);
  if (parsed && contentKeys.has(parsed.contentKey)) {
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
    if (contentKeys.has(contentKey)) {
      return true;
    }
  }

  return false;
}

function isRecordNewer(
  candidate: PlayRecord,
  current: PlayRecord | undefined
): boolean {
  if (!current) {
    return true;
  }
  const candSave = Number.isFinite(candidate.save_time)
    ? candidate.save_time
    : 0;
  const currSave = Number.isFinite(current.save_time) ? current.save_time : 0;
  if (candSave !== currSave) {
    return candSave > currSave;
  }
  const candPlay = Number.isFinite(candidate.play_time)
    ? candidate.play_time
    : 0;
  const currPlay = Number.isFinite(current.play_time) ? current.play_time : 0;
  if (candPlay !== currPlay) {
    return candPlay > currPlay;
  }
  return (
    normalizePositiveInt(candidate.index) > normalizePositiveInt(current.index)
  );
}

/**
 * Matches direct `routeKey`, `wp:contentKey#episodeIndex`, and cross-source
 * legacy play records for a series.
 */
export function resolveSeriesWatchSummary(
  identity: SeriesIdentity & { storedTotalEpisodes?: number },
  allPlayRecords: Record<string, PlayRecord>
): SeriesWatchSummary {
  let maxWatchedEpisode = 0;
  let latestEpisode: number | undefined;
  let latestRecord: PlayRecord | undefined;
  let maxEpisodeRecord: PlayRecord | undefined;
  let latestTotalEpisodes = normalizePositiveInt(identity.storedTotalEpisodes);

  if (!allPlayRecords) {
    return {
      maxWatchedEpisode,
      latestEpisode,
      latestRecord,
      maxEpisodeRecord,
      latestTotalEpisodes,
    };
  }

  const contentKeys = buildIdentityContentKeys(identity);
  const directKey = identity.routeKey?.trim() || '';

  for (const [key, record] of Object.entries(allPlayRecords)) {
    if (!record) {
      continue;
    }

    const isMatched =
      (directKey !== '' && key === directKey) ||
      recordMatchesContentKeys(key, record, contentKeys);

    if (!isMatched) {
      continue;
    }

    latestTotalEpisodes = Math.max(
      latestTotalEpisodes,
      normalizePositiveInt(record.total_episodes)
    );

    const episode = normalizePositiveInt(record.index);
    if (episode <= 0) {
      continue;
    }

    if (episode > maxWatchedEpisode) {
      maxWatchedEpisode = episode;
      maxEpisodeRecord = record;
    } else if (
      episode === maxWatchedEpisode &&
      isRecordNewer(record, maxEpisodeRecord)
    ) {
      maxEpisodeRecord = record;
    }

    if (isRecordNewer(record, latestRecord)) {
      latestRecord = record;
      latestEpisode = episode;
    }
  }

  return {
    maxWatchedEpisode,
    latestEpisode,
    latestRecord,
    maxEpisodeRecord,
    latestTotalEpisodes,
  };
}

/**
 * Unified M4 update badge calculation (1A + 2B + 3A):
 * - Movies / single-episode titles never show a badge.
 * - Counts never regress below stored/baseline values.
 * - First rollout initializes baseline from `storedTotalEpisodes` so completed
 *   old shows watched mid-way produce zero false positives.
 * - Triggers iff `effectiveLatest > baseline` AND `effectiveLatest > maxWatchedEpisode`.
 * - Compact badge copy: `新 +N 集` (full `ariaLabel` includes total count).
 * - Under 2B, sets `targetEpisode = maxWatchedEpisode + 1` iff the user was
 *   caught up to the previous frontier (`latestRecord.index === maxWatchedEpisode === baseline`)
 *   and finished that episode (`classifyEpisodeWatchRecord === 'watched'`).
 */
export function computeSeriesUpdateBadge(
  input: ComputeSeriesUpdateBadgeInput
): SeriesUpdateBadge | null {
  const stored = normalizePositiveInt(input.storedTotalEpisodes);
  const fetched = normalizePositiveInt(input.fetchedEpisodes);
  const effectiveLatest = Math.max(stored, fetched);

  if (effectiveLatest <= 1) {
    return null;
  }

  const { primaryKey } = getBaselineStorageKeys(input);
  if (!primaryKey) {
    return null;
  }

  const baselines = readBaselinesMap();
  let baseline = readBaselineForIdentity(baselines, input);

  if (baseline <= 0) {
    // Seed from storedTotalEpisodes when available so a new device can still
    // detect live upstream growth (`fetched > stored`) on its first refresh.
    const seedValue = stored > 0 ? stored : effectiveLatest;
    baselines[primaryKey] = seedValue;
    writeBaselinesMap(baselines);
    baseline = seedValue;
  } else if (normalizePositiveInt(baselines[primaryKey]) < baseline) {
    baselines[primaryKey] = baseline;
    writeBaselinesMap(baselines);
  }

  const watched = normalizePositiveInt(input.maxWatchedEpisode);
  if (effectiveLatest <= baseline || effectiveLatest <= watched) {
    return null;
  }

  const deltaFromBaseline = effectiveLatest - baseline;
  const deltaFromWatched =
    watched > 0 ? effectiveLatest - watched : deltaFromBaseline;
  const newCount = Math.min(deltaFromBaseline, deltaFromWatched);
  if (newCount <= 0) {
    return null;
  }

  let targetEpisode: number | undefined;
  const frontierRecord = input.latestRecord ?? input.maxEpisodeRecord;
  if (
    watched > 0 &&
    watched === baseline &&
    frontierRecord &&
    normalizePositiveInt(frontierRecord.index) === watched &&
    classifyEpisodeWatchRecord(frontierRecord).state === 'watched' &&
    watched + 1 <= effectiveLatest
  ) {
    targetEpisode = watched + 1;
  }

  return {
    kind: 'updated',
    newCount,
    latestEpisodes: effectiveLatest,
    badgeText: `新 +${newCount} 集`,
    ariaLabel: `新增 ${newCount} 集，更新至第 ${effectiveLatest} 集`,
    ...(targetEpisode !== undefined ? { targetEpisode } : {}),
  };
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
 * Schedules a non-urgent background task after first paint using
 * `requestIdleCallback` with a bounded `setTimeout` fallback.
 */
export function scheduleIdleTask(
  task: () => void,
  fallbackDelayMs = 800
): () => void {
  if (typeof window === 'undefined') {
    return () => undefined;
  }

  const win = window as Window & {
    requestIdleCallback?: (
      cb: () => void,
      options?: { timeout?: number }
    ) => number;
    cancelIdleCallback?: (id: number) => void;
  };

  if (typeof win.requestIdleCallback === 'function') {
    const id = win.requestIdleCallback(task, { timeout: fallbackDelayMs });
    return () => {
      win.cancelIdleCallback?.(id);
    };
  }

  const timerId = window.setTimeout(task, fallbackDelayMs);
  return () => {
    window.clearTimeout(timerId);
  };
}

/**
 * Shared low-concurrency `/api/detail` episode refresher backed by a 30-minute
 * localStorage TTL cache and in-flight singleflight deduplication across Home,
 * Favorites, and History.
 */
export async function refreshSeriesEpisodes(
  candidates: readonly SeriesRefreshCandidate[],
  options: RefreshSeriesEpisodesOptions = {}
): Promise<Record<string, number>> {
  const {
    signal,
    concurrency = SERIES_REFRESH_MAX_CONCURRENCY,
    maxItems = SERIES_REFRESH_MAX_ITEMS,
    timeoutMs = SERIES_REFRESH_TIMEOUT_MS,
    ttlMs = SERIES_DETAIL_CACHE_TTL_MS,
    now = Date.now,
    fetchImpl,
    onResult,
  } = options;

  if (signal?.aborted) {
    return {};
  }

  const cappedLimit = Math.max(
    0,
    Math.min(Math.floor(maxItems), SERIES_REFRESH_MAX_ITEMS)
  );
  if (cappedLimit === 0) {
    return {};
  }

  const deduped: Array<{
    routeKey: string;
    contentKey?: string;
    source: string;
    id: string;
  }> = [];
  const seen = new Set<string>();

  for (const item of candidates) {
    if (deduped.length >= cappedLimit) {
      break;
    }
    if (normalizePositiveInt(item.episodes) <= 1) {
      continue;
    }
    const source = item.source?.trim();
    const id = item.id?.trim();
    if (!source || !id) {
      continue;
    }
    const routeKey = item.routeKey || item.favKey || `${source}+${id}`;
    if (seen.has(routeKey)) {
      continue;
    }
    seen.add(routeKey);
    deduped.push({
      routeKey,
      contentKey: item.contentKey?.trim() || undefined,
      source,
      id,
    });
  }

  if (deduped.length === 0) {
    return {};
  }

  const results: Record<string, number> = {};
  const cache = readDetailCacheMap(now(), ttlMs);
  const toFetch: typeof deduped = [];

  for (const item of deduped) {
    const cached = cache[item.routeKey];
    if (cached && cached.totalEpisodes > 0) {
      // Backfill contentKey onto legacy cache entries if missing.
      if (item.contentKey && !cached.contentKey) {
        writeDetailCacheEntry(
          item.routeKey,
          cached.totalEpisodes,
          cached.fetchedAt,
          ttlMs,
          item.contentKey
        );
      }
      results[item.routeKey] = cached.totalEpisodes;
      onResult?.(item.routeKey, cached.totalEpisodes, item.contentKey);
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

  const useSingleflight = !fetchImpl;

  const fetchSingle = async (item: {
    routeKey: string;
    contentKey?: string;
    source: string;
    id: string;
  }): Promise<number | null> => {
    const { signal: requestSignal, cleanup } = createLinkedTimeoutSignal(
      timeoutMs,
      useSingleflight ? undefined : signal
    );
    try {
      const url = `/api/detail?source=${encodeURIComponent(
        item.source
      )}&id=${encodeURIComponent(item.id)}`;
      const response = await resolvedFetch(url, { signal: requestSignal });
      if (!response.ok) {
        return null;
      }
      const payload = (await response.json()) as {
        episodes?: unknown;
      } | null;
      const episodes = payload?.episodes;
      const totalEpisodes = Array.isArray(episodes) ? episodes.length : 0;
      if (totalEpisodes > 0) {
        writeDetailCacheEntry(
          item.routeKey,
          totalEpisodes,
          now(),
          ttlMs,
          item.contentKey
        );
        return totalEpisodes;
      }
      return null;
    } catch {
      return null;
    } finally {
      cleanup();
    }
  };

  const safeConcurrency = Math.max(
    1,
    Math.min(Math.floor(concurrency), SERIES_REFRESH_MAX_CONCURRENCY)
  );
  const workerCount = Math.min(safeConcurrency, toFetch.length);
  let nextIndex = 0;

  const runWorker = async () => {
    while (nextIndex < toFetch.length && !signal?.aborted) {
      const current = toFetch[nextIndex];
      nextIndex += 1;

      if (!useSingleflight) {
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
            writeDetailCacheEntry(
              current.routeKey,
              totalEpisodes,
              now(),
              ttlMs,
              current.contentKey
            );
            results[current.routeKey] = totalEpisodes;
            onResult?.(current.routeKey, totalEpisodes, current.contentKey);
          }
        } catch {
          // Swallow individual fetch/parse/abort errors gracefully.
        } finally {
          cleanup();
        }
        continue;
      }

      let pending = inFlightDetailFetches.get(current.routeKey);
      if (!pending) {
        pending = fetchSingle(current).finally(() => {
          inFlightDetailFetches.delete(current.routeKey);
        });
        inFlightDetailFetches.set(current.routeKey, pending);
      }

      const totalEpisodes = await pending;
      if (totalEpisodes && totalEpisodes > 0 && !signal?.aborted) {
        results[current.routeKey] = totalEpisodes;
        onResult?.(current.routeKey, totalEpisodes, current.contentKey);
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}
