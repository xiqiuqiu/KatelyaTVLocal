import { mapWithConcurrency } from '@/lib/ai-find/concurrency';
import type { AiModelMessage } from '@/lib/ai-find/types';

export type AiHomeMediaType = 'movie' | 'tv' | 'show';

export interface AiHomeHistorySeed {
  title: string;
  year?: string;
  regions?: string[];
  genres?: string[];
  episodesWatched?: number;
  isFavorite?: boolean;
}

export interface AiHomeRecommendationCandidate {
  title: string;
  year?: string;
  type: AiHomeMediaType;
  reason: string;
}

export interface AiHomeRecommendationItem {
  id: string;
  title: string;
  poster: string;
  rate: string;
  year: string;
  type: AiHomeMediaType;
  regions: string[];
  genres: string[];
  reason: string;
}

export interface AiHomeDoubanFetchResponse {
  ok: boolean;
  status?: number;
  json: () => Promise<unknown>;
}

export type AiHomeDoubanFetcher = (
  input: string,
  init?: RequestInit
) => Promise<AiHomeDoubanFetchResponse>;

export interface VerifyAiCandidatesOptions {
  currentYear?: number;
  timeoutMs?: number;
  concurrency?: number;
  excludedTitles?: readonly string[];
}

const MAX_SEEDS = 10;
const MAX_PARSED_CANDIDATES = 6;
const MAX_REASON_LENGTH = 22;
const DEFAULT_REASON = '贴合你的近期观影口味';
const DEFAULT_DOUBAN_CONCURRENCY = 2;
const DEFAULT_DOUBAN_TIMEOUT_MS = 6000;

const DOUBAN_SEARCH_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
  Referer: 'https://movie.douban.com/',
  Origin: 'https://movie.douban.com',
  Accept: 'application/json, text/plain, */*',
};

const KNOWN_DOUBAN_REGIONS = new Set<string>([
  '中国大陆',
  '中国台湾',
  '中国香港',
  '中国澳门',
  '台湾',
  '香港',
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
  '苏联',
  '西德',
  '捷克斯洛伐克',
  '菲律宾',
  '越南',
  '印度尼西亚',
  '印尼',
  '哥伦比亚',
  '智利',
  '希腊',
  '匈牙利',
  '葡萄牙',
  '南非',
  '乌克兰',
  '罗马尼亚',
]);

const KNOWN_DOUBAN_GENRES = new Set<string>([
  '剧情',
  '喜剧',
  '动作',
  '爱情',
  '科幻',
  '动画',
  '悬疑',
  '惊悚',
  '恐怖',
  '犯罪',
  '奇幻',
  '冒险',
  '灾难',
  '战争',
  '历史',
  '传记',
  '纪录片',
  '歌舞',
  '音乐',
  '家庭',
  '儿童',
  '武侠',
  '古装',
  '运动',
  '西部',
  '戏曲',
  '真人秀',
  '脱口秀',
  '综艺',
  '短片',
  '同性',
  '情色',
  '黑色电影',
  '鬼怪',
  '荒诞',
  '校园',
  '励志',
  '美食',
  '旅行',
  '选秀',
  '访谈',
  '晚会',
  '仙侠',
  '玄幻',
]);

const SHOW_GENRES = new Set<string>([
  '真人秀',
  '脱口秀',
  '综艺',
  '选秀',
  '访谈',
]);

const DEFAULT_DOUBAN_POSTER_PATTERN =
  /(?:movie_default|tv_default|subject_default)/i;

function stripOuterBookMarks(title: string): string {
  return title
    .trim()
    .replace(/^[《「『"']+|[》」』"']+$/g, '')
    .trim();
}

function normalizeExactTitle(title?: string | null): string {
  if (!title) return '';
  return stripOuterBookMarks(title)
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

/**
 * Normalizes a title down to its franchise base so season/arc/edition variants
 * (e.g. "凡人修仙传 年番4", "凡人修仙传：初入星海", "庆余年 第二季") collapse together.
 */
export function normalizeAiHomeFranchiseTitle(title?: string | null): string {
  if (!title) return '';
  let text = stripOuterBookMarks(title);
  if (!text) return '';

  // Remove bracketed annotations like [国漫], 【4K】, (2024), （第一季）
  const withoutBrackets = text
    .replace(/(?:\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）)/g, ' ')
    .trim();
  if (withoutBrackets) {
    text = withoutBrackets;
  }

  // Strip arc subtitle after ： / : / · / ・ when prefix has >= 2 meaningful chars
  const subtitleMatch = text.match(/^([^：:·・]+)[：:·・].+$/);
  if (subtitleMatch) {
    const prefix = subtitleMatch[1].trim();
    if (prefix.length >= 2 && !/^[a-z]{1,2}$/i.test(prefix)) {
      text = prefix;
    }
  }

  // Strip season / arc / special edition suffixes
  text = text
    .replace(/年番\s*\d*/gi, ' ')
    .replace(/第[一二三四五六七八九十百零两0-9]+[季部辑集篇期话]/g, ' ')
    .replace(/\bseason\s*\d+\b/gi, ' ')
    .replace(/\bs\d+\b/gi, ' ')
    .replace(
      /(?:前传|番外|特别篇|剧场版|大电影|总集篇|重制版|重置版|完结篇).*$/g,
      ' '
    )
    .trim();

  const compacted = text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  if (!compacted) return '';

  // Strip trailing season digits (e.g. "庆余年2" -> "庆余年") without erasing pure-number titles like "2012"
  const withoutTrailingDigits = compacted.replace(/\d+$/, '');
  return withoutTrailingDigits || compacted;
}

function isFranchiseOverlap(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;

  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;

  if (shorter.length >= 4 && longer.startsWith(shorter)) {
    return true;
  }

  if (
    shorter.length >= 3 &&
    longer.startsWith(shorter) &&
    /^(?:之|外传|前传|后传|续|新)/.test(longer.slice(shorter.length))
  ) {
    return true;
  }

  return false;
}

function fnv1a32(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Deterministic compact fingerprint of the top watch history seeds
 * for 24h client cache invalidation.
 */
export function buildAiHomeHistoryFingerprint(
  seeds: readonly AiHomeHistorySeed[]
): string {
  if (!Array.isArray(seeds) || seeds.length === 0) {
    return '';
  }

  const normalizedSet = new Set<string>();
  seeds.slice(0, MAX_SEEDS).forEach((seed) => {
    if (!seed || typeof seed.title !== 'string') return;
    const key = normalizeAiHomeFranchiseTitle(seed.title);
    if (key) {
      normalizedSet.add(key);
    }
  });

  if (normalizedSet.size === 0) {
    return '';
  }

  const canonical = Array.from(normalizedSet).sort().join('|');
  const high = fnv1a32(canonical, 0x811c9dc5);
  const low = fnv1a32(`v1:${canonical}`, 0x9e3779b1);
  return `v1:${normalizedSet.size}:${high}${low}`;
}

function formatSeedLine(seed: AiHomeHistorySeed, index: number): string {
  const parts: string[] = [];
  const title = stripOuterBookMarks(seed.title);
  parts.push(`${index + 1}. 《${title}》`);

  if (seed.year && /^\d{4}$/.test(seed.year.trim())) {
    parts.push(seed.year.trim());
  }

  const regions = Array.isArray(seed.regions)
    ? seed.regions
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 3)
    : [];
  if (regions.length > 0) {
    parts.push(regions.join('/'));
  }

  const genres = Array.isArray(seed.genres)
    ? seed.genres
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 4)
    : [];
  if (genres.length > 0) {
    parts.push(genres.join('/'));
  }

  if (
    typeof seed.episodesWatched === 'number' &&
    Number.isFinite(seed.episodesWatched) &&
    seed.episodesWatched > 0
  ) {
    parts.push(`已看${Math.round(seed.episodesWatched)}集`);
  }

  if (seed.isFavorite) {
    parts.push('已收藏');
  }

  return parts.join(' | ');
}

/**
 * Builds concise system + user prompts for OpenAI-compatible chat completions.
 */
export function buildAiHomeRecommendationMessages(
  seeds: readonly AiHomeHistorySeed[],
  currentYear = new Date().getFullYear()
): AiModelMessage[] {
  const validSeeds = seeds
    .filter(
      (seed) => seed && typeof seed.title === 'string' && seed.title.trim()
    )
    .slice(0, MAX_SEEDS);

  const systemPrompt = `你是 KatelyaTV 的资深影视推荐编辑。请根据用户的观影历史，推荐最多 8 部用户未看过的相似口碑作品。

规则：
1. 最多返回 8 部作品（建议 6-8 部），全部必须是豆瓣可查、已上映或已开播的真实知名作品，禁止编造片名或推荐尚未开播/未上映的作品。
2. 严禁重复用户历史中已出现过的作品，也禁止推荐同一系列的续集、年番、剧场版、前传或特别篇。
3. 精准匹配用户的细分题材与产地偏好（如国产动漫/修仙/玄幻/悬疑/日漫/韩剧/美剧/高分院线电影等），同时保持作品之间一定多样性。
4. title 填写常见正式中文片名；type 只能是 "tv"、"movie" 或 "show"（剧集与动画番剧用 "tv"，电影与动画电影用 "movie"，综艺真人秀用 "show"）。
5. reason 必须是不超过 18 字的简洁中文推荐理由，点明与用户口味的契合点。
6. 仅输出严格 JSON 对象，不要包含 Markdown 代码块或任何额外说明：
{"items":[{"title":"片名","year":"2024","type":"tv","reason":"不超过18字的中文推荐理由"}]}`;

  const historyLines = validSeeds.map(formatSeedLine).join('\n');
  const userPrompt = `当前年份：${currentYear}（只推荐 ${currentYear} 年及以前已上线作品）
用户近期高频/高权重观影记录：
${historyLines}

请返回最多 8 部未看过的相似高口碑作品 JSON。`;

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];
}

function normalizeCandidateType(value: unknown): AiHomeMediaType {
  if (typeof value !== 'string') return 'tv';
  const normalized = value.trim().toLowerCase();
  if (normalized === 'movie' || normalized === 'film') return 'movie';
  if (normalized === 'show' || normalized === 'variety') return 'show';
  if (
    normalized === 'tv' ||
    normalized === 'series' ||
    normalized === 'drama' ||
    normalized === 'anime' ||
    normalized === 'donghua'
  ) {
    return 'tv';
  }
  return 'tv';
}

function normalizeOptionalYear(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const str = String(Math.trunc(value));
    return /^\d{4}$/.test(str) ? str : undefined;
  }
  if (typeof value === 'string') {
    const match = value.match(/(\d{4})/);
    return match?.[1];
  }
  return undefined;
}

function truncateReason(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_REASON;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  if (!cleaned) return DEFAULT_REASON;
  const chars = Array.from(cleaned);
  return chars.length <= MAX_REASON_LENGTH
    ? cleaned
    : chars.slice(0, MAX_REASON_LENGTH).join('').trim();
}

function extractBalancedJson(raw: string): string | null {
  const startObj = raw.indexOf('{');
  const startArr = raw.indexOf('[');
  let start = -1;
  let openChar = '{';
  let closeChar = '}';

  if (startObj !== -1 && (startArr === -1 || startObj < startArr)) {
    start = startObj;
    openChar = '{';
    closeChar = '}';
  } else if (startArr !== -1) {
    start = startArr;
    openChar = '[';
    closeChar = ']';
  }

  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return raw.slice(start, i + 1);
      }
    }
  }

  const lastClose = raw.lastIndexOf(closeChar);
  if (lastClose > start) {
    return raw.slice(start, lastClose + 1);
  }
  return null;
}

function parseJsonLoose(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const candidates: string[] = [];

  // Prefer fenced JSON block if present
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    candidates.push(fenceMatch[1].trim());
  }

  candidates.push(trimmed);

  const balanced = extractBalancedJson(fenceMatch?.[1] || trimmed);
  if (balanced) {
    candidates.push(balanced);
  }

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try next extraction strategy
    }
  }

  return null;
}

/**
 * Parses LLM recommendation output, strips markdown fences, removes franchise
 * overlaps with watch history, deduplicates, truncates reasons, and caps at 6 items.
 */
export function parseAiHomeRecommendationResponse(
  rawText: string,
  excludedTitles: readonly string[]
): AiHomeRecommendationCandidate[] {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return [];
  }

  const parsed = parseJsonLoose(rawText);
  if (!parsed) {
    return [];
  }

  const rawItems: unknown[] = Array.isArray(parsed)
    ? parsed
    : typeof parsed === 'object' && parsed !== null
    ? Array.isArray((parsed as { items?: unknown }).items)
      ? (parsed as { items: unknown[] }).items
      : Array.isArray((parsed as { recommendations?: unknown }).recommendations)
      ? (parsed as { recommendations: unknown[] }).recommendations
      : []
    : [];

  if (rawItems.length === 0) {
    return [];
  }

  const excludedFranchises = excludedTitles
    .map((title) => normalizeAiHomeFranchiseTitle(title))
    .filter(Boolean);

  const seenFranchises: string[] = [];
  const results: AiHomeRecommendationCandidate[] = [];

  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') continue;

    const record = entry as {
      title?: unknown;
      year?: unknown;
      type?: unknown;
      reason?: unknown;
    };

    const rawTitle =
      typeof record.title === 'string' ? stripOuterBookMarks(record.title) : '';
    if (!rawTitle) continue;

    const franchiseKey = normalizeAiHomeFranchiseTitle(rawTitle);
    if (!franchiseKey) continue;

    if (
      excludedFranchises.some((excluded) =>
        isFranchiseOverlap(franchiseKey, excluded)
      )
    ) {
      continue;
    }

    if (
      seenFranchises.some((existing) =>
        isFranchiseOverlap(franchiseKey, existing)
      )
    ) {
      continue;
    }

    seenFranchises.push(franchiseKey);
    const year = normalizeOptionalYear(record.year);

    results.push({
      title: rawTitle,
      ...(year ? { year } : {}),
      type: normalizeCandidateType(record.type),
      reason: truncateReason(record.reason),
    });

    if (results.length >= MAX_PARSED_CANDIDATES) {
      break;
    }
  }

  return results;
}

function parseDoubanCardSubtitle(subtitle?: string | null): {
  year: string;
  regions: string[];
  genres: string[];
} {
  if (!subtitle || typeof subtitle !== 'string') {
    return { year: '', regions: [], genres: [] };
  }

  const segments = subtitle
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean);

  let idx = 0;
  let year = '';

  if (idx < segments.length) {
    const yearMatch = segments[idx].match(/^(\d{4})(?:\D.*)?$/);
    if (yearMatch) {
      year = yearMatch[1];
      idx += 1;
    }
  }

  let regions: string[] = [];
  if (idx < segments.length) {
    const tokens = segments[idx].split(/\s+/).filter(Boolean);
    const matchedRegions = tokens.filter((token) =>
      KNOWN_DOUBAN_REGIONS.has(token)
    );
    if (matchedRegions.length > 0) {
      regions = matchedRegions;
      idx += 1;
    }
  }

  let genres: string[] = [];
  if (idx < segments.length) {
    const tokens = segments[idx].split(/\s+/).filter(Boolean);
    const hasKnownGenre = tokens.some((token) =>
      KNOWN_DOUBAN_GENRES.has(token)
    );
    const looksLikePersonList =
      !hasKnownGenre && tokens.some((token) => /[·・]/.test(token));

    if (hasKnownGenre || (regions.length > 0 && !looksLikePersonList)) {
      genres = tokens.filter((token) => !KNOWN_DOUBAN_REGIONS.has(token));
    }
  }

  return { year, regions, genres };
}

interface ParsedDoubanSubject {
  id: string;
  title: string;
  poster: string;
  rate: string;
  year: string;
  type: AiHomeMediaType;
  regions: string[];
  genres: string[];
  isReleased?: boolean;
}

function inferDoubanMediaType(
  rawType: unknown,
  typeName: unknown,
  genres: readonly string[],
  fallback: AiHomeMediaType
): AiHomeMediaType {
  if (genres.some((genre) => SHOW_GENRES.has(genre))) {
    return 'show';
  }
  if (typeof typeName === 'string' && typeName.includes('综艺')) {
    return 'show';
  }
  if (typeof rawType === 'string') {
    const lower = rawType.trim().toLowerCase();
    if (lower === 'movie') return 'movie';
    if (lower === 'tv') return 'tv';
    if (lower === 'show') return 'show';
  }
  if (typeof typeName === 'string') {
    if (typeName.includes('电影')) return 'movie';
    if (typeName.includes('剧') || typeName.includes('动画')) return 'tv';
  }
  return fallback;
}

function extractDoubanSearchSubjects(
  payload: unknown,
  fallbackType: AiHomeMediaType
): ParsedDoubanSubject[] {
  if (!payload || typeof payload !== 'object') {
    return [];
  }

  const root = payload as {
    subjects?: { items?: unknown } | unknown[];
    items?: unknown[];
  };

  let rawList: unknown[] = [];
  if (Array.isArray(root.subjects)) {
    rawList = root.subjects;
  } else if (
    root.subjects &&
    typeof root.subjects === 'object' &&
    Array.isArray((root.subjects as { items?: unknown }).items)
  ) {
    rawList = (root.subjects as { items: unknown[] }).items;
  } else if (Array.isArray(root.items)) {
    rawList = root.items;
  }

  const subjects: ParsedDoubanSubject[] = [];

  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const wrapper = entry as {
      target?: unknown;
      target_type?: unknown;
      type_name?: unknown;
    };
    const raw = (
      wrapper.target && typeof wrapper.target === 'object'
        ? wrapper.target
        : entry
    ) as {
      id?: unknown;
      title?: unknown;
      year?: unknown;
      type?: unknown;
      card_subtitle?: unknown;
      pic?: { normal?: unknown; large?: unknown };
      cover_url?: unknown;
      cover?: unknown;
      rating?: { value?: unknown };
      is_released?: unknown;
    };

    const id =
      typeof raw.id === 'string' || typeof raw.id === 'number'
        ? String(raw.id).trim()
        : '';
    if (!id || !/^\d+$/.test(id)) continue;

    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!title) continue;

    const posterRaw =
      (typeof raw.pic?.normal === 'string' && raw.pic.normal.trim()) ||
      (typeof raw.pic?.large === 'string' && raw.pic.large.trim()) ||
      (typeof raw.cover_url === 'string' && raw.cover_url.trim()) ||
      (typeof raw.cover === 'string' && raw.cover.trim()) ||
      '';
    const poster = posterRaw.replace(/^http:/i, 'https:');
    if (!poster || DEFAULT_DOUBAN_POSTER_PATTERN.test(poster)) continue;

    const parsedSubtitle = parseDoubanCardSubtitle(
      typeof raw.card_subtitle === 'string' ? raw.card_subtitle : null
    );
    const fallbackYear = normalizeOptionalYear(raw.year) || '';
    const year = parsedSubtitle.year || fallbackYear;

    const rateRaw = raw.rating?.value;
    let rate = '';
    if (
      typeof rateRaw === 'number' &&
      Number.isFinite(rateRaw) &&
      rateRaw > 0
    ) {
      rate = rateRaw.toFixed(1);
    } else if (typeof rateRaw === 'string') {
      const num = Number(rateRaw.trim());
      if (Number.isFinite(num) && num > 0) {
        rate = num.toFixed(1);
      }
    }

    const type = inferDoubanMediaType(
      raw.type ?? wrapper.target_type,
      wrapper.type_name,
      parsedSubtitle.genres,
      fallbackType
    );

    const isReleased =
      typeof raw.is_released === 'boolean' ? raw.is_released : undefined;

    subjects.push({
      id,
      title,
      poster,
      rate,
      year,
      type,
      regions: parsedSubtitle.regions,
      genres: parsedSubtitle.genres,
      isReleased,
    });
  }

  return subjects;
}

function scoreDoubanMatch(
  subject: ParsedDoubanSubject,
  candidate: AiHomeRecommendationCandidate,
  currentYear: number
): number | null {
  if (subject.isReleased === false) {
    return null;
  }

  const subjectYearNum = subject.year ? Number(subject.year) : NaN;
  if (Number.isFinite(subjectYearNum) && subjectYearNum > currentYear) {
    return null;
  }

  // Require either a valid released year or explicit released signal + rating
  if (
    !Number.isFinite(subjectYearNum) &&
    !subject.rate &&
    !subject.isReleased
  ) {
    return null;
  }

  const candExact = normalizeExactTitle(candidate.title);
  const subjExact = normalizeExactTitle(subject.title);
  const candFranchise = normalizeAiHomeFranchiseTitle(candidate.title);
  const subjFranchise = normalizeAiHomeFranchiseTitle(subject.title);

  let score = 0;
  if (candExact && candExact === subjExact) {
    score += 100;
  } else if (candFranchise && candFranchise === subjFranchise) {
    score += 85;
  } else if (candExact.length >= 2 && subjExact.startsWith(candExact)) {
    score += 65;
  } else if (
    subjExact.length >= 3 &&
    candExact.startsWith(subjExact) &&
    subjExact.length / candExact.length >= 0.6
  ) {
    score += 65;
  } else {
    return null;
  }

  const candYearNum = candidate.year ? Number(candidate.year) : NaN;
  if (Number.isFinite(candYearNum) && Number.isFinite(subjectYearNum)) {
    const diff = Math.abs(candYearNum - subjectYearNum);
    if (diff === 0) {
      score += 20;
    } else if (diff === 1) {
      score += 10;
    } else if (diff <= 2) {
      score += 4;
    } else if (diff >= 10) {
      score -= 8;
    }
  }

  if (subject.type === candidate.type) {
    score += 10;
  }

  if (subject.rate) {
    const numericRate = Number(subject.rate);
    if (Number.isFinite(numericRate)) {
      score += numericRate;
    }
  } else {
    score -= 4;
  }

  if (subject.regions.length > 0) {
    score += 2;
  }
  if (subject.genres.length > 0) {
    score += 2;
  }

  return score;
}

async function resolveSingleCandidateWithDouban(
  candidate: AiHomeRecommendationCandidate,
  fetcher: AiHomeDoubanFetcher,
  currentYear: number,
  timeoutMs: number
): Promise<AiHomeRecommendationItem | null> {
  const queryTitle = stripOuterBookMarks(candidate.title);
  if (!queryTitle) return null;

  const targetUrl = `https://m.douban.com/rexxar/api/v2/search/subjects?q=${encodeURIComponent(
    queryTitle
  )}&type=movie&start=0&count=5`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetcher(targetUrl, {
      signal: controller.signal,
      headers: DOUBAN_SEARCH_HEADERS,
    });

    if (!response.ok) {
      return null;
    }

    const payload = await response.json();
    const subjects = extractDoubanSearchSubjects(payload, candidate.type);
    if (subjects.length === 0) {
      return null;
    }

    let bestSubject: ParsedDoubanSubject | null = null;
    let bestScore = -Infinity;

    for (const subject of subjects) {
      const score = scoreDoubanMatch(subject, candidate, currentYear);
      if (score !== null && score > bestScore) {
        bestScore = score;
        bestSubject = subject;
      }
    }

    if (!bestSubject) {
      return null;
    }

    return {
      id: bestSubject.id,
      title: bestSubject.title,
      poster: bestSubject.poster,
      rate: bestSubject.rate,
      year: bestSubject.year,
      type: bestSubject.type,
      regions: bestSubject.regions,
      genres: bestSubject.genres,
      reason: truncateReason(candidate.reason),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Verifies LLM-generated recommendation candidates against Douban rexxar search,
 * attaching real posters/ratings/regions/genres and dropping hallucinated or
 * unreleased titles.
 */
export async function verifyAiCandidatesWithDouban(
  candidates: readonly AiHomeRecommendationCandidate[],
  fetcher: AiHomeDoubanFetcher = fetch,
  options?: VerifyAiCandidatesOptions
): Promise<AiHomeRecommendationItem[]> {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return [];
  }

  const currentYear = options?.currentYear ?? new Date().getFullYear();
  const timeoutMs = options?.timeoutMs ?? DEFAULT_DOUBAN_TIMEOUT_MS;
  const concurrency = Math.min(
    2,
    Math.max(1, options?.concurrency ?? DEFAULT_DOUBAN_CONCURRENCY)
  );
  const capped = candidates.slice(0, MAX_PARSED_CANDIDATES);

  const resolved = await mapWithConcurrency(
    capped,
    concurrency,
    async (candidate) =>
      resolveSingleCandidateWithDouban(
        candidate,
        fetcher,
        currentYear,
        timeoutMs
      )
  );

  const excludedFranchises = (options?.excludedTitles || [])
    .map((title) => normalizeAiHomeFranchiseTitle(title))
    .filter(Boolean);
  const seenIds = new Set<string>();
  const seenFranchises: string[] = [];
  const items: AiHomeRecommendationItem[] = [];

  for (const item of resolved) {
    if (!item) continue;
    if (seenIds.has(item.id)) continue;

    const franchiseKey = normalizeAiHomeFranchiseTitle(item.title);
    if (
      franchiseKey &&
      excludedFranchises.some((excluded) =>
        isFranchiseOverlap(franchiseKey, excluded)
      )
    ) {
      continue;
    }
    if (
      franchiseKey &&
      seenFranchises.some((existing) =>
        isFranchiseOverlap(franchiseKey, existing)
      )
    ) {
      continue;
    }

    seenIds.add(item.id);
    if (franchiseKey) {
      seenFranchises.push(franchiseKey);
    }
    items.push(item);
  }

  return items;
}
