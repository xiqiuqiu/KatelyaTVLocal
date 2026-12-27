import { extractNormalizedPlaybackHost } from '@/lib/session-domain-health';
import { formatSourceSpeedKbps } from '@/lib/source-preference-video-info';
import {
  type NetworkRegion,
  CF_TRUE_DEAD_HTTP_STATUSES,
  computeDecayingCnPriorBoost,
  getSourceRouteProfile,
  isCfDatacenterGeoBlockStatus,
  parseBrowserSpeedKbps,
} from '@/lib/source-ranking/network-region';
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

export interface ReadLatestSourceRanksOptions {
  networkRegion?: NetworkRegion;
}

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
  upstreamStatus?: number | null;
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

interface FeedbackBucketSummary {
  sampleCount: number;
  successCount: number;
  failureCount: number;
  successRate: number;
  isProvenDead: boolean;
  isProvenPlayable: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const SNAPSHOT_LOOKBACK_MS = 7 * DAY_MS;
const FEEDBACK_ONLY_BASE_RANK_SCORE = 50;
const MAX_FEEDBACK_SAMPLES_PER_SOURCE = 20;
const MIN_FEEDBACK_RANK_ADJUSTMENT = -40;
const MAX_FEEDBACK_RANK_ADJUSTMENT = 20;
const MAX_REGIONAL_FEEDBACK_RANK_ADJUSTMENT = 30;
const MIN_STABILITY_RANK_ADJUSTMENT = -20;
const MAX_STABILITY_RANK_ADJUSTMENT = 8;

const REAL_BUCKET_DEAD_LINK_MIN_FAILURES = 3;
const REAL_BUCKET_DEAD_LINK_PENALTY = 55;
const REAL_BUCKET_PLAYABLE_MIN_SUCCESSES = 2;
const REAL_BUCKET_PLAYABLE_MIN_RATE = 0.65;
const REAL_BUCKET_SNAPSHOT_COMPRESSION_MIN_SAMPLES = 3;
const REAL_BUCKET_SNAPSHOT_WEIGHT = 0.2;
const CF_GEOBLOCK_DOWNGRADED_REASON = '服务端节点受限，待本机验证';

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

function getValidBrowserSpeedLabel(label?: string | null): string | null {
  if (parseBrowserSpeedKbps(label) === null) {
    return null;
  }
  return label?.trim() || null;
}

function findLatestValidBrowserSpeedRow(
  rows: PlaybackFeedbackRow[]
): { label: string; speedKBps: number; recordedAt: number } | null {
  for (const row of rows) {
    if (!row.startupSuccess) {
      continue;
    }
    const speedKBps = parseBrowserSpeedKbps(row.browserSpeedLabel);
    if (speedKBps !== null && row.browserSpeedLabel) {
      return {
        label: row.browserSpeedLabel.trim(),
        speedKBps,
        recordedAt: row.recordedAt,
      };
    }
  }
  return null;
}

function summarizeFeedbackBucket(
  rows: PlaybackFeedbackRow[]
): FeedbackBucketSummary {
  const boundedRows = rows.slice(0, MAX_FEEDBACK_SAMPLES_PER_SOURCE);
  const sampleCount = boundedRows.length;
  let successCount = 0;
  for (const row of boundedRows) {
    if (row.startupSuccess) {
      successCount += 1;
    }
  }
  const failureCount = sampleCount - successCount;
  const successRate = sampleCount > 0 ? successCount / sampleCount : 0;
  // boundedRows is ordered recorded_at DESC; 3 consecutive latest failures
  // evict a source even if it had an older success earlier in the 7-day window.
  const latestConsecutiveFailed =
    sampleCount >= REAL_BUCKET_DEAD_LINK_MIN_FAILURES &&
    boundedRows
      .slice(0, REAL_BUCKET_DEAD_LINK_MIN_FAILURES)
      .every((row) => !row.startupSuccess);

  return {
    sampleCount,
    successCount,
    failureCount,
    successRate,
    isProvenDead:
      (failureCount >= REAL_BUCKET_DEAD_LINK_MIN_FAILURES &&
        successCount === 0) ||
      latestConsecutiveFailed,
    isProvenPlayable:
      !latestConsecutiveFailed &&
      successCount >= REAL_BUCKET_PLAYABLE_MIN_SUCCESSES &&
      successRate >= REAL_BUCKET_PLAYABLE_MIN_RATE,
  };
}

function getFeedbackRankAdjustment(
  rows: PlaybackFeedbackRow[],
  regionalMode = false
): number {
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

  if (regionalMode) {
    const validSpeed = findLatestValidBrowserSpeedRow(boundedRows);
    if (validSpeed) {
      if (validSpeed.speedKBps >= 1500) {
        score += 6;
      } else if (validSpeed.speedKBps >= 600) {
        score += 3;
      } else if (validSpeed.speedKBps < 200) {
        score -= 4;
      }
    }

    const latestPingRow = boundedRows.find(
      (row) =>
        Boolean(row.startupSuccess) &&
        typeof row.browserPingMs === 'number' &&
        Number.isFinite(row.browserPingMs) &&
        row.browserPingMs > 0
    );
    if (typeof latestPingRow?.browserPingMs === 'number') {
      if (latestPingRow.browserPingMs <= 300) {
        score += 4;
      } else if (latestPingRow.browserPingMs >= 1500) {
        score -= 4;
      }
    }
  }

  const maxAdjustment = regionalMode
    ? MAX_REGIONAL_FEEDBACK_RANK_ADJUSTMENT
    : MAX_FEEDBACK_RANK_ADJUSTMENT;

  return Math.max(MIN_FEEDBACK_RANK_ADJUSTMENT, Math.min(maxAdjustment, score));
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
    const deadStatusesSql = CF_TRUE_DEAD_HTTP_STATUSES.join(', ');
    const queryResult = await db
      .prepare(
        `SELECT
           LOWER(TRIM(playback_domain)) AS playbackDomain,
           COUNT(*) AS sampleCount,
           SUM(
             CASE
               WHEN upstream_status IN (${deadStatusesSql})
                 OR upstream_status >= 500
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
    case 'unknown':
      return CF_GEOBLOCK_DOWNGRADED_REASON;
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

async function queryRecentFeedbackRows(
  db: D1DatabaseLike,
  sourceKeys: string[],
  placeholders: string,
  cutoffTime: number,
  networkRegion?: NetworkRegion
): Promise<PlaybackFeedbackRow[]> {
  const legacySql = `SELECT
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
           ORDER BY recorded_at DESC`;

  if (!networkRegion) {
    const legacyResult = await db
      .prepare(legacySql)
      .bind(...sourceKeys, cutoffTime)
      .all<PlaybackFeedbackRow>();
    return legacyResult?.results || [];
  }

  const regionClause =
    networkRegion === 'cn'
      ? `AND (network_region = 'cn' OR network_region IS NULL)`
      : `AND network_region = 'overseas'`;
  const regionalSql = `SELECT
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
             ${regionClause}
           ORDER BY recorded_at DESC`;

  try {
    const regionalResult = await db
      .prepare(regionalSql)
      .bind(...sourceKeys, cutoffTime)
      .all<PlaybackFeedbackRow>();
    return regionalResult?.results || [];
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const isMissingRegionColumn =
      /no such column|has no column named|network_region/i.test(message);
    if (!isMissingRegionColumn) {
      throw error;
    }
    // Unmigrated DB: legacy rows represent historical CN/mixed usage — serve them
    // to 'cn' only, and return empty for 'overseas' so CN rows do not leak into
    // the overseas bucket.
    if (networkRegion !== 'cn') {
      return [];
    }
    const fallbackResult = await db
      .prepare(legacySql)
      .bind(...sourceKeys, cutoffTime)
      .all<PlaybackFeedbackRow>();
    return fallbackResult?.results || [];
  }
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
  now = Date.now(),
  options?: ReadLatestSourceRanksOptions
): Promise<SourcePreferenceResult[]> {
  if (sourceKeys.length === 0) {
    return [];
  }

  const db = getSourceRankingDatabase(env);
  if (!db) {
    return [];
  }

  const networkRegion = options?.networkRegion;
  const placeholders = buildPlaceholders(sourceKeys.length);
  const cutoffTime = now - SNAPSHOT_LOOKBACK_MS;
  const [snapshotQuery, probeQuery, feedbackRows, qoeRows] = await Promise.all([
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
           upstream_status AS upstreamStatus,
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
    queryRecentFeedbackRows(
      db,
      sourceKeys,
      placeholders,
      cutoffTime,
      networkRegion
    ),
    queryRecentQoeRows(db, sourceKeys, placeholders, cutoffTime),
  ]);

  const snapshotRows = snapshotQuery?.results || [];
  const probeRows = probeQuery?.results || [];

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
      const sourceFeedbackRows =
        feedbackRowsByKey.get(snapshot.sourceKey) || [];
      const bucketSummary = summarizeFeedbackBucket(sourceFeedbackRows);
      const isCfGeoBlockedProbe =
        probe?.kind === 'unavailable' &&
        isCfDatacenterGeoBlockStatus(probe.upstreamStatus);

      let kind: SourcePreferenceResult['kind'] | null;
      if (networkRegion && bucketSummary.isProvenDead) {
        kind = 'unavailable';
      } else if (isCfGeoBlockedProbe) {
        if (bucketSummary.isProvenDead) {
          kind = 'unavailable';
        } else if (bucketSummary.isProvenPlayable) {
          kind = 'direct';
        } else {
          kind = 'unknown';
        }
      } else {
        kind =
          (probe?.kind as SourcePreferenceResult['kind']) ??
          inferKindFromSnapshot(snapshot);
        if (kind !== 'direct' && kind !== 'unavailable') {
          return null;
        }
      }

      const backendSpeed = formatSourceSpeedKbps(probe?.firstSegmentSpeedKbps);
      const validFeedbackSpeed =
        findLatestValidBrowserSpeedRow(sourceFeedbackRows);
      const feedbackSpeed =
        getValidBrowserSpeedLabel(feedback?.browserSpeedLabel) ||
        validFeedbackSpeed?.label ||
        null;
      const preferFeedbackSpeed = Boolean(networkRegion && feedbackSpeed);
      const speedLabel = preferFeedbackSpeed
        ? feedbackSpeed
        : backendSpeed || feedbackSpeed || null;
      const speedSource: SourcePreferenceResult['speedSource'] =
        preferFeedbackSpeed
          ? 'feedback'
          : backendSpeed
          ? 'backend'
          : feedbackSpeed
          ? 'feedback'
          : 'none';
      const speedUpdatedAt = preferFeedbackSpeed
        ? validFeedbackSpeed?.recordedAt ?? feedback?.recordedAt
        : backendSpeed
        ? probe?.measuredAt
        : feedbackSpeed
        ? validFeedbackSpeed?.recordedAt ?? feedback?.recordedAt
        : undefined;

      const feedbackAdjustment = getFeedbackRankAdjustment(
        sourceFeedbackRows,
        Boolean(networkRegion)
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

      let baseSnapshotScore = snapshot.finalScore;
      if (
        isCfGeoBlockedProbe &&
        !bucketSummary.isProvenDead &&
        baseSnapshotScore < FEEDBACK_ONLY_BASE_RANK_SCORE
      ) {
        baseSnapshotScore = FEEDBACK_ONLY_BASE_RANK_SCORE;
      }
      if (
        networkRegion &&
        bucketSummary.sampleCount >=
          REAL_BUCKET_SNAPSHOT_COMPRESSION_MIN_SAMPLES
      ) {
        baseSnapshotScore =
          FEEDBACK_ONLY_BASE_RANK_SCORE +
          (baseSnapshotScore - FEEDBACK_ONLY_BASE_RANK_SCORE) *
            REAL_BUCKET_SNAPSHOT_WEIGHT;
      }

      const domain =
        probe?.domain || feedback?.playbackDomain || snapshot.playbackDomain;
      const routeProfile = getSourceRouteProfile(snapshot.sourceKey, domain);
      const cnPriorBoost = networkRegion
        ? computeDecayingCnPriorBoost(
            routeProfile,
            networkRegion,
            sourceFeedbackRows.length
          )
        : 0;
      const realBucketDeadPenalty =
        networkRegion && bucketSummary.isProvenDead
          ? -REAL_BUCKET_DEAD_LINK_PENALTY
          : 0;

      const reason =
        networkRegion && bucketSummary.isProvenDead
          ? latestFeedback?.sessionError || '近期本机播放失败'
          : isCfGeoBlockedProbe
          ? kind === 'direct'
            ? '近期本机播放成功，优先直连'
            : kind === 'unavailable'
            ? latestFeedback?.sessionError || '近期本机播放失败'
            : CF_GEOBLOCK_DOWNGRADED_REASON
          : probe?.reason || getDefaultReason(kind, snapshot);

      return {
        sourceKey: snapshot.sourceKey,
        kind,
        reason,
        domain,
        probeTimeMs: probe?.probeTimeMs ?? undefined,
        qualityLabel:
          feedback?.browserQuality || probe?.resolutionLabel || null,
        speedLabel,
        speedSource,
        speedUpdatedAt,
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
          sourceFeedbackRows[0]?.recordedAt || 0
        ),
        rankingSource: 'd1',
        ...(networkRegion ? { routeProfile } : {}),
        ...(resolvedStabilityScore !== undefined
          ? { stabilityScore: resolvedStabilityScore }
          : {}),
        rankScore: Number(
          (
            baseSnapshotScore +
            feedbackAdjustment +
            stabilityAdjustment +
            freshnessAdjustment +
            realBucketDeadPenalty +
            cnPriorBoost
          ).toFixed(2)
        ),
        rankScoreWithoutCron: latestFeedback
          ? Number(
              (
                FEEDBACK_ONLY_BASE_RANK_SCORE +
                feedbackAdjustment +
                stabilityAdjustment +
                getFreshnessRankAdjustment(latestFeedback.recordedAt, now) +
                realBucketDeadPenalty +
                cnPriorBoost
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

      const isCfGeoBlockedProbe =
        probe?.kind === 'unavailable' &&
        isCfDatacenterGeoBlockStatus(probe.upstreamStatus);
      const latestFeedback = latestAnyFeedbackByKey.get(sourceKey);
      const rows = feedbackRowsByKey.get(sourceKey) || [];

      if (!latestFeedback) {
        if (isCfGeoBlockedProbe && probe) {
          const routeProfile = getSourceRouteProfile(sourceKey, probe.domain);
          const cnPriorBoost = networkRegion
            ? computeDecayingCnPriorBoost(routeProfile, networkRegion, 0)
            : 0;
          return {
            sourceKey,
            kind: 'unknown',
            reason: CF_GEOBLOCK_DOWNGRADED_REASON,
            domain: probe.domain,
            upstreamStatus: probe.upstreamStatus ?? undefined,
            updatedAt: probe.measuredAt,
            rankingSource: 'd1',
            ...(networkRegion ? { routeProfile } : {}),
            rankScore: Number(
              (FEEDBACK_ONLY_BASE_RANK_SCORE + cnPriorBoost).toFixed(2)
            ),
          };
        }
        return null;
      }

      const successfulFeedback = latestFeedback.startupSuccess
        ? latestFeedback
        : latestFeedbackByKey.get(sourceKey);
      const bucketSummary = summarizeFeedbackBucket(rows);
      let kind: SourcePreferenceResult['kind'];
      if (networkRegion && bucketSummary.isProvenDead) {
        kind = 'unavailable';
      } else if (isCfGeoBlockedProbe) {
        if (bucketSummary.isProvenDead) {
          kind = 'unavailable';
        } else if (bucketSummary.isProvenPlayable) {
          kind = 'direct';
        } else {
          kind = 'unknown';
        }
      } else {
        kind = inferKindFromFeedback(latestFeedback);
      }

      const validFeedbackSpeed = findLatestValidBrowserSpeedRow(rows);
      const resolvedFeedbackSpeed =
        kind !== 'unavailable'
          ? getValidBrowserSpeedLabel(successfulFeedback?.browserSpeedLabel) ||
            validFeedbackSpeed?.label ||
            null
          : null;
      const hasFeedbackSpeed = Boolean(resolvedFeedbackSpeed);
      const feedbackAdjustment = getFeedbackRankAdjustment(
        rows,
        Boolean(networkRegion)
      );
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
      const domain =
        latestFeedback.playbackDomain ||
        successfulFeedback?.playbackDomain ||
        probe?.domain ||
        null;
      const routeProfile = getSourceRouteProfile(sourceKey, domain);
      const cnPriorBoost = networkRegion
        ? computeDecayingCnPriorBoost(routeProfile, networkRegion, rows.length)
        : 0;
      const realBucketDeadPenalty =
        networkRegion && bucketSummary.isProvenDead
          ? -REAL_BUCKET_DEAD_LINK_PENALTY
          : 0;
      const reason =
        isCfGeoBlockedProbe && kind === 'unknown'
          ? CF_GEOBLOCK_DOWNGRADED_REASON
          : getFeedbackOnlyReason(latestFeedback);

      return {
        sourceKey,
        kind,
        reason,
        domain,
        probeTimeMs: undefined,
        qualityLabel:
          latestFeedback.startupSuccess && successfulFeedback
            ? successfulFeedback.browserQuality || null
            : null,
        speedLabel: resolvedFeedbackSpeed,
        speedSource: hasFeedbackSpeed ? 'feedback' : 'none',
        speedUpdatedAt: hasFeedbackSpeed
          ? validFeedbackSpeed?.recordedAt ?? successfulFeedback?.recordedAt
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
        ...(networkRegion ? { routeProfile } : {}),
        ...(qoeMetrics.effectiveSamples > 0
          ? { stabilityScore: qoeMetrics.stabilityScore }
          : {}),
        rankScore: Number(
          (
            FEEDBACK_ONLY_BASE_RANK_SCORE +
            feedbackAdjustment +
            stabilityAdjustment +
            freshnessAdjustment +
            realBucketDeadPenalty +
            cnPriorBoost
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
