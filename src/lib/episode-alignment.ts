/**
 * Strict Cross-Source Episode Title/Number Alignment (P3)
 *
 * Design invariant: ZERO wrong-episode switches.
 * - Special / OVA / extra / preview / recap / commentary labels are classified
 *   BEFORE main-number and date extraction so "番外1" never matches "第1集"
 *   and "20261123特别加更" never matches a regular date episode.
 * - Split-part suffixes ("上" / "中" / "下") are extracted so "上" never matches "下".
 * - Pure upstream main-episode duplicates (e.g. zy360 having "[109]第110话" and
 *   "[110]第110集") prefer an exact normalized label match and otherwise pick
 *   the last duplicate occurrence when all candidates share identical main
 *   `(number, part)`.
 * - Ambiguous date/special/unknown matches return `null` rather than guessing.
 * - Missing or length-mismatched titles gracefully fall back to raw index checks.
 */

export type EpisodePart = '' | 'up' | 'mid' | 'down';

export type EpisodeIdentity =
  | {
      kind: 'main';
      number: number;
      totalNumber: number | null;
      part: EpisodePart;
      raw: string;
      normalized: string;
    }
  | {
      kind: 'date';
      date: string;
      part: EpisodePart;
      raw: string;
      normalized: string;
    }
  | {
      kind: 'special';
      token: string;
      number: number | null;
      part: EpisodePart;
      raw: string;
      normalized: string;
    }
  | {
      kind: 'movie';
      raw: string;
      normalized: string;
    }
  | {
      kind: 'unknown';
      token?: string;
      raw: string;
      normalized: string;
    };

export type EpisodeAlignmentMethod =
  | 'index-fallback'
  | 'missing-no-titles'
  | 'movie-1to1'
  | 'main-exact-same-idx'
  | 'main-aligned-shifted'
  | 'main-duplicate-disambiguated'
  | 'main-missing'
  | 'date-aligned'
  | 'date-missing'
  | 'special-exact-token'
  | 'ambiguous'
  | 'unmatched-safe-reject';

export interface ResolveAlignedEpisodeIndexInput {
  currentEpisodeIndex: number;
  currentEpisodeTitles?: readonly string[] | null;
  currentEpisodeCount?: number | null;
  targetEpisodeCount: number;
  targetEpisodes?: readonly string[] | null;
  targetEpisodeTitles?: readonly string[] | null;
}

export interface ResolveAlignedEpisodeIndexResult {
  targetEpisodeIndex: number | null;
  method: EpisodeAlignmentMethod;
}

export interface SourceSwitchTargetEpisodeInput {
  currentEpisodeIndex: number;
  episodeCount: number;
  /** Optional episode URL array to detect sparse empty-string entries. */
  episodes?: readonly string[] | null;
  /** Optional episode titles for the current source (for cross-source alignment). */
  currentEpisodeTitles?: readonly string[] | null;
  /** Optional episode titles for the target source (for cross-source alignment). */
  targetEpisodeTitles?: readonly string[] | null;
  requireCurrentEpisode?: boolean;
  /**
   * Decision 5A: explicit opt-in to fall back to Episode 0 when Episode N is
   * missing. Defaults to false so callers never silently jump to Ep 0.
   */
  allowFallbackToFirstEpisode?: boolean;
}

export interface SourceSwitchTargetEpisodeResolution {
  targetEpisodeIndex: number | null;
  missingCurrentEpisode: boolean;
  fallbackAvailable: boolean;
}

const SPECIAL_RE =
  /(?:番外|特别篇|特别版|特辑|特典|先导|预告|花絮|彩蛋|幕后|加更|衍生|精编|纯享|合集|总集篇|剧场版|电影解说|SP\d*|OVA\d*|OAD\d*|PV\d*|NCOP|NCED|EXTRA)/i;

const MOVIE_LABEL_RE =
  /^(?:正片|全集|完整版|未删减版?|蓝光|超清|高清|标清|抢先版?|TC|TS|HD|BD|4K|1080P|720P)(?:中字|国语|粤语|双语|字幕|版)?$/i;

function extractPartSuffix(text: string): EpisodePart {
  if (/(?:[（(【[]?\s*上\s*[）)】\]]?$|上[集篇部期]$)/.test(text)) {
    return 'up';
  }
  if (/(?:[（(【[]?\s*中\s*[）)】\]]?$|中[集篇部期]$)/.test(text)) {
    return 'mid';
  }
  if (/(?:[（(【[]?\s*下\s*[）)】\]]?$|下[集篇部期]$)/.test(text)) {
    return 'down';
  }
  return '';
}

/** Consistent with source-availability: reject sparse blank episode URLs. */
export function hasValidEpisodeUrl(
  episodes: readonly string[] | null | undefined,
  episodeIndex: number
): boolean {
  if (!episodes || episodeIndex < 0 || episodeIndex >= episodes.length) {
    return false;
  }
  const entry = episodes[episodeIndex];
  return typeof entry === 'string' && entry.trim().length > 0;
}

export function parseEpisodeIdentity(
  rawLabel: string | null | undefined,
  totalCount: number
): EpisodeIdentity {
  const raw = String(rawLabel ?? '').trim();
  if (!raw) {
    return { kind: 'unknown', raw: '', normalized: '' };
  }

  const normalized = raw
    .replace(/\s+/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/【/g, '[')
    .replace(/】/g, ']');

  const part = extractPartSuffix(normalized);

  // Special / extra must be classified BEFORE main-number & date extraction so
  // "番外1" never matches "第1集" and "20261123特别加更" never matches "20261123".
  if (SPECIAL_RE.test(normalized)) {
    const numMatch = normalized.match(/(\d+)/);
    return {
      kind: 'special',
      token: normalized.toLowerCase(),
      number: numMatch ? Number.parseInt(numMatch[1], 10) : null,
      part,
      raw,
      normalized,
    };
  }

  // Date-based variety show: 20261121 / 2026-11-21 / 第20261121期
  const dateMatch = normalized.match(/(20\d{2})[-./]?(\d{2})[-./]?(\d{2})/);
  if (dateMatch) {
    return {
      kind: 'date',
      date: `${dateMatch[1]}${dateMatch[2]}${dateMatch[3]}`,
      part,
      raw,
      normalized,
    };
  }

  // Single-item movie labels
  if (totalCount === 1 && MOVIE_LABEL_RE.test(normalized)) {
    return { kind: 'movie', raw, normalized };
  }

  // Standard main episode: 第01集 / 第001话 / 第30集完结 / EP01 / E01 / 纯数字
  // Strip [总第125集] annotation before extracting primary episode number.
  const totalMatch = normalized.match(/\[总第0*(\d+)[集话]\]/);
  const stripped = normalized
    .replace(/\[总第0*\d+[集话]\]/g, '')
    .replace(/(?:完结|大结局|更新|修复版?|高清版?|未删减)$/g, '');

  const mainMatch =
    stripped.match(/^第0*(\d+)(?:[集话期])?(?:[([]?[上中下][)\]]?)?$/) ||
    stripped.match(/^(?:EP|E)0*(\d+)(?:[([]?[上中下][)\]]?)?$/i) ||
    stripped.match(/^0*(\d+)(?:[集话期])?(?:[([]?[上中下][)\]]?)?$/);

  if (mainMatch) {
    return {
      kind: 'main',
      number: Number.parseInt(mainMatch[1], 10),
      totalNumber: totalMatch ? Number.parseInt(totalMatch[1], 10) : null,
      part,
      raw,
      normalized,
    };
  }

  return {
    kind: 'unknown',
    token: normalized.toLowerCase(),
    raw,
    normalized,
  };
}

export function resolveAlignedEpisodeIndex({
  currentEpisodeIndex,
  currentEpisodeTitles,
  currentEpisodeCount,
  targetEpisodeCount,
  targetEpisodes,
  targetEpisodeTitles,
}: ResolveAlignedEpisodeIndexInput): ResolveAlignedEpisodeIndexResult {
  const effectiveTargetCount = targetEpisodes
    ? targetEpisodes.length
    : targetEpisodeCount;
  const safeCurrentEpisodeIndex = Math.max(0, currentEpisodeIndex);

  const isTargetIndexValid = (idx: number): boolean => {
    if (idx < 0 || idx >= effectiveTargetCount) {
      return false;
    }
    return targetEpisodes ? hasValidEpisodeUrl(targetEpisodes, idx) : true;
  };

  const fallbackResult = (): ResolveAlignedEpisodeIndexResult =>
    isTargetIndexValid(safeCurrentEpisodeIndex)
      ? {
          targetEpisodeIndex: safeCurrentEpisodeIndex,
          method: 'index-fallback',
        }
      : {
          targetEpisodeIndex: null,
          method: 'missing-no-titles',
        };

  if (effectiveTargetCount <= 0) {
    return { targetEpisodeIndex: null, method: 'missing-no-titles' };
  }

  const hasValidCurrentTitles =
    Array.isArray(currentEpisodeTitles) &&
    currentEpisodeTitles.length > 0 &&
    (currentEpisodeCount == null ||
      currentEpisodeTitles.length === currentEpisodeCount);
  const hasValidTargetTitles =
    Array.isArray(targetEpisodeTitles) &&
    targetEpisodeTitles.length === effectiveTargetCount;

  if (!hasValidCurrentTitles || !hasValidTargetTitles) {
    return fallbackResult();
  }

  const curLabel = currentEpisodeTitles[safeCurrentEpisodeIndex]?.trim();
  if (!curLabel) {
    return fallbackResult();
  }

  const curId = parseEpisodeIdentity(curLabel, currentEpisodeTitles.length);
  const targetIds = targetEpisodeTitles.map((lbl) =>
    parseEpisodeIdentity(lbl, effectiveTargetCount)
  );

  // 1. Movie 1-to-1 match
  if (
    curId.kind === 'movie' &&
    effectiveTargetCount === 1 &&
    targetIds[0]?.kind === 'movie' &&
    isTargetIndexValid(0)
  ) {
    return { targetEpisodeIndex: 0, method: 'movie-1to1' };
  }

  // 2. Exact main episode match (number + part) with pure-duplicate disambiguation
  if (curId.kind === 'main') {
    const matches: number[] = [];
    for (let i = 0; i < targetIds.length; i++) {
      const tid = targetIds[i];
      if (
        tid.kind === 'main' &&
        tid.number === curId.number &&
        tid.part === curId.part &&
        isTargetIndexValid(i)
      ) {
        matches.push(i);
      }
    }

    if (matches.length === 1) {
      return {
        targetEpisodeIndex: matches[0],
        method:
          matches[0] === safeCurrentEpisodeIndex
            ? 'main-exact-same-idx'
            : 'main-aligned-shifted',
      };
    }

    if (matches.length > 1) {
      // Prefer exact raw normalized label match (e.g. "第110集" over "第110话")
      const curNormalizedLower = curId.normalized.toLowerCase();
      const exactMatches = matches.filter(
        (idx) => targetIds[idx].normalized.toLowerCase() === curNormalizedLower
      );
      if (exactMatches.length === 1) {
        return {
          targetEpisodeIndex: exactMatches[0],
          method: 'main-duplicate-disambiguated',
        };
      }

      // Pure upstream main-episode duplicate (identical number + part):
      // pick the last occurrence so switching into sources like zy360 works.
      const pool = exactMatches.length > 1 ? exactMatches : matches;
      const allPureSameMain = pool.every((idx) => {
        const tid = targetIds[idx];
        return (
          tid.kind === 'main' &&
          tid.number === curId.number &&
          tid.part === curId.part
        );
      });
      if (allPureSameMain) {
        return {
          targetEpisodeIndex: pool[pool.length - 1],
          method: 'main-duplicate-disambiguated',
        };
      }

      return { targetEpisodeIndex: null, method: 'ambiguous' };
    }

    return { targetEpisodeIndex: null, method: 'main-missing' };
  }

  // 3. Date match (variety shows) — never guess if multiple entries share a date
  if (curId.kind === 'date') {
    const matches: number[] = [];
    for (let i = 0; i < targetIds.length; i++) {
      const tid = targetIds[i];
      if (
        tid.kind === 'date' &&
        tid.date === curId.date &&
        tid.part === curId.part &&
        isTargetIndexValid(i)
      ) {
        matches.push(i);
      }
    }
    if (matches.length === 1) {
      return { targetEpisodeIndex: matches[0], method: 'date-aligned' };
    }
    return {
      targetEpisodeIndex: null,
      method: matches.length > 1 ? 'ambiguous' : 'date-missing',
    };
  }

  // 4. Special / unknown: exact normalized token match ONLY (zero guessing!)
  if ((curId.kind === 'special' || curId.kind === 'unknown') && curId.token) {
    const matches: number[] = [];
    for (let i = 0; i < targetIds.length; i++) {
      const tid = targetIds[i];
      if (
        (tid.kind === 'special' || tid.kind === 'unknown') &&
        tid.token &&
        tid.token === curId.token &&
        isTargetIndexValid(i)
      ) {
        matches.push(i);
      }
    }
    if (matches.length === 1) {
      return { targetEpisodeIndex: matches[0], method: 'special-exact-token' };
    }
    if (matches.length > 1) {
      return { targetEpisodeIndex: null, method: 'ambiguous' };
    }
  }

  return { targetEpisodeIndex: null, method: 'unmatched-safe-reject' };
}

export function resolveSourceSwitchTargetEpisode({
  currentEpisodeIndex,
  episodeCount,
  episodes,
  currentEpisodeTitles,
  targetEpisodeTitles,
  requireCurrentEpisode = false,
  allowFallbackToFirstEpisode = false,
}: SourceSwitchTargetEpisodeInput): SourceSwitchTargetEpisodeResolution {
  const effectiveCount = episodes ? episodes.length : episodeCount;
  if (effectiveCount <= 0) {
    return {
      targetEpisodeIndex: null,
      missingCurrentEpisode: false,
      fallbackAvailable: false,
    };
  }

  const safeCurrentEpisodeIndex = Math.max(0, currentEpisodeIndex);

  const alignedIndex =
    Array.isArray(currentEpisodeTitles) && Array.isArray(targetEpisodeTitles)
      ? resolveAlignedEpisodeIndex({
          currentEpisodeIndex: safeCurrentEpisodeIndex,
          currentEpisodeTitles,
          targetEpisodeCount: effectiveCount,
          targetEpisodes: episodes,
          targetEpisodeTitles,
        }).targetEpisodeIndex
      : (
          episodes
            ? hasValidEpisodeUrl(episodes, safeCurrentEpisodeIndex)
            : safeCurrentEpisodeIndex < effectiveCount
        )
      ? safeCurrentEpisodeIndex
      : null;

  if (alignedIndex !== null) {
    return {
      targetEpisodeIndex: alignedIndex,
      missingCurrentEpisode: false,
      fallbackAvailable: false,
    };
  }

  const fallbackAvailable = episodes
    ? hasValidEpisodeUrl(episodes, 0)
    : effectiveCount > 0;

  if (
    !requireCurrentEpisode &&
    allowFallbackToFirstEpisode &&
    fallbackAvailable
  ) {
    return {
      targetEpisodeIndex: 0,
      missingCurrentEpisode: true,
      fallbackAvailable: true,
    };
  }

  return {
    targetEpisodeIndex: null,
    missingCurrentEpisode: true,
    fallbackAvailable,
  };
}

export function getSourceSwitchTargetEpisodeIndex(
  input: SourceSwitchTargetEpisodeInput
): number | null {
  return resolveSourceSwitchTargetEpisode(input).targetEpisodeIndex;
}

/**
 * Decision 3A: Format a user-friendly compact label for an episode button.
 * - Preserves meaningful labels such as "第219集", "总集篇上", "20261121", "番外1", "正片".
 * - Strips leading zeros from pure numeric labels like "01" -> "1" while keeping
 *   date strings like "20261121" intact.
 * - Falls back to 1-based episode number when title is empty/missing.
 */
export function formatEpisodeDisplayLabel(
  title: string | null | undefined,
  index: number
): string {
  const trimmed = typeof title === 'string' ? title.trim() : '';
  if (!trimmed) {
    return String(index + 1);
  }
  const compact = trimmed.replace(/\s+/g, ' ');
  if (/^0+\d+$/.test(compact)) {
    return String(Number.parseInt(compact, 10));
  }
  return compact;
}
