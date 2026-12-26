import { buildTieredSearchTier1Url } from '@/lib/search-early-return-client';
import { normalizeSourceQuery, SOURCE_DATA_VERSION } from '@/lib/source-query';
import { buildWatchProgressContentKey } from '@/lib/watch-progress';

export const LAUNCH_PREFETCH_TTL_MS = 15_000;

export interface PlayHrefPrefetchTargets {
  detailUrl: string | null;
  tieredTier1Url: string | null;
  playRecordsUrl: string | null;
}

export interface ParsePlayHrefPrefetchTargetsOptions {
  sourceDataVersion?: string;
  storageType?: string;
}

export interface PrefetchPlaybackLaunchOptions {
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
  sourceDataVersion?: string;
  storageType?: string;
}

export interface ConsumePrefetchedLaunchResponseOptions {
  nowMs?: () => number;
}

interface PrefetchEntry {
  key: string;
  url: string;
  generation: number;
  startedAt: number;
  controller: AbortController;
  promise: Promise<Response>;
  handedOff: boolean;
}

const entries = new Map<string, PrefetchEntry>();
let nextGeneration = 0;

function getBaseOrigin(): string {
  const rawOrigin =
    typeof window !== 'undefined' ? window.location?.origin : undefined;
  return rawOrigin && rawOrigin !== 'null' ? rawOrigin : 'http://localhost';
}

function resolveStorageType(storageType?: string): string {
  if (storageType) return storageType;
  if (typeof window !== 'undefined') {
    const runtimeStorageType = (
      window as Window & {
        RUNTIME_CONFIG?: { STORAGE_TYPE?: string };
      }
    ).RUNTIME_CONFIG?.STORAGE_TYPE;
    if (runtimeStorageType) return runtimeStorageType;
  }
  return process.env.STORAGE_TYPE || 'localstorage';
}

function normalizePrefetchCacheKey(url: string): string | null {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;

  const baseOrigin = getBaseOrigin();
  try {
    const parsed = new URL(trimmed, baseOrigin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (
      /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(trimmed) &&
      parsed.origin !== baseOrigin
    ) {
      return null;
    }
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

export function parsePlayHrefPrefetchTargets(
  href: string,
  options?: ParsePlayHrefPrefetchTargetsOptions
): PlayHrefPrefetchTargets {
  const empty: PlayHrefPrefetchTargets = {
    detailUrl: null,
    tieredTier1Url: null,
    playRecordsUrl: null,
  };

  if (!href || typeof href !== 'string') return empty;
  const trimmed = href.trim();
  if (!trimmed) return empty;

  let parsed: URL;
  try {
    parsed = new URL(trimmed, getBaseOrigin());
  } catch {
    return empty;
  }

  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.pathname !== '/play'
  ) {
    return empty;
  }

  const source = parsed.searchParams.get('source') || '';
  const id = parsed.searchParams.get('id') || '';
  const title = parsed.searchParams.get('title') || '';
  const stitle = parsed.searchParams.get('stitle') || '';
  const year = parsed.searchParams.get('year') || '';
  const sourceDataVersion = options?.sourceDataVersion || SOURCE_DATA_VERSION;
  const storageType = resolveStorageType(options?.storageType);

  const detailUrl =
    source && id
      ? `/api/detail?source=${source}&id=${id}&v=${sourceDataVersion}`
      : null;

  const rawSearchTitle = stitle || title;
  const normalizedQuery = normalizeSourceQuery(rawSearchTitle);
  const tieredTier1Url = normalizedQuery
    ? buildTieredSearchTier1Url({
        query: normalizedQuery,
        sourceDataVersion,
      })
    : null;

  let playRecordsUrl: string | null = null;
  if (source && id && rawSearchTitle.trim() && storageType !== 'localstorage') {
    const contentKey = buildWatchProgressContentKey({
      title: rawSearchTitle,
      year,
    });
    if (contentKey) {
      const query = new URLSearchParams({
        contentKey,
        source,
        id,
      });
      playRecordsUrl = `/api/playrecords?${query}`;
    }
  }

  return {
    detailUrl,
    tieredTier1Url,
    playRecordsUrl,
  };
}

export function cancelPlaybackLaunchPrefetch(generation?: number): void {
  for (const [key, entry] of Array.from(entries.entries())) {
    if (generation !== undefined && entry.generation !== generation) {
      continue;
    }
    entries.delete(key);
    if (!entry.handedOff) {
      entry.controller.abort();
    }
  }
}

export function prefetchPlaybackLaunch(
  href: string,
  options?: PrefetchPlaybackLaunchOptions
): number {
  if (typeof window === 'undefined') {
    return 0;
  }

  const fetchImpl =
    options?.fetchImpl ?? (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) {
    return 0;
  }

  const targets = parsePlayHrefPrefetchTargets(href, {
    sourceDataVersion: options?.sourceDataVersion,
    storageType: options?.storageType,
  });
  const urls = [
    targets.detailUrl,
    targets.tieredTier1Url,
    targets.playRecordsUrl,
  ].filter((url): url is string => Boolean(url));

  if (urls.length === 0) {
    return 0;
  }

  cancelPlaybackLaunchPrefetch();
  const generation = ++nextGeneration;
  const nowMs = options?.nowMs ?? Date.now;
  const startedAt = nowMs();

  let launchedCount = 0;
  for (const url of urls) {
    const cacheKey = normalizePrefetchCacheKey(url);
    if (!cacheKey) continue;

    const controller = new AbortController();
    let promise: Promise<Response>;
    try {
      promise = Promise.resolve(fetchImpl(url, { signal: controller.signal }));
    } catch {
      continue;
    }

    const entry: PrefetchEntry = {
      key: cacheKey,
      url,
      generation,
      startedAt,
      controller,
      promise,
      handedOff: false,
    };
    entries.set(cacheKey, entry);
    launchedCount += 1;

    promise.then(
      (response) => {
        if (!entry.handedOff && (!response || !response.ok)) {
          if (entries.get(cacheKey) === entry) {
            entries.delete(cacheKey);
          }
        }
      },
      () => {
        if (!entry.handedOff && entries.get(cacheKey) === entry) {
          entries.delete(cacheKey);
        }
      }
    );
  }

  return launchedCount > 0 ? generation : 0;
}

export function consumePrefetchedLaunchResponse(
  url: string,
  callerSignal?: AbortSignal,
  options?: ConsumePrefetchedLaunchResponseOptions
): Promise<Response> | null {
  if (callerSignal?.aborted) {
    return null;
  }

  const cacheKey = normalizePrefetchCacheKey(url);
  if (!cacheKey) {
    return null;
  }

  const entry = entries.get(cacheKey);
  if (!entry) {
    return null;
  }

  if (entry.handedOff || entry.controller.signal.aborted) {
    entries.delete(cacheKey);
    return null;
  }

  const nowMs = options?.nowMs ?? Date.now;
  if (nowMs() - entry.startedAt > LAUNCH_PREFETCH_TTL_MS) {
    entries.delete(cacheKey);
    entry.controller.abort();
    return null;
  }

  entry.handedOff = true;
  entries.delete(cacheKey);

  if (callerSignal) {
    const onCallerAbort = () => {
      entry.controller.abort();
    };
    callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    entry.promise.then(
      () => {
        callerSignal.removeEventListener('abort', onCallerAbort);
      },
      () => {
        callerSignal.removeEventListener('abort', onCallerAbort);
      }
    );
  }

  return entry.promise;
}

export function resetPlaybackLaunchPrefetchForTests(): void {
  cancelPlaybackLaunchPrefetch();
  entries.clear();
  nextGeneration = 0;
}
