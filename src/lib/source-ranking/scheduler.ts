/* eslint-disable no-console */

import { type ApiSite, getAvailableApiSites } from '@/lib/config';
import { db } from '@/lib/db';
import { searchFromApi } from '@/lib/downstream';
import { fetchVideoDetail } from '@/lib/fetchVideoDetail';
import { parsePlayRecordKey } from '@/lib/play-record-key';
import { PlayRecord, SearchResult } from '@/lib/types';
import { isWatchProgressStorageKey } from '@/lib/watch-progress';

import {
  isPlatformProbeFailure,
  OfflineProbeResult,
  OfflineProbeTask,
  persistOfflineProbeResult,
  probePlaybackForRanking,
} from './probe';
import {
  type StabilityQoeSample,
  computeDecayedStabilityScore,
  scoreSource,
} from './scoring';
import { matchSiteKeyFromSourceKey } from './site-tier';

type SchedulerTriggerType = 'cron' | 'manual' | 'fallback';
type SchedulerStatus =
  | 'skipped'
  | 'completed'
  | 'completed_with_errors'
  | 'failed';

interface D1PreparedStatementLike {
  bind: (...values: unknown[]) => {
    run: () => Promise<unknown>;
    all: <T = unknown>() => Promise<{ results?: T[] }>;
  };
}

interface D1DatabaseLike {
  prepare: (query: string) => D1PreparedStatementLike;
}

export interface SourceRankingSchedulerEnvLike {
  DB?: D1DatabaseLike;
}

interface RecentPlaySample {
  userName: string;
  source: string;
  id: string;
  record: PlayRecord;
}

interface RecentFeedbackSampleRow {
  sourceKey: string;
  title: string | null;
  recordedAt: number;
  eventCount?: number;
}

interface SnapshotFeedbackRow {
  sourceKey: string;
  startupSuccess: number;
  browserQuality: string | null;
  browserPingMs: number | null;
  recordedAt: number;
}

interface SnapshotQoeRow extends StabilityQoeSample {
  sourceKey: string;
}

interface SampledProbeTask extends OfflineProbeTask {
  userName: string;
  sourceId: string;
}

interface AggregationBucket {
  sourceName: string;
  sampleCount: number;
  directCount: number;
  unavailableCount: number;
  speedSum: number;
  speedCount: number;
  latencySum: number;
  latencyCount: number;
  resolutionCounts: Map<string, number>;
  domainCounts: Map<string, number>;
}

export interface SourceRankingSchedulerResult {
  triggered: boolean;
  status: SchedulerStatus;
  runId?: string;
  sampledRecordCount: number;
  taskCount: number;
  probeCount: number;
  snapshotCount: number;
  errorCount: number;
  reason?: string;
  notes?: string;
}

export interface LowFrequencySourceRankingOptions {
  env?: SourceRankingSchedulerEnvLike;
  origin: string;
  triggerType?: SchedulerTriggerType;
  sampleWindowKey?: string;
  now?: () => number;
  idFactory?: () => string;
  getUsers?: () => Promise<string[]>;
  getPlayRecords?: (userName: string) => Promise<Record<string, PlayRecord>>;
  getRecentPlayRecords?: (
    userName: string,
    limit: number
  ) => Promise<Record<string, PlayRecord>>;
  getConfiguredSites?: () => Promise<ApiSite[]>;
  sampleSiteForExploration?: (
    site: ApiSite,
    seedTitles: string[]
  ) => Promise<SearchResult | null>;
  fetchDetail?: (options: {
    source: string;
    id: string;
    fallbackTitle?: string;
  }) => Promise<SearchResult>;
  probePlayback?: (
    episodeUrl: string,
    origin: string
  ) => Promise<OfflineProbeResult>;
  persistProbeResult?: (
    env: { DB: D1DatabaseLike },
    runId: string,
    task: OfflineProbeTask,
    result: OfflineProbeResult,
    measuredAt?: number
  ) => Promise<void>;
}

const MAX_SAMPLE_CANDIDATES = 48;
const MAX_SAMPLES_PER_USER = 2;
const RECENT_PLAY_RECORDS_PER_USER = 50;
// shortcut: a fixed batch bounds candidates; use explicit request accounting if redirects still exhaust the budget.
const PROBE_BATCH_SIZE = 6;
const EXPLORATION_SLOT_LIMIT = 2;
const DEFAULT_WINDOW_KEY = '24h';
const DAY_MS = 24 * 60 * 60 * 1000;
const FEEDBACK_SAMPLE_LOOKBACK_MS = 7 * DAY_MS;
const PROBE_RESULT_RETENTION_MS = 30 * DAY_MS;
const PLAYBACK_FEEDBACK_RETENTION_MS = 60 * DAY_MS;
const PROBE_RUN_RETENTION_MS = 90 * DAY_MS;
const MAX_FUSION_FEEDBACK_SAMPLES = 20;
const HEALTHY_USER_FEEDBACK_THRESHOLD = 0.7;

const QUALITY_TIER_RANK: Record<string, number> = {
  SD: 1,
  '480p': 2,
  '720p': 3,
  '1080p': 4,
  '2K': 5,
  '4K': 6,
};

function createId(prefix = 'source-ranking'): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }

  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizePercent(value: number, total: number): number {
  if (total <= 0) {
    return 0;
  }

  return Number(((value / total) * 100).toFixed(2));
}

function buildPlaceholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

function pickTopLabel(counts: Map<string, number>): string | null {
  let winner: string | null = null;
  let winnerCount = -1;

  counts.forEach((count, label) => {
    if (count > winnerCount) {
      winner = label;
      winnerCount = count;
    }
  });

  return winner;
}

export function resolveEffectiveResolutionLabel(
  probeResolution: string | null,
  feedbackBrowserQuality: string | null
): string | null {
  const normalizedFeedback =
    feedbackBrowserQuality && feedbackBrowserQuality in QUALITY_TIER_RANK
      ? feedbackBrowserQuality
      : null;
  if (!normalizedFeedback) {
    return probeResolution;
  }
  if (!probeResolution) {
    return normalizedFeedback;
  }
  const probeRank = QUALITY_TIER_RANK[probeResolution] ?? 0;
  const feedbackRank = QUALITY_TIER_RANK[normalizedFeedback] ?? 0;
  if (
    (probeRank <= QUALITY_TIER_RANK['480p'] &&
      feedbackRank >= QUALITY_TIER_RANK['720p']) ||
    feedbackRank > probeRank
  ) {
    return normalizedFeedback;
  }
  return probeResolution;
}

function buildSnapshotId(sourceKey: string, windowKey: string): string {
  return `source-rank-snapshot:${sourceKey}:${windowKey}`;
}

function getDatabaseFromEnv(
  env?: SourceRankingSchedulerEnvLike
): D1DatabaseLike | null {
  const database =
    env?.DB ?? ((process.env as unknown as { DB?: D1DatabaseLike }).DB || null);
  return database ?? null;
}

function parseSourceIdentityKey(
  key: string
): { source: string; id: string } | null {
  const separatorIndex = key.indexOf('-');
  if (separatorIndex <= 0 || separatorIndex >= key.length - 1) {
    return null;
  }

  return {
    source: key.slice(0, separatorIndex),
    id: key.slice(separatorIndex + 1),
  };
}

function buildSourceIdentityKey(source: string, id: string): string {
  return `${source}-${id}`;
}

function selectProbeEpisode(
  episodes: string[],
  currentEpisodeIndex: number,
  seenUrls: Set<string>
): string | undefined {
  const normalizedCurrentIndex = Math.max(0, currentEpisodeIndex - 1);
  const orderedIndexes = [
    normalizedCurrentIndex,
    normalizedCurrentIndex + 1,
    normalizedCurrentIndex - 1,
    0,
    1,
    2,
  ];
  const isUsable = (url: string | undefined) =>
    Boolean(url && /^https?:\/\//i.test(url) && !seenUrls.has(url));
  return (
    orderedIndexes.map((index) => episodes[index]).find(isUsable) ||
    episodes.find(isUsable)
  );
}

async function defaultSampleSiteForExploration(
  site: ApiSite,
  seedTitles: string[]
): Promise<SearchResult | null> {
  const query =
    seedTitles
      .find((title) => typeof title === 'string' && title.trim())
      ?.trim() || '电影';
  const results = await searchFromApi(site, query, { maxSearchPages: 1 }).catch(
    () => []
  );
  return (
    results.find((item) =>
      item.episodes?.some((episodeUrl) => /^https?:\/\//i.test(episodeUrl))
    ) || null
  );
}

async function loadRecentPlaySamples(
  getUsers: () => Promise<string[]>,
  getPlayRecords: (userName: string) => Promise<Record<string, PlayRecord>>,
  getRecentPlayRecords?: (
    userName: string,
    limit: number
  ) => Promise<Record<string, PlayRecord>>
): Promise<RecentPlaySample[]> {
  const userSet = new Set((await getUsers()).filter(Boolean));
  const fallbackUserName = (process.env.USERNAME || '').trim();
  if (fallbackUserName) {
    userSet.add(fallbackUserName);
  }

  const samples: RecentPlaySample[] = [];

  for (const userName of Array.from(userSet)) {
    try {
      const playRecords = getRecentPlayRecords
        ? await getRecentPlayRecords(userName, RECENT_PLAY_RECORDS_PER_USER)
        : await getPlayRecords(userName);
      const userSamples = Object.entries(playRecords)
        .map(([key, record]) => {
          const route = isWatchProgressStorageKey(key)
            ? { source: record.route_source, id: record.route_id }
            : parsePlayRecordKey(key);
          if (!route?.source || !route.id) {
            return null;
          }

          return {
            userName,
            source: route.source,
            id: route.id,
            record,
          } satisfies RecentPlaySample;
        })
        .filter((sample): sample is RecentPlaySample => Boolean(sample))
        .sort((left, right) => right.record.save_time - left.record.save_time);

      samples.push(
        ...mergeProbeSamples(userSamples).slice(0, MAX_SAMPLES_PER_USER)
      );
    } catch (error) {
      console.error(
        `source ranking: load play records failed for ${userName}`,
        error
      );
    }
  }

  return samples
    .sort((left, right) => right.record.save_time - left.record.save_time)
    .slice(0, MAX_SAMPLE_CANDIDATES);
}

function feedbackRowToSample(
  row: RecentFeedbackSampleRow,
  userName: string
): RecentPlaySample | null {
  const parsed = parseSourceIdentityKey(row.sourceKey);
  if (!parsed) {
    return null;
  }

  return {
    userName,
    source: parsed.source,
    id: parsed.id,
    record: {
      title: row.title || parsed.id,
      source_name: parsed.source,
      cover: '',
      year: '',
      index: 1,
      total_episodes: 1,
      play_time: 0,
      total_time: 0,
      save_time: row.recordedAt,
      search_title: row.title || parsed.id,
    },
  };
}

async function loadFeedbackDerivedSamples(
  database: D1DatabaseLike,
  now: number
): Promise<RecentPlaySample[]> {
  const cutoffTime = now - FEEDBACK_SAMPLE_LOOKBACK_MS;
  const priorityResult = await database
    .prepare(
      `SELECT
         source_key AS sourceKey,
         title,
         recorded_at AS recordedAt
       FROM playback_feedback_events
       WHERE recorded_at >= ?
       ORDER BY
         CASE
           WHEN startup_success = 0 THEN 0
           WHEN startup_time_ms > 5000 THEN 1
           ELSE 2
         END,
         recorded_at DESC
       LIMIT ?`
    )
    .bind(cutoffTime, MAX_SAMPLE_CANDIDATES)
    .all<RecentFeedbackSampleRow>();
  const popularResult = await database
    .prepare(
      `SELECT
         source_key AS sourceKey,
         MAX(title) AS title,
         MAX(recorded_at) AS recordedAt,
         COUNT(*) AS eventCount
       FROM playback_feedback_events
       WHERE recorded_at >= ?
       GROUP BY source_key
       ORDER BY eventCount DESC, recordedAt DESC
       LIMIT ?`
    )
    .bind(cutoffTime, MAX_SAMPLE_CANDIDATES)
    .all<RecentFeedbackSampleRow>();

  return mergeProbeSamples([
    ...(priorityResult.results || [])
      .map((row) => feedbackRowToSample(row, 'feedback-priority'))
      .filter((sample): sample is RecentPlaySample => Boolean(sample)),
    ...(popularResult.results || [])
      .map((row) => feedbackRowToSample(row, 'feedback-popular'))
      .filter((sample): sample is RecentPlaySample => Boolean(sample)),
  ]);
}

function mergeProbeSamples(samples: RecentPlaySample[]): RecentPlaySample[] {
  const seen = new Set<string>();
  const merged: RecentPlaySample[] = [];

  for (const sample of samples) {
    const key = `${sample.source}+${sample.id}`;
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    merged.push(sample);
    if (merged.length >= MAX_SAMPLE_CANDIDATES) {
      break;
    }
  }

  return merged;
}

async function pickProbeBatch(
  database: D1DatabaseLike,
  samples: RecentPlaySample[],
  windowKey: string,
  startedAt: number,
  limit = PROBE_BATCH_SIZE
): Promise<RecentPlaySample[]> {
  if (!samples.length || limit <= 0) return [];

  const sampleKey = ({ source, id }: RecentPlaySample) =>
    buildSourceIdentityKey(source, id);
  const { results } = await database
    .prepare(
      `WITH candidates AS (SELECT value AS source_key FROM json_each(?)),
       serviced AS (
         SELECT rank.source_key, rank.updated_at AS serviced_at
         FROM source_rank_snapshots AS rank
         JOIN candidates USING (source_key)
         WHERE rank.window_key = ?
           AND (
             rank.unavailable_rate < 100 OR EXISTS (
               SELECT 1
               FROM source_probe_results AS probe
               JOIN source_probe_runs AS run ON run.id = probe.run_id
               WHERE probe.source_key = rank.source_key
                 AND rank.updated_at BETWEEN run.started_at AND run.finished_at
             )
           )
         UNION ALL
         SELECT attempt.value, run.started_at
         FROM source_probe_runs AS run
         JOIN json_each(
           CASE WHEN json_valid(run.notes) THEN run.notes ELSE '{}' END,
           '$.attemptedSourceKeys'
         ) AS attempt
         JOIN candidates ON candidates.source_key = attempt.value
         WHERE run.started_at >= ? AND run.finished_at IS NOT NULL
       )
       SELECT source_key AS sourceKey, MAX(serviced_at) AS servicedAt
       FROM serviced GROUP BY source_key`
    )
    .bind(
      JSON.stringify(samples.map(sampleKey)),
      windowKey,
      startedAt - FEEDBACK_SAMPLE_LOOKBACK_MS
    )
    .all<{ sourceKey: string; servicedAt: number }>();
  const servicedAt = new Map(
    (results || []).map((row) => [row.sourceKey, row.servicedAt])
  );
  return samples
    .sort(
      (left, right) =>
        (servicedAt.get(sampleKey(left)) ?? 0) -
        (servicedAt.get(sampleKey(right)) ?? 0)
    )
    .slice(0, limit);
}

async function pickStaleExplorationSites(
  database: D1DatabaseLike,
  configuredSites: ReadonlyArray<ApiSite>,
  excludedSiteKeys: ReadonlySet<string>,
  windowKey: string,
  startedAt: number,
  limit: number
): Promise<ApiSite[]> {
  if (configuredSites.length === 0 || limit <= 0) {
    return [];
  }

  const cutoffTime = startedAt - FEEDBACK_SAMPLE_LOOKBACK_MS;
  let snapshotRows: Array<{ sourceKey: string; updatedAt: number }> = [];
  try {
    const queryResult = await database
      .prepare(
        `SELECT
           source_key AS sourceKey,
           MAX(updated_at) AS updatedAt
         FROM source_rank_snapshots
         WHERE window_key = ?
           AND updated_at >= ?
         GROUP BY source_key`
      )
      .bind(windowKey, cutoffTime)
      .all<{ sourceKey: string; updatedAt: number }>();
    snapshotRows = queryResult?.results || [];
  } catch {
    snapshotRows = [];
  }

  const knownSiteKeysDesc = Array.from(
    new Set(configuredSites.map((site) => site.key).filter(Boolean))
  ).sort((left, right) => right.length - left.length);

  const latestUpdatedBySite = new Map<string, number>();
  for (const row of snapshotRows) {
    const siteKey = matchSiteKeyFromSourceKey(row.sourceKey, knownSiteKeysDesc);
    if (!siteKey) continue;
    const prev = latestUpdatedBySite.get(siteKey) ?? 0;
    if (row.updatedAt > prev) {
      latestUpdatedBySite.set(siteKey, row.updatedAt);
    }
  }

  const eligible = configuredSites.filter(
    (site) => site.key && !excludedSiteKeys.has(site.key)
  );
  if (eligible.length === 0) {
    return [];
  }

  const unranked = eligible.filter(
    (site) => !latestUpdatedBySite.has(site.key)
  );
  const rankedStale = eligible
    .filter((site) => latestUpdatedBySite.has(site.key))
    .sort(
      (left, right) =>
        (latestUpdatedBySite.get(left.key) ?? 0) -
        (latestUpdatedBySite.get(right.key) ?? 0)
    );

  const rotatedUnranked =
    unranked.length > 1
      ? (() => {
          const offset =
            Math.abs(Math.floor(startedAt / (60 * 60 * 1000))) %
            unranked.length;
          return [...unranked.slice(offset), ...unranked.slice(0, offset)];
        })()
      : unranked;

  return [...rotatedUnranked, ...rankedStale].slice(0, limit);
}

async function* buildProbeTasksFromRecentPlays(
  samples: RecentPlaySample[],
  fetchDetail: NonNullable<LowFrequencySourceRankingOptions['fetchDetail']>,
  errors: string[],
  attemptedSourceKeys: string[],
  seenEpisodeUrls: Set<string>
): AsyncGenerator<SampledProbeTask> {
  for (const sample of samples) {
    const sourceKey = buildSourceIdentityKey(sample.source, sample.id);
    let detail: SearchResult;
    attemptedSourceKeys.push(sourceKey);
    try {
      detail = await fetchDetail({
        source: sample.source,
        id: sample.id,
        fallbackTitle: sample.record.search_title || sample.record.title,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      errors.push(
        `${sourceKey}: detail failed - ${message}`
          .replace(/https?:\/\/\S+/gi, '[url]')
          .slice(0, 200)
      );
      if (isPlatformProbeFailure({ kind: 'unavailable', reason: message })) {
        return;
      }
      continue;
    }

    if (!detail || !detail.episodes?.length) {
      continue;
    }

    const normalizedSource = detail.source || sample.source;
    const normalizedId = detail.id || sample.id;
    const episodeUrl = selectProbeEpisode(
      detail.episodes,
      sample.record.index || 1,
      seenEpisodeUrls
    );
    if (!episodeUrl) continue;
    seenEpisodeUrls.add(episodeUrl);
    yield {
      userName: sample.userName,
      sourceKey: buildSourceIdentityKey(normalizedSource, normalizedId),
      sourceId: normalizedId,
      sourceName:
        detail.source_name || sample.record.source_name || normalizedSource,
      titleSample: detail.title || sample.record.title,
      episodeUrl,
    };
  }
}

async function* buildExplorationProbeTasks(
  sites: ReadonlyArray<ApiSite>,
  seedTitles: string[],
  sampleSiteForExploration: NonNullable<
    LowFrequencySourceRankingOptions['sampleSiteForExploration']
  >,
  errors: string[],
  attemptedSourceKeys: string[],
  seenEpisodeUrls: Set<string>
): AsyncGenerator<SampledProbeTask> {
  for (const site of sites) {
    let sampled: SearchResult | null;
    try {
      sampled = await sampleSiteForExploration(site, seedTitles);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      errors.push(
        `${site.key}: exploration failed - ${message}`
          .replace(/https?:\/\/\S+/gi, '[url]')
          .slice(0, 200)
      );
      if (isPlatformProbeFailure({ kind: 'unavailable', reason: message })) {
        return;
      }
      continue;
    }

    if (!sampled || !sampled.episodes?.length) {
      continue;
    }

    const normalizedSource = sampled.source || site.key;
    const normalizedId = sampled.id || 'explore';
    const sourceKey = buildSourceIdentityKey(normalizedSource, normalizedId);
    attemptedSourceKeys.push(sourceKey);
    const episodeUrl = selectProbeEpisode(sampled.episodes, 1, seenEpisodeUrls);
    if (!episodeUrl) continue;
    seenEpisodeUrls.add(episodeUrl);
    yield {
      userName: 'site-exploration',
      sourceKey,
      sourceId: normalizedId,
      sourceName: sampled.source_name || site.name || normalizedSource,
      titleSample: sampled.title || seedTitles[0] || site.name,
      episodeUrl,
    };
  }
}

function createAggregationBucket(task: SampledProbeTask): AggregationBucket {
  return {
    sourceName: task.sourceName,
    sampleCount: 0,
    directCount: 0,
    unavailableCount: 0,
    speedSum: 0,
    speedCount: 0,
    latencySum: 0,
    latencyCount: 0,
    resolutionCounts: new Map<string, number>(),
    domainCounts: new Map<string, number>(),
  };
}

function appendProbeToBucket(
  bucket: AggregationBucket,
  result: OfflineProbeResult
): void {
  bucket.sampleCount += 1;

  if (result.kind === 'direct') {
    bucket.directCount += 1;
  } else {
    bucket.unavailableCount += 1;
  }

  if (typeof result.firstSegmentSpeedKbps === 'number') {
    bucket.speedSum += result.firstSegmentSpeedKbps;
    bucket.speedCount += 1;
  }

  if (typeof result.firstSegmentLatencyMs === 'number') {
    bucket.latencySum += result.firstSegmentLatencyMs;
    bucket.latencyCount += 1;
  }

  if (result.resolutionLabel) {
    bucket.resolutionCounts.set(
      result.resolutionLabel,
      (bucket.resolutionCounts.get(result.resolutionLabel) || 0) + 1
    );
  }

  if (result.domain) {
    bucket.domainCounts.set(
      result.domain,
      (bucket.domainCounts.get(result.domain) || 0) + 1
    );
  }
}

async function loadSnapshotEnrichment(
  database: D1DatabaseLike,
  sourceKeys: string[],
  now: number
): Promise<{
  feedbackByKey: Map<string, SnapshotFeedbackRow[]>;
  qoeByKey: Map<string, SnapshotQoeRow[]>;
}> {
  const feedbackByKey = new Map<string, SnapshotFeedbackRow[]>();
  const qoeByKey = new Map<string, SnapshotQoeRow[]>();
  if (sourceKeys.length === 0) {
    return { feedbackByKey, qoeByKey };
  }

  const placeholders = buildPlaceholders(sourceKeys.length);
  const cutoffTime = now - FEEDBACK_SAMPLE_LOOKBACK_MS;

  const [feedbackRows, qoeRows] = await Promise.all([
    (async () => {
      try {
        const result = await database
          .prepare(
            `SELECT
               source_key AS sourceKey,
               startup_success AS startupSuccess,
               browser_quality AS browserQuality,
               browser_ping_ms AS browserPingMs,
               recorded_at AS recordedAt
             FROM playback_feedback_events
             WHERE source_key IN (${placeholders})
               AND recorded_at >= ?
               AND playback_mode = 'direct'
               AND switched_to_proxy = 0
             ORDER BY recorded_at DESC`
          )
          .bind(...sourceKeys, cutoffTime)
          .all<SnapshotFeedbackRow>();
        return result?.results || [];
      } catch {
        return [] as SnapshotFeedbackRow[];
      }
    })(),
    (async () => {
      try {
        const result = await database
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
          .all<SnapshotQoeRow>();
        return result?.results || [];
      } catch {
        return [] as SnapshotQoeRow[];
      }
    })(),
  ]);

  feedbackRows.forEach((row) => {
    if (!row.sourceKey) return;
    const list = feedbackByKey.get(row.sourceKey) || [];
    list.push(row);
    feedbackByKey.set(row.sourceKey, list);
  });

  qoeRows.forEach((row) => {
    if (!row.sourceKey) return;
    const list = qoeByKey.get(row.sourceKey) || [];
    list.push(row);
    qoeByKey.set(row.sourceKey, list);
  });

  return { feedbackByKey, qoeByKey };
}

async function insertProbeRun(
  database: D1DatabaseLike,
  runId: string,
  triggerType: SchedulerTriggerType,
  startedAt: number
): Promise<void> {
  await database
    .prepare(
      `INSERT INTO source_probe_runs
       (id, trigger_type, started_at, status, notes)
       VALUES (?, ?, ?, ?, ?)`
    )
    .bind(
      runId,
      triggerType,
      startedAt,
      'running',
      'bounded multi-user source check'
    )
    .run();
}

async function cleanupOldSourceRankingData(
  database: D1DatabaseLike,
  now: number
): Promise<void> {
  await database
    .prepare('DELETE FROM source_probe_results WHERE measured_at < ?')
    .bind(now - PROBE_RESULT_RETENTION_MS)
    .run();
  await database
    .prepare('DELETE FROM playback_feedback_events WHERE recorded_at < ?')
    .bind(now - PLAYBACK_FEEDBACK_RETENTION_MS)
    .run();
  await database
    .prepare('DELETE FROM source_probe_runs WHERE started_at < ?')
    .bind(now - PROBE_RUN_RETENTION_MS)
    .run();
}

async function finalizeProbeRun(
  database: D1DatabaseLike,
  runId: string,
  finishedAt: number,
  status: SchedulerStatus,
  notes: string
): Promise<void> {
  await database
    .prepare(
      `UPDATE source_probe_runs
       SET finished_at = ?, status = ?, notes = ?
       WHERE id = ?`
    )
    .bind(finishedAt, status, notes, runId)
    .run();
}

async function upsertSnapshot(
  database: D1DatabaseLike,
  sourceKey: string,
  bucket: AggregationBucket,
  windowKey: string,
  updatedAt: number,
  feedbackRows: ReadonlyArray<SnapshotFeedbackRow> = [],
  qoeRows: ReadonlyArray<SnapshotQoeRow> = []
): Promise<void> {
  const fbTotal = feedbackRows.length;
  const fbSuccess = feedbackRows.reduce(
    (sum, row) => sum + (row.startupSuccess ? 1 : 0),
    0
  );
  const fbSuccessRate = fbTotal > 0 ? fbSuccess / fbTotal : null;

  let successRate: number;
  let directRate: number;
  let unavailableRate: number;
  let effectiveSampleCount: number;

  if (fbTotal === 0) {
    successRate = normalizePercent(bucket.directCount, bucket.sampleCount);
    directRate = normalizePercent(bucket.directCount, bucket.sampleCount);
    unavailableRate = normalizePercent(
      bucket.unavailableCount,
      bucket.sampleCount
    );
    effectiveSampleCount = bucket.sampleCount;
  } else {
    const cappedFbTotal = Math.min(fbTotal, MAX_FUSION_FEEDBACK_SAMPLES);
    const cappedFbSuccess = (fbSuccess / fbTotal) * cappedFbTotal;
    const cappedFbFailure = cappedFbTotal - cappedFbSuccess;
    const isHealthyForRealUsers =
      fbSuccessRate !== null &&
      fbSuccessRate >= HEALTHY_USER_FEEDBACK_THRESHOLD;
    // Bayesian-shrunk fusion: when real users succeed >= 70%, 1-4 datacenter probe
    // failures cannot nuke the source to unavailable_rate = 100.
    const userWeight = isHealthyForRealUsers ? 2.5 : 1.0;
    const probeFailureWeight = isHealthyForRealUsers ? 0.5 : 1.0;
    const fusedSuccess = bucket.directCount + cappedFbSuccess * userWeight;
    const fusedUnavailable =
      bucket.unavailableCount * probeFailureWeight +
      cappedFbFailure * userWeight;
    const fusedTotal = fusedSuccess + fusedUnavailable;
    successRate = normalizePercent(fusedSuccess, fusedTotal);
    directRate = successRate;
    unavailableRate = normalizePercent(fusedUnavailable, fusedTotal);
    effectiveSampleCount = bucket.sampleCount + cappedFbTotal;
  }

  const feedbackQualityCounts = new Map<string, number>();
  let feedbackPingSum = 0;
  let feedbackPingCount = 0;
  for (const row of feedbackRows) {
    if (!row.startupSuccess) continue;
    if (row.browserQuality && row.browserQuality in QUALITY_TIER_RANK) {
      feedbackQualityCounts.set(
        row.browserQuality,
        (feedbackQualityCounts.get(row.browserQuality) || 0) + 1
      );
    }
    if (
      typeof row.browserPingMs === 'number' &&
      Number.isFinite(row.browserPingMs) &&
      row.browserPingMs >= 0
    ) {
      feedbackPingSum += row.browserPingMs;
      feedbackPingCount += 1;
    }
  }

  const avgSpeedKbps =
    bucket.speedCount > 0 ? bucket.speedSum / bucket.speedCount : null;
  const avgLatencyMs =
    bucket.latencyCount > 0
      ? bucket.latencySum / bucket.latencyCount
      : feedbackPingCount > 0
      ? feedbackPingSum / feedbackPingCount
      : null;
  const probeResolution = pickTopLabel(bucket.resolutionCounts);
  const feedbackResolution = pickTopLabel(feedbackQualityCounts);
  const resolutionLabel = resolveEffectiveResolutionLabel(
    probeResolution,
    feedbackResolution
  );
  const playbackDomain = pickTopLabel(bucket.domainCounts);
  const stabilityScore = computeDecayedStabilityScore(qoeRows, {
    now: updatedAt,
  });
  const score = scoreSource({
    successRate,
    directRate,
    unavailableRate,
    avgSpeedKbps,
    resolutionLabel,
    stabilityScore,
    latencyMs: avgLatencyMs,
  });

  await database
    .prepare(
      `INSERT OR REPLACE INTO source_rank_snapshots
       (id, source_key, playback_domain, window_key, health_score, quality_score, speed_score, stability_score, final_score, success_rate, direct_rate, proxy_rate, unavailable_rate, sample_count, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      buildSnapshotId(sourceKey, windowKey),
      sourceKey,
      playbackDomain,
      windowKey,
      score.healthScore,
      score.qualityScore,
      score.speedScore,
      score.stabilityScore,
      score.finalScore,
      successRate,
      directRate,
      0, // proxy_rate is NOT NULL and unused
      unavailableRate,
      effectiveSampleCount,
      updatedAt
    )
    .run();
}

export async function runLowFrequencySourceRankingCheck(
  options: LowFrequencySourceRankingOptions
): Promise<SourceRankingSchedulerResult> {
  const {
    origin,
    triggerType = 'manual',
    sampleWindowKey = DEFAULT_WINDOW_KEY,
    now = () => Date.now(),
    idFactory = () => createId('source-probe-run'),
    getUsers = () => db.getAllUsers(),
    getPlayRecords = (userName: string) => db.getAllPlayRecords(userName),
    getRecentPlayRecords,
    sampleSiteForExploration = defaultSampleSiteForExploration,
    fetchDetail = fetchVideoDetail,
    probePlayback = probePlaybackForRanking,
    persistProbeResult = persistOfflineProbeResult,
  } = options;
  const loadRecentRecords =
    getRecentPlayRecords ||
    (options.getPlayRecords
      ? undefined
      : (userName: string, limit: number) =>
          db.getRecentPlayRecords(userName, limit));
  const loadConfiguredSites =
    options.getConfiguredSites ||
    (options.fetchDetail
      ? async () => [] as ApiSite[]
      : () => getAvailableApiSites().catch(() => [] as ApiSite[]));
  const database = getDatabaseFromEnv(options.env);

  if (!database) {
    return {
      triggered: false,
      status: 'skipped',
      sampledRecordCount: 0,
      taskCount: 0,
      probeCount: 0,
      snapshotCount: 0,
      errorCount: 0,
      reason: 'missing D1 binding',
    };
  }

  const runId = idFactory();
  const startedAt = now();
  const errors: string[] = [];
  const attemptedSourceKeys: string[] = [];
  let probeCount = 0;
  let snapshotCount = 0;
  let sampledRecordCount = 0;
  let taskCount = 0;

  await insertProbeRun(database, runId, triggerType, startedAt);

  try {
    await cleanupOldSourceRankingData(database, startedAt);

    const playSamples = await loadRecentPlaySamples(
      getUsers,
      getPlayRecords,
      loadRecentRecords
    );
    const feedbackSamples = await loadFeedbackDerivedSamples(
      database,
      startedAt
    );
    const samples = mergeProbeSamples([...playSamples, ...feedbackSamples]);
    sampledRecordCount = samples.length;
    const sortedRecent = await pickProbeBatch(
      database,
      samples,
      sampleWindowKey,
      startedAt,
      PROBE_BATCH_SIZE
    );

    const configuredSites = await loadConfiguredSites();
    const coreRecentSites = new Set(
      sortedRecent
        .slice(0, Math.max(0, PROBE_BATCH_SIZE - EXPLORATION_SLOT_LIMIT))
        .map((sample) => sample.source)
    );
    const explorationSites =
      configuredSites.length > 0
        ? await pickStaleExplorationSites(
            database,
            configuredSites,
            coreRecentSites,
            sampleWindowKey,
            startedAt,
            EXPLORATION_SLOT_LIMIT
          )
        : [];
    const recentBatch = sortedRecent.slice(
      0,
      Math.max(0, PROBE_BATCH_SIZE - explorationSites.length)
    );
    const seedTitles = samples
      .map((sample) => sample.record.search_title || sample.record.title)
      .filter((title): title is string => Boolean(title && title.trim()));

    const buckets = new Map<string, AggregationBucket>();
    const seenEpisodeUrls = new Set<string>();
    let stoppedByPlatformLimit = false;

    const executeTask = async (task: SampledProbeTask): Promise<boolean> => {
      taskCount += 1;
      try {
        const measuredAt = now();
        const probeResult = await probePlayback(task.episodeUrl, origin);
        if (isPlatformProbeFailure(probeResult)) {
          errors.push(
            `${task.sourceKey}: probe stopped - Cloudflare subrequest limit`
          );
          stoppedByPlatformLimit = true;
          return false;
        }
        probeCount += 1;

        await persistProbeResult(
          { DB: database },
          runId,
          task,
          probeResult,
          measuredAt
        );

        const bucket =
          buckets.get(task.sourceKey) || createAggregationBucket(task);
        appendProbeToBucket(bucket, probeResult);
        buckets.set(task.sourceKey, bucket);
        return true;
      } catch (error) {
        errors.push(
          error instanceof Error
            ? `${task.sourceKey}: ${error.message}`
            : `${task.sourceKey}: probe failed`
        );
        return true;
      }
    };

    // Run each probe before more detail lookups consume the request budget.
    for await (const task of buildProbeTasksFromRecentPlays(
      recentBatch,
      fetchDetail,
      errors,
      attemptedSourceKeys,
      seenEpisodeUrls
    )) {
      const shouldContinue = await executeTask(task);
      if (!shouldContinue) {
        break;
      }
    }

    if (!stoppedByPlatformLimit && explorationSites.length > 0) {
      for await (const task of buildExplorationProbeTasks(
        explorationSites,
        seedTitles,
        sampleSiteForExploration,
        errors,
        attemptedSourceKeys,
        seenEpisodeUrls
      )) {
        const shouldContinue = await executeTask(task);
        if (!shouldContinue) {
          break;
        }
      }
    }

    if (taskCount === 0) {
      const status = errors.length > 0 ? 'failed' : 'skipped';
      const reason =
        status === 'failed'
          ? 'detail lookup failed and no probe tasks were built'
          : 'no probe task built from recent play records';
      const notes = JSON.stringify({
        sampledRecordCount,
        attemptedSourceKeys,
        taskCount,
        probeCount,
        snapshotCount,
        reason,
        errorCount: errors.length,
        errors: errors.slice(0, PROBE_BATCH_SIZE),
      });

      await finalizeProbeRun(database, runId, now(), status, notes);

      return {
        triggered: true,
        status,
        runId,
        sampledRecordCount,
        taskCount,
        probeCount,
        snapshotCount,
        errorCount: errors.length,
        reason,
        notes,
      };
    }

    const { feedbackByKey, qoeByKey } = await loadSnapshotEnrichment(
      database,
      Array.from(buckets.keys()),
      startedAt
    );

    for (const [sourceKey, bucket] of Array.from(buckets.entries())) {
      try {
        await upsertSnapshot(
          database,
          sourceKey,
          bucket,
          sampleWindowKey,
          now(),
          feedbackByKey.get(sourceKey) || [],
          qoeByKey.get(sourceKey) || []
        );
        snapshotCount += 1;
      } catch (error) {
        errors.push(
          error instanceof Error
            ? `${sourceKey}: snapshot failed - ${error.message}`
            : `${sourceKey}: snapshot failed`
        );
      }
    }

    const status: SchedulerStatus =
      snapshotCount === 0
        ? 'failed'
        : errors.length > 0
        ? 'completed_with_errors'
        : 'completed';
    const notes = JSON.stringify({
      sampledRecordCount,
      attemptedSourceKeys,
      taskCount,
      probeCount,
      snapshotCount,
      errorCount: errors.length,
      errors: errors.slice(0, PROBE_BATCH_SIZE),
    });

    await finalizeProbeRun(database, runId, now(), status, notes);

    return {
      triggered: true,
      status,
      runId,
      sampledRecordCount,
      taskCount,
      probeCount,
      snapshotCount,
      errorCount: errors.length,
      notes,
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'source ranking scheduler failed';
    const notes = JSON.stringify({
      sampledRecordCount,
      attemptedSourceKeys,
      taskCount,
      probeCount,
      snapshotCount,
      errorCount: errors.length + 1,
      errors: [...errors.slice(0, PROBE_BATCH_SIZE), message],
    });

    await finalizeProbeRun(database, runId, now(), 'failed', notes);

    return {
      triggered: true,
      status: 'failed',
      runId,
      sampledRecordCount,
      taskCount,
      probeCount,
      snapshotCount,
      errorCount: errors.length + 1,
      reason: message,
      notes,
    };
  }
}
