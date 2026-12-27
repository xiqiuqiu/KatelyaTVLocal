import type { DoubanItem } from '@/lib/types';

export type HomeRecommendationType = 'movie' | 'tv' | 'show';

export type EnrichedDoubanItem = DoubanItem & {
  regions?: string[];
  genres?: string[];
  aiReason?: string;
};

/** 用来做本地打分的个人信号，使用作品信息，不涉及任何网络请求。 */
export interface HomeRecommendationSignal {
  title: string;
  year?: string;
  category?: HomeRecommendationType | '';
  index?: number;
  totalEpisodes?: number;
  playTime?: number;
  totalTime?: number;
  saveTime?: number;
  regions?: string[];
  genres?: string[];
  doubanId?: string;
  sourceKind?: 'play' | 'favorite';
}

export interface HomeRecommendation {
  item: EnrichedDoubanItem;
  type: HomeRecommendationType;
  /** 展示给用户的一句话理由，例如「看过《凡人修仙传》的人也喜欢」 */
  reason: string;
  score: number;
}

export interface BuildHomeRecommendationsInput {
  movies: EnrichedDoubanItem[];
  tvShows?: EnrichedDoubanItem[];
  varietyShows?: EnrichedDoubanItem[];
  /** 播放历史片段；只用于本地打分，不会离开浏览器 */
  playRecords?: HomeRecommendationSignal[];
  favorites?: HomeRecommendationSignal[];
  limit?: number;
}

export interface SelectRecommendationSeedsOptions {
  limit?: number;
  nowMs?: number;
  minWeight?: number;
}

export interface SelectedRecommendationSeed {
  signal: HomeRecommendationSignal;
  weight: number;
  franchiseKey: string;
  preferredKind: 'movie' | 'tv';
}

export interface SeedCandidateGroup {
  seedTitle: string;
  seedWeight: number;
  items: EnrichedDoubanItem[];
  source: 'douban-also-liked' | 'ai';
  defaultType?: HomeRecommendationType;
}

export interface AiRecommendationCandidate {
  item: EnrichedDoubanItem;
  type?: HomeRecommendationType;
  reason?: string;
}

export interface BuildHomePersonalizationInput
  extends BuildHomeRecommendationsInput {
  seedGroups?: SeedCandidateGroup[];
  aiCandidates?: AiRecommendationCandidate[];
  nowMs?: number;
  currentYear?: number;
  maxPersonalizedHero?: number;
  railLimit?: number;
}

export interface HomePersonalizationResult {
  hero: HomeRecommendation[];
  rail: HomeRecommendation[];
  tasteSummary?: string;
  personalizedHeroCount: number;
}

const TYPE_LABELS: Record<HomeRecommendationType, string> = {
  movie: '电影',
  tv: '剧集',
  show: '综艺',
};

const REGION_DISPLAY_PREFIX: Record<string, string> = {
  中国大陆: '国产',
  中国香港: '港产',
  中国台湾: '台湾',
  日本: '日本',
  韩国: '韩国',
  美国: '美国',
  英国: '英国',
  法国: '法国',
  德国: '德国',
  泰国: '泰国',
  印度: '印度',
};

const REGION_ALIASES: Record<string, string> = {
  中国大陆: '中国大陆',
  大陆: '中国大陆',
  内地: '中国大陆',
  中国内地: '中国大陆',
  中国: '中国大陆',
  国产: '中国大陆',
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
  泰国: '泰国',
  印度: '印度',
};

/** 同一类型最多占几张，避免 5 张全是剧集。 */
const MAX_PER_TYPE = 3;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const RECENCY_HALF_LIFE_DAYS = 21;
const NEUTRAL_RECENCY = 0.7;
const BAYESIAN_PRIOR = 2.5;
const GENERIC_DRAMA_GENRE = '剧情';
const GENERIC_DRAMA_WEIGHT = 0.35;
const UNRATED_NEUTRAL_PRIOR = 6.8;

function normalizeTitle(title: string | undefined): string {
  return (title || '').trim().toLowerCase();
}

function parseRate(rate: string | undefined): number {
  const value = Number.parseFloat(rate || '');
  return Number.isFinite(value) ? value : 0;
}

function parseYear(year: string | undefined): number | null {
  if (!year) return null;
  const match = year.match(/\b((?:19|20)\d{2})\b/);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeRegion(region: string | undefined): string {
  const trimmed = (region || '').trim();
  if (!trimmed) return '';
  return REGION_ALIASES[trimmed] ?? trimmed;
}

function normalizeGenre(genre: string | undefined): string {
  const trimmed = (genre || '').trim();
  if (!trimmed) return '';
  if (trimmed === '动漫') return '动画';
  return trimmed;
}

function uniqueStrings(values: Array<string | undefined>): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

function formatRegionGenreLabel(region: string, genre: string): string {
  const prefix = REGION_DISPLAY_PREFIX[region] ?? region;
  return `${prefix}${genre}`;
}

function formatShortSeedTitle(title: string): string {
  let cleaned = title
    .trim()
    .replace(/\([^)]*\)|（[^）]*）|\[[^\]]*\]|【[^】]*】/g, '')
    .trim();
  const arcMatch = cleaned.match(/^([^：:·・]+)[：:·・]/);
  if (arcMatch && arcMatch[1].trim().length >= 2) {
    cleaned = arcMatch[1].trim();
  }
  cleaned = cleaned
    .replace(/\s*年番\s*\d*/g, '')
    .replace(/\s*第[一二三四五六七八九十百0-9]+[季部辑集]/g, '')
    .replace(/\s*season\s*\d+/gi, '')
    .trim();
  const base = cleaned || title.trim();
  if (base.length > 14) {
    return `${base.slice(0, 14)}…`;
  }
  return base;
}

function sanitizeAiReason(reason: string | undefined): string {
  if (!reason) return '';
  const cleaned = reason
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[「『"“'‘]+|[」』"”'’]+$/g, '')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length > 24) {
    return cleaned.slice(0, 24).trim();
  }
  return cleaned;
}

/**
 * 将作品名归一化为系列键，用于同系列去重（例如「凡人修仙传：初入星海」/「凡人修仙传 年番4」→「凡人修仙传」）。
 */
export function normalizeFranchiseKey(title?: string): string {
  const raw = (title || '').trim().toLowerCase();
  if (!raw) return '';

  let s = raw
    .replace(/\([^)]*\)|（[^）]*）|\[[^\]]*\]|【[^】]*】/g, ' ')
    .trim();

  const arcMatch = s.match(/^([^：:·・]+)[：:·・]/);
  if (arcMatch && arcMatch[1].trim().length >= 2) {
    s = arcMatch[1].trim();
  }

  s = s
    .replace(/年番\s*\d*/g, ' ')
    .replace(/第[一二三四五六七八九十百0-9]+[季部辑集]/g, ' ')
    .replace(/season\s*\d+/gi, ' ')
    .trim();

  const withoutSpinOff = s.replace(/(?:前传|番外|特别篇|剧场版).*$/, '').trim();
  if (withoutSpinOff.length >= 2) {
    s = withoutSpinOff;
  }

  s = s.replace(
    /[\s\-_—–.,，。、!！?？:：;；'"“”‘’()（）[\]【】《》<>·・/\\|+~`@#$%^&*=]+/g,
    ''
  );

  const withoutTrailingDigits = s.replace(/\d+$/, '');
  if (withoutTrailingDigits.length > 0) {
    s = withoutTrailingDigits;
  }

  return s || raw.replace(/\s+/g, '');
}

/**
 * 计算单条观看或收藏信号的权重：综合观看深度与时间衰减，并过滤 30 秒误点跳出。
 */
export function computeSignalWeight(
  signal: HomeRecommendationSignal,
  nowMs?: number
): number {
  const now = nowMs ?? Date.now();
  const hasSaveTime =
    typeof signal.saveTime === 'number' &&
    Number.isFinite(signal.saveTime) &&
    signal.saveTime > 0;
  const ageDays = hasSaveTime
    ? Math.max(0, (now - (signal.saveTime as number)) / MS_PER_DAY)
    : 0;
  const recency = hasSaveTime
    ? Math.pow(0.5, ageDays / RECENCY_HALF_LIFE_DAYS)
    : NEUTRAL_RECENCY;

  if (signal.sourceKind === 'favorite') {
    return 1.2 * (0.4 + 0.6 * recency);
  }

  const episodeIndex = signal.index ?? 1;
  const hasPlayTime =
    typeof signal.playTime === 'number' &&
    Number.isFinite(signal.playTime) &&
    signal.playTime >= 0;
  const hasTotalTime =
    typeof signal.totalTime === 'number' &&
    Number.isFinite(signal.totalTime) &&
    signal.totalTime > 0;
  const progressRatio =
    hasPlayTime && hasTotalTime
      ? Math.min(
          1,
          Math.max(
            0,
            (signal.playTime as number) / (signal.totalTime as number)
          )
        )
      : 0;

  if (
    episodeIndex <= 1 &&
    hasPlayTime &&
    (signal.playTime as number) < 120 &&
    progressRatio < 0.1
  ) {
    return 0.05 * recency;
  }

  let engagement: number;
  if ((signal.totalEpisodes ?? 1) > 1) {
    const episodesWatched = Math.max(0, episodeIndex - 1 + progressRatio);
    engagement = Math.min(2.2, 0.4 + 0.55 * Math.log2(1 + episodesWatched));
  } else if (hasPlayTime && hasTotalTime) {
    engagement = Math.min(1.5, 0.3 + 1.2 * progressRatio);
  } else {
    engagement = 0.85;
  }

  return engagement * (0.35 + 0.65 * recency);
}

function inferPreferredKind(signal: HomeRecommendationSignal): 'movie' | 'tv' {
  if (signal.category === 'movie') return 'movie';
  if (signal.category === 'tv' || signal.category === 'show') return 'tv';
  if ((signal.totalEpisodes ?? 0) > 1) return 'tv';
  if ((signal.totalEpisodes ?? 0) === 1) return 'movie';
  return 'tv';
}

interface AggregatedFranchiseSignal {
  franchiseKey: string;
  signal: HomeRecommendationSignal;
  weight: number;
  bestIndividualWeight: number;
  maxPlayWeight: number;
  maxFavoriteWeight: number;
  hasFavorite: boolean;
  hasMeaningfulPlay: boolean;
  hasUntimedSignal: boolean;
}

function aggregateSignalsByFranchise(
  signals: HomeRecommendationSignal[],
  nowMs: number
): AggregatedFranchiseSignal[] {
  const byFranchise = new Map<string, AggregatedFranchiseSignal>();

  for (const signal of signals) {
    const franchiseKey = normalizeFranchiseKey(signal.title);
    if (!franchiseKey) continue;

    const individualWeight = computeSignalWeight(signal, nowMs);
    const isFavorite = signal.sourceKind === 'favorite';
    const isUntimed = !isFavorite && signal.playTime === undefined;
    const isMeaningfulPlay = !isFavorite && individualWeight > 0.1;

    const existing = byFranchise.get(franchiseKey);
    if (!existing) {
      byFranchise.set(franchiseKey, {
        franchiseKey,
        signal: {
          ...signal,
          regions: signal.regions
            ? uniqueStrings(signal.regions.map(normalizeRegion))
            : undefined,
          genres: signal.genres
            ? uniqueStrings(signal.genres.map(normalizeGenre))
            : undefined,
        },
        weight: Math.min(2.5, individualWeight),
        bestIndividualWeight: individualWeight,
        maxPlayWeight: isFavorite ? 0 : individualWeight,
        maxFavoriteWeight: isFavorite ? individualWeight : 0,
        hasFavorite: isFavorite,
        hasMeaningfulPlay: isMeaningfulPlay,
        hasUntimedSignal: isUntimed,
      });
      continue;
    }

    if (isFavorite) {
      existing.maxFavoriteWeight = Math.max(
        existing.maxFavoriteWeight,
        individualWeight
      );
      existing.hasFavorite = true;
    } else {
      existing.maxPlayWeight = Math.max(
        existing.maxPlayWeight,
        individualWeight
      );
      if (isMeaningfulPlay) existing.hasMeaningfulPlay = true;
      if (isUntimed) existing.hasUntimedSignal = true;
    }

    existing.weight = Math.min(
      2.5,
      existing.maxPlayWeight + existing.maxFavoriteWeight
    );

    const incomingRegions = signal.regions
      ? signal.regions.map(normalizeRegion)
      : [];
    const incomingGenres = signal.genres
      ? signal.genres.map(normalizeGenre)
      : [];
    const mergedRegions = uniqueStrings([
      ...(existing.signal.regions ?? []),
      ...incomingRegions,
    ]);
    const mergedGenres = uniqueStrings([
      ...(existing.signal.genres ?? []),
      ...incomingGenres,
    ]);

    const shouldReplacePrimary =
      individualWeight > existing.bestIndividualWeight ||
      (individualWeight === existing.bestIndividualWeight &&
        (signal.saveTime ?? 0) > (existing.signal.saveTime ?? 0));

    if (shouldReplacePrimary) {
      existing.bestIndividualWeight = individualWeight;
      existing.signal = {
        ...existing.signal,
        ...signal,
        category: signal.category || existing.signal.category,
        year: signal.year || existing.signal.year,
        doubanId: signal.doubanId || existing.signal.doubanId,
        totalEpisodes:
          Math.max(
            signal.totalEpisodes ?? 0,
            existing.signal.totalEpisodes ?? 0
          ) || undefined,
        regions: mergedRegions.length > 0 ? mergedRegions : undefined,
        genres: mergedGenres.length > 0 ? mergedGenres : undefined,
      };
    } else {
      existing.signal = {
        ...existing.signal,
        category: existing.signal.category || signal.category,
        year: existing.signal.year || signal.year,
        doubanId: existing.signal.doubanId || signal.doubanId,
        totalEpisodes:
          Math.max(
            existing.signal.totalEpisodes ?? 0,
            signal.totalEpisodes ?? 0
          ) || undefined,
        regions: mergedRegions.length > 0 ? mergedRegions : undefined,
        genres: mergedGenres.length > 0 ? mergedGenres : undefined,
      };
    }
  }

  return Array.from(byFranchise.values());
}

/**
 * 选取最能代表用户近期口味的种子作品，用于召回豆瓣「喜欢这部剧的人也喜欢」及可选 AI 推荐。
 */
export function selectTopRecommendationSeeds(
  signals: HomeRecommendationSignal[],
  options?: SelectRecommendationSeedsOptions
): SelectedRecommendationSeed[] {
  const limit = options?.limit ?? 3;
  if (limit <= 0) return [];
  const nowMs = options?.nowMs ?? Date.now();
  const minWeight = options?.minWeight ?? 0.3;

  const aggregated = aggregateSignalsByFranchise(signals, nowMs).filter(
    (entry) => entry.weight >= minWeight
  );

  aggregated.sort(
    (a, b) =>
      b.weight - a.weight ||
      (b.signal.saveTime ?? 0) - (a.signal.saveTime ?? 0) ||
      a.franchiseKey.localeCompare(b.franchiseKey)
  );

  return aggregated.slice(0, limit).map((entry) => ({
    signal: entry.signal,
    weight: Number(entry.weight.toFixed(4)),
    franchiseKey: entry.franchiseKey,
    preferredKind: inferPreferredKind(entry.signal),
  }));
}

function describeReason(input: {
  type: HomeRecommendationType;
  rate: number;
  affinity: number;
}): string {
  const label = TYPE_LABELS[input.type];
  const familiar = input.affinity >= 0.5;

  // 评分已经在标题行单独显示，这里只说「为什么排在你面前」
  if (familiar) return `你常看${label}，优先推荐`;
  if (input.rate >= 8.5) return '本周口碑高分';
  return `本周${label}热榜`;
}

/**
 * 首屏推荐：从豆瓣热榜里挑 3–5 张，顺序按「评分 + 个人类型偏好」排。
 *
 * - 纯本地计算：只用播放历史与收藏的作品信息，不发任何请求
 * - 已经看过或收藏过的片不再推荐
 * - 同类型最多 3 张，保证首屏有变化
 * - 候选不足时按评分顺序补位；完全没数据时返回空数组
 */
export function buildHomeRecommendations(
  input: BuildHomeRecommendationsInput
): HomeRecommendation[] {
  const limit = input.limit ?? 5;
  const signals = [...(input.playRecords ?? []), ...(input.favorites ?? [])];
  const seen = new Set(
    signals.map((signal) => normalizeTitle(signal.title)).filter(Boolean)
  );

  const typeCounts: Record<HomeRecommendationType, number> = {
    movie: 0,
    tv: 0,
    show: 0,
  };
  // 同名作品可能分属不同类型。只用年份相容、类型一致的榜单记录作证。
  const catalog = new Map<
    string,
    { year: string; type: HomeRecommendationType }[]
  >();

  const pool: Array<{
    item: EnrichedDoubanItem;
    type: HomeRecommendationType;
    order: number;
  }> = [];
  const push = (items: EnrichedDoubanItem[], type: HomeRecommendationType) => {
    items.forEach((item, index) => {
      const title = normalizeTitle(item.title);
      if (seen.has(title)) {
        const entries = catalog.get(title) ?? [];
        entries.push({ year: item.year, type });
        catalog.set(title, entries);
        return;
      }
      if (!item.poster?.trim()) return;
      pool.push({ item, type, order: index });
    });
  };
  push(input.movies, 'movie');
  push(input.tvShows ?? [], 'tv');
  push(input.varietyShows ?? [], 'show');

  const classified = new Map<string, Set<HomeRecommendationType>>();
  for (const signal of signals) {
    const title = normalizeTitle(signal.title);
    if (!title) continue;
    const types = classified.get(title) ?? new Set<HomeRecommendationType>();
    if (signal.category) {
      types.add(signal.category);
    } else {
      for (const match of catalog.get(title) ?? []) {
        if (!signal.year || !match.year || signal.year === match.year) {
          types.add(match.type);
        }
      }
    }
    classified.set(title, types);
  }
  let classifiedCount = 0;
  classified.forEach((types) => {
    if (types.size !== 1) return;
    const [type] = Array.from(types);
    typeCounts[type] += 1;
    classifiedCount += 1;
  });

  const scored = pool.map((candidate) => {
    const rate = parseRate(candidate.item.rate);
    // 加三个中性样本：一部作品最多加 1 分，三部同类才称为「常看」。
    const affinity = typeCounts[candidate.type] / (classifiedCount + 3);
    return {
      ...candidate,
      rate,
      affinity,
      score: Number((rate + affinity * 4).toFixed(3)),
    };
  });

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.order - b.order ||
      a.item.title.localeCompare(b.item.title)
  );

  const picked: typeof scored = [];
  const pickedPerType: Record<HomeRecommendationType, number> = {
    movie: 0,
    tv: 0,
    show: 0,
  };
  for (const candidate of scored) {
    if (picked.length >= limit) break;
    if (pickedPerType[candidate.type] >= MAX_PER_TYPE) continue;
    pickedPerType[candidate.type] += 1;
    picked.push(candidate);
  }
  if (picked.length < limit) {
    for (const candidate of scored) {
      if (picked.length >= limit) break;
      if (picked.includes(candidate)) continue;
      picked.push(candidate);
    }
  }

  return picked.map((candidate) => ({
    item: candidate.item,
    type: candidate.type,
    reason: describeReason({
      type: candidate.type,
      rate: candidate.rate,
      affinity: candidate.affinity,
    }),
    score: candidate.score,
  }));
}

interface CatalogEntry {
  year: string;
  type?: HomeRecommendationType;
  regions: string[];
  genres: string[];
}

interface MergedCandidate {
  franchiseKey: string;
  item: EnrichedDoubanItem;
  type: HomeRecommendationType;
  regions: string[];
  genres: string[];
  rawRate: number;
  order: number;
  hotListOrder: number;
  fromHotList: boolean;
  fromSeed: boolean;
  fromAi: boolean;
  seedVotes: number;
  seenSeedKeys: Set<string>;
  topSeedTitle?: string;
  topSeedWeight: number;
  aiReason?: string;
}

interface ScoredCandidate extends MergedCandidate {
  effectiveRate: number;
  genreScore: number;
  regionScore: number;
  mediaScore: number;
  tasteTotal: number;
  seedBoost: number;
  aiBoost: number;
  score: number;
  isPersonalized: boolean;
  bestMatchedRegion?: string;
  bestMatchedRegionAffinity: number;
  bestMatchedGenre?: string;
  bestMatchedGenreAffinity: number;
}

function inferCandidateType(
  item: EnrichedDoubanItem,
  explicitType: HomeRecommendationType | undefined,
  catalogType: HomeRecommendationType | undefined,
  fallbackType: HomeRecommendationType | undefined
): HomeRecommendationType {
  if (explicitType) return explicitType;
  if (catalogType) return catalogType;
  const genres = (item.genres ?? []).map(normalizeGenre);
  if (genres.includes('真人秀') || genres.includes('脱口秀')) {
    return 'show';
  }
  if (fallbackType) return fallbackType;
  return 'tv';
}

/**
 * 升级版首页个性化推荐引擎：
 * - 多维口味画像（地区 × 题材 × 介质，贝叶斯平滑，降权泛化「剧情」）
 * - 深度与时效加权，过滤 30 秒误点跳出
 * - 融合热榜 + 豆瓣种子「喜欢的人也喜欢」+ 可选 AI 推荐
 * - 系列级去重，剔除未上映的未来年份作品
 * - Hero 3+2 多样性槽位分配 + 剩余个性化条目分流至「猜你喜欢」横栏
 */
export function buildHomePersonalization(
  input: BuildHomePersonalizationInput
): HomePersonalizationResult {
  const limit = input.limit ?? 5;
  const maxPersonalizedHero = Math.min(
    limit,
    Math.max(0, input.maxPersonalizedHero ?? 3)
  );
  const railLimit = input.railLimit ?? 12;
  const nowMs = input.nowMs ?? Date.now();
  const currentYear = input.currentYear ?? new Date(nowMs).getFullYear();

  const normalizedSignals: HomeRecommendationSignal[] = [
    ...(input.playRecords ?? []).map((signal) => ({
      ...signal,
      sourceKind: signal.sourceKind ?? ('play' as const),
    })),
    ...(input.favorites ?? []).map((signal) => ({
      ...signal,
      sourceKind: signal.sourceKind ?? ('favorite' as const),
    })),
  ];

  // 1. 建立目录索引（热榜 + 种子 + AI），用于补全信号缺失的地区/题材/介质元数据
  const catalogByTitle = new Map<string, CatalogEntry[]>();
  const catalogByFranchise = new Map<string, CatalogEntry[]>();
  const hotCatalogTypeByFranchise = new Map<string, HomeRecommendationType>();

  const registerCatalogItem = (
    item: EnrichedDoubanItem,
    type?: HomeRecommendationType,
    isHotList = false
  ) => {
    const regions = uniqueStrings((item.regions ?? []).map(normalizeRegion));
    const genres = uniqueStrings((item.genres ?? []).map(normalizeGenre));
    const entry: CatalogEntry = {
      year: item.year || '',
      type,
      regions,
      genres,
    };
    const normTitle = normalizeTitle(item.title);
    if (normTitle) {
      const list = catalogByTitle.get(normTitle) ?? [];
      list.push(entry);
      catalogByTitle.set(normTitle, list);
    }
    const fKey = normalizeFranchiseKey(item.title);
    if (fKey) {
      const list = catalogByFranchise.get(fKey) ?? [];
      list.push(entry);
      catalogByFranchise.set(fKey, list);
      if (isHotList && type && !hotCatalogTypeByFranchise.has(fKey)) {
        hotCatalogTypeByFranchise.set(fKey, type);
      }
    }
  };

  for (const item of input.movies) registerCatalogItem(item, 'movie', true);
  for (const item of input.tvShows ?? []) registerCatalogItem(item, 'tv', true);
  for (const item of input.varietyShows ?? [])
    registerCatalogItem(item, 'show', true);
  for (const group of input.seedGroups ?? []) {
    for (const item of group.items) {
      registerCatalogItem(item, group.defaultType, false);
    }
  }
  for (const ai of input.aiCandidates ?? []) {
    registerCatalogItem(ai.item, ai.type, false);
  }

  // 2. 聚合观看/收藏信号，构建已看系列集合与多维口味画像
  const aggregatedSignals = aggregateSignalsByFranchise(
    normalizedSignals,
    nowMs
  );
  const seenFranchises = new Set<string>();
  const seenDoubanIds = new Set<string>();
  const signalPreferredTypeByFranchise = new Map<
    string,
    HomeRecommendationType
  >();

  const regionWeights = new Map<string, number>();
  const genreWeights = new Map<string, number>();
  const mediaWeights: Record<HomeRecommendationType, number> = {
    movie: 0,
    tv: 0,
    show: 0,
  };

  let totalMeaningfulWeight = 0;
  let totalRegionWeight = 0;
  let totalGenreWeight = 0;
  let totalMediaWeight = 0;

  for (const agg of aggregatedSignals) {
    const isSeen =
      agg.hasFavorite ||
      agg.hasMeaningfulPlay ||
      agg.hasUntimedSignal ||
      agg.weight > 0.1;
    if (isSeen) {
      seenFranchises.add(agg.franchiseKey);
      if (agg.signal.doubanId) {
        seenDoubanIds.add(agg.signal.doubanId);
      }
    }

    // 过滤误点跳出，避免污染口味画像
    const contributesToProfile =
      agg.hasFavorite || agg.hasMeaningfulPlay || agg.weight > 0.1;
    if (!contributesToProfile) continue;

    const signal = agg.signal;
    const normTitle = normalizeTitle(signal.title);
    const catalogMatches =
      catalogByTitle.get(normTitle) ??
      catalogByFranchise.get(agg.franchiseKey) ??
      [];
    const yearCompatibleMatches = catalogMatches.filter(
      (entry) => !signal.year || !entry.year || signal.year === entry.year
    );
    const effectiveMatches =
      yearCompatibleMatches.length > 0 ? yearCompatibleMatches : catalogMatches;

    // 推断信号介质类型
    let mediaType: HomeRecommendationType | undefined;
    if (signal.category) {
      mediaType = signal.category;
    } else {
      const matchedTypes = new Set<HomeRecommendationType>();
      for (const match of yearCompatibleMatches) {
        if (match.type) matchedTypes.add(match.type);
      }
      if (matchedTypes.size === 1) {
        mediaType = Array.from(matchedTypes)[0];
      } else if ((signal.totalEpisodes ?? 0) > 1) {
        mediaType = 'tv';
      } else if ((signal.totalEpisodes ?? 0) === 1) {
        mediaType = 'movie';
      }
    }

    if (mediaType) {
      signalPreferredTypeByFranchise.set(agg.franchiseKey, mediaType);
    }

    const regions =
      signal.regions && signal.regions.length > 0
        ? uniqueStrings(signal.regions.map(normalizeRegion))
        : uniqueStrings(
            effectiveMatches.reduce<string[]>(
              (acc, entry) => acc.concat(entry.regions),
              []
            )
          );

    const genres =
      signal.genres && signal.genres.length > 0
        ? uniqueStrings(signal.genres.map(normalizeGenre))
        : uniqueStrings(
            effectiveMatches.reduce<string[]>(
              (acc, entry) => acc.concat(entry.genres),
              []
            )
          );

    const w = agg.weight;
    totalMeaningfulWeight += w;

    if (mediaType) {
      mediaWeights[mediaType] += w;
      totalMediaWeight += w;
    }

    if (regions.length > 0) {
      totalRegionWeight += w;
      for (const region of regions) {
        regionWeights.set(region, (regionWeights.get(region) ?? 0) + w);
      }
    }

    if (genres.length > 0) {
      totalGenreWeight += w;
      for (const genre of genres) {
        const factor = genre === GENERIC_DRAMA_GENRE ? GENERIC_DRAMA_WEIGHT : 1;
        genreWeights.set(genre, (genreWeights.get(genre) ?? 0) + w * factor);
      }
    }
  }

  const regionDenom =
    (totalRegionWeight > 0 ? totalRegionWeight : totalMeaningfulWeight) +
    BAYESIAN_PRIOR;
  const genreDenom =
    (totalGenreWeight > 0 ? totalGenreWeight : totalMeaningfulWeight) +
    BAYESIAN_PRIOR;
  const mediaDenom =
    (totalMediaWeight > 0 ? totalMediaWeight : totalMeaningfulWeight) +
    BAYESIAN_PRIOR;

  const getRegionAffinity = (region: string): number =>
    (regionWeights.get(region) ?? 0) / regionDenom;
  const getGenreAffinity = (genre: string): number =>
    (genreWeights.get(genre) ?? 0) / genreDenom;
  const getMediaAffinity = (type: HomeRecommendationType): number =>
    mediaWeights[type] / mediaDenom;

  // 3. 合并热榜 + 种子 alsoLiked + AI 推荐，过滤已看/无海报/未上映，并按系列去重
  const mergedByFranchise = new Map<string, MergedCandidate>();
  let sequence = 0;

  const upsertCandidate = (params: {
    item: EnrichedDoubanItem;
    type: HomeRecommendationType;
    fromHotList?: boolean;
    hotListOrder?: number;
    seedTitle?: string;
    seedWeight?: number;
    fromSeed?: boolean;
    fromAi?: boolean;
    aiReason?: string;
  }) => {
    const { item } = params;
    if (!item.poster?.trim()) return;

    const franchiseKey = normalizeFranchiseKey(item.title);
    if (!franchiseKey) return;
    if (seenFranchises.has(franchiseKey)) return;
    if (item.id && seenDoubanIds.has(item.id)) return;

    const itemYear = parseYear(item.year);
    if (itemYear !== null && itemYear > currentYear) return;

    const rawRate = parseRate(item.rate);
    const regions = uniqueStrings((item.regions ?? []).map(normalizeRegion));
    const genres = uniqueStrings((item.genres ?? []).map(normalizeGenre));
    const cleanAiReason = sanitizeAiReason(params.aiReason ?? item.aiReason);
    const order = sequence++;

    const normalizedSeedKey = params.seedTitle
      ? normalizeFranchiseKey(params.seedTitle) || params.seedTitle.trim()
      : '';
    const seedVoteIncrement =
      params.fromSeed && normalizedSeedKey
        ? Math.min(1.25, Math.max(0.5, params.seedWeight ?? 1))
        : 0;

    const existing = mergedByFranchise.get(franchiseKey);
    if (!existing) {
      const seenSeedKeys = new Set<string>();
      if (params.fromSeed && normalizedSeedKey) {
        seenSeedKeys.add(normalizedSeedKey);
      }
      mergedByFranchise.set(franchiseKey, {
        franchiseKey,
        item: {
          ...item,
          regions: regions.length > 0 ? regions : item.regions,
          genres: genres.length > 0 ? genres : item.genres,
        },
        type: params.type,
        regions,
        genres,
        rawRate,
        order,
        hotListOrder: params.fromHotList
          ? params.hotListOrder ?? order
          : Number.MAX_SAFE_INTEGER,
        fromHotList: Boolean(params.fromHotList),
        fromSeed: Boolean(params.fromSeed),
        fromAi: Boolean(params.fromAi),
        seedVotes: seedVoteIncrement,
        seenSeedKeys,
        topSeedTitle: params.fromSeed ? params.seedTitle : undefined,
        topSeedWeight: params.fromSeed ? params.seedWeight ?? 0 : 0,
        aiReason: cleanAiReason || undefined,
      });
      return;
    }

    // 同一系列内保留评分最高的条目（同分保留元数据更全或热榜靠前的条目），同时合并信号来源
    const existingMetaRichness =
      existing.regions.length + existing.genres.length;
    const incomingMetaRichness = regions.length + genres.length;
    const shouldReplaceCanonical =
      rawRate > existing.rawRate ||
      (rawRate === existing.rawRate &&
        incomingMetaRichness > existingMetaRichness);

    const mergedRegions = uniqueStrings([...existing.regions, ...regions]);
    const mergedGenres = uniqueStrings([...existing.genres, ...genres]);

    if (shouldReplaceCanonical) {
      existing.item = {
        ...item,
        regions: mergedRegions.length > 0 ? mergedRegions : item.regions,
        genres: mergedGenres.length > 0 ? mergedGenres : item.genres,
      };
      existing.rawRate = rawRate;
      if (params.fromHotList) {
        existing.type = params.type;
      }
    } else {
      existing.item = {
        ...existing.item,
        regions:
          mergedRegions.length > 0 ? mergedRegions : existing.item.regions,
        genres: mergedGenres.length > 0 ? mergedGenres : existing.item.genres,
      };
    }

    existing.regions = mergedRegions;
    existing.genres = mergedGenres;

    if (params.fromHotList) {
      existing.fromHotList = true;
      existing.hotListOrder = Math.min(
        existing.hotListOrder,
        params.hotListOrder ?? order
      );
      existing.type = params.type;
    }

    if (params.fromSeed) {
      existing.fromSeed = true;
      if (normalizedSeedKey && !existing.seenSeedKeys.has(normalizedSeedKey)) {
        existing.seenSeedKeys.add(normalizedSeedKey);
        existing.seedVotes += seedVoteIncrement;
      }
      if (
        params.seedTitle &&
        (params.seedWeight ?? 0) > existing.topSeedWeight
      ) {
        existing.topSeedTitle = params.seedTitle;
        existing.topSeedWeight = params.seedWeight ?? 0;
      }
    }

    if (params.fromAi) {
      existing.fromAi = true;
      if (!existing.aiReason && cleanAiReason) {
        existing.aiReason = cleanAiReason;
      }
    }
  };

  input.movies.forEach((item, index) =>
    upsertCandidate({
      item,
      type: 'movie',
      fromHotList: true,
      hotListOrder: index,
    })
  );
  (input.tvShows ?? []).forEach((item, index) =>
    upsertCandidate({
      item,
      type: 'tv',
      fromHotList: true,
      hotListOrder: index,
    })
  );
  (input.varietyShows ?? []).forEach((item, index) =>
    upsertCandidate({
      item,
      type: 'show',
      fromHotList: true,
      hotListOrder: index,
    })
  );

  for (const group of input.seedGroups ?? []) {
    if (!group.items || group.items.length === 0) continue;
    if (group.source === 'douban-also-liked' && group.seedWeight <= 0) continue;
    const seedFKey = normalizeFranchiseKey(group.seedTitle);
    const seedFallbackType =
      group.defaultType ??
      (seedFKey ? signalPreferredTypeByFranchise.get(seedFKey) : undefined);

    for (const item of group.items) {
      const fKey = normalizeFranchiseKey(item.title);
      const catalogType = fKey
        ? hotCatalogTypeByFranchise.get(fKey)
        : undefined;
      const inferredType = inferCandidateType(
        item,
        undefined,
        catalogType,
        seedFallbackType
      );
      upsertCandidate({
        item,
        type: inferredType,
        seedTitle: group.seedTitle,
        seedWeight: group.seedWeight,
        fromSeed: group.source === 'douban-also-liked',
        fromAi: group.source === 'ai',
        aiReason: group.source === 'ai' ? item.aiReason : undefined,
      });
    }
  }

  for (const aiCandidate of input.aiCandidates ?? []) {
    const fKey = normalizeFranchiseKey(aiCandidate.item.title);
    const catalogType = fKey ? hotCatalogTypeByFranchise.get(fKey) : undefined;
    const inferredType = inferCandidateType(
      aiCandidate.item,
      aiCandidate.type,
      catalogType,
      undefined
    );
    upsertCandidate({
      item: aiCandidate.item,
      type: inferredType,
      fromAi: true,
      aiReason: aiCandidate.reason ?? aiCandidate.item.aiReason,
    });
  }

  const hasPersonalProfile = totalMeaningfulWeight > 0;

  // 4. 多维打分
  const scored: ScoredCandidate[] = Array.from(mergedByFranchise.values()).map(
    (candidate) => {
      let bestMatchedRegion: string | undefined;
      let bestMatchedRegionAffinity = 0;
      for (const region of candidate.regions) {
        const aff = getRegionAffinity(region);
        if (aff > bestMatchedRegionAffinity) {
          bestMatchedRegionAffinity = aff;
          bestMatchedRegion = region;
        }
      }
      const regionScore = Math.min(1, bestMatchedRegionAffinity);

      const genreAffinities: Array<{ genre: string; affinity: number }> = [];
      let bestMatchedGenre: string | undefined;
      let bestMatchedGenreAffinity = 0;
      for (const genre of candidate.genres) {
        const aff = getGenreAffinity(genre);
        if (aff > 0) {
          genreAffinities.push({ genre, affinity: aff });
        }
        if (genre !== GENERIC_DRAMA_GENRE && aff > bestMatchedGenreAffinity) {
          bestMatchedGenreAffinity = aff;
          bestMatchedGenre = genre;
        }
      }
      genreAffinities.sort((a, b) => b.affinity - a.affinity);
      const g1 = genreAffinities[0]?.affinity ?? 0;
      const g2 = genreAffinities[1]?.affinity ?? 0;
      const g3 = genreAffinities[2]?.affinity ?? 0;
      const genreScore = Math.min(1, g1 + 0.35 * g2 + 0.15 * g3);

      const mediaScore = Math.min(1, getMediaAffinity(candidate.type));

      const tasteTotal =
        genreScore * 3.8 +
        regionScore * 2.2 +
        genreScore * regionScore * 2.5 +
        mediaScore * 1.2;

      const seedBoost = Math.min(4.0, candidate.seedVotes * 1.4);
      const aiBoost = candidate.fromAi ? 2.4 : 0;

      const isPersonalized =
        candidate.fromSeed ||
        candidate.fromAi ||
        (hasPersonalProfile &&
          (tasteTotal >= 1.0 ||
            (genreScore >= 0.2 && regionScore >= 0.2) ||
            genreScore >= 0.35 ||
            mediaScore >= 0.45));

      const itemYear = parseYear(candidate.item.year);
      const isRecent = itemYear !== null && itemYear >= currentYear - 1;
      const effectiveRate =
        candidate.rawRate > 0
          ? candidate.rawRate
          : isPersonalized ||
            (hasPersonalProfile && isRecent && tasteTotal > 0.8)
          ? UNRATED_NEUTRAL_PRIOR
          : 0;

      const score = Number(
        (effectiveRate * 0.75 + tasteTotal + seedBoost + aiBoost).toFixed(3)
      );

      return {
        ...candidate,
        effectiveRate,
        genreScore,
        regionScore,
        mediaScore,
        tasteTotal,
        seedBoost,
        aiBoost,
        score,
        isPersonalized,
        bestMatchedRegion,
        bestMatchedRegionAffinity,
        bestMatchedGenre,
        bestMatchedGenreAffinity,
      };
    }
  );

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.rawRate - a.rawRate ||
      a.order - b.order ||
      a.item.title.localeCompare(b.item.title)
  );

  // 5. 生成理由文案与整体口味摘要
  const buildReason = (
    candidate: ScoredCandidate,
    isDiscoverySlot: boolean
  ): string => {
    if (!isDiscoverySlot) {
      if (candidate.fromSeed && candidate.topSeedTitle) {
        return `看过《${formatShortSeedTitle(
          candidate.topSeedTitle
        )}》的人也喜欢`;
      }
      if (candidate.fromAi) {
        return candidate.aiReason || '结合近期观影为你精选';
      }
      if (
        candidate.bestMatchedRegion &&
        candidate.bestMatchedGenre &&
        candidate.bestMatchedRegionAffinity >= 0.25 &&
        candidate.bestMatchedGenreAffinity >= 0.25
      ) {
        const label = formatRegionGenreLabel(
          candidate.bestMatchedRegion,
          candidate.bestMatchedGenre
        );
        return `你常看${label}，优先推荐`;
      }
      if (candidate.mediaScore >= 0.45) {
        return `你常看${TYPE_LABELS[candidate.type]}，优先推荐`;
      }
    }

    if (candidate.rawRate >= 8.5) return '本周口碑高分';
    return `本周${TYPE_LABELS[candidate.type]}热榜`;
  };

  let tasteSummary: string | undefined;
  if (hasPersonalProfile) {
    let topRegion: string | undefined;
    let topRegionAff = 0;
    regionWeights.forEach((_weight, region) => {
      const aff = getRegionAffinity(region);
      if (aff > topRegionAff) {
        topRegionAff = aff;
        topRegion = region;
      }
    });

    let topGenre: string | undefined;
    let topGenreAff = 0;
    genreWeights.forEach((_weight, genre) => {
      if (genre === GENERIC_DRAMA_GENRE) return;
      const aff = getGenreAffinity(genre);
      if (aff > topGenreAff) {
        topGenreAff = aff;
        topGenre = genre;
      }
    });

    let topMedia: HomeRecommendationType | undefined;
    let topMediaAff = 0;
    (['movie', 'tv', 'show'] as HomeRecommendationType[]).forEach((type) => {
      const aff = getMediaAffinity(type);
      if (aff > topMediaAff) {
        topMediaAff = aff;
        topMedia = type;
      }
    });

    if (topRegion && topGenre && topRegionAff >= 0.3 && topGenreAff >= 0.3) {
      tasteSummary = formatRegionGenreLabel(topRegion, topGenre);
    } else if (topGenre && topGenreAff >= 0.35) {
      tasteSummary = topGenre;
    } else if (topMedia && topMediaAff >= 0.45) {
      tasteSummary = TYPE_LABELS[topMedia];
    }
  }

  // 6. Hero 3+2 槽位分配：最多 maxPersonalizedHero 张个性化 + 至少剩余槽位留给主流热榜发现
  const heroPicked: Array<{
    candidate: ScoredCandidate;
    isDiscoverySlot: boolean;
  }> = [];
  const heroFranchises = new Set<string>();
  const pickedPerType: Record<HomeRecommendationType, number> = {
    movie: 0,
    tv: 0,
    show: 0,
  };

  const personalizedPool = scored.filter((c) => c.isPersonalized);
  const mainstreamHotPool = scored
    .filter((c) => c.fromHotList && !c.isPersonalized)
    .sort(
      (a, b) =>
        b.rawRate - a.rawRate ||
        a.hotListOrder - b.hotListOrder ||
        a.item.title.localeCompare(b.item.title)
    );
  const allHotPool = scored
    .filter((c) => c.fromHotList)
    .sort(
      (a, b) =>
        b.rawRate - a.rawRate ||
        a.hotListOrder - b.hotListOrder ||
        a.item.title.localeCompare(b.item.title)
    );

  const pushHero = (
    candidate: ScoredCandidate,
    isDiscoverySlot: boolean
  ): void => {
    heroPicked.push({ candidate, isDiscoverySlot });
    heroFranchises.add(candidate.franchiseKey);
    pickedPerType[candidate.type] += 1;
  };

  // Phase 1: 选最多 maxPersonalizedHero 张个性化推荐
  const personalizedTypeCap = Math.max(MAX_PER_TYPE, maxPersonalizedHero);
  for (const candidate of personalizedPool) {
    if (heroPicked.length >= maxPersonalizedHero) break;
    if (heroFranchises.has(candidate.franchiseKey)) continue;
    if (pickedPerType[candidate.type] >= personalizedTypeCap) continue;
    pushHero(candidate, false);
  }
  if (heroPicked.length < maxPersonalizedHero) {
    for (const candidate of personalizedPool) {
      if (heroPicked.length >= maxPersonalizedHero) break;
      if (heroFranchises.has(candidate.franchiseKey)) continue;
      pushHero(candidate, false);
    }
  }

  // Phase 2: 用非个性化主流热榜填满剩余发现槽位（遵守每类 <= 3 的多样性上限）
  for (const candidate of mainstreamHotPool) {
    if (heroPicked.length >= limit) break;
    if (heroFranchises.has(candidate.franchiseKey)) continue;
    if (pickedPerType[candidate.type] >= MAX_PER_TYPE) continue;
    pushHero(candidate, true);
  }
  if (heroPicked.length < limit) {
    for (const candidate of mainstreamHotPool) {
      if (heroPicked.length >= limit) break;
      if (heroFranchises.has(candidate.franchiseKey)) continue;
      pushHero(candidate, true);
    }
  }

  // 若热榜全部命中用户口味导致非个性化热榜不足，仍优先用不同类型的高分热榜补齐发现槽位
  if (heroPicked.length < limit) {
    for (const candidate of allHotPool) {
      if (heroPicked.length >= limit) break;
      if (heroFranchises.has(candidate.franchiseKey)) continue;
      if (pickedPerType[candidate.type] >= MAX_PER_TYPE) continue;
      pushHero(candidate, true);
    }
  }
  if (heroPicked.length < limit) {
    for (const candidate of allHotPool) {
      if (heroPicked.length >= limit) break;
      if (heroFranchises.has(candidate.franchiseKey)) continue;
      pushHero(candidate, true);
    }
  }

  // Phase 3: 热榜本身不足时，从剩余个性化池兜底补齐 Hero
  if (heroPicked.length < limit) {
    for (const candidate of personalizedPool) {
      if (heroPicked.length >= limit) break;
      if (heroFranchises.has(candidate.franchiseKey)) continue;
      pushHero(candidate, false);
    }
  }

  const personalizedHeroCount = heroPicked.filter(
    (entry) => !entry.isDiscoverySlot && entry.candidate.isPersonalized
  ).length;

  const hero: HomeRecommendation[] = heroPicked.map(
    ({ candidate, isDiscoverySlot }) => ({
      item: candidate.item,
      type: candidate.type,
      reason: buildReason(candidate, isDiscoverySlot),
      score: candidate.score,
    })
  );

  // 7. 「猜你喜欢」横栏：取剩余未出现在 Hero 中的个性化候选（冷启动 / 纯误点返回空数组）
  const rail: HomeRecommendation[] =
    railLimit > 0
      ? personalizedPool
          .filter((candidate) => !heroFranchises.has(candidate.franchiseKey))
          .slice(0, railLimit)
          .map((candidate) => ({
            item: candidate.item,
            type: candidate.type,
            reason: buildReason(candidate, false),
            score: candidate.score,
          }))
      : [];

  return {
    hero,
    rail,
    tasteSummary,
    personalizedHeroCount,
  };
}

/** 推荐的稳定标识，用于 React key 与「推荐列表是否变化」判断。 */
export function getHomeRecommendationKey(
  recommendation: HomeRecommendation
): string {
  return `${recommendation.type}:${
    recommendation.item.id || recommendation.item.title
  }`;
}
