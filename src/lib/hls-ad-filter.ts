import {
  findKnownHlsAdRuleMatch,
  findKnownHlsAdSegmentRuleMatches,
  KnownHlsAdRuleBlock,
  KnownHlsAdRuleMatch,
  KnownHlsAdRuleSegment,
  KnownHlsAdSegmentRuleMatch,
} from './hls-ad-rules';

const DISCONTINUITY_TAG = '#EXT-X-DISCONTINUITY';
const CUE_OUT_TAG = '#EXT-X-CUE-OUT';
const CUE_IN_TAG = '#EXT-X-CUE-IN';
const SCTE35_TAG = '#EXT-X-SCTE35';
const DATERANGE_TAG = '#EXT-X-DATERANGE';
const STREAM_INF_TAG = '#EXT-X-STREAM-INF';
const MAX_AUTO_FILTER_AD_DURATION_SECONDS = 180;
const MAX_AUTO_FILTER_AD_SEGMENTS = 60;
const MAX_ANALYSIS_CACHE_ENTRIES = 32;

const AD_URL_PATTERNS = [/\/ads?(?:[/_-]|$)/i, /advertisement/i, /commercial/i];
const DATERANGE_AD_CLASS_RE =
  /(CLASS|ID)="[^"]*(ad|ads|advert|commercial)[^"]*"/i;
const DATERANGE_SCTE35_RE = /SCTE35-(OUT|IN)=/i;
const DATERANGE_X_AD_RE = /X-AD-/i;
const DATED_MEDIA_PATH_RE =
  /^\/\d{8}\/[^/]+\/(?:\d+kb|[^/]+)\/hls\/[^/]+\.(?:ts|m4s|mp4)$/i;
const SAFE_RELATIVE_FILENAME_RE = /^[A-Za-z0-9._~-]+$/;
const SAFE_ROOT_PATH_RE = /^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]+$/;
const SAFE_HTTP_URL_RE =
  /^(https?):\/\/([a-z0-9.-]+)(\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*)$/;

type AdBlockReason =
  | 'cue-marker'
  | 'scte35'
  | 'daterange'
  | 'url-keyword'
  | 'alternate-host'
  | 'known-rule'
  | 'foreign-path'
  | 'short-discontinuity';

export type M3U8AdCandidateConfidence = 'high' | 'medium' | 'low';
export type M3U8AdCandidateAction = 'filter' | 'observe' | 'protect';

export type M3U8AdCandidate = {
  startTimeSeconds: number;
  endTimeSeconds: number;
  durationSeconds: number;
  segmentIndexes: number[];
  segmentCount: number;
  reasons: AdBlockReason[];
  confidence: M3U8AdCandidateConfidence;
  action: M3U8AdCandidateAction;
  ruleId?: string;
  ruleName?: string;
  hosts: string[];
  sampleUrls: string[];
};

export type M3U8AdAnalysis = {
  candidates: M3U8AdCandidate[];
  summary: M3U8AdDebugSummary;
  filteredContent: string;
  removedLineCount: number;
};

export interface M3U8AdAnalysisOptions {
  /**
   * When true, eagerly assembles `filteredContent` and computes exact
   * `removedLineCount` / `summary.filteredLineCount`.
   * Defaults to false (lazy `filteredContent` getter for the ADR 0004 seek-skip path).
   */
  includeFilteredContent?: boolean;
}

export interface M3U8AdFilteringPolicy {
  minimumConfidence?: M3U8AdCandidateConfidence;
}

export type M3U8RemovedAdBlockInfo = {
  reason: AdBlockReason;
  reasons: AdBlockReason[];
  segmentCount: number;
  durationSeconds: number;
  startTimeSeconds: number;
  endTimeSeconds: number;
  hosts: string[];
  sampleUrls: string[];
  ruleId?: string;
  ruleName?: string;
};

export type M3U8AdDebugSummary = {
  totalLines: number;
  filteredLineCount: number;
  extinfCount: number;
  discontinuityCount: number;
  cueOutCount: number;
  cueInCount: number;
  scte35Count: number;
  daterangeCount: number;
  candidateAdBlocks: number;
  cueMarkerBlocks: number;
  scte35Blocks: number;
  daterangeBlocks: number;
  keywordBlocks: number;
  alternateHostBlocks: number;
  primaryHost: string | null;
  removedBlocks: M3U8RemovedAdBlockInfo[];
};

export type M3U8AdFilterDebugInfo = {
  shouldLog: boolean;
  removedLineCount: number;
  summary: M3U8AdDebugSummary;
};

export type M3U8AdAnalysisCacheStats = {
  size: number;
  maxEntries: number;
  hits: number;
  misses: number;
};

type BaseUrlContext = {
  baseUrl: string;
  origin: string;
  host: string;
  pathname: string;
  baseDir: string;
};

type CachedOriginPrefix = {
  origin: string;
  host: string;
  dir: string;
} | null;

type ResolvedMediaUrl = {
  url: string;
  host: string | null;
  pathname: string;
};

type FastPlaylistBlock = {
  separatorBefore: string | null;
  mediaUrls: string[];
  mediaHosts: string[];
  singleHost: string | null;
  hostSet: Set<string> | null;
  segmentCount: number;
  durationSeconds: number;
  segmentDurations: number[];
  startTimeSeconds: number;
  endTimeSeconds: number;
  hasCueMarker: boolean;
  hasScte35: boolean;
  hasAdDaterange: boolean;
  hasKeywordMatch: boolean;
};

type PlaylistBlock = {
  separatorBefore: string | null;
  lines: string[];
  mediaUrls: string[];
  mediaHosts: string[];
  segmentCount: number;
  durationSeconds: number;
  segmentDurations: number[];
  startTimeSeconds: number;
  endTimeSeconds: number;
  hasCueMarker: boolean;
  hasScte35: boolean;
  hasAdDaterange: boolean;
  hasKeywordMatch: boolean;
};

type PlaylistSegment = KnownHlsAdRuleSegment & {
  extinfLineIndex: number;
  urlLineIndex: number;
};

type AnalysisCacheEntry = {
  content: string;
  result: M3U8AdAnalysis;
};

const analysisCache = new Map<string, AnalysisCacheEntry>();
let analysisCacheHits = 0;
let analysisCacheMisses = 0;

export function clearM3U8AdAnalysisCache(): void {
  analysisCache.clear();
  analysisCacheHits = 0;
  analysisCacheMisses = 0;
}

export function getM3U8AdAnalysisCacheStats(): M3U8AdAnalysisCacheStats {
  return {
    size: analysisCache.size,
    maxEntries: MAX_ANALYSIS_CACHE_ENTRIES,
    hits: analysisCacheHits,
    misses: analysisCacheMisses,
  };
}

function isMasterPlaylist(content: string): boolean {
  return content.includes(STREAM_INF_TAG) && !content.includes('#EXTINF');
}

function createEmptyDebugSummary(
  totalLines: number,
  primaryHost: string | null
): M3U8AdDebugSummary {
  return {
    totalLines,
    filteredLineCount: totalLines,
    extinfCount: 0,
    discontinuityCount: 0,
    cueOutCount: 0,
    cueInCount: 0,
    scte35Count: 0,
    daterangeCount: 0,
    candidateAdBlocks: 0,
    cueMarkerBlocks: 0,
    scte35Blocks: 0,
    daterangeBlocks: 0,
    keywordBlocks: 0,
    alternateHostBlocks: 0,
    primaryHost,
    removedBlocks: [],
  };
}

function countLinesFast(content: string): number {
  if (!content) return 0;
  let count = 1;
  let pos = 0;
  let idx = content.indexOf('\n', pos);
  while (idx !== -1) {
    count += 1;
    pos = idx + 1;
    idx = content.indexOf('\n', pos);
  }
  return count;
}

function hashContent64(str: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  const len = str.length;
  for (let i = 0; i < len; i += 1) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

function isDiscontinuityLine(line: string): boolean {
  return line === DISCONTINUITY_TAG;
}

function isCueOutLine(line: string): boolean {
  return line.startsWith(CUE_OUT_TAG);
}

function isCueInLine(line: string): boolean {
  return line.startsWith(CUE_IN_TAG);
}

function isScte35Line(line: string): boolean {
  return line.startsWith(SCTE35_TAG);
}

function isAdDaterangeFast(trimmedLine: string): boolean {
  return (
    DATERANGE_AD_CLASS_RE.test(trimmedLine) ||
    DATERANGE_SCTE35_RE.test(trimmedLine) ||
    DATERANGE_X_AD_RE.test(trimmedLine)
  );
}

function isAdDaterangeLine(line: string): boolean {
  if (!line.startsWith(DATERANGE_TAG)) {
    return false;
  }

  return isAdDaterangeFast(line);
}

function parseExtinfDurationFast(trimmedLine: string): number {
  const raw = trimmedLine.slice(8);
  const commaIdx = raw.indexOf(',');
  const numStr = commaIdx >= 0 ? raw.slice(0, commaIdx) : raw;
  let end = 0;
  while (end < numStr.length) {
    const c = numStr.charCodeAt(end);
    if ((c >= 48 && c <= 57) || c === 46) {
      end += 1;
    } else {
      break;
    }
  }
  if (end === 0) return 0;
  const duration = Number.parseFloat(numStr.slice(0, end));
  return Number.isFinite(duration) ? duration : 0;
}

function hasAdUrlKeyword(url: string): boolean {
  for (let i = 0; i < AD_URL_PATTERNS.length; i += 1) {
    if (AD_URL_PATTERNS[i].test(url)) return true;
  }
  return false;
}

function parseBaseUrlContext(baseUrl?: string): BaseUrlContext | null {
  if (!baseUrl) return null;
  try {
    const u = new URL(baseUrl);
    const pathname = u.pathname;
    const baseDir = pathname.slice(0, pathname.lastIndexOf('/') + 1);
    return {
      baseUrl,
      origin: u.origin,
      host: u.hostname.toLowerCase(),
      pathname,
      baseDir,
    };
  } catch {
    return null;
  }
}

function resolveUrlFast(
  raw: string,
  baseCtx: BaseUrlContext | null,
  hostOriginCache: Map<string, CachedOriginPrefix>
): ResolvedMediaUrl {
  if (!raw) {
    return { url: '', host: null, pathname: '' };
  }

  // Fast Path 1: Simple relative filename (e.g. `98c1525cd707.ts` or `seg001.ts`)
  if (
    baseCtx &&
    raw.charCodeAt(0) !== 47 /* '/' */ &&
    !raw.includes(':') &&
    raw !== '.' &&
    raw !== '..' &&
    SAFE_RELATIVE_FILENAME_RE.test(raw)
  ) {
    const pathname = baseCtx.baseDir + raw;
    return {
      url: baseCtx.origin + pathname,
      host: baseCtx.host,
      pathname,
    };
  }

  // Fast Path 2: Root-relative path without dot-segments
  if (
    baseCtx &&
    raw.charCodeAt(0) === 47 /* '/' */ &&
    raw.charCodeAt(1) !== 47 &&
    !raw.includes('/./') &&
    !raw.includes('/../') &&
    !raw.endsWith('/.') &&
    !raw.endsWith('/..') &&
    SAFE_ROOT_PATH_RE.test(raw)
  ) {
    return {
      url: baseCtx.origin + raw,
      host: baseCtx.host,
      pathname: raw,
    };
  }

  // Fast Path 3: Lowercase standard http/https URL without port/query/hash/dot-segments
  if (
    (raw.startsWith('https://') || raw.startsWith('http://')) &&
    !raw.includes('/./') &&
    !raw.includes('/../') &&
    !raw.endsWith('/.') &&
    !raw.endsWith('/..')
  ) {
    const m = SAFE_HTTP_URL_RE.exec(raw);
    if (m) {
      return { url: raw, host: m[2], pathname: m[3] };
    }
  }

  // Prefix cache for repeated absolute URLs with query strings or uppercase hosts
  const lastSlash = raw.lastIndexOf('/');
  if (
    lastSlash > 8 &&
    (raw.startsWith('https://') || raw.startsWith('http://'))
  ) {
    const prefix = raw.slice(0, lastSlash + 1);
    const tail = raw.slice(lastSlash + 1);
    if (SAFE_RELATIVE_FILENAME_RE.test(tail) && tail !== '.' && tail !== '..') {
      let cached = hostOriginCache.get(prefix);
      if (cached === undefined) {
        try {
          const u = new URL(prefix);
          cached = {
            origin: u.origin,
            host: u.hostname.toLowerCase(),
            dir: u.pathname,
          };
        } catch {
          cached = null;
        }
        hostOriginCache.set(prefix, cached);
      }
      if (cached) {
        const pathname = cached.dir + tail;
        return {
          url: cached.origin + pathname,
          host: cached.host,
          pathname,
        };
      }
    }
  }

  // Exact fallback to standard `new URL()`
  try {
    const u = baseCtx ? new URL(raw, baseCtx.baseUrl) : new URL(raw);
    return {
      url: u.toString(),
      host: u.hostname.toLowerCase(),
      pathname: u.pathname,
    };
  } catch {
    return { url: raw, host: null, pathname: '' };
  }
}

function extractHost(input: string): string | null {
  try {
    return new URL(input).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function getPrimaryHost(
  blocks: Array<{ mediaHosts: string[] }>,
  baseUrl?: string
): string | null {
  const counts = new Map<string, number>();

  for (let i = 0; i < blocks.length; i += 1) {
    const hosts = blocks[i].mediaHosts;
    for (let j = 0; j < hosts.length; j += 1) {
      const host = hosts[j];
      counts.set(host, (counts.get(host) || 0) + 1);
    }
  }

  if (!counts.size && baseUrl) {
    return extractHost(baseUrl);
  }

  let primaryHost: string | null = null;
  let highestCount = 0;

  counts.forEach((count, host) => {
    if (count > highestCount) {
      highestCount = count;
      primaryHost = host;
    }
  });

  return primaryHost;
}

function findAdjacentDiscontinuityIndex(
  lines: string[],
  startIndex: number,
  direction: -1 | 1
): number | null {
  let currentIndex = startIndex;

  while (currentIndex >= 0 && currentIndex < lines.length) {
    const trimmedLine = lines[currentIndex].trim();
    if (!trimmedLine) {
      currentIndex += direction;
      continue;
    }

    return isDiscontinuityLine(trimmedLine) ? currentIndex : null;
  }

  return null;
}

function findNextCueInIndex(lines: string[], startIndex: number): number {
  for (let index = startIndex; index < lines.length; index += 1) {
    if (isCueInLine(lines[index].trim())) {
      return index;
    }
  }

  return -1;
}

function findNextDiscontinuityIndex(
  lines: string[],
  startIndex: number
): number | null {
  for (let index = startIndex; index < lines.length; index += 1) {
    if (isDiscontinuityLine(lines[index].trim())) {
      return index;
    }
  }

  return null;
}

function removeCueMarkedRanges(lines: string[]): string[] {
  const removeLine = new Array<boolean>(lines.length).fill(false);
  let noMoreCueIn = false;
  let noMoreDiscontinuity = false;

  for (let index = 0; index < lines.length; index += 1) {
    if (!isCueOutLine(lines[index].trim())) {
      continue;
    }

    let cueInIndex = -1;
    if (!noMoreCueIn) {
      cueInIndex = findNextCueInIndex(lines, index + 1);
      if (cueInIndex < 0) {
        noMoreCueIn = true;
      }
    }

    let endIndex: number | null = cueInIndex >= 0 ? cueInIndex : null;
    if (endIndex == null && !noMoreDiscontinuity) {
      endIndex = findNextDiscontinuityIndex(lines, index + 1);
      if (endIndex == null) {
        noMoreDiscontinuity = true;
      }
    }

    if (endIndex == null) {
      continue;
    }

    const rangeStart =
      findAdjacentDiscontinuityIndex(lines, index - 1, -1) ?? index;
    const rangeEnd =
      findAdjacentDiscontinuityIndex(lines, endIndex + 1, 1) ?? endIndex;

    for (
      let removeIndex = rangeStart;
      removeIndex <= rangeEnd;
      removeIndex += 1
    ) {
      removeLine[removeIndex] = true;
    }

    index = rangeEnd;
  }

  return lines.filter((_line, index) => !removeLine[index]);
}

function createEmptyFastBlock(
  separatorBefore: string | null,
  startTimeSeconds: number
): FastPlaylistBlock {
  return {
    separatorBefore,
    mediaUrls: [],
    mediaHosts: [],
    singleHost: null,
    hostSet: null,
    segmentCount: 0,
    durationSeconds: 0,
    segmentDurations: [],
    startTimeSeconds,
    endTimeSeconds: startTimeSeconds,
    hasCueMarker: false,
    hasScte35: false,
    hasAdDaterange: false,
    hasKeywordMatch: false,
  };
}

function addFastBlockHost(block: FastPlaylistBlock, host: string | null): void {
  if (!host) return;
  if (block.singleHost === null) {
    block.singleHost = host;
    block.mediaHosts.push(host);
    return;
  }
  if (block.singleHost === host) return;
  if (!block.hostSet) {
    block.hostSet = new Set([block.singleHost]);
  }
  if (!block.hostSet.has(host)) {
    block.hostSet.add(host);
    block.mediaHosts.push(host);
  }
}

function buildBlock(
  lines: string[],
  separatorBefore: string | null,
  startTimeSeconds: number,
  baseCtx: BaseUrlContext | null,
  hostOriginCache: Map<string, CachedOriginPrefix>
): PlaylistBlock {
  let segmentCount = 0;
  let durationSeconds = 0;
  const segmentDurations: number[] = [];
  const mediaUrls: string[] = [];
  const mediaHosts: string[] = [];
  const hostSet = new Set<string>();
  let hasCueMarker = false;
  let hasScte35 = false;
  let hasAdDaterange = false;
  let hasKeywordMatch = false;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmedLine = lines[i].trim();
    if (!trimmedLine) continue;

    if (trimmedLine.charCodeAt(0) === 35 /* '#' */) {
      if (trimmedLine.startsWith('#EXTINF:')) {
        const duration = parseExtinfDurationFast(trimmedLine);
        segmentCount += 1;
        durationSeconds += duration;
        segmentDurations.push(duration);
      } else if (isCueOutLine(trimmedLine)) {
        hasCueMarker = true;
      } else if (isScte35Line(trimmedLine)) {
        hasScte35 = true;
      } else if (isAdDaterangeLine(trimmedLine)) {
        hasAdDaterange = true;
      }
    } else {
      const resolved = resolveUrlFast(trimmedLine, baseCtx, hostOriginCache);
      mediaUrls.push(resolved.url);
      if (resolved.host && !hostSet.has(resolved.host)) {
        hostSet.add(resolved.host);
        mediaHosts.push(resolved.host);
      }
      if (!hasKeywordMatch && hasAdUrlKeyword(resolved.url)) {
        hasKeywordMatch = true;
      }
    }
  }

  return {
    separatorBefore,
    lines,
    mediaUrls,
    mediaHosts,
    segmentCount,
    durationSeconds,
    segmentDurations,
    startTimeSeconds,
    endTimeSeconds: startTimeSeconds + durationSeconds,
    hasCueMarker,
    hasScte35,
    hasAdDaterange,
    hasKeywordMatch,
  };
}

function splitIntoBlocks(lines: string[], baseUrl?: string): PlaylistBlock[] {
  const baseCtx = parseBaseUrlContext(baseUrl);
  const hostOriginCache = new Map<string, CachedOriginPrefix>();
  const blocks: PlaylistBlock[] = [];
  let currentLines: string[] = [];
  let separatorBefore: string | null = null;
  let currentStartTimeSeconds = 0;
  let elapsedTimeSeconds = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmedLine = line.trim();
    if (isDiscontinuityLine(trimmedLine)) {
      blocks.push(
        buildBlock(
          currentLines,
          separatorBefore,
          currentStartTimeSeconds,
          baseCtx,
          hostOriginCache
        )
      );
      currentLines = [];
      separatorBefore = line;
      currentStartTimeSeconds = elapsedTimeSeconds;
      continue;
    }

    currentLines.push(line);
    if (trimmedLine.startsWith('#EXTINF:')) {
      elapsedTimeSeconds += parseExtinfDurationFast(trimmedLine);
    }
  }

  blocks.push(
    buildBlock(
      currentLines,
      separatorBefore,
      currentStartTimeSeconds,
      baseCtx,
      hostOriginCache
    )
  );

  return blocks;
}

function splitIntoSegments(
  lines: string[],
  baseUrl?: string
): PlaylistSegment[] {
  const baseCtx = parseBaseUrlContext(baseUrl);
  const hostOriginCache = new Map<string, CachedOriginPrefix>();
  const segments: PlaylistSegment[] = [];
  let elapsedTimeSeconds = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const trimmedLine = lines[index].trim();
    if (!trimmedLine.startsWith('#EXTINF:')) {
      continue;
    }

    const durationSeconds = parseExtinfDurationFast(trimmedLine);
    const nextLine = lines[index + 1]?.trim() || '';
    const resolved = resolveUrlFast(nextLine, baseCtx, hostOriginCache);

    segments.push({
      segmentIndex: segments.length,
      extinfLineIndex: index,
      urlLineIndex: index + 1,
      durationSeconds,
      startTimeSeconds: elapsedTimeSeconds,
      endTimeSeconds: elapsedTimeSeconds + durationSeconds,
      mediaHost: resolved.host,
      mediaUrl: resolved.url,
      pathname: resolved.pathname,
    });

    elapsedTimeSeconds += durationSeconds;
  }

  return segments;
}

function findAutomaticForeignPathSegmentMatchesFast(
  segments: PlaylistSegment[],
  baseCtx: BaseUrlContext | null
): KnownHlsAdSegmentRuleMatch[] {
  if (!baseCtx || !baseCtx.host || !baseCtx.baseDir) {
    return [];
  }

  const baseHost = baseCtx.host;
  const baseDirectory = baseCtx.baseDir;
  const groups: Array<{ group: PlaylistSegment[]; durationSeconds: number }> =
    [];
  let currentGroup: PlaylistSegment[] = [];
  let currentDuration = 0;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const matches =
      seg.mediaHost === baseHost &&
      seg.durationSeconds > 0 &&
      seg.durationSeconds <= 4.5 &&
      !seg.pathname.startsWith(baseDirectory) &&
      DATED_MEDIA_PATH_RE.test(seg.pathname);

    if (matches) {
      const prev = currentGroup[currentGroup.length - 1];
      if (prev && seg.segmentIndex === prev.segmentIndex + 1) {
        currentGroup.push(seg);
        currentDuration += seg.durationSeconds;
      } else {
        if (currentGroup.length > 0) {
          groups.push({
            group: currentGroup,
            durationSeconds: currentDuration,
          });
        }
        currentGroup = [seg];
        currentDuration = seg.durationSeconds;
      }
    }
  }

  if (currentGroup.length > 0) {
    groups.push({ group: currentGroup, durationSeconds: currentDuration });
  }

  const results: KnownHlsAdSegmentRuleMatch[] = [];
  for (let i = 0; i < groups.length; i += 1) {
    const { group, durationSeconds } = groups[i];
    if (
      group.length >= 6 &&
      group.length <= 14 &&
      durationSeconds >= 8 &&
      durationSeconds <= 35
    ) {
      const hostSet = new Set<string>();
      const sampleUrls: string[] = [];
      const segmentIndexes = new Array<number>(group.length);
      for (let j = 0; j < group.length; j += 1) {
        const seg = group[j];
        segmentIndexes[j] = seg.segmentIndex;
        if (seg.mediaHost) hostSet.add(seg.mediaHost);
        if (j < 3) sampleUrls.push(seg.mediaUrl);
      }
      results.push({
        ruleId: 'auto-foreign-path-short-run-v1',
        ruleName: '自动识别同域异目录连续短分片',
        segmentIndexes,
        segmentCount: group.length,
        durationSeconds: Number(durationSeconds.toFixed(3)),
        startTimeSeconds: Number(group[0].startTimeSeconds.toFixed(3)),
        endTimeSeconds: Number(
          group[group.length - 1].endTimeSeconds.toFixed(3)
        ),
        mediaHosts: Array.from(hostSet),
        sampleUrls,
      });
    }
  }

  return results;
}

function getKnownSegmentRuleMatchesFromSegments(
  segments: PlaylistSegment[],
  baseUrl?: string,
  baseCtx?: BaseUrlContext | null
): KnownHlsAdSegmentRuleMatch[] {
  const knownMatches = findKnownHlsAdSegmentRuleMatches(segments, {
    baseUrl,
  });
  const resolvedBaseCtx =
    baseCtx !== undefined ? baseCtx : parseBaseUrlContext(baseUrl);
  let automaticMatches = findAutomaticForeignPathSegmentMatchesFast(
    segments,
    resolvedBaseCtx
  );

  if (knownMatches.length > 0 && automaticMatches.length > 0) {
    const knownSegmentIndexes = new Set<number>();
    for (let i = 0; i < knownMatches.length; i += 1) {
      const indexes = knownMatches[i].segmentIndexes;
      for (let j = 0; j < indexes.length; j += 1) {
        knownSegmentIndexes.add(indexes[j]);
      }
    }
    automaticMatches = automaticMatches.filter((match) =>
      match.segmentIndexes.every((index) => !knownSegmentIndexes.has(index))
    );
  }

  if (knownMatches.length === 0) return automaticMatches;
  if (automaticMatches.length === 0) return knownMatches;
  return [...knownMatches, ...automaticMatches];
}

function removeKnownAdSegmentRuns(lines: string[], baseUrl?: string): string[] {
  const segments = splitIntoSegments(lines, baseUrl);
  const segmentRuleMatches = getKnownSegmentRuleMatchesFromSegments(
    segments,
    baseUrl
  );
  if (segmentRuleMatches.length === 0) {
    return lines;
  }

  const segmentIndexesToRemove = new Set<number>();
  for (let i = 0; i < segmentRuleMatches.length; i += 1) {
    const indexes = segmentRuleMatches[i].segmentIndexes;
    for (let j = 0; j < indexes.length; j += 1) {
      segmentIndexesToRemove.add(indexes[j]);
    }
  }

  const lineIndexesToRemove = new Set<number>();
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    if (!segmentIndexesToRemove.has(segment.segmentIndex)) {
      continue;
    }

    lineIndexesToRemove.add(segment.extinfLineIndex);
    lineIndexesToRemove.add(segment.urlLineIndex);
  }

  return lines.filter((_line, index) => !lineIndexesToRemove.has(index));
}

function getAdBlockReasonsFast(
  block: Pick<
    FastPlaylistBlock,
    | 'mediaHosts'
    | 'hasCueMarker'
    | 'hasScte35'
    | 'hasAdDaterange'
    | 'hasKeywordMatch'
  >,
  blockIndex: number,
  blocks: Array<{ mediaHosts: string[] }>,
  primaryHost: string | null,
  knownRuleMatch: KnownHlsAdRuleMatch | null
): AdBlockReason[] {
  const reasons: AdBlockReason[] = [];

  if (block.hasCueMarker) {
    reasons.push('cue-marker');
  }

  if (block.hasScte35) {
    reasons.push('scte35');
  }

  if (block.hasAdDaterange) {
    reasons.push('daterange');
  }

  if (block.hasKeywordMatch) {
    reasons.push('url-keyword');
  }

  if (primaryHost && block.mediaHosts.length > 0) {
    let allDiffer = true;
    for (let i = 0; i < block.mediaHosts.length; i += 1) {
      if (block.mediaHosts[i] === primaryHost) {
        allDiffer = false;
        break;
      }
    }
    if (allDiffer) {
      const prev = blocks[blockIndex - 1];
      const next = blocks[blockIndex + 1];
      if (
        (prev && prev.mediaHosts.includes(primaryHost)) ||
        (next && next.mediaHosts.includes(primaryHost))
      ) {
        reasons.push('alternate-host');
      }
    }
  }

  if (knownRuleMatch) {
    reasons.push('known-rule');
  }

  return reasons;
}

function isAdBlock(
  block: PlaylistBlock,
  blockIndex: number,
  blocks: PlaylistBlock[],
  primaryHost: string | null,
  knownRuleMatch: KnownHlsAdRuleMatch | null
): boolean {
  const reasons = getAdBlockReasonsFast(
    block,
    blockIndex,
    blocks,
    primaryHost,
    knownRuleMatch
  );

  if (!reasons.some((reason) => reason !== 'url-keyword')) {
    return false;
  }

  if (knownRuleMatch) {
    return true;
  }

  return (
    block.durationSeconds <= MAX_AUTO_FILTER_AD_DURATION_SECONDS &&
    block.segmentCount <= MAX_AUTO_FILTER_AD_SEGMENTS
  );
}

function getKnownRuleMatches(
  blocks: Array<
    Pick<
      FastPlaylistBlock,
      | 'segmentCount'
      | 'durationSeconds'
      | 'startTimeSeconds'
      | 'endTimeSeconds'
      | 'mediaHosts'
      | 'mediaUrls'
      | 'segmentDurations'
    >
  >,
  baseUrl?: string
): Array<KnownHlsAdRuleMatch | null> {
  const ruleBlocks: KnownHlsAdRuleBlock[] = new Array(blocks.length);
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    ruleBlocks[i] = {
      blockIndex: i,
      segmentCount: block.segmentCount,
      durationSeconds: block.durationSeconds,
      startTimeSeconds: block.startTimeSeconds,
      endTimeSeconds: block.endTimeSeconds,
      mediaHosts: block.mediaHosts,
      mediaUrls: block.mediaUrls,
      segmentDurations: block.segmentDurations,
    };
  }

  const ruleContext = { baseUrl, blocks: ruleBlocks };
  const matches: Array<KnownHlsAdRuleMatch | null> = new Array(
    ruleBlocks.length
  );
  for (let i = 0; i < ruleBlocks.length; i += 1) {
    matches[i] = findKnownHlsAdRuleMatch(ruleBlocks[i], ruleContext);
  }
  return matches;
}

function filterDiscontinuityBlocks(
  lines: string[],
  baseUrl?: string
): string[] {
  if (!lines.some((line) => isDiscontinuityLine(line.trim()))) {
    return lines;
  }

  const blocks = splitIntoBlocks(lines, baseUrl);
  const primaryHost = getPrimaryHost(blocks, baseUrl);
  const filteredLines: string[] = [];
  const knownRuleMatches = getKnownRuleMatches(blocks, baseUrl);
  const shouldRemoveBlock = blocks.map((block, blockIndex) =>
    isAdBlock(
      block,
      blockIndex,
      blocks,
      primaryHost,
      knownRuleMatches[blockIndex]
    )
  );

  blocks.forEach((block, blockIndex) => {
    if (
      blockIndex > 0 &&
      !shouldRemoveBlock[blockIndex - 1] &&
      !shouldRemoveBlock[blockIndex] &&
      block.separatorBefore
    ) {
      filteredLines.push(block.separatorBefore);
    }

    if (!shouldRemoveBlock[blockIndex]) {
      filteredLines.push(...block.lines);
    }
  });

  return filteredLines;
}

function shouldLogAdFilterDebug(
  summary: M3U8AdDebugSummary,
  removedLineCount: number
): boolean {
  return (
    removedLineCount > 0 ||
    summary.candidateAdBlocks > 0 ||
    summary.cueOutCount > 0 ||
    summary.cueInCount > 0 ||
    summary.scte35Count > 0 ||
    summary.daterangeCount > 0
  );
}

function getCandidateAction(
  reasons: AdBlockReason[],
  confidence: M3U8AdCandidateConfidence
): M3U8AdCandidateAction {
  if (confidence !== 'high') {
    return 'observe';
  }

  if (reasons.length === 1 && reasons[0] === 'short-discontinuity') {
    return 'observe';
  }

  return 'filter';
}

function getBlockCandidateConfidence(
  reasons: AdBlockReason[]
): M3U8AdCandidateConfidence {
  for (let i = 0; i < reasons.length; i += 1) {
    const reason = reasons[i];
    if (
      reason === 'cue-marker' ||
      reason === 'scte35' ||
      reason === 'daterange' ||
      reason === 'alternate-host' ||
      reason === 'known-rule' ||
      reason === 'foreign-path'
    ) {
      return 'high';
    }
  }

  if (reasons.includes('url-keyword')) {
    return 'medium';
  }

  return 'low';
}

function createCandidateFromRemovedBlock(
  block: M3U8RemovedAdBlockInfo
): M3U8AdCandidate {
  const reasons: AdBlockReason[] = block.ruleId?.startsWith('auto-foreign-path')
    ? Array.from(new Set<AdBlockReason>([...block.reasons, 'foreign-path']))
    : block.reasons;
  const confidence = getBlockCandidateConfidence(reasons);

  return {
    startTimeSeconds: block.startTimeSeconds,
    endTimeSeconds: block.endTimeSeconds,
    durationSeconds: block.durationSeconds,
    segmentIndexes: [],
    segmentCount: block.segmentCount,
    reasons,
    confidence,
    action: getCandidateAction(reasons, confidence),
    ruleId: block.ruleId,
    ruleName: block.ruleName,
    hosts: block.hosts,
    sampleUrls: block.sampleUrls,
  };
}

function analyzeM3U8SinglePassCore(
  content: string,
  baseUrl?: string
): {
  candidates: M3U8AdCandidate[];
  summary: M3U8AdDebugSummary;
} {
  const baseCtx = parseBaseUrlContext(baseUrl);
  if (!content) {
    return {
      candidates: [],
      summary: createEmptyDebugSummary(0, baseCtx?.host ?? null),
    };
  }

  if (isMasterPlaylist(content)) {
    return {
      candidates: [],
      summary: createEmptyDebugSummary(0, baseCtx?.host ?? null),
    };
  }

  const hostOriginCache = new Map<string, CachedOriginPrefix>();

  let totalLines = 0;
  let extinfCount = 0;
  let discontinuityCount = 0;
  let cueOutCount = 0;
  let cueInCount = 0;
  let scte35Count = 0;
  let daterangeCount = 0;

  const blocks: FastPlaylistBlock[] = [];
  const segments: PlaylistSegment[] = [];
  let currentBlock = createEmptyFastBlock(null, 0);
  let elapsedTimeSeconds = 0;

  let pendingExtinfDuration: number | null = null;
  let pendingExtinfStartTime = 0;
  let pendingExtinfLineIndex = -1;

  const len = content.length;
  let lineStart = 0;
  let lineIndex = 0;
  let hasMoreLines = true;

  while (hasMoreLines) {
    let lineEnd = content.indexOf('\n', lineStart);
    const isLast = lineEnd === -1;
    if (isLast) {
      lineEnd = len;
      hasMoreLines = false;
    }

    const rawEnd =
      lineEnd > lineStart && content.charCodeAt(lineEnd - 1) === 13
        ? lineEnd - 1
        : lineEnd;
    const rawLine = content.slice(lineStart, rawEnd);
    const trimmedLine = rawLine.trim();
    totalLines += 1;

    let resolvedFromPending: ResolvedMediaUrl | null = null;
    if (pendingExtinfDuration !== null) {
      const res = resolveUrlFast(trimmedLine, baseCtx, hostOriginCache);
      resolvedFromPending = res;
      segments.push({
        segmentIndex: segments.length,
        extinfLineIndex: pendingExtinfLineIndex,
        urlLineIndex: lineIndex,
        durationSeconds: pendingExtinfDuration,
        startTimeSeconds: pendingExtinfStartTime,
        endTimeSeconds: pendingExtinfStartTime + pendingExtinfDuration,
        mediaHost: res.host,
        mediaUrl: res.url,
        pathname: res.pathname,
      });
      pendingExtinfDuration = null;
    }

    if (trimmedLine.length > 0) {
      if (trimmedLine.charCodeAt(0) === 35 /* '#' */) {
        if (trimmedLine === DISCONTINUITY_TAG) {
          discontinuityCount += 1;
          currentBlock.endTimeSeconds =
            currentBlock.startTimeSeconds + currentBlock.durationSeconds;
          blocks.push(currentBlock);
          currentBlock = createEmptyFastBlock(rawLine, elapsedTimeSeconds);
        } else if (trimmedLine.startsWith('#EXTINF')) {
          extinfCount += 1;
          if (trimmedLine.startsWith('#EXTINF:')) {
            const duration = parseExtinfDurationFast(trimmedLine);
            currentBlock.segmentCount += 1;
            currentBlock.durationSeconds += duration;
            currentBlock.segmentDurations.push(duration);
            pendingExtinfDuration = duration;
            pendingExtinfStartTime = elapsedTimeSeconds;
            pendingExtinfLineIndex = lineIndex;
            elapsedTimeSeconds += duration;
          }
        } else if (trimmedLine.startsWith(CUE_OUT_TAG)) {
          cueOutCount += 1;
          currentBlock.hasCueMarker = true;
        } else if (trimmedLine.startsWith(CUE_IN_TAG)) {
          cueInCount += 1;
        } else if (trimmedLine.startsWith(SCTE35_TAG)) {
          scte35Count += 1;
          currentBlock.hasScte35 = true;
        } else if (trimmedLine.startsWith(DATERANGE_TAG)) {
          daterangeCount += 1;
          if (isAdDaterangeFast(trimmedLine)) {
            currentBlock.hasAdDaterange = true;
          }
        }
      } else {
        const res =
          resolvedFromPending ??
          resolveUrlFast(trimmedLine, baseCtx, hostOriginCache);
        currentBlock.mediaUrls.push(res.url);
        addFastBlockHost(currentBlock, res.host);
        if (!currentBlock.hasKeywordMatch && hasAdUrlKeyword(res.url)) {
          currentBlock.hasKeywordMatch = true;
        }
      }
    }

    if (hasMoreLines) {
      lineStart = lineEnd + 1;
      lineIndex += 1;
    }
  }

  if (pendingExtinfDuration !== null) {
    const res = resolveUrlFast('', baseCtx, hostOriginCache);
    segments.push({
      segmentIndex: segments.length,
      extinfLineIndex: pendingExtinfLineIndex,
      urlLineIndex: lineIndex + 1,
      durationSeconds: pendingExtinfDuration,
      startTimeSeconds: pendingExtinfStartTime,
      endTimeSeconds: pendingExtinfStartTime + pendingExtinfDuration,
      mediaHost: res.host,
      mediaUrl: res.url,
      pathname: res.pathname,
    });
  }

  currentBlock.endTimeSeconds =
    currentBlock.startTimeSeconds + currentBlock.durationSeconds;
  blocks.push(currentBlock);

  const primaryHost = getPrimaryHost(blocks, baseUrl);
  const knownRuleMatches = getKnownRuleMatches(blocks, baseUrl);

  const blockRemovedInfos: M3U8RemovedAdBlockInfo[] = [];
  const lowConfidenceCandidates: M3U8AdCandidate[] = [];
  let candidateAdBlocks = 0;
  let cueMarkerBlocks = 0;
  let scte35Blocks = 0;
  let daterangeBlocks = 0;
  let keywordBlocks = 0;
  let alternateHostBlocks = 0;

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const knownMatch = knownRuleMatches[i];
    const reasons = getAdBlockReasonsFast(
      block,
      i,
      blocks,
      primaryHost,
      knownMatch
    );

    if (reasons.length > 0) {
      candidateAdBlocks += 1;
      let hasNonKeywordReason = false;
      for (let r = 0; r < reasons.length; r += 1) {
        const reason = reasons[r];
        if (reason === 'cue-marker') cueMarkerBlocks += 1;
        else if (reason === 'scte35') scte35Blocks += 1;
        else if (reason === 'daterange') daterangeBlocks += 1;
        else if (reason === 'url-keyword') keywordBlocks += 1;
        else if (reason === 'alternate-host') alternateHostBlocks += 1;
        if (reason !== 'url-keyword') hasNonKeywordReason = true;
      }

      if (
        block.segmentCount > 0 &&
        hasNonKeywordReason &&
        (knownMatch ||
          (block.durationSeconds <= MAX_AUTO_FILTER_AD_DURATION_SECONDS &&
            block.segmentCount <= MAX_AUTO_FILTER_AD_SEGMENTS))
      ) {
        blockRemovedInfos.push({
          reason: reasons[0],
          reasons,
          segmentCount: block.segmentCount,
          durationSeconds: Number(block.durationSeconds.toFixed(3)),
          startTimeSeconds: Number(block.startTimeSeconds.toFixed(3)),
          endTimeSeconds: Number(block.endTimeSeconds.toFixed(3)),
          hosts: block.mediaHosts,
          sampleUrls: block.mediaUrls.slice(0, 3),
          ruleId: knownMatch?.ruleId,
          ruleName: knownMatch?.ruleName,
        });
      }
    } else if (
      block.separatorBefore &&
      block.segmentCount > 0 &&
      block.segmentCount <= 3 &&
      block.durationSeconds <= 20
    ) {
      lowConfidenceCandidates.push({
        startTimeSeconds: Number(block.startTimeSeconds.toFixed(3)),
        endTimeSeconds: Number(block.endTimeSeconds.toFixed(3)),
        durationSeconds: Number(block.durationSeconds.toFixed(3)),
        segmentIndexes: [],
        segmentCount: block.segmentCount,
        reasons: ['short-discontinuity'],
        confidence: 'low',
        action: 'observe',
        hosts: block.mediaHosts,
        sampleUrls: block.mediaUrls.slice(0, 3),
      });
    }
  }

  const allSegmentMatches = getKnownSegmentRuleMatchesFromSegments(
    segments,
    baseUrl,
    baseCtx
  );

  const segmentRemovedInfos: M3U8RemovedAdBlockInfo[] = allSegmentMatches.map(
    (match) => ({
      reason: 'known-rule',
      reasons: ['known-rule'],
      segmentCount: match.segmentCount,
      durationSeconds: match.durationSeconds,
      startTimeSeconds: match.startTimeSeconds,
      endTimeSeconds: match.endTimeSeconds,
      hosts: match.mediaHosts,
      sampleUrls: match.sampleUrls,
      ruleId: match.ruleId,
      ruleName: match.ruleName,
    })
  );

  const removedBlocks = [...blockRemovedInfos, ...segmentRemovedInfos];
  const candidates = [
    ...removedBlocks.map(createCandidateFromRemovedBlock),
    ...lowConfidenceCandidates,
  ];

  const summary: M3U8AdDebugSummary = {
    totalLines,
    filteredLineCount: totalLines,
    extinfCount,
    discontinuityCount,
    cueOutCount,
    cueInCount,
    scte35Count,
    daterangeCount,
    candidateAdBlocks,
    cueMarkerBlocks,
    scte35Blocks,
    daterangeBlocks,
    keywordBlocks,
    alternateHostBlocks,
    primaryHost,
    removedBlocks,
  };

  return { candidates, summary };
}

function createLazyAnalysis(
  content: string,
  baseUrl: string | undefined,
  candidates: M3U8AdCandidate[],
  summary: M3U8AdDebugSummary
): M3U8AdAnalysis {
  let memoFilteredContent: string | undefined;
  const hasPotentialRemovals =
    summary.removedBlocks.length > 0 || summary.cueOutCount > 0;

  return {
    candidates,
    summary,
    get filteredContent(): string {
      if (memoFilteredContent === undefined) {
        memoFilteredContent = hasPotentialRemovals
          ? filterAdsFromM3U8(content, baseUrl)
          : content;
      }
      return memoFilteredContent;
    },
    removedLineCount: 0,
  };
}

function getCachedOrAnalyzeSinglePass(
  content: string,
  baseUrl?: string
): M3U8AdAnalysis {
  if (!content || isMasterPlaylist(content)) {
    const primaryHost = baseUrl ? extractHost(baseUrl) : null;
    return {
      candidates: [],
      summary: createEmptyDebugSummary(0, primaryHost),
      filteredContent: content,
      removedLineCount: 0,
    };
  }

  const cacheKey = `${baseUrl || ''}\0${content.length}\0${hashContent64(
    content
  )}`;
  const existing = analysisCache.get(cacheKey);
  if (existing && existing.content === content) {
    analysisCache.delete(cacheKey);
    analysisCache.set(cacheKey, existing);
    analysisCacheHits += 1;
    return existing.result;
  }

  analysisCacheMisses += 1;
  const { candidates, summary } = analyzeM3U8SinglePassCore(content, baseUrl);
  const result = createLazyAnalysis(content, baseUrl, candidates, summary);

  if (analysisCache.size >= MAX_ANALYSIS_CACHE_ENTRIES) {
    const oldestKey = analysisCache.keys().next().value;
    if (oldestKey !== undefined) {
      analysisCache.delete(oldestKey);
    }
  }
  analysisCache.set(cacheKey, { content, result });

  return result;
}

export function getM3U8AdDebugSummary(
  content: string,
  baseUrl?: string,
  filteredLineCount?: number
): M3U8AdDebugSummary {
  const analysis = getCachedOrAnalyzeSinglePass(content, baseUrl);
  return {
    ...analysis.summary,
    filteredLineCount: filteredLineCount ?? analysis.summary.totalLines,
  };
}

export function getM3U8AdFilterDebugInfo(
  originalContent: string,
  filteredContent: string,
  baseUrl?: string
): M3U8AdFilterDebugInfo {
  const filteredLineCount = countLinesFast(filteredContent);
  const summary = getM3U8AdDebugSummary(
    originalContent,
    baseUrl,
    filteredLineCount
  );
  const removedLineCount = Math.max(summary.totalLines - filteredLineCount, 0);

  return {
    shouldLog: shouldLogAdFilterDebug(summary, removedLineCount),
    removedLineCount,
    summary,
  };
}

export function observeM3U8AdSignals(
  content: string,
  baseUrl?: string
): M3U8AdFilterDebugInfo {
  if (!content || isMasterPlaylist(content)) {
    const primaryHost = baseUrl ? extractHost(baseUrl) : null;
    return {
      shouldLog: false,
      removedLineCount: 0,
      summary: createEmptyDebugSummary(0, primaryHost),
    };
  }

  const analysis = getCachedOrAnalyzeSinglePass(content, baseUrl);
  const hasPotentialRemovals =
    analysis.summary.removedBlocks.length > 0 ||
    analysis.summary.cueOutCount > 0;

  if (!hasPotentialRemovals) {
    return {
      shouldLog: shouldLogAdFilterDebug(analysis.summary, 0),
      removedLineCount: 0,
      summary: analysis.summary,
    };
  }

  const filteredLineCount = countLinesFast(analysis.filteredContent);
  const removedLineCount = Math.max(
    analysis.summary.totalLines - filteredLineCount,
    0
  );
  const summary: M3U8AdDebugSummary = {
    ...analysis.summary,
    filteredLineCount,
  };

  return {
    shouldLog: shouldLogAdFilterDebug(summary, removedLineCount),
    removedLineCount,
    summary,
  };
}

function formatDurationClock(totalSeconds: number): string {
  const roundedSeconds = Math.max(0, Math.round(totalSeconds));
  const minutes = Math.floor(roundedSeconds / 60);
  const seconds = roundedSeconds % 60;

  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(
    2,
    '0'
  )}`;
}

function formatBlockReason(reason: AdBlockReason): string {
  switch (reason) {
    case 'cue-marker':
      return '广告标记';
    case 'scte35':
      return 'SCTE-35 标记';
    case 'daterange':
      return '广告时间段标记';
    case 'url-keyword':
      return '地址关键词';
    case 'alternate-host':
      return '异常域名';
    case 'known-rule':
      return '规则库命中';
    case 'foreign-path':
      return '异目录短分片';
    case 'short-discontinuity':
      return '短不连续片段';
    default:
      return reason;
  }
}

export function formatM3U8AdFilterDebugMessage(
  debugInfo: M3U8AdFilterDebugInfo
): string {
  if (!debugInfo.summary.removedBlocks.length) {
    return '检测到广告相关信号，但本次未移除分段';
  }

  const details = debugInfo.summary.removedBlocks
    .map((block, index) => {
      const timeRange = `${formatDurationClock(
        block.startTimeSeconds
      )}-${formatDurationClock(block.endTimeSeconds)}`;
      const reasons = block.reasons.map(formatBlockReason).join('、');
      const ruleLabel = block.ruleId ? `，规则：${block.ruleId}` : '';

      return `第 ${
        index + 1
      } 段 ${timeRange}，约 ${block.durationSeconds.toFixed(1)} 秒，${
        block.segmentCount
      } 个片段，原因：${reasons}${ruleLabel}`;
    })
    .join('；');

  return `发现 ${debugInfo.summary.removedBlocks.length} 段疑似广告内容：${details}`;
}

export function analyzeM3U8AdCandidates(
  content: string,
  baseUrl?: string,
  options?: M3U8AdAnalysisOptions
): M3U8AdAnalysis {
  const cached = getCachedOrAnalyzeSinglePass(content, baseUrl);
  if (!options?.includeFilteredContent) {
    return cached;
  }

  const filteredContent = cached.filteredContent;
  const filteredLineCount = countLinesFast(filteredContent);
  const removedLineCount = Math.max(
    cached.summary.totalLines - filteredLineCount,
    0
  );

  return {
    candidates: cached.candidates,
    summary: {
      ...cached.summary,
      filteredLineCount,
    },
    filteredContent,
    removedLineCount,
  };
}

export function applyM3U8AdFiltering(
  content: string,
  analysis: M3U8AdAnalysis,
  policy: M3U8AdFilteringPolicy = {}
): string {
  const minimumConfidence = policy.minimumConfidence || 'high';
  const shouldFilter = analysis.candidates.some(
    (candidate) =>
      candidate.action === 'filter' &&
      (minimumConfidence !== 'high' || candidate.confidence === 'high')
  );

  return shouldFilter ? analysis.filteredContent : content;
}

export function filterAdsFromM3U8(content: string, baseUrl?: string): string {
  if (!content || isMasterPlaylist(content)) {
    return content || '';
  }

  const hasSegmentEntries = content.includes('#EXTINF');
  const hasAdSignals =
    content.includes(CUE_OUT_TAG) ||
    content.includes(CUE_IN_TAG) ||
    content.includes(SCTE35_TAG) ||
    content.includes(DATERANGE_TAG);

  if (!hasSegmentEntries && !hasAdSignals) {
    return content;
  }

  const newline = content.includes('\r\n') ? '\r\n' : '\n';
  const normalizedLines = content.split(/\r?\n/);
  const cueFilteredLines = removeCueMarkedRanges(normalizedLines);
  const segmentFilteredLines = removeKnownAdSegmentRuns(
    cueFilteredLines,
    baseUrl
  );
  const fullyFilteredLines = filterDiscontinuityBlocks(
    segmentFilteredLines,
    baseUrl
  );

  return fullyFilteredLines.join(newline);
}

export type AdStructureBlockSnap = {
  startTimeSeconds: number;
  endTimeSeconds: number;
  source: 'discontinuity-block' | 'segment-run';
};

function isStructuralDiscontinuityBlock(block: PlaylistBlock): boolean {
  // Only blocks bounded by EXT-X-DISCONTINUITY count as structure inserts.
  // The leading content run (no separatorBefore) is never snapped — that is
  // the zero-false-positive guard against marking ordinary content.
  return (
    Boolean(block.separatorBefore) &&
    block.segmentCount > 0 &&
    block.endTimeSeconds > block.startTimeSeconds &&
    block.durationSeconds <= MAX_AUTO_FILTER_AD_DURATION_SECONDS &&
    block.segmentCount <= MAX_AUTO_FILTER_AD_SEGMENTS
  );
}

/**
 * Map a user "mark / skip ad" click onto the enclosing discontinuity or
 * short-segment-run structural block. Returns a content-aligned [start, end)
 * window, or null when the click sits outside any such structure (weak signal).
 */
export function snapClickToAdStructureBlock(
  content: string,
  clickTimeSeconds: number,
  baseUrl?: string
): AdStructureBlockSnap | null {
  if (
    !content ||
    !Number.isFinite(clickTimeSeconds) ||
    clickTimeSeconds < 0 ||
    isMasterPlaylist(content)
  ) {
    return null;
  }

  const lines = content.split(/\r?\n/);
  const candidates: AdStructureBlockSnap[] = [];
  const segments = splitIntoSegments(lines, baseUrl);

  getKnownSegmentRuleMatchesFromSegments(segments, baseUrl).forEach((match) => {
    if (
      match.endTimeSeconds > match.startTimeSeconds &&
      clickTimeSeconds >= match.startTimeSeconds &&
      clickTimeSeconds < match.endTimeSeconds
    ) {
      candidates.push({
        startTimeSeconds: Number(match.startTimeSeconds.toFixed(3)),
        endTimeSeconds: Number(match.endTimeSeconds.toFixed(3)),
        source: 'segment-run',
      });
    }
  });

  splitIntoBlocks(lines, baseUrl).forEach((block) => {
    if (
      !isStructuralDiscontinuityBlock(block) ||
      clickTimeSeconds < block.startTimeSeconds ||
      clickTimeSeconds >= block.endTimeSeconds
    ) {
      return;
    }

    candidates.push({
      startTimeSeconds: Number(block.startTimeSeconds.toFixed(3)),
      endTimeSeconds: Number(block.endTimeSeconds.toFixed(3)),
      source: 'discontinuity-block',
    });
  });

  if (candidates.length === 0) {
    return null;
  }

  // Prefer the tightest enclosing range to avoid over-cutting when a segment
  // run sits inside a larger discontinuity block.
  return candidates.reduce((best, current) => {
    const bestSpan = best.endTimeSeconds - best.startTimeSeconds;
    const currentSpan = current.endTimeSeconds - current.startTimeSeconds;
    return currentSpan < bestSpan ? current : best;
  });
}
