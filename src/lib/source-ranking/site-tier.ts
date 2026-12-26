import type { ApiSite } from '@/lib/config';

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

interface RawSiteSnapshotRow {
  sourceKey: string;
  finalScore: number;
  successRate: number;
  unavailableRate: number;
  sampleCount: number;
  updatedAt: number;
}

export interface SiteTierScore {
  siteKey: string;
  score: number;
  sampleCount: number;
  unavailableRate: number;
  updatedAt: number;
}

export interface PartitionSitesOptions {
  tier1Limit?: number;
  tier2ChunkSize?: number;
  /** Deterministic bucket index for rotating the Tier-2 exploration slot. Defaults to 0. */
  explorationBucket?: number;
  /** Optional timestamp (ms) used to compute hourly exploration bucket when explorationBucket is omitted. */
  now?: number;
}

export interface PartitionedSitesResult {
  tier1: ApiSite[];
  tier2Chunks: ApiSite[][];
}

export interface ReadSiteTierScoresOptions {
  env?: RuntimeSource;
  windowKey?: string;
  now?: () => number;
  forceRefresh?: boolean;
}

export const DEFAULT_TIER1_LIMIT = 5;
export const MAX_TIER1_LIMIT = 12;
export const DEFAULT_TIER2_CHUNK_SIZE = 15;
export const MAX_TIER2_CHUNK_SIZE = 18;

const SITE_TIER_CACHE_TTL_MS = 5 * 60 * 1000;
const SNAPSHOT_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SNAPSHOT_ROWS = 500;
const DEFAULT_WINDOW_KEY = '24h';
const MIN_UNAVAILABLE_EVIDENCE_SAMPLES = 3;
const SITE_SHRINKAGE_PRIOR_WEIGHT = 2;
const SITE_SHRINKAGE_PRIOR_SCORE = 55;
const SITE_SHRINKAGE_PRIOR_UNAVAILABLE_RATE = 25;
const HOUR_MS = 60 * 60 * 1000;

interface CachedSnapshotRows {
  db: D1DatabaseLike;
  windowKey: string;
  rows: RawSiteSnapshotRow[];
  expiresAt: number;
}

let cachedSnapshotRows: CachedSnapshotRows | null = null;

function isD1DatabaseLike(value: unknown): value is D1DatabaseLike {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof (value as D1DatabaseLike).prepare === 'function'
  );
}

function resolveD1Database(env?: RuntimeSource): D1DatabaseLike | null {
  if (env && isD1DatabaseLike(env.DB)) {
    return env.DB;
  }

  const processEnv = process.env as unknown as RuntimeSource;
  if (isD1DatabaseLike(processEnv.DB)) {
    return processEnv.DB;
  }

  return null;
}

export function invalidateSiteTierCache(): void {
  cachedSnapshotRows = null;
}

/**
 * Safely matches a `source_rank_snapshots.source_key` (typically `<siteKey>-<vodId>`)
 * against known `apiSite.key` values. Checking longest keys first ensures site keys
 * containing hyphens (e.g. `my-site`, `dytt-hd` vs `dytt`) never collide or split wrong.
 */
export function matchSiteKeyFromSourceKey(
  sourceKey: string,
  knownSiteKeysDesc: ReadonlyArray<string>
): string | null {
  if (!sourceKey) return null;

  for (let i = 0; i < knownSiteKeysDesc.length; i += 1) {
    const siteKey = knownSiteKeysDesc[i];
    if (!siteKey) continue;
    if (sourceKey === siteKey || sourceKey.startsWith(`${siteKey}-`)) {
      return siteKey;
    }
  }

  return null;
}

export function aggregateSiteScoresFromSnapshotRows(
  apiSites: ReadonlyArray<Pick<ApiSite, 'key'>>,
  rows: ReadonlyArray<RawSiteSnapshotRow>
): Map<string, SiteTierScore> {
  const result = new Map<string, SiteTierScore>();
  if (apiSites.length === 0 || rows.length === 0) {
    return result;
  }

  const knownSiteKeysDesc = Array.from(
    new Set(apiSites.map((site) => site.key).filter(Boolean))
  ).sort((left, right) => right.length - left.length);

  const buckets = new Map<
    string,
    {
      weightedScoreSum: number;
      weightedUnavailableSum: number;
      totalWeight: number;
      sampleCount: number;
      latestUpdatedAt: number;
    }
  >();

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const matchedSiteKey = matchSiteKeyFromSourceKey(
      row.sourceKey,
      knownSiteKeysDesc
    );
    if (!matchedSiteKey) continue;

    const weight = Math.max(
      1,
      Number.isFinite(row.sampleCount) ? Math.floor(row.sampleCount) : 1
    );
    const finalScore = Number.isFinite(row.finalScore) ? row.finalScore : 0;
    const unavailableRate = Number.isFinite(row.unavailableRate)
      ? row.unavailableRate
      : 0;
    const updatedAt = Number.isFinite(row.updatedAt) ? row.updatedAt : 0;

    const bucket = buckets.get(matchedSiteKey) ?? {
      weightedScoreSum: 0,
      weightedUnavailableSum: 0,
      totalWeight: 0,
      sampleCount: 0,
      latestUpdatedAt: 0,
    };

    bucket.weightedScoreSum += finalScore * weight;
    bucket.weightedUnavailableSum += unavailableRate * weight;
    bucket.totalWeight += weight;
    bucket.sampleCount += weight;
    bucket.latestUpdatedAt = Math.max(bucket.latestUpdatedAt, updatedAt);

    buckets.set(matchedSiteKey, bucket);
  }

  buckets.forEach((bucket, siteKey) => {
    if (bucket.totalWeight <= 0) return;

    // Apply Bayesian shrinkage for low-sample sites (< 3 samples) so 1-2 probe
    // flukes cannot permanently classify a site as 100% unavailable.
    const needsShrinkage =
      bucket.sampleCount < MIN_UNAVAILABLE_EVIDENCE_SAMPLES;
    const score = needsShrinkage
      ? (bucket.weightedScoreSum +
          SITE_SHRINKAGE_PRIOR_SCORE * SITE_SHRINKAGE_PRIOR_WEIGHT) /
        (bucket.totalWeight + SITE_SHRINKAGE_PRIOR_WEIGHT)
      : bucket.weightedScoreSum / bucket.totalWeight;
    const unavailableRate = needsShrinkage
      ? (bucket.weightedUnavailableSum +
          SITE_SHRINKAGE_PRIOR_UNAVAILABLE_RATE * SITE_SHRINKAGE_PRIOR_WEIGHT) /
        (bucket.totalWeight + SITE_SHRINKAGE_PRIOR_WEIGHT)
      : bucket.weightedUnavailableSum / bucket.totalWeight;

    result.set(siteKey, {
      siteKey,
      score: Number(score.toFixed(2)),
      sampleCount: bucket.sampleCount,
      unavailableRate: Number(unavailableRate.toFixed(2)),
      updatedAt: bucket.latestUpdatedAt,
    });
  });

  return result;
}

export async function readSiteTierScores(
  apiSites: ReadonlyArray<Pick<ApiSite, 'key'>>,
  options: ReadSiteTierScoresOptions = {}
): Promise<Map<string, SiteTierScore>> {
  if (apiSites.length === 0) {
    return new Map();
  }

  const db = resolveD1Database(options.env);
  if (!db) {
    return new Map();
  }

  const windowKey = options.windowKey || DEFAULT_WINDOW_KEY;
  const now = options.now ?? Date.now;
  const nowMs = now();

  if (
    !options.forceRefresh &&
    cachedSnapshotRows &&
    cachedSnapshotRows.db === db &&
    cachedSnapshotRows.windowKey === windowKey &&
    nowMs < cachedSnapshotRows.expiresAt
  ) {
    return aggregateSiteScoresFromSnapshotRows(
      apiSites,
      cachedSnapshotRows.rows
    );
  }

  try {
    const cutoffTime = nowMs - SNAPSHOT_LOOKBACK_MS;
    const queryResult = await db
      .prepare(
        `SELECT
           source_key AS sourceKey,
           final_score AS finalScore,
           success_rate AS successRate,
           unavailable_rate AS unavailableRate,
           sample_count AS sampleCount,
           updated_at AS updatedAt
         FROM source_rank_snapshots
         WHERE window_key = ?
           AND updated_at >= ?
         ORDER BY final_score DESC, updated_at DESC
         LIMIT ${MAX_SNAPSHOT_ROWS}`
      )
      .bind(windowKey, cutoffTime)
      .all<RawSiteSnapshotRow>();

    const rows = Array.isArray(queryResult?.results) ? queryResult.results : [];
    cachedSnapshotRows = {
      db,
      windowKey,
      rows,
      expiresAt: nowMs + SITE_TIER_CACHE_TTL_MS,
    };

    return aggregateSiteScoresFromSnapshotRows(apiSites, rows);
  } catch {
    return new Map();
  }
}

type SiteScoreLookupInput =
  | ReadonlyMap<string, SiteTierScore | number>
  | Record<string, SiteTierScore | number>
  | null
  | undefined;

function lookupSiteScore(
  siteScores: SiteScoreLookupInput,
  siteKey: string
): { score: number; unavailableRate: number; sampleCount: number } | null {
  if (!siteScores) return null;

  const entry =
    siteScores instanceof Map
      ? siteScores.get(siteKey)
      : (siteScores as Record<string, SiteTierScore | number>)[siteKey];

  if (entry === undefined || entry === null) {
    return null;
  }

  if (typeof entry === 'number') {
    return Number.isFinite(entry)
      ? {
          score: entry,
          unavailableRate: 0,
          sampleCount: MIN_UNAVAILABLE_EVIDENCE_SAMPLES,
        }
      : null;
  }

  return Number.isFinite(entry.score)
    ? {
        score: entry.score,
        unavailableRate: Number.isFinite(entry.unavailableRate)
          ? entry.unavailableRate
          : 0,
        sampleCount: Number.isFinite(entry.sampleCount)
          ? Math.max(0, Math.floor(entry.sampleCount))
          : 0,
      }
    : null;
}

function clampPartitionInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function resolveExplorationBucket(options: PartitionSitesOptions): number {
  if (
    typeof options.explorationBucket === 'number' &&
    Number.isFinite(options.explorationBucket)
  ) {
    return Math.abs(Math.floor(options.explorationBucket));
  }
  if (typeof options.now === 'number' && Number.isFinite(options.now)) {
    return Math.abs(Math.floor(options.now / HOUR_MS));
  }
  return 0;
}

/**
 * Partitions enabled API sites into Tier-1 fast sites and bounded Tier-2 chunks.
 * Every chunk stays <= 18 sites so each Cloudflare Worker invocation stays well
 * under the Free-tier 50-subrequest limit (<= 20 subrequests/call).
 */
export function partitionSitesForTieredSearch(
  apiSites: ReadonlyArray<ApiSite>,
  siteScores?: SiteScoreLookupInput,
  options: PartitionSitesOptions = {}
): PartitionedSitesResult {
  if (apiSites.length === 0) {
    return { tier1: [], tier2Chunks: [] };
  }

  const tier1Limit = clampPartitionInt(
    options.tier1Limit,
    DEFAULT_TIER1_LIMIT,
    1,
    MAX_TIER1_LIMIT
  );
  const tier2ChunkSize = clampPartitionInt(
    options.tier2ChunkSize,
    DEFAULT_TIER2_CHUNK_SIZE,
    1,
    MAX_TIER2_CHUNK_SIZE
  );

  const ordered = apiSites
    .map((site, originalIndex) => {
      const scoreInfo = lookupSiteScore(siteScores, site.key);
      // 0 = ranked & healthy, 1 = unranked (config order), 2 = confirmed unavailable (>= 3 samples)
      const isConfirmedUnavailable = Boolean(
        scoreInfo &&
          scoreInfo.unavailableRate >= 100 &&
          scoreInfo.sampleCount >= MIN_UNAVAILABLE_EVIDENCE_SAMPLES
      );
      const bucket = !scoreInfo ? 1 : isConfirmedUnavailable ? 2 : 0;

      return {
        site,
        originalIndex,
        bucket,
        score: scoreInfo ? scoreInfo.score : Number.NEGATIVE_INFINITY,
      };
    })
    .sort((left, right) => {
      if (left.bucket !== right.bucket) {
        return left.bucket - right.bucket;
      }
      if (left.bucket !== 1 && left.score !== right.score) {
        return right.score - left.score;
      }
      return left.originalIndex - right.originalIndex;
    });

  let tier1: ApiSite[];
  let remaining: ApiSite[];

  const provenCount = Math.max(0, tier1Limit - 1);
  const coreSlice = ordered.slice(0, provenCount);
  const tailSlice = ordered.slice(provenCount);
  const explorationPool = tailSlice.filter((item) => item.bucket !== 2);
  const hasProvenRankedSites = coreSlice.some((item) => item.bucket === 0);

  if (
    tier1Limit >= 4 &&
    ordered.length > tier1Limit &&
    hasProvenRankedSites &&
    explorationPool.length > 0
  ) {
    const bucket = resolveExplorationBucket(options);
    const explored = explorationPool[bucket % explorationPool.length];
    tier1 = [...coreSlice.map((item) => item.site), explored.site];
    remaining = tailSlice
      .filter((item) => item !== explored)
      .map((item) => item.site);
  } else {
    tier1 = ordered.slice(0, tier1Limit).map((item) => item.site);
    remaining = ordered.slice(tier1Limit).map((item) => item.site);
  }

  const tier2Chunks: ApiSite[][] = [];

  for (let i = 0; i < remaining.length; i += tier2ChunkSize) {
    tier2Chunks.push(remaining.slice(i, i + tier2ChunkSize));
  }

  return {
    tier1,
    tier2Chunks,
  };
}
