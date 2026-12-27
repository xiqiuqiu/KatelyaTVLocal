export interface DoubanCardSubtitleMeta {
  year: string;
  regions: string[];
  genres: string[];
}

export interface DoubanResolvedSubject {
  id: string;
  title: string;
  kind: 'movie' | 'tv';
  year: string;
  rate: string;
  poster: string;
  regions: string[];
  genres: string[];
}

export interface DoubanSearchQuery {
  title: string;
  year?: string;
  preferKind?: 'movie' | 'tv';
  currentYear?: number;
}

const KNOWN_DOUBAN_REGIONS = new Set<string>([
  '中国大陆',
  '中国台湾',
  '中国香港',
  '日本',
  '韩国',
  '美国',
  '英国',
  '法国',
  '德国',
  '西班牙',
  '泰国',
  '印度',
  '加拿大',
  '澳大利亚',
  '丹麦',
  '俄罗斯',
  '意大利',
  '瑞典',
  '挪威',
  '芬兰',
  '新加坡',
  '马来西亚',
  '巴西',
  '墨西哥',
  '新西兰',
  '爱尔兰',
  '比利时',
  '荷兰',
  '瑞士',
  '奥地利',
  '波兰',
  '捷克',
  '土耳其',
  '伊朗',
  '以色列',
  '阿根廷',
  '冰岛',
  '法罗群岛',
  '中国澳门',
  '香港',
  '台湾',
  '内地',
  '越南',
  '菲律宾',
  '印度尼西亚',
  '印尼',
  '南非',
  '乌克兰',
  '匈牙利',
  '希腊',
  '葡萄牙',
  '哥伦比亚',
  '智利',
  '秘鲁',
  '埃及',
  '苏联',
  '西德',
  '捷克斯洛伐克',
  '南斯拉夫',
  '罗马尼亚',
  '保加利亚',
  '克罗地亚',
  '塞尔维亚',
  '立陶宛',
  '爱沙尼亚',
  '拉脱维亚',
  '哈萨克斯坦',
  '蒙古',
  '朝鲜',
  '巴基斯坦',
  '孟加拉国',
  '尼泊尔',
  '斯里兰卡',
  '柬埔寨',
  '老挝',
  '缅甸',
  '沙特阿拉伯',
  '阿联酋',
  '卡塔尔',
  '黎巴嫩',
  '约旦',
  '摩洛哥',
  '突尼斯',
  '尼日利亚',
  '肯尼亚',
  '古巴',
  '委内瑞拉',
  '乌拉圭',
  '卢森堡',
  '马耳他',
  '塞浦路斯',
  '斯洛伐克',
  '斯洛文尼亚',
  '格鲁吉亚',
  '亚美尼亚',
]);

const BRACKETED_ANNOTATION_RE = /[（(【[][^）)】\]]*[）)】\]]/g;
const SEASON_OR_ARC_SUFFIX_RE =
  /(?:年番\s*\d*|第[一二三四五六七八九十百0-9]+[季部辑集]|season\s*\d+|前传.*|番外.*|特别篇.*|剧场版.*)/gi;
const TRAILING_QUERY_SUFFIX_RE =
  /(?:[\s：:·・\-—–]*(?:年番\s*\d*|第[一二三四五六七八九十百0-9]+[季部辑集]|season\s*\d+))+$/i;
const WHITESPACE_AND_PUNCT_RE = /[\s\p{P}\p{S}]+/gu;

function splitSubtitleTokens(segment?: string): string[] {
  if (!segment) return [];
  const seen = new Set<string>();
  const tokens: string[] = [];

  for (const raw of segment.trim().split(/\s+/)) {
    const token = raw.trim();
    if (!token || seen.has(token)) continue;
    seen.add(token);
    tokens.push(token);
  }

  return tokens;
}

function isKnownRegionSegment(tokens: string[]): boolean {
  return (
    tokens.length > 0 && tokens.some((token) => KNOWN_DOUBAN_REGIONS.has(token))
  );
}

/**
 * Parses Douban `card_subtitle`, e.g.:
 * - `"2026 / 中国大陆 / 动作 动画 奇幻 / 导演 / 主演"`
 * - `"中国大陆 / 动画 奇幻 / 导演 / 主演"` (missing year)
 */
export function parseDoubanCardSubtitle(
  subtitle?: string | null
): DoubanCardSubtitleMeta {
  if (!subtitle || typeof subtitle !== 'string' || !subtitle.trim()) {
    return { year: '', regions: [], genres: [] };
  }

  const segments = subtitle.split('/').map((segment) => segment.trim());
  let cursor = 0;
  while (cursor < segments.length && !segments[cursor]) {
    cursor += 1;
  }

  if (cursor >= segments.length) {
    return { year: '', regions: [], genres: [] };
  }

  let year = '';
  const leadingYearMatch = segments[cursor].match(/^(\d{4})(?:$|[^\d])/);
  if (leadingYearMatch) {
    year = leadingYearMatch[1];
    cursor += 1;
  } else {
    const fallbackYearMatch = subtitle.match(/(\d{4})/);
    if (fallbackYearMatch) {
      year = fallbackYearMatch[1];
    }
  }

  const firstTokens = splitSubtitleTokens(segments[cursor]);
  if (isKnownRegionSegment(firstTokens)) {
    const genreSegment = segments[cursor + 1];
    const genres =
      genreSegment && !/^\d{4}$/.test(genreSegment)
        ? splitSubtitleTokens(genreSegment)
        : [];
    return {
      year,
      regions: firstTokens,
      genres,
    };
  }

  // Year present but region omitted: e.g. "2026 / 动画 奇幻"
  if (leadingYearMatch && firstTokens.length > 0) {
    return {
      year,
      regions: [],
      genres: firstTokens,
    };
  }

  return { year, regions: [], genres: [] };
}

/**
 * Collapses arc, season, 年番, and edition suffixes to a normalized base
 * franchise title for matching/deduplication.
 */
export function normalizeDoubanFranchiseTitle(title?: string | null): string {
  if (!title || typeof title !== 'string') return '';
  let normalized = title.trim().toLowerCase();
  if (!normalized) return '';

  normalized = normalized.replace(BRACKETED_ANNOTATION_RE, ' ').trim();

  const arcMatch = normalized.match(/^([^：:·・]+)[：:·・].*$/);
  if (arcMatch && arcMatch[1].trim().length >= 2) {
    normalized = arcMatch[1].trim();
  }

  const withoutSuffixes = normalized
    .replace(SEASON_OR_ARC_SUFFIX_RE, ' ')
    .trim();
  if (withoutSuffixes) {
    normalized = withoutSuffixes;
  }

  normalized = normalized.replace(WHITESPACE_AND_PUNCT_RE, '');

  const withoutTrailingDigits = normalized.replace(/\d+$/, '');
  if (withoutTrailingDigits) {
    normalized = withoutTrailingDigits;
  }

  return normalized;
}

/**
 * Strips bracketed annotations and trailing season / 年番 suffixes to produce
 * cleaner Douban search queries.
 */
export function stripDoubanQuerySuffix(title?: string | null): string {
  if (!title || typeof title !== 'string') return '';
  const trimmed = title.trim();
  if (!trimmed) return '';

  const withoutBrackets = trimmed
    .replace(BRACKETED_ANNOTATION_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const stripped = withoutBrackets.replace(TRAILING_QUERY_SUFFIX_RE, '').trim();

  return stripped || withoutBrackets || trimmed;
}

interface RawRexxarSubject {
  id?: unknown;
  title?: unknown;
  type?: unknown;
  type_name?: unknown;
  year?: unknown;
  card_subtitle?: unknown;
  cover_url?: unknown;
  cover?: unknown;
  pic?: { normal?: unknown; large?: unknown };
  rating?: { value?: unknown };
  is_tv?: unknown;
  is_released?: unknown;
}

interface RawRexxarSearchItem extends RawRexxarSubject {
  target_type?: unknown;
  target?: RawRexxarSubject;
}

const NON_VIDEO_TYPE_NAMES = new Set([
  '图书',
  '读书',
  '音乐',
  '影人',
  '人物',
  '片单',
  '游戏',
  '舞台剧',
]);

function compactTitle(value: string): string {
  return value.trim().toLowerCase().replace(WHITESPACE_AND_PUNCT_RE, '');
}

function parseFourDigitYear(value?: string | number | null): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const match = String(value).match(/(\d{4})/);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function resolveCandidateKind(
  entry: RawRexxarSearchItem,
  target: RawRexxarSubject,
  preferKind?: 'movie' | 'tv'
): 'movie' | 'tv' | null {
  const targetType =
    typeof target.type === 'string' ? target.type.trim().toLowerCase() : '';
  const entryTargetType =
    typeof entry.target_type === 'string'
      ? entry.target_type.trim().toLowerCase()
      : '';
  const entryType =
    typeof entry.type === 'string' ? entry.type.trim().toLowerCase() : '';

  const typeName =
    (typeof target.type_name === 'string' && target.type_name.trim()) ||
    (typeof entry.type_name === 'string' && entry.type_name.trim()) ||
    '';

  const nonVideoType = targetType || entryTargetType || entryType;
  if (
    nonVideoType &&
    nonVideoType !== 'movie' &&
    nonVideoType !== 'tv' &&
    nonVideoType !== 'subject'
  ) {
    return null;
  }

  if (typeName && NON_VIDEO_TYPE_NAMES.has(typeName)) {
    return null;
  }

  if (targetType === 'tv' || target.is_tv === true) return 'tv';
  if (typeName === '电视剧' || typeName === '剧集' || typeName === '综艺') {
    return 'tv';
  }
  if (targetType === 'movie' || target.is_tv === false || typeName === '电影') {
    return 'movie';
  }
  if (entryTargetType === 'tv' || entryType === 'tv') return 'tv';
  if (entryTargetType === 'movie' || entryType === 'movie') return 'movie';

  return preferKind ?? 'movie';
}

function parseCandidateRate(rating: { value?: unknown } | undefined): {
  rate: string;
  numericRate: number;
} {
  const value = rating?.value;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return { rate: value.toFixed(1), numericRate: value };
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number.parseFloat(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      return { rate: value.trim(), numericRate: parsed };
    }
  }
  return { rate: '', numericRate: 0 };
}

function parseCandidatePoster(target: RawRexxarSubject): string {
  const raw =
    (typeof target.pic?.normal === 'string' && target.pic.normal) ||
    (typeof target.pic?.large === 'string' && target.pic.large) ||
    (typeof target.cover_url === 'string' && target.cover_url) ||
    (typeof target.cover === 'string' && target.cover) ||
    '';
  return raw.trim().replace(/^http:/, 'https:');
}

/**
 * Pure parser and scorer for `m.douban.com/rexxar/api/v2/search/subjects`.
 * Picks the best matching movie/TV subject for a title query.
 */
export function pickBestDoubanSearchSubject(
  payload: unknown,
  query: DoubanSearchQuery
): DoubanResolvedSubject | null {
  const rawQuery = query.title?.trim() || '';
  if (!rawQuery || !payload || typeof payload !== 'object') return null;

  const items = (payload as { subjects?: { items?: unknown } }).subjects?.items;
  if (!Array.isArray(items) || items.length === 0) return null;

  const compactQuery = compactTitle(rawQuery);
  const cleanQuery = compactTitle(stripDoubanQuerySuffix(rawQuery));
  const franchiseQuery = normalizeDoubanFranchiseTitle(rawQuery);
  const queryYear = parseFourDigitYear(query.year);
  const currentYear = query.currentYear ?? new Date().getFullYear();

  let bestCandidate: DoubanResolvedSubject | null = null;
  let bestScore = -Infinity;

  for (const rawEntry of items) {
    if (!rawEntry || typeof rawEntry !== 'object') continue;
    const entry = rawEntry as RawRexxarSearchItem;
    const target =
      entry.target && typeof entry.target === 'object' ? entry.target : entry;

    const kind = resolveCandidateKind(entry, target, query.preferKind);
    if (!kind) continue;

    const id =
      typeof target.id === 'string' || typeof target.id === 'number'
        ? String(target.id).trim()
        : '';
    const title = typeof target.title === 'string' ? target.title.trim() : '';
    if (!id || !/^\d+$/.test(id) || !title) continue;

    const compactCand = compactTitle(title);
    const franchiseCand = normalizeDoubanFranchiseTitle(title);

    let score = 0;
    if (compactCand === compactQuery) {
      score += 120;
    } else if (cleanQuery && compactCand === cleanQuery) {
      score += 108;
    } else if (
      franchiseQuery &&
      franchiseCand &&
      franchiseCand === franchiseQuery
    ) {
      score += 95;
    } else if (
      franchiseQuery.length >= 2 &&
      franchiseCand.length >= 2 &&
      (franchiseCand.includes(franchiseQuery) ||
        franchiseQuery.includes(franchiseCand))
    ) {
      const lengthRatio =
        Math.min(franchiseCand.length, franchiseQuery.length) /
        Math.max(franchiseCand.length, franchiseQuery.length);
      score += Math.round(35 + lengthRatio * 30);
    } else {
      continue;
    }

    const subtitle = parseDoubanCardSubtitle(
      typeof target.card_subtitle === 'string' ? target.card_subtitle : ''
    );
    const explicitYear = parseFourDigitYear(
      typeof target.year === 'string' || typeof target.year === 'number'
        ? target.year
        : null
    );
    const year = explicitYear ? String(explicitYear) : subtitle.year;
    const candYear = parseFourDigitYear(year);

    const { rate, numericRate } = parseCandidateRate(target.rating);

    // Strongly penalize unreleased future years unless explicitly queried
    if (candYear !== null && candYear > currentYear && queryYear !== candYear) {
      score -= 90;
    } else if (target.is_released === false && numericRate <= 0) {
      score -= 25;
    }

    // Year proximity scoring
    if (queryYear !== null && candYear !== null) {
      const diff = Math.abs(candYear - queryYear);
      if (diff === 0) {
        score += 40;
      } else if (diff === 1) {
        score += 22;
      } else if (diff === 2) {
        score += 10;
      } else if (diff <= 4) {
        score += 2;
      } else {
        score -= Math.min(25, (diff - 4) * 3);
      }
    }

    // Rated bonus (released & audience-validated titles)
    if (numericRate > 0) {
      score += 24 + Math.min(10, numericRate);
    }

    // Media kind preference bonus
    if (query.preferKind && kind === query.preferKind) {
      score += 18;
    }

    if (score > bestScore) {
      bestScore = score;
      bestCandidate = {
        id,
        title,
        kind,
        year,
        rate,
        poster: parseCandidatePoster(target),
        regions: subtitle.regions,
        genres: subtitle.genres,
      };
    }
  }

  return bestCandidate;
}
