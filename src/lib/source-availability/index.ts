import { resolveSourceSwitchTargetEpisode } from '../episode-alignment';
import {
  episodeMediaKey,
  sharesEpisodeMediaKeyWithDifferentToken,
} from '../episode-media-key';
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
  /** Resolved 0-based episode index in this source (may differ from currentEpisodeIndex when aligned by title). */
  episodeIndex?: number | null;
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
  /** True when the source failed during the current playback session (Decision 5A). */
  sessionFailed?: boolean;
}

export interface BuildSourceAvailabilityListInput {
  sources: SearchResult[];
  currentSourceKey?: string | null;
  currentEpisodeIndex: number;
  /**
   * Optional raw episode titles of the current source for cross-source episode
   * alignment (e.g. aligning "第219集" across 224-ep vs 219-ep sources).
   * When omitted (`undefined`), inferred from the current source in `sources` if present.
   */
  currentEpisodeTitles?: readonly string[] | null;
  statuses?: Map<string, SourceStatus>;
  measured?: Map<string, SourceVideoInfo>;
  sourceSelectionScores?: Map<string, SourceSelectionScore>;
  /**
   * Sources that failed during the current playback session (Decision 5A).
   * Non-CORS failures are tagged as retryable (`playable` / `switch-now`)
   * instead of silently displaying as `'推荐直连'`, and are excluded from
   * automatic recovery.
   */
  sessionFailedSourceKeys?: Set<string>;
  /**
   * Session-level known-dead CDN hostnames demoted behind healthy domains in
   * automatic selection and recovery probing while remaining manually selectable.
   */
  demotedDomains?: Set<string>;
}

export type SelectRecoveryCandidateInput = BuildSourceAvailabilityListInput & {
  attemptedSourceKeys?: Set<string>;
  /**
   * Sources whose failure was an HTTP 401/403 auth/token expiry.
   * When present, an alternate source sharing the same `episodeMediaKey`
   * with a different signed query token is NOT blocked by this failure.
   */
  authFailedSourceKeys?: Set<string>;
  /**
   * When no verified (direct/playable) candidate exists, allow unknown/probing
   * sources that still have the current episode. Used for startup hang / source
   * timeout so playback is not stuck waiting for evidence that never arrives.
   */
  allowUnverifiedFallback?: boolean;
  /**
   * Candidates whose recovery probe previously timed out (slow CDN rather than
   * dead). Sorted behind fresh unprobed lines so fresh lines are tried first
   * while allowing retries if no fresh line succeeds.
   */
  timedOutSourceKeys?: Set<string>;
  /**
   * Maximum number of recovery probe candidates to return (defaults to 3).
   */
  maxCandidates?: number;
};

const SESSION_FAILED_RETRY_REASON = '本会话播放失败，可点击重试';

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
  status: SourceStatus | undefined,
  sessionFailed: boolean
): SourceAvailabilityDecision {
  if (
    sessionFailed &&
    availabilityKind !== 'current' &&
    availabilityKind !== 'episode-missing' &&
    status?.reason !== SOURCE_CORS_BLOCKED_REASON
  ) {
    return {
      mode: 'switch-now',
      reason: SESSION_FAILED_RETRY_REASON,
    };
  }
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
  orderIndex: number,
  sessionFailed: boolean
): SourceAutoRecoveryDecision {
  if (sessionFailed) {
    return {
      eligible: false,
      reason: '本会话播放失败，跳过自动恢复',
      rank: Number.MAX_SAFE_INTEGER,
    };
  }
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
  currentEpisodeTitles,
  statuses = new Map(),
  measured = new Map(),
  sourceSelectionScores = new Map(),
  sessionFailedSourceKeys,
}: BuildSourceAvailabilityListInput): SourceAvailabilityItem[] {
  const effectiveCurrentEpisodeTitles =
    currentEpisodeTitles !== undefined
      ? currentEpisodeTitles
      : currentSourceKey
      ? sources.find(
          (source) =>
            getSourceIdentityKey(source.source, source.id) === currentSourceKey
        )?.episode_titles
      : undefined;

  const sortedSources = sortSourcesBySelectionScore(
    sources,
    sourceSelectionScores,
    (source) => getSourceIdentityKey(source.source, source.id),
    currentSourceKey || undefined
  );

  return sortedSources.map((source, orderIndex) => {
    const sourceKey = getSourceIdentityKey(source.source, source.id);
    const measuredInfo = measured.get(sourceKey);
    const baseEffectiveStatus = getEffectiveStatus(
      statuses.get(sourceKey),
      measuredInfo
    );
    const isCurrent = sourceKey === currentSourceKey;
    let resolvedEpisodeIndex: number | null = null;
    if (currentEpisodeIndex >= 0) {
      if (isCurrent) {
        resolvedEpisodeIndex = currentEpisodeIndex;
      } else {
        resolvedEpisodeIndex = resolveSourceSwitchTargetEpisode({
          currentEpisodeIndex,
          episodeCount: source.episodes?.length ?? 0,
          episodes: source.episodes,
          currentEpisodeTitles: effectiveCurrentEpisodeTitles,
          targetEpisodeTitles: source.episode_titles,
          requireCurrentEpisode: true,
        }).targetEpisodeIndex;
      }
    }
    const rawEpisodeUrl =
      resolvedEpisodeIndex !== null
        ? source.episodes?.[resolvedEpisodeIndex]
        : undefined;
    const episodeUrl = rawEpisodeUrl?.trim() ? rawEpisodeUrl : null;
    const episode: SourceAvailabilityEpisode = episodeUrl
      ? {
          exists: true,
          url: episodeUrl,
          episodeIndex: resolvedEpisodeIndex,
        }
      : { exists: false, url: null, reason: '当前集不可用' };
    const isCorsBlocked =
      baseEffectiveStatus?.reason === SOURCE_CORS_BLOCKED_REASON;
    const sessionFailed = Boolean(
      !isCurrent && episode.exists && sessionFailedSourceKeys?.has(sourceKey)
    );
    const effectiveStatus: SourceStatus | undefined =
      sessionFailed && !isCorsBlocked && baseEffectiveStatus?.kind !== 'probing'
        ? {
            ...(baseEffectiveStatus || {}),
            kind: 'playable',
            reason: SESSION_FAILED_RETRY_REASON,
          }
        : baseEffectiveStatus;
    const availabilityKind = getAvailabilityKind(
      isCurrent,
      episode,
      effectiveStatus
    );
    const manualSwitch = getManualSwitchDecision(
      availabilityKind,
      effectiveStatus,
      sessionFailed
    );
    const autoRecovery = getAutoRecoveryDecision(
      availabilityKind,
      effectiveStatus,
      orderIndex,
      sessionFailed
    );
    const evidenceKind: AvailabilityEvidenceKind = !episode.exists
      ? 'episode-missing'
      : sessionFailed && !isCorsBlocked
      ? 'probe-failed-but-tryable'
      : getEvidenceKind(effectiveStatus, measuredInfo);

    return {
      source,
      sourceKey,
      isCurrent,
      orderIndex,
      availabilityKind,
      evidenceKind,
      effectiveStatus,
      measured: measuredInfo,
      episode,
      manualSwitch,
      autoRecovery,
      ...(sessionFailed ? { sessionFailed: true } : {}),
    };
  });
}

/**
 * Returns the ranked initial startup candidates deduplicated by `episodeMediaKey`,
 * excluding aliases of CORS-blocked or unverified aliases of hard-unavailable URLs.
 */
export function selectInitialSourceCandidates(
  input: BuildSourceAvailabilityListInput
): SourceAvailabilityItem[] {
  const items = buildSourceAvailabilityList(input);
  const corsBlockedMediaKeys = new Set<string>();
  const hardUnavailableMediaKeys = new Set<string>();

  for (const item of items) {
    if (!item.episode.url) continue;
    if (item.effectiveStatus?.reason === SOURCE_CORS_BLOCKED_REASON) {
      corsBlockedMediaKeys.add(episodeMediaKey(item.episode.url));
    } else if (
      item.availabilityKind === 'unavailable' &&
      !isSoftUnavailable(item.effectiveStatus)
    ) {
      hardUnavailableMediaKeys.add(episodeMediaKey(item.episode.url));
    }
  }

  const seenMediaKeys = new Set<string>();
  const candidates: SourceAvailabilityItem[] = [];

  for (const item of items) {
    if (
      !item.episode.url ||
      !['direct', 'playable', 'unknown', 'probing'].includes(
        item.availabilityKind
      )
    ) {
      continue;
    }

    const mediaKey = episodeMediaKey(item.episode.url);
    if (corsBlockedMediaKeys.has(mediaKey) || seenMediaKeys.has(mediaKey)) {
      continue;
    }
    if (
      hardUnavailableMediaKeys.has(mediaKey) &&
      (item.availabilityKind === 'unknown' ||
        item.availabilityKind === 'probing')
    ) {
      continue;
    }

    seenMediaKeys.add(mediaKey);
    candidates.push(item);
  }

  if (input.demotedDomains && input.demotedDomains.size > 0) {
    return candidates.sort(
      (left, right) =>
        demotedDomainTier(left, input.demotedDomains) -
        demotedDomainTier(right, input.demotedDomains)
    );
  }

  return candidates;
}

export function selectInitialSourceCandidate(
  input: BuildSourceAvailabilityListInput
): SourceAvailabilityItem | null {
  return selectInitialSourceCandidates(input)[0] || null;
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

function demotedDomainTier(
  item: SourceAvailabilityItem,
  demotedDomains?: Set<string>
): number {
  if (!demotedDomains || demotedDomains.size === 0) return 0;
  const host = getEpisodeHost(item);
  return host && demotedDomains.has(host) ? 1 : 0;
}

function buildAttemptedMediaTracker(
  items: SourceAvailabilityItem[],
  attempted: Set<string>,
  authFailed?: Set<string>
): {
  isBlocked: (candidateUrl: string) => boolean;
} {
  const hardBlockedKeys = new Set<string>();
  const authFailedUrlsByKey = new Map<string, string[]>();

  for (const item of items) {
    if (
      !(item.isCurrent || attempted.has(item.sourceKey)) ||
      !item.episode.url
    ) {
      continue;
    }

    const mediaKey = episodeMediaKey(item.episode.url);
    if (authFailed?.has(item.sourceKey)) {
      const urls = authFailedUrlsByKey.get(mediaKey) ?? [];
      urls.push(item.episode.url);
      authFailedUrlsByKey.set(mediaKey, urls);
    } else {
      hardBlockedKeys.add(mediaKey);
    }
  }

  return {
    isBlocked(candidateUrl: string): boolean {
      const mediaKey = episodeMediaKey(candidateUrl);
      if (hardBlockedKeys.has(mediaKey)) {
        return true;
      }

      const failedUrls = authFailedUrlsByKey.get(mediaKey);
      if (!failedUrls || failedUrls.length === 0) {
        return false;
      }

      // Allow retrying an alternate source on the same mediaKey only if it
      // carries a different signed/volatile token than every 401/403-failed URL.
      return failedUrls.some(
        (failedUrl) =>
          !sharesEpisodeMediaKeyWithDifferentToken(failedUrl, candidateUrl)
      );
    },
  };
}

function pickAutoRecoveryCandidate(
  items: SourceAvailabilityItem[],
  attempted: Set<string>,
  demotedDomains?: Set<string>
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
          demotedDomainTier(left, demotedDomains) -
            demotedDomainTier(right, demotedDomains) ||
          failedHostTier(left, failedHosts) -
            failedHostTier(right, failedHosts) ||
          left.autoRecovery.rank - right.autoRecovery.rank
      )[0] || null
  );
}

function pickUnverifiedStartupFallbackCandidate(
  items: SourceAvailabilityItem[],
  attempted: Set<string>,
  demotedDomains?: Set<string>
): SourceAvailabilityItem | null {
  // Untested lines first; a line whose background probe already failed is
  // only worth a blind try once nothing untested is left. Known-dead domains
  // (`demotedDomains`) always sort strictly behind healthy domains.
  const failedHosts = getFailedHosts(items, attempted);
  const fallbackTier = (item: SourceAvailabilityItem) =>
    demotedDomainTier(item, demotedDomains) * 4 +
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

/**
 * Pick up to `maxCandidates` (default 3) recovery probe candidates.
 * - Sorts healthy domains strictly ahead of `demotedDomains`.
 * - Sorts fresh unprobed lines ahead of previously `timedOutSourceKeys`.
 * - Includes `unknown`, `probing` (background panel probes can be preempted by
 *   urgent recovery), and `localConfidence: 'low'` soft-unavailable sources as
 *   a lower-priority fallback tier so neither panel probing nor a soft local
 *   background failure silently creates a recovery blind spot.
 * - Deduplicates failed/active media keys while allowing fresh-token retries
 *   for sources in `authFailedSourceKeys`.
 * - Prefers distinct hosts across the batch within each priority tier.
 */
export function selectRecoveryProbeCandidates(
  input: SelectRecoveryCandidateInput
) {
  const maxCandidates = input.maxCandidates ?? 3;
  if (maxCandidates <= 0) return [];

  const items = buildSourceAvailabilityList(input);
  const attempted = input.attemptedSourceKeys ?? new Set<string>();
  const failedHosts = getFailedHosts(items, attempted);
  const mediaTracker = buildAttemptedMediaTracker(
    items,
    attempted,
    input.authFailedSourceKeys
  );

  const timedOutTier = (item: SourceAvailabilityItem) =>
    input.timedOutSourceKeys?.has(item.sourceKey) ? 1 : 0;
  const softTier = (item: SourceAvailabilityItem) =>
    item.availabilityKind === 'unavailable' ? 1 : 0;
  const probingTieBreak = (item: SourceAvailabilityItem) =>
    item.availabilityKind === 'unknown' ? 0 : 1;
  const tierKey = (item: SourceAvailabilityItem) =>
    `${demotedDomainTier(item, input.demotedDomains)}:${timedOutTier(
      item
    )}:${softTier(item)}:${failedHostTier(item, failedHosts)}`;

  const eligible = items
    .filter((item) => {
      if (
        item.isCurrent ||
        attempted.has(item.sourceKey) ||
        !item.episode.url
      ) {
        return false;
      }
      const isProbeable =
        item.availabilityKind === 'unknown' ||
        item.availabilityKind === 'probing' ||
        (item.availabilityKind === 'unavailable' &&
          isSoftUnavailable(item.effectiveStatus));
      if (!isProbeable) {
        return false;
      }
      return !mediaTracker.isBlocked(item.episode.url);
    })
    .sort(
      (a, b) =>
        demotedDomainTier(a, input.demotedDomains) -
          demotedDomainTier(b, input.demotedDomains) ||
        timedOutTier(a) - timedOutTier(b) ||
        softTier(a) - softTier(b) ||
        failedHostTier(a, failedHosts) - failedHostTier(b, failedHosts) ||
        probingTieBreak(a) - probingTieBreak(b) ||
        a.orderIndex - b.orderIndex
    );

  const seenMediaKeys = new Set<string>();
  const candidates: SourceAvailabilityItem[] = [];
  for (const item of eligible) {
    if (!item.episode.url) continue;
    const key = episodeMediaKey(item.episode.url);
    if (seenMediaKeys.has(key)) continue;
    seenMediaKeys.add(key);
    candidates.push(item);
  }

  if (candidates.length === 0) return [];

  // Group sorted candidates by priority tier so we prefer distinct hosts within
  // each tier without promoting lower-tier (e.g. demoted or timed-out) lines
  // ahead of higher-tier candidates.
  const tiers: SourceAvailabilityItem[][] = [];
  let currentTierKey: string | null = null;
  for (const item of candidates) {
    const key = tierKey(item);
    if (key !== currentTierKey) {
      tiers.push([item]);
      currentTierKey = key;
    } else {
      tiers[tiers.length - 1].push(item);
    }
  }

  const selected: SourceAvailabilityItem[] = [];
  const selectedKeys = new Set<string>();
  const selectedHosts = new Set<string>();

  for (const tier of tiers) {
    if (selected.length >= maxCandidates) break;

    // Pass 1: distinct hosts within this tier.
    for (const item of tier) {
      if (selected.length >= maxCandidates) break;
      const host = getEpisodeHost(item);
      if (host && selectedHosts.has(host)) continue;
      selected.push(item);
      selectedKeys.add(item.sourceKey);
      if (host) selectedHosts.add(host);
    }

    // Pass 2: fill remaining batch slots from same-host siblings in this tier.
    for (const item of tier) {
      if (selected.length >= maxCandidates) break;
      if (selectedKeys.has(item.sourceKey)) continue;
      selected.push(item);
      selectedKeys.add(item.sourceKey);
    }
  }

  return selected.map((item) => ({
    sourceKey: item.sourceKey,
    url: item.episode.url as string,
  }));
}

export function selectRecoveryCandidate(
  input: SelectRecoveryCandidateInput
): SourceAvailabilityItem | null {
  const attempted = input.attemptedSourceKeys || new Set<string>();
  const items = buildSourceAvailabilityList(input);
  const mediaTracker = buildAttemptedMediaTracker(
    items,
    attempted,
    input.authFailedSourceKeys
  );
  // Keep the failed items for failed-host ranking, exclude only blocked aliases.
  const distinct = items.filter(
    (item) =>
      item.isCurrent ||
      attempted.has(item.sourceKey) ||
      (item.episode.url && !mediaTracker.isBlocked(item.episode.url))
  );
  const verified = pickAutoRecoveryCandidate(
    distinct,
    attempted,
    input.demotedDomains
  );
  if (verified) {
    return verified;
  }

  if (!input.allowUnverifiedFallback) {
    return null;
  }

  return pickUnverifiedStartupFallbackCandidate(
    distinct,
    attempted,
    input.demotedDomains
  );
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
