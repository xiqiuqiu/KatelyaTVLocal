export const INTRO_OUTRO_STORAGE_KEY = 'katelya_intro_outro_skip_v1';
export const MAX_INTRO_OUTRO_SECONDS = 600;
export const MIN_CONTENT_BODY_SECONDS = 60;
export const OUTRO_COUNTDOWN_SECONDS = 5;
export const MAX_STORED_SERIES_CONFIGS = 200;

const MIN_OUTRO_START_FLOOR_SECONDS = 30;
const INTRO_RESUME_BYPASS_THRESHOLD_SECONDS = 3;
const INTRO_SKIP_TAIL_TOLERANCE_SECONDS = 1;
const OUTRO_END_ADVANCE_MARGIN_SECONDS = 0.5;
const OUTRO_SEEK_SUPPRESSION_LEAD_SECONDS = 2;

export interface SeriesIntroOutroConfig {
  enabled: boolean;
  introSec: number;
  outroSec: number;
  updatedAt: number;
}

export type SeriesIntroOutroConfigInput = Omit<
  SeriesIntroOutroConfig,
  'updatedAt'
> & {
  updatedAt?: number;
};

export interface ShouldAutoSkipIntroParams {
  isMultiEpisode: boolean;
  config: SeriesIntroOutroConfig | null | undefined;
  currentTime: number;
  duration: number;
  initialResumeTime?: number | null;
  alreadyHandledForEpisode: boolean;
  userSuppressedForEpisode: boolean;
  isPaused: boolean;
  isSeeking: boolean;
}

export interface ShouldAutoSkipIntroResult {
  shouldSkip: boolean;
  targetTime: number | null;
}

export type OutroSkipStatus = 'inactive' | 'paused' | 'counting' | 'advance';

export interface EvaluateOutroSkipStateParams {
  hasNextEpisode: boolean;
  outroStartSec: number | undefined;
  currentTime: number;
  duration: number;
  isPaused: boolean;
  isSeeking: boolean;
  userCancelledForEpisode: boolean;
  countdownStartedAtMs: number | null;
  nowMs: number;
  countdownSeconds?: number;
}

export interface EvaluateOutroSkipStateResult {
  status: OutroSkipStatus;
  remainingSeconds: number;
  countdownStartedAtMs: number | null;
}

export interface IsSeekBackIntoSuppressedZoneParams {
  targetTime: number;
  introSec: number;
  outroStartSec: number | undefined;
  /**
   * Optional playback position immediately before the manual seek.
   * When seeking backward from at or after `outroStartSec` to before
   * `outroStartSec`, outro skip is also suppressed for this episode.
   */
  previousTime?: number | null;
  /**
   * Optional flag indicating the outro countdown was active when the user
   * manually sought. Seeking backward while the countdown is active suppresses
   * outro skip for the remainder of the episode.
   */
  wasOutroCountdownActive?: boolean;
}

export interface SeekSuppressionResult {
  suppressIntro: boolean;
  suppressOutro: boolean;
}

function clampSeconds(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(MAX_INTRO_OUTRO_SECONDS, Math.max(0, Math.round(value)));
}

function normalizeContentKey(contentKey: string): string {
  return typeof contentKey === 'string' ? contentKey.trim() : '';
}

function getStorageSafe(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    return window.localStorage;
  } catch {
    return null;
  }
}

export function normalizeSeriesIntroOutroConfig(
  raw: unknown
): SeriesIntroOutroConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }

  const record = raw as Record<string, unknown>;
  if (typeof record.enabled !== 'boolean') {
    return null;
  }
  if (
    typeof record.introSec !== 'number' ||
    !Number.isFinite(record.introSec)
  ) {
    return null;
  }
  if (
    typeof record.outroSec !== 'number' ||
    !Number.isFinite(record.outroSec)
  ) {
    return null;
  }

  const updatedAt =
    typeof record.updatedAt === 'number' &&
    Number.isFinite(record.updatedAt) &&
    record.updatedAt >= 0
      ? Math.floor(record.updatedAt)
      : 0;

  return {
    enabled: record.enabled,
    introSec: clampSeconds(record.introSec),
    outroSec: clampSeconds(record.outroSec),
    updatedAt,
  };
}

function readStoreMap(
  storage: Storage
): Record<string, SeriesIntroOutroConfig> {
  try {
    const rawText = storage.getItem(INTRO_OUTRO_STORAGE_KEY);
    if (!rawText) {
      return {};
    }
    const parsed: unknown = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }

    const result: Record<string, SeriesIntroOutroConfig> = {};
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>
    )) {
      const normalizedKey = normalizeContentKey(key);
      if (!normalizedKey) {
        continue;
      }
      const normalized = normalizeSeriesIntroOutroConfig(value);
      if (normalized) {
        result[normalizedKey] = normalized;
      }
    }
    return result;
  } catch {
    return {};
  }
}

function pruneStoreMapLRU(
  store: Record<string, SeriesIntroOutroConfig>,
  maxEntries: number,
  protectedKey?: string
): Record<string, SeriesIntroOutroConfig> {
  const entries = Object.entries(store);
  if (entries.length <= maxEntries) {
    return store;
  }

  entries.sort((left, right) => {
    const timeDiff = right[1].updatedAt - left[1].updatedAt;
    if (timeDiff !== 0) {
      return timeDiff;
    }
    if (protectedKey) {
      if (left[0] === protectedKey) {
        return -1;
      }
      if (right[0] === protectedKey) {
        return 1;
      }
    }
    return 0;
  });

  const pruned: Record<string, SeriesIntroOutroConfig> = {};
  for (let i = 0; i < Math.min(maxEntries, entries.length); i += 1) {
    const [key, config] = entries[i];
    pruned[key] = config;
  }
  return pruned;
}

function persistStoreMap(
  storage: Storage,
  store: Record<string, SeriesIntroOutroConfig>
): void {
  try {
    if (Object.keys(store).length === 0) {
      storage.removeItem(INTRO_OUTRO_STORAGE_KEY);
      return;
    }
    storage.setItem(INTRO_OUTRO_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota or privacy-mode errors safely.
  }
}

export function readSeriesIntroOutroConfig(
  contentKey: string
): SeriesIntroOutroConfig | null {
  const normalizedKey = normalizeContentKey(contentKey);
  if (!normalizedKey) {
    return null;
  }

  const storage = getStorageSafe();
  if (!storage) {
    return null;
  }

  const store = readStoreMap(storage);
  return store[normalizedKey] ?? null;
}

export function writeSeriesIntroOutroConfig(
  contentKey: string,
  config: SeriesIntroOutroConfigInput
): SeriesIntroOutroConfig | null {
  const normalizedKey = normalizeContentKey(contentKey);
  if (!normalizedKey) {
    return null;
  }

  const introSec = clampSeconds(config.introSec);
  const outroSec = clampSeconds(config.outroSec);
  const enabled = Boolean(config.enabled);

  const storage = getStorageSafe();

  if (introSec === 0 && outroSec === 0 && !enabled) {
    if (storage) {
      const store = readStoreMap(storage);
      if (normalizedKey in store) {
        delete store[normalizedKey];
        persistStoreMap(storage, store);
      }
    }
    return null;
  }

  const updatedAt =
    typeof config.updatedAt === 'number' &&
    Number.isFinite(config.updatedAt) &&
    config.updatedAt >= 0
      ? Math.floor(config.updatedAt)
      : Date.now();

  const nextConfig: SeriesIntroOutroConfig = {
    enabled,
    introSec,
    outroSec,
    updatedAt,
  };

  if (storage) {
    const store = readStoreMap(storage);
    store[normalizedKey] = nextConfig;
    const pruned = pruneStoreMapLRU(
      store,
      MAX_STORED_SERIES_CONFIGS,
      normalizedKey
    );
    persistStoreMap(storage, pruned);
  }

  return nextConfig;
}

export function clearSeriesIntroOutroConfig(contentKey: string): void {
  const normalizedKey = normalizeContentKey(contentKey);
  if (!normalizedKey) {
    return;
  }

  const storage = getStorageSafe();
  if (!storage) {
    return;
  }

  const store = readStoreMap(storage);
  if (!(normalizedKey in store)) {
    return;
  }

  delete store[normalizedKey];
  persistStoreMap(storage, store);
}

export function formatSkipSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return '0:00';
  }
  const totalSeconds = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(totalSeconds / 60);
  const remainder = totalSeconds % 60;
  return `${minutes}:${String(remainder).padStart(2, '0')}`;
}

export function computeEffectiveOutroStartSec(
  duration: number,
  config: SeriesIntroOutroConfig | null | undefined
): number | undefined {
  if (
    !config?.enabled ||
    !Number.isFinite(config.outroSec) ||
    config.outroSec <= 0 ||
    !Number.isFinite(duration) ||
    duration <= 0
  ) {
    return undefined;
  }

  const safeIntroSec =
    Number.isFinite(config.introSec) && config.introSec > 0
      ? config.introSec
      : 0;
  const outroStart = duration - config.outroSec;
  const minSafeOutroStart = Math.max(
    safeIntroSec + MIN_CONTENT_BODY_SECONDS,
    MIN_OUTRO_START_FLOOR_SECONDS
  );

  if (outroStart <= minSafeOutroStart) {
    return undefined;
  }

  return outroStart;
}

export function shouldAutoSkipIntro({
  isMultiEpisode,
  config,
  currentTime,
  duration,
  initialResumeTime,
  alreadyHandledForEpisode,
  userSuppressedForEpisode,
  isPaused,
  isSeeking,
}: ShouldAutoSkipIntroParams): ShouldAutoSkipIntroResult {
  if (
    !isMultiEpisode ||
    !config?.enabled ||
    !Number.isFinite(config.introSec) ||
    config.introSec <= 0 ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    config.introSec >= duration - MIN_CONTENT_BODY_SECONDS ||
    alreadyHandledForEpisode ||
    userSuppressedForEpisode ||
    isPaused ||
    isSeeking
  ) {
    return { shouldSkip: false, targetTime: null };
  }

  if (
    initialResumeTime !== null &&
    initialResumeTime !== undefined &&
    (!Number.isFinite(initialResumeTime) ||
      initialResumeTime > INTRO_RESUME_BYPASS_THRESHOLD_SECONDS)
  ) {
    return { shouldSkip: false, targetTime: null };
  }

  if (
    !Number.isFinite(currentTime) ||
    currentTime < 0 ||
    currentTime >= config.introSec - INTRO_SKIP_TAIL_TOLERANCE_SECONDS
  ) {
    return { shouldSkip: false, targetTime: null };
  }

  return {
    shouldSkip: true,
    targetTime: config.introSec,
  };
}

export function evaluateOutroSkipState({
  hasNextEpisode,
  outroStartSec,
  currentTime,
  duration,
  isPaused,
  isSeeking,
  userCancelledForEpisode,
  countdownStartedAtMs,
  nowMs,
  countdownSeconds = OUTRO_COUNTDOWN_SECONDS,
}: EvaluateOutroSkipStateParams): EvaluateOutroSkipStateResult {
  const effectiveCountdownSeconds =
    Number.isFinite(countdownSeconds) && countdownSeconds > 0
      ? countdownSeconds
      : OUTRO_COUNTDOWN_SECONDS;

  if (
    !hasNextEpisode ||
    outroStartSec === undefined ||
    !Number.isFinite(outroStartSec) ||
    userCancelledForEpisode ||
    !Number.isFinite(currentTime) ||
    currentTime < 0 ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    !Number.isFinite(nowMs)
  ) {
    return {
      status: 'inactive',
      remainingSeconds: 0,
      countdownStartedAtMs: null,
    };
  }

  if (currentTime < outroStartSec) {
    return {
      status: 'inactive',
      remainingSeconds: 0,
      countdownStartedAtMs: null,
    };
  }

  if (isPaused || isSeeking) {
    return {
      status: 'paused',
      remainingSeconds: Math.ceil(effectiveCountdownSeconds),
      countdownStartedAtMs: null,
    };
  }

  if (currentTime >= duration - OUTRO_END_ADVANCE_MARGIN_SECONDS) {
    return {
      status: 'advance',
      remainingSeconds: 0,
      countdownStartedAtMs: null,
    };
  }

  const startedAt =
    countdownStartedAtMs !== null && Number.isFinite(countdownStartedAtMs)
      ? countdownStartedAtMs
      : nowMs;
  const totalCountdownMs = effectiveCountdownSeconds * 1000;
  const elapsedMs = Math.max(0, nowMs - startedAt);

  if (elapsedMs >= totalCountdownMs) {
    return {
      status: 'advance',
      remainingSeconds: 0,
      countdownStartedAtMs: null,
    };
  }

  const remainingSeconds = Math.max(
    1,
    Math.ceil((totalCountdownMs - elapsedMs) / 1000)
  );

  return {
    status: 'counting',
    remainingSeconds,
    countdownStartedAtMs: startedAt,
  };
}

/**
 * Determines whether a manual user seek should suppress intro or outro auto-skip
 * for the current episode (per ADR 0009 user-intent precedence):
 * - `suppressIntro`: true when seeking into `[0, introSec)`.
 * - `suppressOutro`: true when seeking into or within 2s of `outroStartSec`
 *   (`targetTime >= outroStartSec - 2`), OR when seeking backward out of an
 *   active outro / countdown (`wasOutroCountdownActive` or `previousTime >= outroStartSec`).
 */
export function isSeekBackIntoSuppressedZone({
  targetTime,
  introSec,
  outroStartSec,
  previousTime,
  wasOutroCountdownActive = false,
}: IsSeekBackIntoSuppressedZoneParams): SeekSuppressionResult {
  if (!Number.isFinite(targetTime) || targetTime < 0) {
    return {
      suppressIntro: false,
      suppressOutro: false,
    };
  }

  const suppressIntro =
    Number.isFinite(introSec) && introSec > 0 && targetTime < introSec;

  let suppressOutro = false;
  if (typeof outroStartSec === 'number' && Number.isFinite(outroStartSec)) {
    const soughtIntoOutroRegion =
      targetTime >= outroStartSec - OUTRO_SEEK_SUPPRESSION_LEAD_SECONDS;
    const soughtBackFromOutro =
      targetTime < outroStartSec &&
      (wasOutroCountdownActive ||
        (typeof previousTime === 'number' &&
          Number.isFinite(previousTime) &&
          previousTime >= outroStartSec));
    suppressOutro = soughtIntoOutroRegion || soughtBackFromOutro;
  }

  return {
    suppressIntro,
    suppressOutro,
  };
}
