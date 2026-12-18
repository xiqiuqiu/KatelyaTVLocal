import { episodeMediaKey } from '../episode-media-key';
import {
  sortSourcesBySelectionScore,
  SourceSelectionScore,
} from '../source-selection';
import type { SearchResult, SourceStatus, SourceVideoInfo } from '../types';
import { SOURCE_CORS_BLOCKED_REASON } from '../types';
import { getSourceIdentityKey } from '../utils';

export type ManualSwitchMode = 'switch-now' | 'probe-first' | 'blocked';

export type AvailabilityKind =
  | 'current'
  | 'direct'
  | 'playable'
  | 'unknown'
  | 'probing'
  | 'unavailable'
  | 'episode-missing';

export type AvailabilityEvidenceKind =
  | 'current-source'
  | 'browser-direct'
  | 'backend-playable'
  | 'remembered-direct'
  | 'remembered-unavailable'
  | 'probe-pending'
  | 'probe-failed-but-tryable'
  | 'episode-missing'
  | 'unknown';

export interface SourceAvailabilityDecision {
  mode: ManualSwitchMode;
  reason: string;
}

export interface SourceAutoRecoveryDecision {
  eligible: boolean;
  reason: string;
  rank: number;
}

export interface SourceAvailabilityEpisode {
  exists: boolean;
  url: string | null;
  reason?: string;
}

export interface SourceAvailabilityItem {
  source: SearchResult;
  sourceKey: string;
  isCurrent: boolean;
  orderIndex: number;
  availabilityKind: AvailabilityKind;
  evidenceKind: AvailabilityEvidenceKind;
  effectiveStatus?: SourceStatus;
  measured?: SourceVideoInfo;
  episode: SourceAvailabilityEpisode;
  manualSwitch: SourceAvailabilityDecision;
  autoRecovery: SourceAutoRecoveryDecision;
}

export interface BuildSourceAvailabilityListInput {
  sources: SearchResult[];
  currentSourceKey?: string | null;
  currentEpisodeIndex: number;
  statuses?: Map<string, SourceStatus>;
  measured?: Map<string, SourceVideoInfo>;
  sourceSelectionScores?: Map<string, SourceSelectionScore>;
}

export type SelectRecoveryCandidateInput = BuildSourceAvailabilityListInput & {
  attemptedSourceKeys?: Set<string>;
  /**
   * When no verified (direct/playable) candidate exists, allow unknown/probing
   * sources that still have the current episode. Used for startup hang / source
   * timeout so playback is not stuck waiting for evidence that never arrives.
   */
  allowUnverifiedFallback?: boolean;
};

export function resolveSourceStatusEvidence(
  currentStatus: SourceStatus | null | undefined,
  rememberedStatus: SourceStatus | null | undefined
): SourceStatus | undefined {
  return currentStatus ?? rememberedStatus ?? undefined;
}

function hasBackendPlayableMetrics(info: SourceVideoInfo | undefined): boolean {
  return Boolean(
    info &&
      !info.hasError &&
      info.speedSource === 'backend' &&
      !info.speedPending
  );
}

function hasBrowserPlayableMetrics(info: SourceVideoInfo | undefined): boolean {
  return Boolean(
    info &&
      !info.hasError &&
      info.speedSource === 'browser' &&
      !info.speedPending &&
      typeof info.pingTime === 'number' &&
      info.pingTime > 0
  );
}

function getEffectiveStatus(
  status: SourceStatus | undefined,
  measured: SourceVideoInfo | undefined
): SourceStatus | undefined {
  if (status?.reason === SOURCE_CORS_BLOCKED_REASON) return status;

  if (status?.kind === 'unavailable' && hasBackendPlayableMetrics(measured)) {
    return {
      kind: 'playable',
      reason: '后端测速可用，可尝试播放',
      playbackMode: status.playbackMode || 'direct',
      domain: status.domain || null,
      measured,
      updatedAt: Math.max(status.updatedAt || 0, measured?.speedUpdatedAt || 0),
      rankingSource: status.rankingSource,
      rankScore: status.rankScore,
    };
  }

  if (status?.kind === 'unavailable' && hasBrowserPlayableMetrics(measured)) {
    return {
      kind: 'playable',
      reason: '本机测速可用，可尝试播放',
      playbackMode: status.playbackMode || 'direct',
      domain: status.domain || null,
      measured,
      updatedAt: Math.max(status.updatedAt || 0, measured?.speedUpdatedAt || 0),
      rankingSource: status.rankingSource,
      rankScore: status.rankScore,
    };
  }

  return status;
}

function getEvidenceKind(
  status: SourceStatus | undefined,
  measured: SourceVideoInfo | undefined
): AvailabilityEvidenceKind {
  if (status?.kind === 'direct') {
    return status.fromMemory ? 'remembered-direct' : 'browser-direct';
  }

  if (status?.kind === 'playable') {
    if (hasBackendPlayableMetrics(measured)) {
      return 'backend-playable';
    }
    if (hasBrowserPlayableMetrics(measured)) {
      return 'browser-direct';
    }
    return 'probe-failed-but-tryable';
  }

  if (status?.kind === 'probing') {
    return 'probe-pending';
  }

  if (status?.kind === 'unavailable') {
    return status.fromMemory ? 'remembered-unavailable' : 'unknown';
  }

  return 'unknown';
}

function getAvailabilityKind(
  isCurrent: boolean,
  episode: SourceAvailabilityEpisode,
  status: SourceStatus | undefined
): AvailabilityKind {
  if (isCurrent) return 'current';
  if (!episode.exists) return 'episode-missing';

  switch (status?.kind) {
    case 'direct':
      return 'direct';
    case 'playable':
      return 'playable';
    case 'probing':
      return 'probing';
    case 'unavailable':
      return 'unavailable';
    case 'idle':
    default:
      return 'unknown';
  }
}

/** A failed local background probe: excluded from verified recovery only. */
function isSoftUnavailable(status: SourceStatus | undefined): boolean {
  return status?.kind === 'unavailable' && status.localConfidence === 'low';
}

function getManualSwitchDecision(
  availabilityKind: AvailabilityKind,
  status: SourceStatus | undefined
): SourceAvailabilityDecision {
  if (availabilityKind === 'unavailable' && isSoftUnavailable(status)) {
    return {
      mode: 'probe-first',
      reason: status?.reason || '后台测速未通过，可手动尝试',
    };
  }
  switch (availabilityKind) {
    case 'current':
      return { mode: 'blocked', reason: '当前正在播放此线路' };
    case 'episode-missing':
      return { mode: 'blocked', reason: '当前集不可用' };
    case 'unavailable':
      return {
        mode: 'blocked',
        reason: status?.reason || '该线路当前不可用',
      };
    case 'unknown':
      return { mode: 'probe-first', reason: '等待检测线路状态' };
    case 'probing':
      return {
        mode: 'switch-now',
        reason: status?.reason || '检测中，可尝试播放',
      };
    case 'direct':
    case 'playable':
    default:
      return { mode: 'switch-now', reason: status?.reason || '可尝试播放' };
  }
}

function getAutoRecoveryDecision(
  availabilityKind: AvailabilityKind,
  status: SourceStatus | undefined,
  orderIndex: number
): SourceAutoRecoveryDecision {
  switch (availabilityKind) {
    case 'direct':
    case 'playable':
      return {
        eligible: true,
        reason: status?.reason || '可用于自动恢复',
        rank: orderIndex,
      };
    case 'current':
      return {
        eligible: false,
        reason: '当前正在播放此线路',
        rank: Number.MAX_SAFE_INTEGER,
      };
    case 'episode-missing':
      return {
        eligible: false,
        reason: '当前集不可用',
        rank: Number.MAX_SAFE_INTEGER,
      };
    case 'unavailable':
      return {
        eligible: false,
        reason: status?.reason || '该线路当前不可用',
        rank: Number.MAX_SAFE_INTEGER,
      };
    case 'unknown':
    case 'probing':
    default:
      return {
        eligible: false,
        reason: '自动恢复需要更明确的播放证据',
        rank: Number.MAX_SAFE_INTEGER,
      };
  }
}

export function buildSourceAvailabilityList({
  sources,
  currentSourceKey = null,
  currentEpisodeIndex,
  statuses = new Map(),
  measured = new Map(),
  sourceSelectionScores = new Map(),
}: BuildSourceAvailabilityListInput): SourceAvailabilityItem[] {
  const sortedSources = sortSourcesBySelectionScore(
    sources,
    sourceSelectionScores,
    (source) => getSourceIdentityKey(source.source, source.id),
    currentSourceKey || undefined
  );

  return sortedSources.map((source, orderIndex) => {
    const sourceKey = getSourceIdentityKey(source.source, source.id);
    const measuredInfo = measured.get(sourceKey);
    const effectiveStatus = getEffectiveStatus(
      statuses.get(sourceKey),
      measuredInfo
    );
    const episodeUrl = source.episodes?.[currentEpisodeIndex] || null;
    const episode: SourceAvailabilityEpisode = episodeUrl
      ? { exists: true, url: episodeUrl }
      : { exists: false, url: null, reason: '当前集不可用' };
    const isCurrent = sourceKey === currentSourceKey;
    const availabilityKind = getAvailabilityKind(
      isCurrent,
      episode,
      effectiveStatus
    );
    const manualSwitch = getManualSwitchDecision(
      availabilityKind,
      effectiveStatus
    );
    const autoRecovery = getAutoRecoveryDecision(
      availabilityKind,
      effectiveStatus,
      orderIndex
    );

    return {
      source,
      sourceKey,
      isCurrent,
      orderIndex,
      availabilityKind,
      evidenceKind: episode.exists
        ? getEvidenceKind(effectiveStatus, measuredInfo)
        : 'episode-missing',
      effectiveStatus,
      measured: measuredInfo,
      episode,
      manualSwitch,
      autoRecovery,
    };
  });
}

export function selectInitialSourceCandidate(
  input: BuildSourceAvailabilityListInput
): SourceAvailabilityItem | null {
  return (
    buildSourceAvailabilityList(input).find((item) =>
      ['direct', 'playable', 'unknown', 'probing'].includes(
        item.availabilityKind
      )
    ) || null
  );
}

function getEpisodeHost(item: SourceAvailabilityItem): string | null {
  if (!item.episode.url) return null;
  try {
    return new URL(item.episode.url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Hosts of the failing line and of lines already tried. A sibling on the same
 * CDN usually fails the same way, so it is tried only after other hosts.
 */
function getFailedHosts(
  items: SourceAvailabilityItem[],
  attempted: Set<string>
): Set<string> {
  const hosts = new Set<string>();
  items.forEach((item) => {
    if (item.isCurrent || attempted.has(item.sourceKey)) {
      const host = getEpisodeHost(item);
      if (host) hosts.add(host);
    }
  });
  return hosts;
}

function failedHostTier(
  item: SourceAvailabilityItem,
  failedHosts: Set<string>
): number {
  const host = getEpisodeHost(item);
  return host && failedHosts.has(host) ? 1 : 0;
}

function pickAutoRecoveryCandidate(
  items: SourceAvailabilityItem[],
  attempted: Set<string>
): SourceAvailabilityItem | null {
  const failedHosts = getFailedHosts(items, attempted);
  return (
    items
      .filter(
        (item) =>
          item.autoRecovery.eligible &&
          !item.isCurrent &&
          !attempted.has(item.sourceKey)
      )
      .sort(
        (left, right) =>
          failedHostTier(left, failedHosts) -
            failedHostTier(right, failedHosts) ||
          left.autoRecovery.rank - right.autoRecovery.rank
      )[0] || null
  );
}

function pickUnverifiedStartupFallbackCandidate(
  items: SourceAvailabilityItem[],
  attempted: Set<string>
): SourceAvailabilityItem | null {
  // Untested lines first; a line whose background probe already failed is
  // only worth a blind try once nothing untested is left.
  const failedHosts = getFailedHosts(items, attempted);
  const fallbackTier = (item: SourceAvailabilityItem) =>
    (item.availabilityKind === 'unavailable' ? 2 : 0) +
    failedHostTier(item, failedHosts);
  return (
    items
      .filter(
        (item) =>
          !item.isCurrent &&
          !attempted.has(item.sourceKey) &&
          item.episode.exists &&
          (item.availabilityKind === 'unknown' ||
            item.availabilityKind === 'probing' ||
            (item.availabilityKind === 'unavailable' &&
              isSoftUnavailable(item.effectiveStatus)))
      )
      .sort(
        (left, right) =>
          fallbackTier(left) - fallbackTier(right) ||
          left.orderIndex - right.orderIndex
      )[0] || null
  );
}

function attemptedMedia(
  items: SourceAvailabilityItem[],
  attempted: Set<string>
) {
  const used = new Set<string>();
  for (const item of items) {
    if ((item.isCurrent || attempted.has(item.sourceKey)) && item.episode.url)
      used.add(episodeMediaKey(item.episode.url));
  }
  return used;
}

/**
 * Probe only unknown lines. Deduplicate failed/active URLs and spend the
 * second slot on a different host when possible, keeping siblings as fallback.
 */
export function selectRecoveryProbeCandidates(
  input: SelectRecoveryCandidateInput
) {
  const items = buildSourceAvailabilityList(input);
  const attempted = input.attemptedSourceKeys ?? new Set<string>();
  const failedHosts = getFailedHosts(items, attempted);
  const used = attemptedMedia(items, attempted);
  for (const item of items) {
    if (item.availabilityKind === 'probing' && item.episode.url)
      used.add(episodeMediaKey(item.episode.url));
  }
  const candidates = items
    .filter((item) => {
      if (item.availabilityKind !== 'unknown' || !item.episode.url)
        return false;
      const key = episodeMediaKey(item.episode.url);
      if (used.has(key)) return false;
      used.add(key);
      return true;
    })
    .sort(
      (a, b) =>
        failedHostTier(a, failedHosts) - failedHostTier(b, failedHosts) ||
        a.orderIndex - b.orderIndex
    );
  const first = candidates[0];
  if (!first) return [];
  const second =
    candidates.find(
      (item) =>
        getEpisodeHost(item) !== getEpisodeHost(first) &&
        failedHostTier(item, failedHosts) === failedHostTier(first, failedHosts)
    ) ?? candidates[1];
  return (second ? [first, second] : [first]).map((item) => ({
    sourceKey: item.sourceKey,
    url: item.source.episodes[input.currentEpisodeIndex],
  }));
}

export function selectRecoveryCandidate(
  input: SelectRecoveryCandidateInput
): SourceAvailabilityItem | null {
  const attempted = input.attemptedSourceKeys || new Set<string>();
  const items = buildSourceAvailabilityList(input);
  const used = attemptedMedia(items, attempted);
  // Keep the failed items for failed-host ranking, exclude only their aliases.
  const distinct = items.filter(
    (item) =>
      item.isCurrent ||
      attempted.has(item.sourceKey) ||
      (item.episode.url && !used.has(episodeMediaKey(item.episode.url)))
  );
  const verified = pickAutoRecoveryCandidate(distinct, attempted);
  if (verified) {
    return verified;
  }

  if (!input.allowUnverifiedFallback) {
    return null;
  }

  return pickUnverifiedStartupFallbackCandidate(distinct, attempted);
}

export type { SourceAttemptedLedgers } from './attempted-ledgers';
export {
  clearAttemptedLedgersOnEpisodeChange,
  clearAttemptedLedgersOnTitleChange,
} from './attempted-ledgers';
export type {
  ResolveRecoveryCandidateSourceInput,
  SourceCandidateAuthorityMode,
} from './authority';
export {
  getSourceCandidateAuthorityMode,
  isSourceAvailabilityCandidateAuthorityEnabled,
  resolveRecoveryCandidateSource,
} from './authority';
