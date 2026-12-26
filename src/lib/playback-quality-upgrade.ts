import { getVideoQualityLabel } from './hls-playback-policy';
import type { SourceStatusKind } from './types';

export const AUTO_QUALITY_UPGRADE_EARLY_WINDOW_MS = 45_000;
export const AUTO_QUALITY_UPGRADE_MIN_STABILITY_SCORE = 65;
export const AUTO_QUALITY_UPGRADE_MIN_HEADROOM_RATIO = 1.5;
export const AUTO_QUALITY_UPGRADE_ROLLBACK_TIMEOUT_MS = 4_000;

const NEUTRAL_STABILITY_SCORE = 72;

const QUALITY_TIER_RANK: Record<string, number> = {
  '4k': 5,
  '2k': 4,
  '1080p': 3,
  '720p': 2,
  '480p': 1,
  sd: 0,
};

const CANONICAL_QUALITY_LABEL: Record<number, string> = {
  5: '4K',
  4: '2K',
  3: '1080p',
  2: '720p',
  1: '480p',
  0: 'SD',
};

const MIN_VERIFIED_SPEED_BPS_BY_RANK: Record<number, number> = {
  5: 20_000_000, // 4K (~2.4 MB/s)
  4: 12_000_000, // 2K (~1.5 MB/s)
  3: 6_000_000, // 1080p (~730 KB/s)
  2: 3_500_000, // 720p (~430 KB/s)
  1: 2_000_000, // 480p (~245 KB/s)
  0: 1_500_000, // SD
};

export interface AutoQualityUpgradeCandidate {
  sourceKey: string;
  kind?: SourceStatusKind | 'unknown' | null;
  hasCurrentEpisode: boolean;
  quality?: string | null;
  stabilityScore?: number | null;
  headroomRatio?: number | null;
  /** Measured download speed in bits per second. */
  speedBps?: number | null;
  /** Stream media bitrate in bits per second when known. */
  playbackBitrateBps?: number | null;
  loadSpeed?: string | null;
  speedPending?: boolean;
  hasError?: boolean;
  rankScore?: number | null;
  pingTimeMs?: number | null;
}

export interface AutoQualityUpgradeInput {
  currentSourceKey: string;
  currentQuality?: string | null;
  currentEpisodeIndex: number;
  userManuallyPinnedSource: boolean;
  alreadyUpgradedThisEpisode: boolean;
  upgradeInFlight?: boolean;
  elapsedPlaybackMs: number;
  maxEarlyWindowMs?: number;
  isPaused: boolean;
  isSeeking: boolean;
  isEnded: boolean;
  isDocumentHidden: boolean;
  isRecoveryActive: boolean;
  isVideoLoading?: boolean;
  failedUpgradeKeys?: ReadonlySet<string> | readonly string[];
  candidates: readonly AutoQualityUpgradeCandidate[];
  minStabilityScore?: number;
  minHeadroomRatio?: number;
}

export interface AutoQualityUpgradeDecision {
  shouldUpgrade: boolean;
  targetSourceKey?: string;
  targetQuality?: string;
  reason: string;
}

/**
 * Resolve a widescreen-aware video quality label from `(videoHeight, videoWidth)`.
 * Delegates to `getVideoQualityLabel(height, width)` and keeps widescreen
 * classification consistent regardless of whether `getVideoQualityLabel` has
 * the 1-arg or 2-arg signature.
 */
export function resolveVideoQualityLabel(
  height: number,
  width?: number
): string | null {
  if (!Number.isFinite(height) || height <= 0) {
    return null;
  }
  const safeWidth =
    typeof width === 'number' && Number.isFinite(width) && width > 0
      ? width
      : undefined;
  const policyLabel = (
    getVideoQualityLabel as (h: number, w?: number) => string | null
  )(height, safeWidth);

  const maxDim = Math.max(height, safeWidth ?? 0);
  let widescreenLabel: string;
  if (height >= 2160 || maxDim >= 3840) widescreenLabel = '4K';
  else if (height >= 1440 || maxDim >= 2560) widescreenLabel = '2K';
  else if (height >= 1080 || maxDim >= 1900) widescreenLabel = '1080p';
  else if (height >= 720 || maxDim >= 1260) widescreenLabel = '720p';
  else if (height >= 480 || maxDim >= 840) widescreenLabel = '480p';
  else widescreenLabel = 'SD';

  if (
    policyLabel &&
    getQualityTierRank(policyLabel) >= getQualityTierRank(widescreenLabel)
  ) {
    return policyLabel;
  }
  return widescreenLabel;
}

export function getQualityTierRank(quality?: string | null): number {
  if (!quality) return -1;
  const normalized = quality.trim().toLowerCase();
  if (normalized in QUALITY_TIER_RANK) {
    return QUALITY_TIER_RANK[normalized];
  }
  return -1;
}

export function parseSpeedLabelToBps(loadSpeed?: string | null): number | null {
  if (!loadSpeed) return null;
  const trimmed = loadSpeed.trim();
  const byteMatch = trimmed.match(/^([\d.]+)\s*(KB\/s|MB\/s)$/i);
  if (byteMatch) {
    const value = Number.parseFloat(byteMatch[1]);
    if (!Number.isFinite(value) || value <= 0) return null;
    const unit = byteMatch[2].toLowerCase();
    return value * (unit === 'mb/s' ? 1024 * 8192 : 8192);
  }
  const bitMatch = trimmed.match(/^([\d.]+)\s*(kbps|mbps)$/i);
  if (bitMatch) {
    const value = Number.parseFloat(bitMatch[1]);
    if (!Number.isFinite(value) || value <= 0) return null;
    const unit = bitMatch[2].toLowerCase();
    return value * (unit === 'mbps' ? 1_000_000 : 1_000);
  }
  return null;
}

function getEffectiveSpeedBps(
  candidate: AutoQualityUpgradeCandidate
): number | null {
  if (
    typeof candidate.speedBps === 'number' &&
    Number.isFinite(candidate.speedBps) &&
    candidate.speedBps > 0
  ) {
    return candidate.speedBps;
  }
  return parseSpeedLabelToBps(candidate.loadSpeed);
}

function getEffectiveHeadroomRatio(
  candidate: AutoQualityUpgradeCandidate,
  speedBps: number | null
): number | null {
  if (
    typeof candidate.headroomRatio === 'number' &&
    Number.isFinite(candidate.headroomRatio)
  ) {
    return candidate.headroomRatio;
  }
  if (
    speedBps !== null &&
    typeof candidate.playbackBitrateBps === 'number' &&
    Number.isFinite(candidate.playbackBitrateBps) &&
    candidate.playbackBitrateBps > 0
  ) {
    return speedBps / candidate.playbackBitrateBps;
  }
  return null;
}

function hasSufficientSmoothness(
  candidate: AutoQualityUpgradeCandidate,
  qualityRank: number,
  minHeadroomRatio: number
): boolean {
  const speedBps = getEffectiveSpeedBps(candidate);
  const headroom = getEffectiveHeadroomRatio(candidate, speedBps);
  if (headroom !== null) {
    return headroom >= minHeadroomRatio;
  }
  if (speedBps === null) {
    return false;
  }
  const minSpeedBps =
    MIN_VERIFIED_SPEED_BPS_BY_RANK[qualityRank] ?? Number.POSITIVE_INFINITY;
  return speedBps >= minSpeedBps;
}

function toFailedKeySet(
  failedUpgradeKeys?: ReadonlySet<string> | readonly string[]
): ReadonlySet<string> {
  if (!failedUpgradeKeys) return new Set();
  if (failedUpgradeKeys instanceof Set) return failedUpgradeKeys;
  return new Set(failedUpgradeKeys);
}

/**
 * Pure YouTube-like automatic quality upgrade decision engine.
 * Enforces user-intent pinning (ADR 0009), early grace window, playback
 * stability guardrails, direct-CORS verification, stability/headroom floors,
 * and failed-candidate exclusion.
 */
export function evaluateAutoQualityUpgrade(
  input: AutoQualityUpgradeInput
): AutoQualityUpgradeDecision {
  if (input.userManuallyPinnedSource) {
    return { shouldUpgrade: false, reason: 'manual-source-pinned' };
  }
  if (input.alreadyUpgradedThisEpisode) {
    return { shouldUpgrade: false, reason: 'already-upgraded-episode' };
  }
  if (input.upgradeInFlight) {
    return { shouldUpgrade: false, reason: 'upgrade-in-flight' };
  }
  if (input.isDocumentHidden) {
    return { shouldUpgrade: false, reason: 'document-hidden' };
  }
  if (input.isPaused) {
    return { shouldUpgrade: false, reason: 'playback-paused' };
  }
  if (input.isSeeking) {
    return { shouldUpgrade: false, reason: 'playback-seeking' };
  }
  if (input.isEnded) {
    return { shouldUpgrade: false, reason: 'playback-ended' };
  }
  if (input.isRecoveryActive) {
    return { shouldUpgrade: false, reason: 'recovery-active' };
  }
  if (input.isVideoLoading) {
    return { shouldUpgrade: false, reason: 'video-loading' };
  }

  const maxEarlyWindowMs =
    input.maxEarlyWindowMs ?? AUTO_QUALITY_UPGRADE_EARLY_WINDOW_MS;
  if (
    !Number.isFinite(input.elapsedPlaybackMs) ||
    input.elapsedPlaybackMs < 0 ||
    input.elapsedPlaybackMs > maxEarlyWindowMs
  ) {
    return { shouldUpgrade: false, reason: 'outside-early-window' };
  }

  const currentRank = getQualityTierRank(input.currentQuality);
  if (currentRank < 0) {
    return { shouldUpgrade: false, reason: 'current-quality-unknown' };
  }

  const minStabilityScore =
    input.minStabilityScore ?? AUTO_QUALITY_UPGRADE_MIN_STABILITY_SCORE;
  const minHeadroomRatio =
    input.minHeadroomRatio ?? AUTO_QUALITY_UPGRADE_MIN_HEADROOM_RATIO;
  const failedSet = toFailedKeySet(input.failedUpgradeKeys);

  interface RankedCandidate {
    candidate: AutoQualityUpgradeCandidate;
    qualityRank: number;
    canonicalQuality: string;
    stabilityScore: number;
    headroomScore: number;
    speedBps: number;
    rankScore: number;
    pingTimeMs: number;
  }

  const eligible: RankedCandidate[] = [];

  for (const candidate of input.candidates) {
    if (!candidate.sourceKey || candidate.sourceKey === input.currentSourceKey)
      continue;
    if (failedSet.has(candidate.sourceKey)) continue;
    if (!candidate.hasCurrentEpisode) continue;
    if (candidate.kind !== 'direct') continue;
    if (candidate.hasError || candidate.speedPending) continue;

    const qualityRank = getQualityTierRank(candidate.quality);
    if (qualityRank <= currentRank) continue;

    if (
      typeof candidate.stabilityScore === 'number' &&
      Number.isFinite(candidate.stabilityScore) &&
      candidate.stabilityScore < minStabilityScore
    ) {
      continue;
    }

    if (!hasSufficientSmoothness(candidate, qualityRank, minHeadroomRatio)) {
      continue;
    }

    const speedBps = getEffectiveSpeedBps(candidate) ?? 0;
    const headroom = getEffectiveHeadroomRatio(
      candidate,
      speedBps > 0 ? speedBps : null
    );
    eligible.push({
      candidate,
      qualityRank,
      canonicalQuality:
        CANONICAL_QUALITY_LABEL[qualityRank] ?? candidate.quality ?? '1080p',
      stabilityScore:
        typeof candidate.stabilityScore === 'number' &&
        Number.isFinite(candidate.stabilityScore)
          ? candidate.stabilityScore
          : NEUTRAL_STABILITY_SCORE,
      headroomScore: headroom ?? 0,
      speedBps,
      rankScore:
        typeof candidate.rankScore === 'number' &&
        Number.isFinite(candidate.rankScore)
          ? candidate.rankScore
          : Number.NEGATIVE_INFINITY,
      pingTimeMs:
        typeof candidate.pingTimeMs === 'number' &&
        Number.isFinite(candidate.pingTimeMs) &&
        candidate.pingTimeMs > 0
          ? candidate.pingTimeMs
          : Number.MAX_SAFE_INTEGER,
    });
  }

  if (eligible.length === 0) {
    return { shouldUpgrade: false, reason: 'no-eligible-candidate' };
  }

  eligible.sort((a, b) => {
    if (a.qualityRank !== b.qualityRank) return b.qualityRank - a.qualityRank;
    if (a.stabilityScore !== b.stabilityScore)
      return b.stabilityScore - a.stabilityScore;
    if (a.headroomScore !== b.headroomScore)
      return b.headroomScore - a.headroomScore;
    if (a.speedBps !== b.speedBps) return b.speedBps - a.speedBps;
    if (a.rankScore !== b.rankScore) return b.rankScore - a.rankScore;
    if (a.pingTimeMs !== b.pingTimeMs) return a.pingTimeMs - b.pingTimeMs;
    return a.candidate.sourceKey.localeCompare(b.candidate.sourceKey);
  });

  const winner = eligible[0];
  return {
    shouldUpgrade: true,
    targetSourceKey: winner.candidate.sourceKey,
    targetQuality: winner.canonicalQuality,
    reason: 'higher-quality-direct-candidate',
  };
}
