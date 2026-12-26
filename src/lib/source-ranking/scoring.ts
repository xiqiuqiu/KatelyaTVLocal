export interface SourceScoreInput {
  successRate: number;
  directRate: number;
  unavailableRate: number;
  avgSpeedKbps: number | null;
  resolutionLabel: string | null;
  stabilityScore?: number | null;
  headroomRatio?: number | null;
  latencyMs?: number | null;
}

export interface SourceScoreResult {
  healthScore: number;
  stabilityScore: number;
  speedScore: number;
  qualityScore: number;
  latencyScore: number;
  finalScore: number;
}

export interface StabilityQoeSample {
  uninterrupted: number | boolean | null;
  recovered: number;
  failed: number;
  attribution?: 'single' | 'source_fault' | 'network_suspect' | null;
  receivedAt: number;
}

export interface DecayedStabilityOptions {
  now?: number;
  halfLifeDays?: number;
  prior?: number;
  priorM?: number;
}

export interface DecayedStabilityMetrics {
  stabilityScore: number;
  effectiveSamples: number;
  weightedClean: number;
  weightedFaults: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_STABILITY_HALF_LIFE_DAYS = 3;
export const DEFAULT_STABILITY_PRIOR = 0.72;
export const DEFAULT_STABILITY_PRIOR_M = 4;
export const DEFAULT_STABILITY_SCORE = DEFAULT_STABILITY_PRIOR * 100;
const DEFAULT_SPEED_SCORE = 35;
const DEFAULT_QUALITY_SCORE = 35;
const DEFAULT_LATENCY_SCORE = 50;

const QUALITY_SCORE_MAP: Record<string, number> = {
  '4K': 100,
  '2K': 88,
  '1080p': 76,
  '720p': 60,
  '480p': 40,
  SD: 20,
};

const ATTRIBUTION_FAULT_WEIGHT: Record<
  'single' | 'source_fault' | 'network_suspect',
  number
> = {
  source_fault: 1.0,
  single: 0.55,
  network_suspect: 0.15,
};

function clampScore(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function scoreHeadroomRatio(headroomRatio: number): number {
  if (!Number.isFinite(headroomRatio) || headroomRatio <= 0) {
    return 0;
  }
  if (headroomRatio <= 1.0) {
    return headroomRatio * 35;
  }
  if (headroomRatio <= 1.5) {
    return 35 + ((headroomRatio - 1.0) / 0.5) * 30;
  }
  if (headroomRatio <= 2.5) {
    return 65 + ((headroomRatio - 1.5) / 1.0) * 23;
  }
  if (headroomRatio < 4.0) {
    return 88 + ((headroomRatio - 2.5) / 1.5) * 12;
  }
  return 100;
}

function scoreLatencyMs(latencyMs: number): number {
  if (!Number.isFinite(latencyMs) || latencyMs < 0) {
    return DEFAULT_LATENCY_SCORE;
  }
  if (latencyMs <= 200) {
    return 100;
  }
  if (latencyMs >= 3000) {
    return 0;
  }
  return Number((((3000 - latencyMs) / 2800) * 100).toFixed(2));
}

export function computeDecayedStabilityMetrics(
  samples: ReadonlyArray<StabilityQoeSample>,
  options: DecayedStabilityOptions = {}
): DecayedStabilityMetrics {
  const now = options.now ?? Date.now();
  const halfLifeDays =
    typeof options.halfLifeDays === 'number' && options.halfLifeDays > 0
      ? options.halfLifeDays
      : DEFAULT_STABILITY_HALF_LIFE_DAYS;
  const prior =
    typeof options.prior === 'number' && Number.isFinite(options.prior)
      ? Math.min(1, Math.max(0, options.prior))
      : DEFAULT_STABILITY_PRIOR;
  const priorM =
    typeof options.priorM === 'number' &&
    Number.isFinite(options.priorM) &&
    options.priorM >= 0
      ? options.priorM
      : DEFAULT_STABILITY_PRIOR_M;

  let weightedClean = 0;
  let weightedFaults = 0;

  for (const sample of samples) {
    const isUninterrupted =
      sample.uninterrupted === true || sample.uninterrupted === 1;
    const isInterruptedFlag =
      sample.uninterrupted === false || sample.uninterrupted === 0;
    const hasInterruptions =
      isInterruptedFlag || sample.recovered > 0 || sample.failed > 0;

    if (!isUninterrupted && !hasInterruptions) {
      continue;
    }

    const ageDays = Math.max(0, (now - sample.receivedAt) / DAY_MS);
    const decay = Math.pow(0.5, ageDays / halfLifeDays);

    if (isUninterrupted && !hasInterruptions) {
      weightedClean += decay;
      continue;
    }

    const attributionKey = sample.attribution ?? 'single';
    const faultWeight =
      ATTRIBUTION_FAULT_WEIGHT[attributionKey] ??
      ATTRIBUTION_FAULT_WEIGHT.single;
    weightedFaults += decay * faultWeight;
  }

  const effectiveSamples = weightedClean + weightedFaults;
  const denominator = priorM + effectiveSamples;
  const rate =
    denominator > 0 ? (prior * priorM + weightedClean) / denominator : prior;

  return {
    stabilityScore: Number(clampScore(rate * 100).toFixed(2)),
    effectiveSamples: Number(effectiveSamples.toFixed(4)),
    weightedClean: Number(weightedClean.toFixed(4)),
    weightedFaults: Number(weightedFaults.toFixed(4)),
  };
}

export function computeDecayedStabilityScore(
  samples: ReadonlyArray<StabilityQoeSample>,
  options: DecayedStabilityOptions = {}
): number {
  return computeDecayedStabilityMetrics(samples, options).stabilityScore;
}

export function scoreSource(input: SourceScoreInput): SourceScoreResult {
  const healthScore = Number(
    (
      input.successRate * 0.5 +
      input.directRate * 0.3 -
      input.unavailableRate * 0.6
    ).toFixed(2)
  );

  const stabilityScore =
    typeof input.stabilityScore === 'number' &&
    Number.isFinite(input.stabilityScore)
      ? Number(clampScore(input.stabilityScore).toFixed(2))
      : DEFAULT_STABILITY_SCORE;

  const speedScore =
    typeof input.headroomRatio === 'number' &&
    Number.isFinite(input.headroomRatio) &&
    input.headroomRatio >= 0
      ? Number(clampScore(scoreHeadroomRatio(input.headroomRatio)).toFixed(2))
      : input.avgSpeedKbps == null || !Number.isFinite(input.avgSpeedKbps)
      ? DEFAULT_SPEED_SCORE
      : Number(clampScore(input.avgSpeedKbps / 50).toFixed(2));

  const qualityScore = input.resolutionLabel
    ? QUALITY_SCORE_MAP[input.resolutionLabel] ?? DEFAULT_QUALITY_SCORE
    : DEFAULT_QUALITY_SCORE;

  const latencyScore =
    typeof input.latencyMs === 'number' && Number.isFinite(input.latencyMs)
      ? scoreLatencyMs(input.latencyMs)
      : DEFAULT_LATENCY_SCORE;

  const finalScore = Number(
    (
      healthScore * 0.2 +
      stabilityScore * 0.25 +
      qualityScore * 0.25 +
      speedScore * 0.22 +
      latencyScore * 0.08
    ).toFixed(2)
  );

  return {
    healthScore,
    stabilityScore,
    speedScore,
    qualityScore,
    latencyScore,
    finalScore,
  };
}
