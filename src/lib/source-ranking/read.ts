import { TERMINAL_DEAD_HTTP_STATUSES } from '@/lib/hls-playback-policy';
import { extractNormalizedPlaybackHost } from '@/lib/session-domain-health';
import { formatSourceSpeedKbps } from '@/lib/source-preference-video-info';
import {
  SOURCE_CORS_BLOCKED_REASON,
  SourcePreferenceResult,
} from '@/lib/types';

import {
  type StabilityQoeSample,
  computeDecayedStabilityMetrics,
  DEFAULT_STABILITY_SCORE,
} from './scoring';

interface D1QueryResult<T> {
  results?: T[];
}

interface D1Statement {
  bind: (...values: unknown[]) => {
    all: <T = unknown>() => Promise<D1QueryResult<T>>;
  };
}

interface D1DatabaseLike {
  prepare: (query: string) => D1Statement;
}

type RuntimeSource = Record<string, unknown>;

interface SourceRankSnapshotRow {
  sourceKey: string;
  playbackDomain: string | null;
  finalScore: number;
  stabilityScore?: number | null;
  successRate: number;
  directRate: number;
  proxyRate: number;
  unavailableRate: number;
  updatedAt: number;
}

interface SourceProbeRow {
  sourceKey: string;
  domain: string | null;
  kind: string;
  reason: string | null;
  probeTimeMs: number | null;
  resolutionLabel: string | null;
  firstSegmentLatencyMs: number | null;
  firstSegmentSpeedKbps: number | null;
  measuredAt: number;
}

interface PlaybackFeedbackRow {
  sourceKey: string;
  playbackDomain: string | null;
  startupSuccess: number;
  startupTimeMs: number | null;
  browserQuality: string | null;
  browserPingMs: number | null;
  browserSpeedLabel: string | null;
  sessionError: string | null;
  recordedAt: number;
}

interface PlaybackQoeRow extends StabilityQoeSample {
  sourceKey: string;
}

interface DomainDeadLinkAggregationRow {
  playbackDomain: string | null;
  sampleCount: number | string | null;
  deadCount: number | string | null;
}

export interface DomainDeadLinkStats {
  sampleCount: number;
  deadCount: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const SNAPSHOT_LOOKBACK_MS = 7 * DAY_MS;
const FEEDBACK_ONLY_BASE_RANK_SCORE = 50;
const MAX_FEEDBACK_SAMPLES_PER_SOURCE = 20;
const MIN_FEEDBACK_RANK_ADJUSTMENT = -40;
const MAX_FEEDBACK_RANK_ADJUSTMENT = 20;
const MIN_STABILITY_RANK_ADJUSTMENT = -20;
const MAX_STABILITY_RANK_ADJUSTMENT = 8;

export const DOMAIN_DEAD_LINK_MIN_SAMPLES = 3;
export const DOMAIN_DEAD_LINK_MIN_RATE = 0.75;
export const DOMAIN_DEAD_LINK_RANK_PENALTY = 45;

const FEEDBACK_QUALITY_BONUS: Record<string, number> = {
  '4K': 8,
  '2K': 6,
  '1080p': 4,
  '720p': 0,
  '480p': -4,
  SD: -8,
};

function getSourceRankingDatabase(env?: RuntimeSource): D1DatabaseLike | null {
  const source = env || (process.env as unknown as RuntimeSource);
  const db = source.DB;

  if (
    db &&
    typeof db === 'object' &&
    typeof (db as D1DatabaseLike).prepare === 'function'
  ) {
    return db as D1DatabaseLike;
  }

  return null;
}

function buildPlaceholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

function dedupeLatestByKey<T extends { sourceKey: string }>(
  rows: T[]
): Map<string, T> {
  const latestByKey = new Map<string, T>();

  rows.forEach((row) => {
    if (!latestByKey.has(row.sourceKey)) {
      latestByKey.set(row.sourceKey, row);
    }
  });

  return latestByKey;
}

function getFeedbackRankAdjustment(rows: PlaybackFeedbackRow[]): number {
  const boundedRows = rows.slice(0, MAX_FEEDBACK_SAMPLES_PER_SOURCE);
  let score = boundedRows.reduce((currentScore, row) => {
    let next = currentScore;
    if (row.startupSuccess) {
      next += 4;
    } else {
      next -= 14;
    }

    if (typeof row.startupTimeMs === 'number') {
      if (row.startupSuccess && row.startupTimeMs < 2500) {
        next += 4;
      }

      if (row.startupTimeMs > 5000) {
        next -= 6;
      }
    }

    return next;
  }, 0);

  const latestQualityRow = boundedRows.find(
    (row) =>
      Boolean(row.startupSuccess) &&
      typeof row.browserQuality === 'string' &&
      row.browserQuality in FEEDBACK_QUALITY_BONUS
  );
  if (latestQualityRow?.browserQuality) {
    score += FEEDBACK_QUALITY_BONUS[latestQualityRow.browserQuality] ?? 0;
  }

  return Math.max(
    MIN_FEEDBACK_RANK_ADJUSTMENT,
    Math.min(MAX_FEEDBACK_RANK_ADJUSTMENT, score)
  );
}

function getStabilityRankAdjustment(
  stabilityScore: number,
  effectiveSamples: number
): number {
  if (effectiveSamples <= 0) {
    return 0;
  }
  const delta = (stabilityScore - DEFAULT_STABILITY_SCORE) * 0.35;
  return Number(
    Math.max(
      MIN_STABILITY_RANK_ADJUSTMENT,
      Math.min(MAX_STABILITY_RANK_ADJUSTMENT, delta)
    ).toFixed(2)
  );
}

function getFreshnessRankAdjustment(updatedAt: number, now: number): number {
  const ageDays = Math.max(0, (now - updatedAt) / DAY_MS);
  if (ageDays <= 1) {
    return 0;
  }

  return -Number(Math.min(8, (ageDays - 1) * 1.5).toFixed(2));
}

export function getDomainDeadLinkPenalty(
  stats: DomainDeadLinkStats | null | undefined
): number {
  if (
    !stats ||
    !Number.isFinite(stats.sampleCount) ||
    !Number.isFinite(stats.deadCount) ||
    stats.sampleCount < DOMAIN_DEAD_LINK_MIN_SAMPLES
  ) {
    return 0;
  }

  return stats.deadCount / stats.sampleCount >= DOMAIN_DEAD_LINK_MIN_RATE
    ? -DOMAIN_DEAD_LINK_RANK_PENALTY
    : 0;
}

async function queryRecentDomainDeadLinkStats(
  db: D1DatabaseLike,
  domains: string[],
  cutoffTime: number
): Promise<Map<string, DomainDeadLinkStats>> {
  if (domains.length === 0) {
    return new Map();
  }

  try {
    const domainPlaceholders = buildPlaceholders(domains.length);
    const deadStatusesSql = TERMINAL_DEAD_HTTP_STATUSES.join(', ');
    const queryResult = await db
      .prepare(
        `SELECT
           LOWER(TRIM(playback_domain)) AS playbackDomain,
           COUNT(*) AS sampleCount,
           SUM(
             CASE
               WHEN upstream_status IN (${deadStatusesSql})
                 OR (probe_kind = 'unavailable' AND upstream_status IS NOT NULL)
               THEN 1
               ELSE 0
             END
           ) AS deadCount
         FROM source_probe_results
         WHERE measured_at >= ?
           AND playback_domain IS NOT NULL
           AND LOWER(TRIM(playback_domain)) IN (${domainPlaceholders})
         GROUP BY LOWER(TRIM(playback_domain))`
      )
      .bind(cutoffTime, ...domains)
      .all<DomainDeadLinkAggregationRow>();

    const statsByDomain = new Map<string, DomainDeadLinkStats>();
    for (const row of queryResult?.results || []) {
      const normalizedDomain = extractNormalizedPlaybackHost(
        row.playbackDomain
      );
      const sampleCount = Number(row.sampleCount);
      const deadCount = Number(row.deadCount);
      if (
        !normalizedDomain ||
        !Number.isFinite(sampleCount) ||
        !Number.isFinite(deadCount) ||
        sampleCount <= 0
      ) {
        continue;
      }

      const existing = statsByDomain.get(normalizedDomain);
      if (existing) {
        existing.sampleCount += sampleCount;
        existing.deadCount += deadCount;
      } else {
        statsByDomain.set(normalizedDomain, { sampleCount, deadCount });
      }
    }

    return statsByDomain;
  } catch {
    // Gracefully tolerate unmigrated schemas or minimal test D1 mocks.
    return new Map();
  }
}

function inferKindFromSnapshot(
  snapshot: SourceRankSnapshotRow
): SourcePreferenceResult['kind'] | null {
  if (snapshot.unavailableRate >= 100) return 'unavailable';
  return snapshot.proxyRate === 0 && snapshot.directRate > 0 ? 'direct' : null;
}

function getDefaultReason(
  kind: SourcePreferenceResult['kind'],
  snapshot: SourceRankSnapshotRow
): string {
  switch (kind) {
    case 'direct':
      return `近期成功率 ${snapshot.successRate.toFixed(0)}%，优先直连`;
    case 'unavailable':
    default:
      return `近期不可用率 ${snapshot.unavailableRate.toFixed(0)}%`;
  }
}

function inferKindFromFeedback(
  feedback: PlaybackFeedbackRow
): SourcePreferenceResult['kind'] {
  return feedback.startupSuccess ? 'direct' : 'unavailable';
}

function getFeedbackOnlyReason(feedback: PlaybackFeedbackRow): string {
  if (!feedback.startupSuccess) {
    return feedback.sessionError || '近期本机播放失败';
  }

  return '近期本机播放成功，优先直连';
}

async function queryRecentQoeRows(
  db: D1DatabaseLike,
  sourceKeys: string[],
  placeholders: string,
  cutoffTime: number
): Promise<PlaybackQoeRow[]> {
  try {
    const queryResult = await db
      .prepare(
        `SELECT
           source_key AS sourceKey,
           uninterrupted,
           recovered,
           failed,
           attribution,
           received_at AS receivedAt
         FROM playback_qoe
         WHERE test_session = 0
           AND received_at >= ?
           AND source_key IN (${placeholders})
         ORDER BY received_at DESC`
      )
      .bind(cutoffTime, ...sourceKeys)
      .all<PlaybackQoeRow>();
    return queryResult?.results || [];
  } catch {
    // Gracefully tolerate unmigrated schemas or legacy test mocks without source_key/attribution.
    return [];
  }
}

export async function readLatestSourceRanks(
  env: RuntimeSource | undefined,
  sourceKeys: string[],
  windowKey = '24h',
  now = Date.now()
): Promise<SourcePreferenceResult[]> {
  if (sourceKeys.length === 0) {
    return [];
  }

  const db = getSourceRankingDatabase(env);
  if (!db) {
    return [];
  }

  const placeholders = buildPlaceholders(sourceKeys.length);
  const cutoffTime = now - SNAPSHOT_LOOKBACK_MS;
  const [snapshotQuery, probeQuery, feedbackQuery, qoeRows] = await Promise.all(
    [
      db
        .prepare(
          `SELECT
             source_key AS sourceKey,
             playback_domain AS playbackDomain,
             final_score AS finalScore,
             stability_score AS stabilityScore,
             success_rate AS successRate,
             direct_rate AS directRate,
             proxy_rate AS proxyRate,
             unavailable_rate AS unavailableRate,
             updated_at AS updatedAt
           FROM source_rank_snapshots
           WHERE window_key = ?
             AND updated_at >= ?
             AND source_key IN (${placeholders})
             AND (
               unavailable_rate < 100 OR EXISTS (
                 SELECT 1
                 FROM source_probe_results AS probe
                 JOIN source_probe_runs AS run ON run.id = probe.run_id
                 WHERE probe.source_key = source_rank_snapshots.source_key
                   AND source_rank_snapshots.updated_at BETWEEN run.started_at AND run.finished_at
               )
             )
           ORDER BY final_score DESC, updated_at DESC`
        )
        .bind(windowKey, cutoffTime, ...sourceKeys)
        .all<SourceRankSnapshotRow>(),
      db
        .prepare(
          `SELECT
             source_key AS sourceKey,
             playback_domain AS domain,
             probe_kind AS kind,
             probe_reason AS reason,
             probe_time_ms AS probeTimeMs,
             resolution_label AS resolutionLabel,
             first_segment_latency_ms AS firstSegmentLatencyMs,
             first_segment_speed_kbps AS firstSegmentSpeedKbps,
             measured_at AS measuredAt
           FROM source_probe_results
           WHERE source_key IN (${placeholders})
             AND measured_at >= ?
           ORDER BY measured_at DESC`
        )
        .bind(...sourceKeys, cutoffTime)
        .all<SourceProbeRow>(),
      db
        .prepare(
          `SELECT
             source_key AS sourceKey,
             playback_domain AS playbackDomain,
             startup_success AS startupSuccess,
             startup_time_ms AS startupTimeMs,
             browser_quality AS browserQuality,
             browser_ping_ms AS browserPingMs,
             browser_speed_label AS browserSpeedLabel,
             session_error AS sessionError,
             recorded_at AS recordedAt
           FROM playback_feedback_events
           WHERE source_key IN (${placeholders})
             AND recorded_at >= ?
             AND playback_mode = 'direct'
             AND switched_to_proxy = 0
           ORDER BY recorded_at DESC`
        )
        .bind(...sourceKeys, cutoffTime)
        .all<PlaybackFeedbackRow>(),
      queryRecentQoeRows(db, sourceKeys, placeholders, cutoffTime),
    ]
  );

  const snapshotRows = snapshotQuery?.results || [];
  const probeRows = probeQuery?.results || [];
  const feedbackRows = feedbackQuery?.results || [];

  const latestProbeByKey = dedupeLatestByKey(probeRows);
  const latestAnyFeedbackByKey = dedupeLatestByKey(feedbackRows);
  const latestFeedbackByKey = dedupeLatestByKey(
    feedbackRows.filter((row) => Boolean(row.startupSuccess))
  );
  const feedbackRowsByKey = new Map<string, PlaybackFeedbackRow[]>();
  feedbackRows.forEach((row) => {
    const rows = feedbackRowsByKey.get(row.sourceKey) || [];
    rows.push(row);
    feedbackRowsByKey.set(row.sourceKey, rows);
  });
  const qoeRowsByKey = new Map<string, PlaybackQoeRow[]>();
  qoeRows.forEach((row) => {
    if (!row.sourceKey) return;
    const rows = qoeRowsByKey.get(row.sourceKey) || [];
    rows.push(row);
    qoeRowsByKey.set(row.sourceKey, rows);
  });
  const seenKeys = new Set<string>();

  const snapshotResults = snapshotRows
    .filter((row) => {
      if (seenKeys.has(row.sourceKey)) {
        return false;
      }

      seenKeys.add(row.sourceKey);
      return true;
    })
    .map((snapshot): SourcePreferenceResult | null => {
      const probe = latestProbeByKey.get(snapshot.sourceKey);
      const feedback = latestFeedbackByKey.get(snapshot.sourceKey);
      const kind = probe?.kind ?? inferKindFromSnapshot(snapshot);
      if (kind !== 'direct' && kind !== 'unavailable') {
        return null;
      }
      const backendSpeed = formatSourceSpeedKbps(probe?.firstSegmentSpeedKbps);
      const feedbackSpeed = feedback?.browserSpeedLabel;
      const speedLabel = backendSpeed || feedbackSpeed || null;
      const feedbackAdjustment = getFeedbackRankAdjustment(
        feedbackRowsByKey.get(snapshot.sourceKey) || []
      );
      const qoeMetrics = computeDecayedStabilityMetrics(
        qoeRowsByKey.get(snapshot.sourceKey) || [],
        { now }
      );
      const stabilityAdjustment = getStabilityRankAdjustment(
        qoeMetrics.stabilityScore,
        qoeMetrics.effectiveSamples
      );
      const resolvedStabilityScore =
        qoeMetrics.effectiveSamples > 0
          ? qoeMetrics.stabilityScore
          : typeof snapshot.stabilityScore === 'number' &&
            Number.isFinite(snapshot.stabilityScore)
          ? snapshot.stabilityScore
          : undefined;
      const freshnessAdjustment = getFreshnessRankAdjustment(
        snapshot.updatedAt,
        now
      );
      const latestFeedback = latestAnyFeedbackByKey.get(snapshot.sourceKey);

      return {
        sourceKey: snapshot.sourceKey,
        kind,
        reason: probe?.reason || getDefaultReason(kind, snapshot),
        domain:
          probe?.domain || feedback?.playbackDomain || snapshot.playbackDomain,
        probeTimeMs: probe?.probeTimeMs ?? undefined,
        qualityLabel:
          feedback?.browserQuality || probe?.resolutionLabel || null,
        speedLabel,
        speedSource: backendSpeed
          ? 'backend'
          : feedbackSpeed
          ? 'feedback'
          : 'none',
        speedUpdatedAt: backendSpeed
          ? probe?.measuredAt
          : feedbackSpeed
          ? feedback?.recordedAt
          : undefined,
        speedPending: !speedLabel,
        pingTimeMs:
          feedback?.browserPingMs ??
          probe?.firstSegmentLatencyMs ??
          probe?.probeTimeMs ??
          null,
        latencyMs: probe?.firstSegmentLatencyMs ?? null,
        speedKbps: probe?.firstSegmentSpeedKbps ?? null,
        updatedAt: Math.max(
          snapshot.updatedAt,
          probe?.measuredAt || 0,
          feedbackRowsByKey.get(snapshot.sourceKey)?.[0]?.recordedAt || 0
        ),
        rankingSource: 'd1',
        ...(resolvedStabilityScore !== undefined
          ? { stabilityScore: resolvedStabilityScore }
          : {}),
        rankScore: Number(
          (
            snapshot.finalScore +
            feedbackAdjustment +
            stabilityAdjustment +
            freshnessAdjustment
          ).toFixed(2)
        ),
        rankScoreWithoutCron: latestFeedback
          ? Number(
              (
                FEEDBACK_ONLY_BASE_RANK_SCORE +
                feedbackAdjustment +
                stabilityAdjustment +
                getFreshnessRankAdjustment(latestFeedback.recordedAt, now)
              ).toFixed(2)
            )
          : 0,
      };
    })
    .filter((result): result is SourcePreferenceResult => result !== null);

  const feedbackOnlyResults = sourceKeys
    .filter((sourceKey) => !seenKeys.has(sourceKey))
    .map((sourceKey): SourcePreferenceResult | null => {
      const probe = latestProbeByKey.get(sourceKey);
      if (
        probe?.kind === 'unavailable' &&
        probe.reason === SOURCE_CORS_BLOCKED_REASON
      ) {
        return {
          sourceKey,
          kind: 'unavailable',
          reason: probe.reason,
          domain: probe.domain,
          updatedAt: probe.measuredAt,
          rankingSource: 'd1',
        };
      }
      if (probe && probe.kind !== 'direct' && probe.kind !== 'unavailable') {
        return null;
      }
      const latestFeedback = latestAnyFeedbackByKey.get(sourceKey);
      if (!latestFeedback) {
        return null;
      }

      const successfulFeedback = latestFeedback.startupSuccess
        ? latestFeedback
        : latestFeedbackByKey.get(sourceKey);
      const rows = feedbackRowsByKey.get(sourceKey) || [];
      const kind = inferKindFromFeedback(latestFeedback);
      const hasFeedbackSpeed = Boolean(
        latestFeedback.startupSuccess && successfulFeedback?.browserSpeedLabel
      );
      const feedbackAdjustment = getFeedbackRankAdjustment(rows);
      const qoeMetrics = computeDecayedStabilityMetrics(
        qoeRowsByKey.get(sourceKey) || [],
        { now }
      );
      const stabilityAdjustment = getStabilityRankAdjustment(
        qoeMetrics.stabilityScore,
        qoeMetrics.effectiveSamples
      );
      const freshnessAdjustment = getFreshnessRankAdjustment(
        latestFeedback.recordedAt,
        now
      );

      return {
        sourceKey,
        kind,
        reason: getFeedbackOnlyReason(latestFeedback),
        domain:
          latestFeedback.playbackDomain ||
          successfulFeedback?.playbackDomain ||
          null,
        probeTimeMs: undefined,
        qualityLabel:
          latestFeedback.startupSuccess && successfulFeedback
            ? successfulFeedback.browserQuality || null
            : null,
        speedLabel:
          latestFeedback.startupSuccess && successfulFeedback
            ? successfulFeedback.browserSpeedLabel || null
            : null,
        speedSource: hasFeedbackSpeed ? 'feedback' : 'none',
        speedUpdatedAt: hasFeedbackSpeed
          ? successfulFeedback?.recordedAt
          : undefined,
        speedPending: !hasFeedbackSpeed,
        pingTimeMs:
          latestFeedback.startupSuccess && successfulFeedback
            ? successfulFeedback.browserPingMs ?? null
            : null,
        latencyMs: null,
        speedKbps: null,
        updatedAt: latestFeedback.recordedAt,
        rankingSource: 'd1',
        ...(qoeMetrics.effectiveSamples > 0
          ? { stabilityScore: qoeMetrics.stabilityScore }
          : {}),
        rankScore: Number(
          (
            FEEDBACK_ONLY_BASE_RANK_SCORE +
            feedbackAdjustment +
            stabilityAdjustment +
            freshnessAdjustment
          ).toFixed(2)
        ),
      } satisfies SourcePreferenceResult;
    })
    .filter((result): result is SourcePreferenceResult => result !== null);

  const allResults = [...snapshotResults, ...feedbackOnlyResults];
  const candidateDomains = Array.from(
    new Set(
      allResults
        .map((result) => extractNormalizedPlaybackHost(result.domain))
        .filter((domain): domain is string => Boolean(domain))
    )
  );
  const domainDeadLinkStats = await queryRecentDomainDeadLinkStats(
    db,
    candidateDomains,
    cutoffTime
  );

  if (domainDeadLinkStats.size === 0) {
    return allResults;
  }

  return allResults.map((result) => {
    const normalizedDomain = extractNormalizedPlaybackHost(result.domain);
    if (!normalizedDomain) {
      return result;
    }

    const domainPenalty = getDomainDeadLinkPenalty(
      domainDeadLinkStats.get(normalizedDomain)
    );
    if (domainPenalty === 0) {
      return result;
    }

    return {
      ...result,
      ...(typeof result.rankScore === 'number'
        ? { rankScore: Number((result.rankScore + domainPenalty).toFixed(2)) }
        : {}),
      ...(typeof result.rankScoreWithoutCron === 'number'
        ? {
            rankScoreWithoutCron: Number(
              (result.rankScoreWithoutCron + domainPenalty).toFixed(2)
            ),
          }
        : {}),
    };
  });
}
