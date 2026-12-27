import { getLocalDomainAdjustment } from '@/lib/local-media-route-memory';
import {
  SearchResult,
  SourceStatus,
  SourceStatusKind,
  SourceVideoInfo,
} from '@/lib/types';

export interface SourceSelectionScore {
  sourceKey: string;
  score: number;
  reason: string;
  statusKind?: SourceStatusKind;
  source: SearchResult;
  originalIndex: number;
}

interface BuildSourceSelectionScoresInput {
  sources: SearchResult[];
  statuses?: Map<string, SourceStatus>;
  measured?: Map<string, SourceVideoInfo>;
  currentEpisodeIndex: number;
  includeHistoricalRank?: boolean;
  getSourceKey?: (source: SearchResult) => string;
}

function parseSpeedBps(loadSpeed: string): number {
  const match = loadSpeed.match(/^([\d.]+)\s*(KB\/s|MB\/s)$/);
  if (!match) {
    return 0;
  }

  const value = parseFloat(match[1]);
  if (!Number.isFinite(value)) {
    return 0;
  }

  return value * (match[2] === 'MB/s' ? 1024 * 8192 : 8192);
}

// Fallback bandwidth targets when the HLS variant does not advertise a bitrate.
const SPEED_TARGET_BPS: Record<string, number> = {
  '4K': 25_000_000,
  '2K': 16_000_000,
  '1080p': 10_000_000,
  '720p': 5_000_000,
  '480p': 3_000_000,
  SD: 2_000_000,
};

function getQualityScore(quality: string): number {
  switch (quality) {
    case '4K':
      return 100;
    case '2K':
      return 85;
    case '1080p':
      return 75;
    case '720p':
      return 60;
    case '480p':
      return 40;
    case 'SD':
      return 20;
    default:
      return 0;
  }
}

function getStatusBaseScore(statusKind?: SourceStatusKind): number {
  switch (statusKind) {
    case 'direct':
      return 80;
    case 'playable':
      return 52;
    case 'unavailable':
      return -120;
    case 'probing':
    case 'idle':
    default:
      return 35;
  }
}

function getStatusReason(status?: SourceStatus | null): string {
  if (status?.reason) {
    return status.reason;
  }

  switch (status?.kind) {
    case 'direct':
      return '浏览器可直接播放';
    case 'playable':
      return '可尝试播放';
    case 'unavailable':
      return '该源当前不可用';
    default:
      return '待检测';
  }
}

function isMetadataOnly(info: SourceVideoInfo) {
  return (
    info.browserSpeedUnmeasured &&
    info.speedSource !== 'backend' &&
    info.speedSource !== 'browser'
  );
}

// Balanced selection priority: health 20% / stability 25% / clarity 25% / headroom 22% / latency 8%.
// Within the measured 55% slice (clarity 25 + headroom 22 + latency 8):
const MEASURED_CLARITY_WEIGHT = 25 / 55;
const MEASURED_HEADROOM_WEIGHT = 22 / 55;
const MEASURED_LATENCY_WEIGHT = 8 / 55;
const MEASURED_SCORE_MULTIPLIER = 0.75;
// Stability shares the same 25% weight as clarity, centered on the Bayesian prior (72).
const STABILITY_NEUTRAL_PRIOR = 72;
const STABILITY_SCORE_WEIGHT = (25 / 55) * MEASURED_SCORE_MULTIPLIER;

function getHeadroomScore(headroomRatio: number): number {
  if (!Number.isFinite(headroomRatio) || headroomRatio <= 0) {
    return 0;
  }
  if (headroomRatio >= 1.5) {
    return 100;
  }
  if (headroomRatio >= 1.0) {
    return 60 + ((headroomRatio - 1.0) / 0.5) * 40;
  }
  // Sub-realtime (< 1.0) risks continuous rebuffering; penalize sharply.
  return Math.max(0, headroomRatio * 35);
}

function resolveMeasuredHeadroomScore(testResult: SourceVideoInfo): number {
  if (testResult.speedSource === 'feedback' || testResult.speedPending) {
    return 0;
  }
  if (
    typeof testResult.headroomRatio === 'number' &&
    Number.isFinite(testResult.headroomRatio)
  ) {
    return getHeadroomScore(testResult.headroomRatio);
  }
  const speedBps = parseSpeedBps(testResult.loadSpeed);
  if (speedBps <= 0) {
    return 0;
  }
  const variantBitrate = testResult.playbackBitrateBps;
  if (variantBitrate && Number.isFinite(variantBitrate) && variantBitrate > 0) {
    return getHeadroomScore(speedBps / variantBitrate);
  }
  const targetBps =
    SPEED_TARGET_BPS[testResult.quality] ?? SPEED_TARGET_BPS['720p'];
  return getHeadroomScore((speedBps / targetBps) * 1.5);
}

export function calculateMeasuredSourceScore(
  testResult: SourceVideoInfo,
  minPing: number,
  maxPing: number
): number {
  if (isMetadataOnly(testResult)) return 0;
  let score = 0;

  score += getQualityScore(testResult.quality) * MEASURED_CLARITY_WEIGHT;
  score += resolveMeasuredHeadroomScore(testResult) * MEASURED_HEADROOM_WEIGHT;

  const pingScore = (() => {
    const ping = testResult.pingTime;
    if (ping <= 0) return 0;
    if (maxPing === minPing) return 100;

    return Math.min(
      100,
      Math.max(0, ((maxPing - ping) / (maxPing - minPing)) * 100)
    );
  })();
  score += pingScore * MEASURED_LATENCY_WEIGHT;

  return Math.round(score * 100) / 100;
}

function buildMeasuredScoreContext(measured: SourceVideoInfo[]): {
  minPing: number;
  maxPing: number;
} {
  const validPings = measured
    .filter((item) => !item.hasError && !isMetadataOnly(item))
    .map((item) => item.pingTime)
    .filter((ping) => ping > 0);

  return {
    minPing: validPings.length > 0 ? Math.min(...validPings) : 50,
    maxPing: validPings.length > 0 ? Math.max(...validPings) : 1000,
  };
}

export function buildSourceSelectionScores({
  sources,
  statuses = new Map(),
  measured = new Map(),
  currentEpisodeIndex,
  includeHistoricalRank = true,
  getSourceKey = (source) => `${source.source}-${source.id}`,
}: BuildSourceSelectionScoresInput): Map<string, SourceSelectionScore> {
  const measuredValues = Array.from(measured.values()).filter(
    (item) => !item.hasError
  );
  const measuredContext = buildMeasuredScoreContext(measuredValues);
  const scores = new Map<string, SourceSelectionScore>();

  sources.forEach((source, originalIndex) => {
    const sourceKey = getSourceKey(source);
    const status = statuses.get(sourceKey);
    const info = measured.get(sourceKey);
    const episodeUrl =
      currentEpisodeIndex >= 0
        ? source.episodes?.[currentEpisodeIndex]?.trim()
        : '';
    const hasCurrentEpisode = Boolean(episodeUrl);

    let score = getStatusBaseScore(status?.kind);
    const rankScore = includeHistoricalRank
      ? status?.rankScore
      : status?.rankScoreWithoutCron ?? status?.rankScore;
    if (typeof rankScore === 'number') {
      score += Math.max(-50, Math.min(100, rankScore)) * 0.35;
    }
    if (
      typeof status?.stabilityScore === 'number' &&
      Number.isFinite(status.stabilityScore)
    ) {
      const clampedStability = Math.max(
        0,
        Math.min(100, status.stabilityScore)
      );
      score +=
        (clampedStability - STABILITY_NEUTRAL_PRIOR) * STABILITY_SCORE_WEIGHT;
    }
    if (status?.fromMemory) {
      score += status.localConfidence === 'low' ? 25 : 55;
    }
    const localAdj = getLocalDomainAdjustment(
      status?.domain || episodeUrl || null,
      undefined,
      sourceKey
    );
    if (localAdj.forceUnavailable && status?.kind !== 'unavailable') {
      score -= 120;
    } else if (localAdj.scoreDelta !== 0) {
      score += Number((localAdj.scoreDelta * 0.6).toFixed(2));
    }
    if (!hasCurrentEpisode) {
      score -= 220;
    }

    if (info) {
      if (info.hasError) {
        score -= 45;
      } else {
        score +=
          calculateMeasuredSourceScore(
            info,
            measuredContext.minPing,
            measuredContext.maxPing
          ) * MEASURED_SCORE_MULTIPLIER;
      }
    }

    scores.set(sourceKey, {
      sourceKey,
      score: Number(score.toFixed(2)),
      reason: hasCurrentEpisode ? getStatusReason(status) : '不包含当前集',
      statusKind: status?.kind,
      source,
      originalIndex,
    });
  });

  return scores;
}

export function sortSourcesBySelectionScore(
  sources: SearchResult[],
  scores: Map<string, SourceSelectionScore>,
  getSourceKey: (source: SearchResult) => string = (source) =>
    `${source.source}-${source.id}`,
  currentSourceKey?: string | null
): SearchResult[] {
  return [...sources].sort((a, b) => {
    const aKey = getSourceKey(a);
    const bKey = getSourceKey(b);
    const aIsCurrent = Boolean(currentSourceKey) && aKey === currentSourceKey;
    const bIsCurrent = Boolean(currentSourceKey) && bKey === currentSourceKey;

    if (aIsCurrent && !bIsCurrent) return -1;
    if (!aIsCurrent && bIsCurrent) return 1;

    const aScore = scores.get(aKey);
    const bScore = scores.get(bKey);

    if (aScore && bScore && aScore.score !== bScore.score) {
      return bScore.score - aScore.score;
    }
    if (aScore && !bScore) return -1;
    if (!aScore && bScore) return 1;

    const aIndex = aScore?.originalIndex ?? sources.indexOf(a);
    const bIndex = bScore?.originalIndex ?? sources.indexOf(b);
    return aIndex - bIndex;
  });
}
