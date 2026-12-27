import { episodeMediaKey } from '@/lib/episode-media-key';
import { classifyLocalSourceRouteProfile } from '@/lib/local-media-route-memory';
import { SearchResult, SourceStatus } from '@/lib/types';
import { extractSourceDomain } from '@/lib/utils';

export interface ProgressiveSourceProbeStartInput {
  now: number;
  stablePlaybackStartedAt: number;
  stablePlaybackDelayMs: number;
  isPaused: boolean;
  isEnded: boolean;
  isSeeking: boolean;
  isVideoLoading: boolean;
  isRecoveryActive: boolean;
  inFlight: boolean;
  foregroundReady: boolean;
}

export interface ProgressiveSourceProbeCandidateInput {
  sources: SearchResult[];
  currentSourceKey: string | null;
  attemptedSourceKeys: Set<string>;
  statuses: Map<string, SourceStatus>;
  scores: Map<string, { score: number }>;
  currentEpisodeIndex: number;
  limit: number;
  getSourceKey?: (source: SearchResult) => string;
  hasObservedCnRoute?: boolean;
  allowCnExploration?: boolean;
}

export interface ProgressiveSourceProbeFailureStatusInput {
  domain?: string | null;
  reason?: string;
}

export function shouldStartProgressiveSourceProbe(
  input: ProgressiveSourceProbeStartInput
): boolean {
  if (input.inFlight || input.isPaused || input.isEnded || input.isSeeking) {
    return false;
  }

  if (
    input.isVideoLoading ||
    input.isRecoveryActive ||
    !input.foregroundReady
  ) {
    return false;
  }

  if (input.stablePlaybackStartedAt <= 0) {
    return false;
  }

  return (
    input.now - input.stablePlaybackStartedAt >= input.stablePlaybackDelayMs
  );
}

function getStatusPriority(status?: SourceStatus): number {
  switch (status?.kind) {
    case 'direct':
      return 0;
    case 'playable':
    case 'idle':
    case undefined:
      return 1;
    case 'probing':
      return 3;
    case 'unavailable':
    default:
      return 9;
  }
}

export function selectProgressiveSourceProbeCandidates({
  sources,
  currentSourceKey,
  attemptedSourceKeys,
  statuses,
  scores,
  currentEpisodeIndex,
  limit,
  getSourceKey = (source) => `${source.source}-${source.id}`,
  hasObservedCnRoute = false,
  allowCnExploration = true,
}: ProgressiveSourceProbeCandidateInput): SearchResult[] {
  if (limit <= 0) return [];

  const episodeHost = (source?: SearchResult) =>
    extractSourceDomain(source?.episodes?.[currentEpisodeIndex] || '');
  const currentHost = episodeHost(
    sources.find((source) => getSourceKey(source) === currentSourceKey)
  );
  const isAlternateHost = (source: SearchResult) => {
    const host = episodeHost(source);
    return Boolean(currentHost && host && host !== currentHost);
  };
  const isCnExplorationCandidate = (source: SearchResult) => {
    const host = episodeHost(source);
    const primaryProfile = classifyLocalSourceRouteProfile(
      getSourceKey(source),
      host
    );
    const profile =
      primaryProfile === 'global'
        ? classifyLocalSourceRouteProfile(source.source, host)
        : primaryProfile;
    return profile === 'cn-direct' || profile === 'cn-geofenced';
  };

  const used = new Set<string>();
  for (const source of sources) {
    const key = getSourceKey(source);
    const url = source.episodes?.[currentEpisodeIndex];
    if (url && (key === currentSourceKey || attemptedSourceKeys.has(key)))
      used.add(episodeMediaKey(url));
  }
  const rankedCandidates = [...sources]
    .filter((source) => {
      const sourceKey = getSourceKey(source);
      const status = statuses.get(sourceKey);

      return (
        sourceKey !== currentSourceKey &&
        !attemptedSourceKeys.has(sourceKey) &&
        Boolean(source.episodes?.[currentEpisodeIndex]) &&
        status?.kind !== 'unavailable'
      );
    })
    .sort((left, right) => {
      const hostGap =
        Number(isAlternateHost(right)) - Number(isAlternateHost(left));
      if (hostGap !== 0) return hostGap;

      const leftKey = getSourceKey(left);
      const rightKey = getSourceKey(right);
      const priorityGap =
        getStatusPriority(statuses.get(leftKey)) -
        getStatusPriority(statuses.get(rightKey));

      if (priorityGap !== 0) {
        return priorityGap;
      }

      const leftScore = scores.get(leftKey)?.score ?? Number.NEGATIVE_INFINITY;
      const rightScore =
        scores.get(rightKey)?.score ?? Number.NEGATIVE_INFINITY;

      if (leftScore !== rightScore) {
        return rightScore - leftScore;
      }

      return sources.indexOf(left) - sources.indexOf(right);
    })
    .filter((source) => {
      const key = episodeMediaKey(source.episodes[currentEpisodeIndex]);
      if (used.has(key)) return false;
      used.add(key);
      return true;
    });

  const selected = rankedCandidates.slice(0, limit);
  if (allowCnExploration && !hasObservedCnRoute) {
    if (
      limit >= 2 &&
      rankedCandidates.length > limit &&
      !selected.some(isCnExplorationCandidate)
    ) {
      const cnCandidate = rankedCandidates
        .slice(limit)
        .find(isCnExplorationCandidate);
      if (cnCandidate) {
        return [...rankedCandidates.slice(0, limit - 1), cnCandidate];
      }
    } else if (
      limit === 1 &&
      attemptedSourceKeys.size >= 1 &&
      rankedCandidates.length > 1 &&
      !selected.some(isCnExplorationCandidate)
    ) {
      const attemptedHasCn = sources.some(
        (source) =>
          attemptedSourceKeys.has(getSourceKey(source)) &&
          isCnExplorationCandidate(source)
      );
      if (!attemptedHasCn) {
        const cnCandidate = rankedCandidates
          .slice(1)
          .find(isCnExplorationCandidate);
        if (cnCandidate) {
          return [cnCandidate];
        }
      }
    }
  }

  return selected;
}

/**
 * A failed background probe is weak evidence (CORS, a slow first segment), so
 * it is not a verdict either way: auto-recovery must not count it as verified,
 * yet a user may still try it and blind fallback may reach it last.
 */
export function createProgressiveSourceProbeFailureStatus({
  domain,
  reason,
}: ProgressiveSourceProbeFailureStatusInput): SourceStatus {
  return {
    kind: 'unavailable',
    reason: reason
      ? `后台测速未通过（${reason}），可手动尝试`
      : '后台测速未通过，可手动尝试',
    playbackMode: 'direct',
    domain,
    updatedAt: Date.now(),
    fromMemory: true,
    localConfidence: 'low',
  };
}
