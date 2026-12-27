import {
  type EnrichedDoubanItem,
  type HomeRecommendationType,
  normalizeFranchiseKey,
} from '@/lib/home-recommendations';

export const HOME_TASTE_META_STORAGE_KEY = 'katelyatv:home-taste-meta:v1';
export const HOME_SEED_RECS_STORAGE_KEY = 'katelyatv:home-seed-recs:v1';
export const HOME_AI_RECS_STORAGE_KEY = 'katelyatv:home-ai-recs:v1';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const PLAY_TASTE_META_TTL_MS = 30 * DAY_MS;
const DOUBAN_TITLE_META_TTL_MS = 14 * DAY_MS;
const SEED_ALSO_LIKED_TTL_MS = 24 * HOUR_MS;
const AI_HOME_RECS_TTL_MS = 24 * HOUR_MS;
const AI_HOME_RECS_MAX_STALE_MS = 7 * DAY_MS;

const MAX_TASTE_META_ENTRIES = 120;
const MAX_SEED_RECS_ENTRIES = 20;

export interface ParsedCmsTasteMetadata {
  regions: string[];
  genres: string[];
  category?: HomeRecommendationType;
}

export interface RecordPlayTasteMetadataInput {
  title: string;
  year?: string;
  typeName?: string;
  vodClass?: string;
  doubanId?: string | number;
}

export interface CachedTitleMetadata {
  title: string;
  year?: string;
  doubanId?: string;
  kind?: 'movie' | 'tv';
  category?: HomeRecommendationType;
  regions: string[];
  genres: string[];
  source: 'cms' | 'douban';
  updatedAt: number;
  expiresAt: number;
}

export interface WriteTitleMetadataInput {
  title: string;
  year?: string;
  doubanId?: string;
  kind?: 'movie' | 'tv';
  category?: HomeRecommendationType;
  regions?: string[];
  genres?: string[];
}

export interface CachedAiHomeRec extends EnrichedDoubanItem {
  type?: HomeRecommendationType;
  reason?: string;
}

export interface LatestCachedAiHomeRecs {
  fingerprint: string;
  items: CachedAiHomeRec[];
  updatedAt: number;
  stale: boolean;
}

interface SeedAlsoLikedCacheEntry {
  items: EnrichedDoubanItem[];
  updatedAt: number;
  expiresAt: number;
}

interface AiHomeRecsCachePayload {
  fingerprint: string;
  items: CachedAiHomeRec[];
  updatedAt: number;
  expiresAt: number;
}

const REGION_TOKEN_MAP: Record<string, string> = {
  中国大陆: '中国大陆',
  大陆: '中国大陆',
  内地: '中国大陆',
  中国内地: '中国大陆',
  国产: '中国大陆',
  中国: '中国大陆',
  中国香港: '中国香港',
  香港: '中国香港',
  中国台湾: '中国台湾',
  台湾: '中国台湾',
  日本: '日本',
  韩国: '韩国',
  美国: '美国',
  欧美: '美国',
  英国: '英国',
  法国: '法国',
  德国: '德国',
  西班牙: '西班牙',
  泰国: '泰国',
  印度: '印度',
  俄罗斯: '俄罗斯',
  意大利: '意大利',
  加拿大: '加拿大',
  澳大利亚: '澳大利亚',
};

const MOVIE_TYPE_GENRES: Array<[string, string]> = [
  ['动作片', '动作'],
  ['喜剧片', '喜剧'],
  ['爱情片', '爱情'],
  ['科幻片', '科幻'],
  ['恐怖片', '恐怖'],
  ['惊悚片', '惊悚'],
  ['剧情片', '剧情'],
  ['战争片', '战争'],
  ['犯罪片', '犯罪'],
  ['悬疑片', '悬疑'],
  ['奇幻片', '奇幻'],
  ['冒险片', '冒险'],
  ['武侠片', '武侠'],
  ['古装片', '古装'],
  ['灾难片', '灾难'],
  ['家庭片', '家庭'],
  ['历史片', '历史'],
  ['传记片', '传记'],
  ['音乐片', '音乐'],
  ['歌舞片', '歌舞'],
  ['运动片', '运动'],
  ['纪录片', '纪录片'],
  ['动画片', '动画'],
  ['动画电影', '动画'],
  ['动漫电影', '动画'],
];

const NOISE_CLASS_TOKENS = new Set([
  '电影',
  '电影片',
  '电视剧',
  '连续剧',
  '剧集',
  '综艺',
  '综艺片',
  '国产剧',
  '大陆剧',
  '内地剧',
  '欧美剧',
  '美剧',
  '韩剧',
  '日剧',
  '港剧',
  '台剧',
  '泰剧',
  '海外剧',
  '国产综艺',
  '大陆综艺',
  '港台综艺',
  '日韩综艺',
  '欧美综艺',
  '短剧',
  '高清',
  '超清',
  '蓝光',
  'hd',
  '4k',
  '其他',
  '其它',
  '未知',
  '港台',
  '日韩',
]);

function uniqueNonEmpty(values: Array<string | undefined>): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const value = (raw || '').trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    return window.localStorage;
  } catch {
    return null;
  }
}

function safeReadJson<T>(key: string): T | null {
  const storage = getSafeLocalStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function safeWriteJson(key: string, value: unknown): void {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // 忽略配额超限或隐私模式写入错误，保证推荐永不抛异常
  }
}

function normalizeYearKey(year?: string): string {
  const match = (year || '').trim().match(/\b((?:19|20)\d{2})\b/);
  return match ? match[1] : '';
}

function buildTitleMetaKeys(
  title: string,
  year?: string
): {
  baseKey: string;
  exactKey: string;
  normalizedYear: string;
} {
  const baseKey = normalizeFranchiseKey(title);
  const normalizedYear = normalizeYearKey(year);
  const exactKey =
    baseKey && normalizedYear ? `${baseKey}::${normalizedYear}` : baseKey;
  return { baseKey, exactKey, normalizedYear };
}

function pruneRecordMap<T extends { updatedAt: number; expiresAt: number }>(
  map: Record<string, T>,
  nowMs: number,
  maxEntries: number
): Record<string, T> {
  const validEntries = Object.entries(map).filter(
    ([, entry]) =>
      entry &&
      typeof entry.expiresAt === 'number' &&
      entry.expiresAt >= nowMs &&
      typeof entry.updatedAt === 'number'
  );
  validEntries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  const kept = validEntries.slice(0, maxEntries);
  const result: Record<string, T> = {};
  for (const [key, entry] of kept) {
    result[key] = entry;
  }
  return result;
}

/**
 * 将苹果 CMS 常见的 `type_name` 与 `vod_class` 映射为标准化地区、题材与介质分类。
 */
export function parseCmsTasteMetadata(
  typeName?: string | null,
  vodClass?: string | null
): ParsedCmsTasteMetadata {
  const regions: string[] = [];
  const genres: string[] = [];
  let category: HomeRecommendationType | undefined;

  const rawType = (typeName || '').trim();
  if (rawType) {
    // 1. 动漫 / 动画剧集（需先排除明确标明为电影的动画电影）
    if (
      /动画电影|动漫电影|动画片/.test(rawType) &&
      !/国产动漫|大陆动漫|日韩动漫|日本动漫|欧美动漫|港台动漫/.test(rawType)
    ) {
      category = 'movie';
      genres.push('动画');
    } else if (/国产动漫|大陆动漫|内地动漫|中国动漫|国漫/.test(rawType)) {
      category = 'tv';
      regions.push('中国大陆');
      genres.push('动画');
    } else if (/日韩动漫|日本动漫|日漫/.test(rawType)) {
      category = 'tv';
      regions.push('日本');
      genres.push('动画');
    } else if (/欧美动漫|美国动漫/.test(rawType)) {
      category = 'tv';
      regions.push('美国');
      genres.push('动画');
    } else if (/港台动漫/.test(rawType)) {
      category = 'tv';
      regions.push('中国香港', '中国台湾');
      genres.push('动画');
    } else if (/动漫|番剧/.test(rawType)) {
      category = 'tv';
      genres.push('动画');
    } else if (/综艺|脱口秀/.test(rawType)) {
      // 2. 综艺
      category = 'show';
      genres.push('真人秀');
      if (/日韩/.test(rawType)) {
        regions.push('日本', '韩国');
      } else if (/港台/.test(rawType)) {
        regions.push('中国香港', '中国台湾');
      } else if (/欧美|美国/.test(rawType)) {
        regions.push('美国');
      } else {
        regions.push('中国大陆');
      }
    } else if (/国产剧|大陆剧|内地剧|中国大陆剧|国产连续剧/.test(rawType)) {
      // 3. 剧集
      category = 'tv';
      regions.push('中国大陆');
    } else if (/欧美剧|美剧|美国剧/.test(rawType)) {
      category = 'tv';
      regions.push('美国');
    } else if (/韩剧|韩国剧/.test(rawType)) {
      category = 'tv';
      regions.push('韩国');
    } else if (/日剧|日本剧/.test(rawType)) {
      category = 'tv';
      regions.push('日本');
    } else if (/日韩剧/.test(rawType)) {
      category = 'tv';
      regions.push('日本', '韩国');
    } else if (/香港剧|港剧/.test(rawType)) {
      category = 'tv';
      regions.push('中国香港');
    } else if (/台湾剧|台剧/.test(rawType)) {
      category = 'tv';
      regions.push('中国台湾');
    } else if (/港台剧/.test(rawType)) {
      category = 'tv';
      regions.push('中国香港', '中国台湾');
    } else if (/英剧|英国剧/.test(rawType)) {
      category = 'tv';
      regions.push('英国');
    } else if (/泰剧|泰国剧/.test(rawType)) {
      category = 'tv';
      regions.push('泰国');
    } else if (/连续剧|电视剧|海外剧|剧集|短剧/.test(rawType)) {
      category = 'tv';
    } else {
      // 4. 电影子分类
      let matchedMovieGenre = false;
      for (const [label, genre] of MOVIE_TYPE_GENRES) {
        if (rawType.includes(label)) {
          category = 'movie';
          genres.push(genre);
          matchedMovieGenre = true;
          break;
        }
      }
      if (!matchedMovieGenre && /电影|影片|院线|理论片/.test(rawType)) {
        category = 'movie';
      }
    }
  }

  // 解析 vodClass：按常见分隔符切分并分配到地区 / 题材
  const rawClass = (vodClass || '').trim();
  if (rawClass) {
    const tokens = rawClass.split(/[,，/|、\s]+/);
    for (const token of tokens) {
      const cleaned = token.trim();
      if (!cleaned) continue;
      const lower = cleaned.toLowerCase();
      if (NOISE_CLASS_TOKENS.has(cleaned) || NOISE_CLASS_TOKENS.has(lower)) {
        continue;
      }

      if (/^(?:国产动漫|大陆动漫|国漫)$/.test(cleaned)) {
        regions.push('中国大陆');
        genres.push('动画');
        continue;
      }
      if (/^(?:日韩动漫|日本动漫|日漫)$/.test(cleaned)) {
        regions.push('日本');
        genres.push('动画');
        continue;
      }
      if (/^(?:欧美动漫|美国动漫)$/.test(cleaned)) {
        regions.push('美国');
        genres.push('动画');
        continue;
      }
      if (cleaned === '动漫' || cleaned === '动画') {
        genres.push('动画');
        continue;
      }

      const mappedRegion = REGION_TOKEN_MAP[cleaned];
      if (mappedRegion) {
        regions.push(mappedRegion);
        continue;
      }

      // 去除末尾单字「片」（如「悬疑片」→「悬疑」），保留「纪录片」「短片」
      if (
        cleaned.length >= 3 &&
        cleaned.endsWith('片') &&
        cleaned !== '纪录片'
      ) {
        genres.push(cleaned.slice(0, -1));
      } else {
        genres.push(cleaned);
      }
    }
  }

  return {
    regions: uniqueNonEmpty(regions),
    genres: uniqueNonEmpty(genres),
    category,
  };
}

function readTitleMetaStore(): Record<string, CachedTitleMetadata> {
  const parsed = safeReadJson<unknown>(HOME_TASTE_META_STORAGE_KEY);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {};
  }
  return parsed as Record<string, CachedTitleMetadata>;
}

/**
 * 播放页写入当前作品的 CMS 口味元数据，合并已有缓存并限制最多 120 条（TTL 30 天）。
 */
export function recordPlayTasteMetadata(
  input: RecordPlayTasteMetadataInput,
  nowMs?: number
): void {
  const { baseKey, exactKey, normalizedYear } = buildTitleMetaKeys(
    input.title,
    input.year
  );
  if (!baseKey) return;

  const parsed = parseCmsTasteMetadata(input.typeName, input.vodClass);
  const doubanId =
    input.doubanId !== undefined && input.doubanId !== null
      ? String(input.doubanId).trim()
      : '';

  if (
    parsed.regions.length === 0 &&
    parsed.genres.length === 0 &&
    !parsed.category &&
    !doubanId
  ) {
    return;
  }

  const now = nowMs ?? Date.now();
  const store = readTitleMetaStore();
  const existing = store[exactKey] ?? store[baseKey];
  const validExisting =
    existing && existing.expiresAt >= now ? existing : undefined;

  const mergedRegions = uniqueNonEmpty([
    ...(validExisting?.regions ?? []),
    ...parsed.regions,
  ]);
  const mergedGenres = uniqueNonEmpty([
    ...(validExisting?.genres ?? []),
    ...parsed.genres,
  ]);

  const entry: CachedTitleMetadata = {
    title: input.title.trim(),
    year: normalizedYear || validExisting?.year,
    doubanId: doubanId || validExisting?.doubanId,
    kind:
      validExisting?.kind ??
      (parsed.category === 'movie'
        ? 'movie'
        : parsed.category === 'tv' || parsed.category === 'show'
        ? 'tv'
        : undefined),
    category: validExisting?.category ?? parsed.category,
    regions: mergedRegions,
    genres: mergedGenres,
    source: validExisting?.source === 'douban' ? 'douban' : 'cms',
    updatedAt: now,
    expiresAt: Math.max(
      validExisting?.expiresAt ?? 0,
      now + PLAY_TASTE_META_TTL_MS
    ),
  };

  store[exactKey] = entry;
  const pruned = pruneRecordMap(store, now, MAX_TASTE_META_ENTRIES);
  safeWriteJson(HOME_TASTE_META_STORAGE_KEY, pruned);
}

/**
 * 读取本地缓存的作品元数据（支持 CMS 播放记录与豆瓣解析结果，自动校验 TTL）。
 */
export function readCachedTitleMetadata(
  title: string,
  year?: string,
  nowMs?: number
): CachedTitleMetadata | null {
  const { baseKey, exactKey, normalizedYear } = buildTitleMetaKeys(title, year);
  if (!baseKey) return null;

  const now = nowMs ?? Date.now();
  const store = readTitleMetaStore();

  const exact = store[exactKey];
  if (exact && exact.expiresAt >= now) {
    return exact;
  }

  if (exactKey !== baseKey) {
    const base = store[baseKey];
    if (
      base &&
      base.expiresAt >= now &&
      (!base.year || !normalizedYear || base.year === normalizedYear)
    ) {
      return base;
    }
  }

  // 若读取时未提供年份，尝试匹配同一系列的最新有效条目
  if (!normalizedYear) {
    let best: CachedTitleMetadata | null = null;
    for (const [key, entry] of Object.entries(store)) {
      if (!entry || entry.expiresAt < now) continue;
      if (key === baseKey || key.startsWith(`${baseKey}::`)) {
        if (!best || entry.updatedAt > best.updatedAt) {
          best = entry;
        }
      }
    }
    return best;
  }

  return null;
}

/**
 * 写入豆瓣解析后的作品元数据（TTL 14 天，最多保留 120 条）。
 */
export function writeCachedTitleMetadata(
  input: WriteTitleMetadataInput,
  nowMs?: number
): void;
export function writeCachedTitleMetadata(
  title: string,
  year: string | undefined,
  meta: Omit<WriteTitleMetadataInput, 'title' | 'year'>,
  nowMs?: number
): void;
export function writeCachedTitleMetadata(
  titleOrInput: string | WriteTitleMetadataInput,
  yearOrNowMs?: string | number,
  maybeMeta?: Omit<WriteTitleMetadataInput, 'title' | 'year'>,
  maybeNowMs?: number
): void {
  let payload: WriteTitleMetadataInput;
  let nowMs: number | undefined;

  if (typeof titleOrInput === 'string') {
    payload = {
      title: titleOrInput,
      year: typeof yearOrNowMs === 'string' ? yearOrNowMs : undefined,
      ...(maybeMeta ?? {}),
    };
    nowMs = maybeNowMs;
  } else {
    payload = titleOrInput;
    nowMs = typeof yearOrNowMs === 'number' ? yearOrNowMs : undefined;
  }

  const { baseKey, exactKey, normalizedYear } = buildTitleMetaKeys(
    payload.title,
    payload.year
  );
  if (!baseKey) return;

  const now = nowMs ?? Date.now();
  const store = readTitleMetaStore();
  const existing = store[exactKey] ?? store[baseKey];
  const validExisting =
    existing && existing.expiresAt >= now ? existing : undefined;

  const incomingRegions = uniqueNonEmpty(payload.regions ?? []);
  const incomingGenres = uniqueNonEmpty(payload.genres ?? []);

  const regions =
    incomingRegions.length > 0 ? incomingRegions : validExisting?.regions ?? [];
  const genres =
    incomingGenres.length > 0 ? incomingGenres : validExisting?.genres ?? [];

  const derivedCategory: HomeRecommendationType | undefined =
    payload.category ??
    validExisting?.category ??
    (genres.includes('真人秀') || genres.includes('脱口秀')
      ? 'show'
      : payload.kind === 'movie'
      ? 'movie'
      : payload.kind === 'tv'
      ? 'tv'
      : undefined);

  const entry: CachedTitleMetadata = {
    title: payload.title.trim(),
    year: normalizedYear || validExisting?.year,
    doubanId: payload.doubanId?.trim() || validExisting?.doubanId,
    kind: payload.kind ?? validExisting?.kind,
    category: derivedCategory,
    regions,
    genres,
    source: 'douban',
    updatedAt: now,
    expiresAt: now + DOUBAN_TITLE_META_TTL_MS,
  };

  store[exactKey] = entry;
  const pruned = pruneRecordMap(store, now, MAX_TASTE_META_ENTRIES);
  safeWriteJson(HOME_TASTE_META_STORAGE_KEY, pruned);
}

function readSeedRecsStore(): Record<string, SeedAlsoLikedCacheEntry> {
  const parsed = safeReadJson<unknown>(HOME_SEED_RECS_STORAGE_KEY);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {};
  }
  return parsed as Record<string, SeedAlsoLikedCacheEntry>;
}

/**
 * 读取种子作品的豆瓣「喜欢的人也喜欢」本地缓存（TTL 24 小时）。
 */
export function readCachedSeedAlsoLiked(
  seedKey: string,
  nowMs?: number
): EnrichedDoubanItem[] | null {
  const key = seedKey.trim();
  if (!key) return null;

  const now = nowMs ?? Date.now();
  const store = readSeedRecsStore();
  const entry = store[key];
  if (!entry || !Array.isArray(entry.items) || entry.expiresAt < now) {
    return null;
  }
  return entry.items;
}

/**
 * 写入种子作品的豆瓣「喜欢的人也喜欢」本地缓存（最多 20 个种子，TTL 24 小时）。
 */
export function writeCachedSeedAlsoLiked(
  seedKey: string,
  items: EnrichedDoubanItem[],
  nowMs?: number
): void {
  const key = seedKey.trim();
  if (!key) return;

  const now = nowMs ?? Date.now();
  const store = readSeedRecsStore();
  store[key] = {
    items: Array.isArray(items) ? items : [],
    updatedAt: now,
    expiresAt: now + SEED_ALSO_LIKED_TTL_MS,
  };

  const pruned = pruneRecordMap(store, now, MAX_SEED_RECS_ENTRIES);
  safeWriteJson(HOME_SEED_RECS_STORAGE_KEY, pruned);
}

function readAiRecsPayload(): AiHomeRecsCachePayload | null {
  const parsed = safeReadJson<unknown>(HOME_AI_RECS_STORAGE_KEY);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const candidate = parsed as Partial<AiHomeRecsCachePayload>;
  if (
    typeof candidate.fingerprint !== 'string' ||
    !Array.isArray(candidate.items) ||
    typeof candidate.updatedAt !== 'number' ||
    typeof candidate.expiresAt !== 'number'
  ) {
    return null;
  }
  return candidate as AiHomeRecsCachePayload;
}

/**
 * 读取指定观影指纹命中的 AI 首页推荐缓存（TTL 24 小时）。
 */
export function readCachedAiHomeRecs(
  fingerprint: string,
  nowMs?: number
): CachedAiHomeRec[] | null {
  const fp = fingerprint.trim();
  if (!fp) return null;

  const now = nowMs ?? Date.now();
  const payload = readAiRecsPayload();
  if (!payload) return null;
  if (payload.fingerprint !== fp || payload.expiresAt < now) {
    return null;
  }
  return payload.items;
}

/**
 * 写入 AI 首页推荐缓存（TTL 24 小时）。
 */
export function writeCachedAiHomeRecs(
  fingerprint: string,
  items: CachedAiHomeRec[],
  nowMs?: number
): void {
  const fp = fingerprint.trim();
  if (!fp) return;

  const now = nowMs ?? Date.now();
  const payload: AiHomeRecsCachePayload = {
    fingerprint: fp,
    items: Array.isArray(items) ? items : [],
    updatedAt: now,
    expiresAt: now + AI_HOME_RECS_TTL_MS,
  };
  safeWriteJson(HOME_AI_RECS_STORAGE_KEY, payload);
}

/**
 * 读取最近一次缓存的 AI 推荐（允许轻微过期以便零闪烁先渲染、后台静默刷新）。
 */
export function readLatestCachedAiHomeRecs(
  nowMs?: number
): LatestCachedAiHomeRecs | null {
  const now = nowMs ?? Date.now();
  const payload = readAiRecsPayload();
  if (!payload) return null;
  if (now - payload.updatedAt > AI_HOME_RECS_MAX_STALE_MS) {
    return null;
  }
  return {
    fingerprint: payload.fingerprint,
    items: payload.items,
    updatedAt: payload.updatedAt,
    stale: payload.expiresAt < now,
  };
}
