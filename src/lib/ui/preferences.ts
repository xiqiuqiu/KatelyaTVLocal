/**
 * 设置面板里可复用的布尔偏好定义。
 * 统一描述存储键、默认值与文案，避免每个入口各写一份 localStorage 读取逻辑。
 */
export interface BooleanPreferenceDefinition {
  id: string;
  label: string;
  description: string;
  storageKey: string;
  defaultValue: boolean;
}

export const playbackPreferences: readonly BooleanPreferenceDefinition[] = [
  {
    id: 'aggregateSearch',
    label: '搜索默认聚合多来源',
    description: '把同一部影片的不同线路合并展示；下次搜索生效',
    storageKey: 'defaultAggregateSearch',
    defaultValue: true,
  },
  {
    id: 'sourceOptimization',
    label: '优选最佳播放来源',
    description: '播放前测速并按线路质量排序；下次进入播放页生效',
    storageKey: 'enableOptimization',
    defaultValue: true,
  },
] as const;

export function readBooleanPreference(
  definition: BooleanPreferenceDefinition
): boolean {
  if (typeof window === 'undefined') return definition.defaultValue;
  try {
    const raw = window.localStorage.getItem(definition.storageKey);
    if (raw === null) return definition.defaultValue;
    const parsed = JSON.parse(raw);
    return typeof parsed === 'boolean' ? parsed : definition.defaultValue;
  } catch {
    return definition.defaultValue;
  }
}

export function writeBooleanPreference(
  definition: BooleanPreferenceDefinition,
  value: boolean
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(definition.storageKey, JSON.stringify(value));
  } catch {
    /* 存储被禁用时保持静默，沿用默认值 */
  }
}

export const ALLOWED_PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
export const DEFAULT_PLAYBACK_RATE = 1;
export const DEFAULT_PLAYBACK_VOLUME = 0.7;
export const PLAYBACK_RATE_STORAGE_KEY = 'katelya_playback_rate';
export const PLAYBACK_VOLUME_STORAGE_KEY = 'katelya_playback_volume';

const PLAYBACK_RATE_TOLERANCE = 1e-6;

function parseFiniteNumericValue(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function matchAllowedPlaybackRate(value: unknown): number | null {
  const parsed = parseFiniteNumericValue(value);
  if (parsed === null) return null;
  const matched = ALLOWED_PLAYBACK_RATES.find(
    (rate) => Math.abs(rate - parsed) <= PLAYBACK_RATE_TOLERANCE
  );
  return matched ?? null;
}

export function normalizePlaybackRate(value: unknown): number {
  return matchAllowedPlaybackRate(value) ?? DEFAULT_PLAYBACK_RATE;
}

export function normalizePlaybackVolume(value: unknown): number {
  const parsed = parseFiniteNumericValue(value);
  if (parsed === null || parsed <= 0) {
    return DEFAULT_PLAYBACK_VOLUME;
  }
  return Math.min(1, parsed);
}

export function readPlaybackRatePreference(): number {
  if (typeof window === 'undefined') return DEFAULT_PLAYBACK_RATE;
  try {
    const raw = window.localStorage.getItem(PLAYBACK_RATE_STORAGE_KEY);
    if (raw === null) return DEFAULT_PLAYBACK_RATE;
    return normalizePlaybackRate(raw);
  } catch {
    return DEFAULT_PLAYBACK_RATE;
  }
}

export function writePlaybackRatePreference(rate: number): void {
  if (typeof window === 'undefined') return;
  const matched = matchAllowedPlaybackRate(rate);
  if (matched === null) return;
  try {
    window.localStorage.setItem(PLAYBACK_RATE_STORAGE_KEY, String(matched));
  } catch {
    /* 存储被禁用时保持静默，沿用默认值 */
  }
}

export function readPlaybackVolumePreference(): number {
  if (typeof window === 'undefined') return DEFAULT_PLAYBACK_VOLUME;
  try {
    const raw = window.localStorage.getItem(PLAYBACK_VOLUME_STORAGE_KEY);
    if (raw === null) return DEFAULT_PLAYBACK_VOLUME;
    return normalizePlaybackVolume(raw);
  } catch {
    return DEFAULT_PLAYBACK_VOLUME;
  }
}

export function writePlaybackVolumePreference(
  volume: number,
  options?: { muted?: boolean }
): void {
  if (typeof window === 'undefined') return;
  if (options?.muted === true) return;
  if (typeof volume !== 'number' || !Number.isFinite(volume) || volume <= 0) {
    return;
  }
  const rounded = Math.round(Math.min(1, volume) * 1000) / 1000;
  if (rounded <= 0) return;
  try {
    window.localStorage.setItem(PLAYBACK_VOLUME_STORAGE_KEY, String(rounded));
  } catch {
    /* 存储被禁用时保持静默，沿用默认值 */
  }
}

export function syncThemeColorMeta(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }

  const rootStyle = window.getComputedStyle(document.documentElement);
  const themeColor =
    rootStyle.getPropertyValue('--ui-browser-bg').trim() ||
    `rgb(${rootStyle.getPropertyValue('--ui-bg').trim()})`;
  const existing = document.querySelector('meta[name="theme-color"]');

  if (!existing) {
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = themeColor;
    document.head.appendChild(meta);
    return;
  }

  existing.setAttribute('content', themeColor);
}

export function applyThemeWithTransition(
  setTheme: (theme: string) => void,
  targetTheme: 'dark' | 'light'
): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    setTheme(targetTheme);
    return;
  }

  const doc = document as Document & {
    startViewTransition?: (callback: () => void) => void;
  };
  const prefersReducedMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canAnimate =
    typeof doc.startViewTransition === 'function' &&
    document.visibilityState === 'visible' &&
    !prefersReducedMotion;

  if (!canAnimate) {
    setTheme(targetTheme);
    return;
  }

  try {
    doc.startViewTransition?.(() => setTheme(targetTheme));
  } catch {
    setTheme(targetTheme);
  }
}
