import {
  getEffectiveAdWindowTrustTier,
  getHlsAdSkipWindowKey,
  HlsAdSkipWindow,
} from './hls-ad-skip';

/**
 * Maximum discontinuity / dead ad block span (in seconds) eligible for
 * whole-block dead-segment escape. Larger blocks are rejected so a broken
 * main-content discontinuity can never jump across an episode.
 */
export const MAX_DEAD_DISCONTINUITY_ESCAPE_SECONDS = 60;

/**
 * Decision 2A: alternate-host dead-block escapes strictly longer than this
 * threshold disclose an in-player recoverable undo notice ('dead-segment');
 * shorter escapes stay silent (ADR 0007).
 */
export const DEAD_DISCONTINUITY_DISCLOSURE_MIN_SECONDS = 15;

/** Landing padding past an Ad Skip Window end (matches ADR 0004 skip path). */
export const DEAD_AD_WINDOW_SKIP_PADDING_SECONDS = 0.35;

/** Landing padding past an alternate-host discontinuity block end. */
export const DEAD_DISCONTINUITY_ESCAPE_PADDING_SECONDS = 0.5;

const DISCONTINUITY_TAG = '#EXT-X-DISCONTINUITY';
const EXTINF_PREFIX = '#EXTINF:';
const MASTER_PLAYLIST_TAGS = ['#EXT-X-STREAM-INF', '#EXT-X-I-FRAME-STREAM-INF'];

const AD_WINDOW_START_TOLERANCE_SECONDS = 1.0;
const ALT_HOST_BLOCK_START_TOLERANCE_SECONDS = 0.5;

export interface PlaylistDiscontinuityBlock {
  blockId: number;
  startTimeSeconds: number;
  endTimeSeconds: number;
  durationSeconds: number;
  segmentCount: number;
  hosts: string[];
  isAlternateHost: boolean;
}

export interface ParsedPlaylistDiscontinuityBlocks {
  primaryHost: string;
  totalDurationSeconds: number;
  segmentCount: number;
  blocks: PlaylistDiscontinuityBlock[];
}

export interface DeadDiscontinuityEscapeInput {
  failedFragStartSeconds: number;
  failedFragEndSeconds?: number | null;
  failedFragUrl?: string | null;
  playlistContent?: string | null;
  playlistUrl?: string | null;
  activeAdSkipWindows?: readonly HlsAdSkipWindow[];
  maxBlockSpanSeconds?: number;
}

export interface DeadDiscontinuityEscapePlan {
  kind: 'ad-skip-window' | 'alt-host-discontinuity';
  blockStartSeconds: number;
  blockEndSeconds: number;
  targetTimeSeconds: number;
  consumeR2Quota: boolean;
  shouldDiscloseUndo: boolean;
  disclosureKind: 'ad-skip' | 'dead-segment' | 'silent';
  matchedAdSkipWindow?: HlsAdSkipWindow;
  matchedAdSkipWindowKey?: string;
  hosts: string[];
}

interface RawBlockAccumulator {
  blockId: number;
  startTimeSeconds: number;
  endTimeSeconds: number;
  segmentCount: number;
  hosts: Set<string>;
  hasUnknownHost: boolean;
}

function roundSeconds(value: number, decimals: number): number {
  return Number(value.toFixed(decimals));
}

function extractNormalizedHost(
  urlString: string | null | undefined,
  baseUrl?: string | null
): string {
  if (!urlString) return '';
  const trimmed = urlString.trim();
  if (!trimmed) return '';
  try {
    const parsed = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
    return parsed.host.toLowerCase();
  } catch {
    return '';
  }
}

function isMasterPlaylist(lines: readonly string[]): boolean {
  return lines.some((line) =>
    MASTER_PLAYLIST_TAGS.some((tag) => line.startsWith(tag))
  );
}

function resolvePrimaryHost(
  hostCounts: ReadonlyMap<string, number>,
  playlistHost: string
): string {
  let maxCount = 0;
  const leaders: string[] = [];

  hostCounts.forEach((count, host) => {
    if (count > maxCount) {
      maxCount = count;
      leaders.length = 0;
      leaders.push(host);
    } else if (count === maxCount && maxCount > 0) {
      leaders.push(host);
    }
  });

  if (leaders.length === 1) {
    return leaders[0];
  }
  if (leaders.length > 1 && playlistHost && leaders.includes(playlistHost)) {
    return playlistHost;
  }
  return '';
}

/**
 * Parse an HLS media playlist into contiguous `#EXT-X-DISCONTINUITY` blocks
 * with host attribution and majority-vote `primaryHost`.
 */
export function parsePlaylistDiscontinuityBlocks(
  playlistContent: string,
  playlistUrl: string
): ParsedPlaylistDiscontinuityBlocks {
  if (!playlistContent || !playlistContent.trim()) {
    return {
      primaryHost: '',
      totalDurationSeconds: 0,
      segmentCount: 0,
      blocks: [],
    };
  }

  const lines = playlistContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0 || isMasterPlaylist(lines)) {
    return {
      primaryHost: '',
      totalDurationSeconds: 0,
      segmentCount: 0,
      blocks: [],
    };
  }

  const hostCounts = new Map<string, number>();
  const rawBlocks: RawBlockAccumulator[] = [];

  let blockId = 0;
  let pendingDuration: number | null = null;
  let cumulativeSeconds = 0;
  let segmentCount = 0;

  for (const line of lines) {
    if (line === DISCONTINUITY_TAG) {
      blockId += 1;
      pendingDuration = null;
      continue;
    }

    if (line.startsWith(EXTINF_PREFIX)) {
      const durationText = line
        .slice(EXTINF_PREFIX.length)
        .split(',')[0]
        ?.trim();
      const parsedDuration = Number.parseFloat(durationText ?? '');
      pendingDuration =
        Number.isFinite(parsedDuration) && parsedDuration >= 0
          ? parsedDuration
          : null;
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    if (pendingDuration === null) {
      continue;
    }

    const segDuration = pendingDuration;
    pendingDuration = null;

    const segStart = cumulativeSeconds;
    const segEnd = cumulativeSeconds + segDuration;
    cumulativeSeconds = segEnd;
    segmentCount += 1;

    const host = extractNormalizedHost(line, playlistUrl);
    if (host) {
      hostCounts.set(host, (hostCounts.get(host) ?? 0) + 1);
    }

    const prevBlock = rawBlocks[rawBlocks.length - 1];
    if (prevBlock && prevBlock.blockId === blockId) {
      prevBlock.endTimeSeconds = segEnd;
      prevBlock.segmentCount += 1;
      if (host) {
        prevBlock.hosts.add(host);
      } else {
        prevBlock.hasUnknownHost = true;
      }
    } else {
      const hosts = new Set<string>();
      if (host) {
        hosts.add(host);
      }
      rawBlocks.push({
        blockId,
        startTimeSeconds: segStart,
        endTimeSeconds: segEnd,
        segmentCount: 1,
        hosts,
        hasUnknownHost: !host,
      });
    }
  }

  const playlistHost = extractNormalizedHost(playlistUrl);
  const primaryHost = resolvePrimaryHost(hostCounts, playlistHost);

  const blocks: PlaylistDiscontinuityBlock[] = rawBlocks.map((block) => {
    const hosts = Array.from(block.hosts);
    const startTimeSeconds = roundSeconds(block.startTimeSeconds, 3);
    const endTimeSeconds = roundSeconds(block.endTimeSeconds, 3);
    const durationSeconds = roundSeconds(
      block.endTimeSeconds - block.startTimeSeconds,
      3
    );
    const isAlternateHost =
      primaryHost.length > 0 &&
      hosts.length > 0 &&
      !block.hasUnknownHost &&
      hosts.every((host) => host !== primaryHost);

    return {
      blockId: block.blockId,
      startTimeSeconds,
      endTimeSeconds,
      durationSeconds,
      segmentCount: block.segmentCount,
      hosts,
      isAlternateHost,
    };
  });

  return {
    primaryHost,
    totalDurationSeconds: roundSeconds(cumulativeSeconds, 3),
    segmentCount,
    blocks,
  };
}

/**
 * Resolve a whole-block escape plan AFTER a segment actually fails/times out.
 *
 * Priority 1 (`ad-skip-window`): clears a matching non-`observe` Ad Skip Window
 * (including a 1s prefetch-fault race before window start) without burning R2
 * quota and preserving ADR 0004 recoverable/silent disclosure semantics.
 *
 * Priority 2 (`alt-host-discontinuity`): when no eligible Ad Skip Window matches,
 * escapes a bounded (`<= maxBlockSpanSeconds`) alternate-host discontinuity block
 * containing the failed segment, consuming R2 quota and applying Decision 2A
 * (`> 15s` discloses `'dead-segment'`, `<= 15s` stays `'silent'`).
 */
export function resolveDeadDiscontinuityEscape(
  input: DeadDiscontinuityEscapeInput
): DeadDiscontinuityEscapePlan | null {
  const {
    failedFragStartSeconds,
    failedFragEndSeconds,
    failedFragUrl,
    playlistContent,
    playlistUrl,
    activeAdSkipWindows,
    maxBlockSpanSeconds = MAX_DEAD_DISCONTINUITY_ESCAPE_SECONDS,
  } = input;

  if (
    !Number.isFinite(failedFragStartSeconds) ||
    failedFragStartSeconds < 0 ||
    !Number.isFinite(maxBlockSpanSeconds) ||
    maxBlockSpanSeconds <= 0
  ) {
    return null;
  }

  if (
    failedFragEndSeconds != null &&
    (!Number.isFinite(failedFragEndSeconds) ||
      failedFragEndSeconds < 0 ||
      failedFragEndSeconds < failedFragStartSeconds)
  ) {
    return null;
  }

  const failedHost = extractNormalizedHost(failedFragUrl, playlistUrl);

  // Priority 1: active non-observe Ad Skip Window
  if (activeAdSkipWindows && activeAdSkipWindows.length > 0) {
    const matchedWindow = activeAdSkipWindows.find((window) => {
      if (
        !Number.isFinite(window.startTimeSeconds) ||
        !Number.isFinite(window.endTimeSeconds) ||
        window.endTimeSeconds <= window.startTimeSeconds
      ) {
        return false;
      }
      if (getEffectiveAdWindowTrustTier(window) === 'observe') {
        return false;
      }
      return (
        failedFragStartSeconds >=
          window.startTimeSeconds - AD_WINDOW_START_TOLERANCE_SECONDS &&
        failedFragStartSeconds < window.endTimeSeconds &&
        window.endTimeSeconds - failedFragStartSeconds <= maxBlockSpanSeconds
      );
    });

    if (matchedWindow) {
      const effectiveTier = getEffectiveAdWindowTrustTier(matchedWindow);
      const shouldDiscloseUndo = effectiveTier !== 'silent';

      return {
        kind: 'ad-skip-window',
        blockStartSeconds: matchedWindow.startTimeSeconds,
        blockEndSeconds: matchedWindow.endTimeSeconds,
        targetTimeSeconds: roundSeconds(
          matchedWindow.endTimeSeconds + DEAD_AD_WINDOW_SKIP_PADDING_SECONDS,
          2
        ),
        consumeR2Quota: false,
        shouldDiscloseUndo,
        disclosureKind: shouldDiscloseUndo ? 'ad-skip' : 'silent',
        matchedAdSkipWindow: matchedWindow,
        matchedAdSkipWindowKey: getHlsAdSkipWindowKey(matchedWindow),
        hosts: failedHost ? [failedHost] : [],
      };
    }
  }

  // Priority 2: alternate-host discontinuity block in the media playlist
  if (!playlistContent || !playlistUrl || !failedFragUrl || !failedHost) {
    return null;
  }

  const parsed = parsePlaylistDiscontinuityBlocks(playlistContent, playlistUrl);
  if (!parsed.primaryHost || parsed.blocks.length === 0) {
    return null;
  }

  if (failedHost === parsed.primaryHost) {
    return null;
  }

  const matchedBlock = parsed.blocks.find(
    (block) =>
      block.isAlternateHost &&
      block.hosts.includes(failedHost) &&
      failedFragStartSeconds >=
        block.startTimeSeconds - ALT_HOST_BLOCK_START_TOLERANCE_SECONDS &&
      block.endTimeSeconds > failedFragStartSeconds &&
      block.durationSeconds <= maxBlockSpanSeconds
  );

  if (!matchedBlock) {
    return null;
  }

  const skippedSpanSeconds =
    matchedBlock.endTimeSeconds - failedFragStartSeconds;
  const shouldDiscloseUndo =
    skippedSpanSeconds > DEAD_DISCONTINUITY_DISCLOSURE_MIN_SECONDS;

  return {
    kind: 'alt-host-discontinuity',
    blockStartSeconds: matchedBlock.startTimeSeconds,
    blockEndSeconds: matchedBlock.endTimeSeconds,
    targetTimeSeconds: roundSeconds(
      matchedBlock.endTimeSeconds + DEAD_DISCONTINUITY_ESCAPE_PADDING_SECONDS,
      2
    ),
    consumeR2Quota: true,
    shouldDiscloseUndo,
    disclosureKind: shouldDiscloseUndo ? 'dead-segment' : 'silent',
    hosts: matchedBlock.hosts,
  };
}
