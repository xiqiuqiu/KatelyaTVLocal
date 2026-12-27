import { getOptionalRequestContext } from '@cloudflare/next-on-pages';
import { NextResponse } from 'next/server';

import { addCorsHeaders, handleOptionsRequest } from '@/lib/cors';
import { episodeMediaKey } from '@/lib/episode-media-key';
import { getQualityTierRank } from '@/lib/playback-quality-upgrade';
import {
  type SourceProbeOptions,
  probeSourcePlaybackWithCache,
  readCachedSourceProbe,
} from '@/lib/source-preference';
import { formatSourceSpeedKbps } from '@/lib/source-preference-video-info';
import {
  type NetworkRegion,
  getSourceRouteProfile,
  isCfDatacenterGeoBlockStatus,
  normalizeNetworkRegion,
  resolveRequestNetworkRegion,
} from '@/lib/source-ranking/network-region';
import {
  isPlatformProbeFailure,
  persistOfflineProbeResult,
  probePlaybackForRanking,
} from '@/lib/source-ranking/probe';
import { readLatestSourceRanks } from '@/lib/source-ranking/read';
import { getSourceRankingRuntime } from '@/lib/source-ranking/runtime';
import {
  SourcePreferenceRequest,
  SourcePreferenceResponse,
  SourcePreferenceResult,
} from '@/lib/types';

export const runtime = 'edge';

const MAX_SOURCE_PREFERENCE_ITEMS = 40;
const SOURCE_PREFERENCE_CONCURRENCY = 6;
/**
 * 免费版 Workers 每次调用最多 50 次子请求。一条冷探测大约要
 * cache.match + 上游 fetch + cache.put，再加嵌套分片。同一请求只实时探测前 6 条。
 */
const MAX_LIVE_PROBES_PER_REQUEST = 6;
const INITIAL_RANKED_AVAILABILITY_CHECKS = 2;
const MAX_RANKED_AVAILABILITY_CHECKS = 4;
// Leave 200 ms for request/response overhead within the page's 3 s budget.
const STARTUP_PROBE_DEADLINE_MS = 2800;
const FRESH_PROBE_METRICS_LIMIT = 8;
const FRESH_PROBE_METRICS_CONCURRENCY = 2;
const FRESH_PROBE_SPEED_TTL_MS = 6 * 60 * 60 * 1000;
const LOW_DECLARED_QUALITY_MAX_RANK = getQualityTierRank('480p');
const CF_GEOBLOCK_DOWNGRADED_REASON = '服务端节点受限，待本机验证';
type RuntimeSource = Record<string, unknown>;

function mergeQualityLabel(
  liveLabel?: string | null,
  rankedLabel?: string | null
): string | null {
  const normalizedLive = liveLabel?.trim() || null;
  const normalizedRanked = rankedLabel?.trim() || null;

  if (!normalizedLive) {
    return normalizedRanked;
  }
  if (!normalizedRanked) {
    return normalizedLive;
  }

  const liveRank = getQualityTierRank(normalizedLive);
  const rankedRank = getQualityTierRank(normalizedRanked);
  if (liveRank <= LOW_DECLARED_QUALITY_MAX_RANK && rankedRank > liveRank) {
    return normalizedRanked;
  }

  return normalizedLive;
}

function mergeLiveWithRankedResult(
  result: SourcePreferenceResult,
  ranked: SourcePreferenceResult | undefined
): SourcePreferenceResult {
  if (!ranked) {
    return result;
  }

  const hasLiveSpeed =
    Boolean(result.speedLabel) || typeof result.speedKbps === 'number';
  const speedLabel = result.speedLabel || ranked.speedLabel;

  return {
    ...result,
    qualityLabel: mergeQualityLabel(result.qualityLabel, ranked.qualityLabel),
    speedLabel,
    speedSource: hasLiveSpeed
      ? result.speedSource ?? ranked.speedSource
      : ranked.speedSource ?? result.speedSource,
    speedUpdatedAt: result.speedUpdatedAt ?? ranked.speedUpdatedAt,
    speedPending: hasLiveSpeed
      ? result.speedPending ?? ranked.speedPending
      : ranked.speedPending ?? result.speedPending,
    speedKbps: result.speedKbps ?? ranked.speedKbps,
    latencyMs: result.latencyMs ?? ranked.latencyMs,
    pingTimeMs: result.pingTimeMs ?? ranked.pingTimeMs,
    effectiveBitrateKbps:
      result.effectiveBitrateKbps ?? ranked.effectiveBitrateKbps,
    headroomRatio: result.headroomRatio ?? ranked.headroomRatio,
    stabilityScore: result.stabilityScore ?? ranked.stabilityScore,
    updatedAt: result.updatedAt ?? ranked.updatedAt,
    rankScore: ranked.rankScore,
    rankScoreWithoutCron: ranked.rankScoreWithoutCron,
    routeProfile: result.routeProfile ?? ranked.routeProfile,
  };
}
interface FreshProbeEnv {
  DB: {
    prepare: (query: string) => {
      bind: (...values: unknown[]) => {
        run: () => Promise<unknown>;
      };
    };
  };
}

function getStatusPriority(
  result: Pick<SourcePreferenceResult, 'kind' | 'rankScore'>,
  networkRegion?: NetworkRegion
): number {
  switch (result.kind) {
    case 'direct':
      return 0;
    case 'unknown': {
      const hasNonNegativeRank =
        typeof result.rankScore === 'number' &&
        Number.isFinite(result.rankScore) &&
        result.rankScore >= 0;
      return networkRegion === 'cn' && hasNonNegativeRank ? 0 : 1;
    }
    case 'unavailable':
    default:
      return 2;
  }
}

function getRawKindPriority(kind: SourcePreferenceResult['kind']): number {
  switch (kind) {
    case 'direct':
      return 0;
    case 'unknown':
      return 1;
    case 'unavailable':
    default:
      return 2;
  }
}

function sortMergedSourcePreferenceResults(
  results: SourcePreferenceResult[],
  networkRegion?: NetworkRegion
): SourcePreferenceResult[] {
  return [...results].sort((a, b) => {
    const priorityGap =
      getStatusPriority(a, networkRegion) - getStatusPriority(b, networkRegion);
    if (priorityGap !== 0) {
      return priorityGap;
    }

    const rankScoreA =
      typeof a.rankScore === 'number' && Number.isFinite(a.rankScore)
        ? a.rankScore
        : a.kind === 'direct'
        ? 0
        : Number.NEGATIVE_INFINITY;
    const rankScoreB =
      typeof b.rankScore === 'number' && Number.isFinite(b.rankScore)
        ? b.rankScore
        : b.kind === 'direct'
        ? 0
        : Number.NEGATIVE_INFINITY;
    if (rankScoreA !== rankScoreB) {
      return rankScoreB - rankScoreA;
    }

    // Keep 'direct' preferred over 'unknown' on ties.
    const rawKindGap = getRawKindPriority(a.kind) - getRawKindPriority(b.kind);
    if (rawKindGap !== 0) {
      return rawKindGap;
    }

    const pingA = a.pingTimeMs ?? a.probeTimeMs ?? Number.MAX_SAFE_INTEGER;
    const pingB = b.pingTimeMs ?? b.probeTimeMs ?? Number.MAX_SAFE_INTEGER;
    if (pingA !== pingB) {
      return pingA - pingB;
    }

    return a.sourceKey.localeCompare(b.sourceKey);
  });
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>,
  signal?: AbortSignal
): Promise<R[]> {
  if (items.length === 0) return [];

  const results: R[] = new Array(items.length);
  let currentIndex = 0;

  const runWorker = async () => {
    while (currentIndex < items.length && !signal?.aborted) {
      const nextIndex = currentIndex;
      currentIndex += 1;
      results[nextIndex] = await mapper(items[nextIndex]);
    }
  };

  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  return results;
}

async function untilProbeAborts<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
  fallback: T
): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) return fallback;
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<T>((resolve) => {
    onAbort = () => resolve(fallback);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

function getSourceRankingContext() {
  try {
    return getOptionalRequestContext();
  } catch {
    return undefined;
  }
}

export async function OPTIONS() {
  return handleOptionsRequest();
}

interface LiveProbeSessionState {
  probedByMediaKey: Map<string, Promise<SourcePreferenceResult | null>>;
  upstreamProbes: number;
}

async function probeSourcesLive(
  sources: SourcePreferenceRequest['sources'],
  origin: string,
  startup?: Pick<SourceProbeOptions, 'signal' | 'waitUntil'>,
  state: LiveProbeSessionState = {
    probedByMediaKey: new Map(),
    upstreamProbes: 0,
  }
): Promise<{
  results: SourcePreferenceResult[];
  upstreamProbes: number;
}> {
  const { probedByMediaKey } = state;
  const completed: SourcePreferenceResult[] = [];
  let foundDirect: (() => void) | undefined;
  const firstDirect =
    startup &&
    new Promise<void>((resolve) => {
      foundDirect = resolve;
    });
  const probe = async (
    source: SourcePreferenceRequest['sources'][number]
  ): Promise<SourcePreferenceResult | null> => {
    if (!source?.sourceKey) {
      return {
        sourceKey: '',
        kind: 'unavailable',
        reason: '缺少播放源标识',
        rankingSource: 'live',
      };
    }

    if (!source.episodeUrl) {
      return {
        sourceKey: source.sourceKey,
        kind: 'unavailable',
        reason: '该播放源没有可用剧集',
        rankingSource: 'live',
      };
    }

    const mediaKey = episodeMediaKey(source.episodeUrl);
    const shared = probedByMediaKey.get(mediaKey);
    if (shared) {
      const sharedResult = await shared;
      return sharedResult
        ? { ...sharedResult, sourceKey: source.sourceKey }
        : null;
    }

    let resolveProbe: (result: SourcePreferenceResult | null) => void = () =>
      undefined;
    const probePromise = new Promise<SourcePreferenceResult | null>(
      (resolve) => {
        resolveProbe = resolve;
      }
    );
    probedByMediaKey.set(mediaKey, probePromise);

    const reserveUpstreamProbe = () => {
      if (state.upstreamProbes >= MAX_LIVE_PROBES_PER_REQUEST) {
        return false;
      }
      state.upstreamProbes += 1;
      return true;
    };
    const upstreamProbeReserved = reserveUpstreamProbe();

    let probeResult: SourcePreferenceResult | null = null;
    try {
      const cached = await readCachedSourceProbe(source.episodeUrl, origin);
      if (startup?.signal?.aborted) {
        probeResult = null;
      } else if (cached) {
        if (upstreamProbeReserved) {
          state.upstreamProbes -= 1;
        }
        probeResult = {
          sourceKey: source.sourceKey,
          ...cached,
          rankingSource: 'live',
        };
      } else if (!upstreamProbeReserved) {
        probeResult = null;
      } else {
        const probedUpstream = await probeSourcePlaybackWithCache(
          source.episodeUrl,
          origin,
          { skipCacheRead: true, ...startup }
        );
        probeResult = {
          sourceKey: source.sourceKey,
          ...probedUpstream,
          rankingSource: 'live',
        };
      }
    } catch {
      // A platform or transport failure has no verdict about this episode.
    }
    if (
      probeResult &&
      (isPlatformProbeFailure(probeResult) ||
        (probeResult.kind === 'unavailable' &&
          probeResult.upstreamStatus == null))
    )
      probeResult = null;
    if (
      probeResult &&
      probeResult.kind === 'unavailable' &&
      isCfDatacenterGeoBlockStatus(probeResult.upstreamStatus)
    ) {
      probeResult = {
        ...probeResult,
        kind: 'unknown',
        reason: CF_GEOBLOCK_DOWNGRADED_REASON,
      };
    }
    resolveProbe(probeResult);
    return probeResult;
  };
  const probed = mapWithConcurrency(
    sources,
    SOURCE_PREFERENCE_CONCURRENCY,
    async (source) => {
      const result = await probe(source);
      if (startup && !startup.signal?.aborted && result) {
        completed.push(result);
        if (result.kind === 'direct') foundDirect?.();
      }
      return result;
    },
    startup?.signal
  );
  if (startup && firstDirect) {
    await untilProbeAborts(
      Promise.race([probed.then(() => undefined), firstDirect]),
      startup.signal,
      undefined
    );
    return { results: completed.slice(), upstreamProbes: state.upstreamProbes };
  }
  return {
    results: (await probed).filter(
      (result): result is SourcePreferenceResult => result !== null
    ),
    upstreamProbes: state.upstreamProbes,
  };
}

function getFreshProbeEnv(env?: RuntimeSource): FreshProbeEnv | null {
  const db = env?.DB;
  if (
    db &&
    typeof db === 'object' &&
    typeof (db as FreshProbeEnv['DB']).prepare === 'function'
  ) {
    return { DB: db as FreshProbeEnv['DB'] };
  }

  return null;
}

function hasFreshSpeedMetric(
  result: SourcePreferenceResult | undefined,
  now: number
): boolean {
  if (!result) return false;

  const hasSpeed =
    Boolean(result.speedLabel) || typeof result.speedKbps === 'number';
  if (!hasSpeed) return false;

  const updatedAt = result.speedUpdatedAt ?? result.updatedAt;
  if (typeof updatedAt !== 'number') {
    return true;
  }

  return now - updatedAt <= FRESH_PROBE_SPEED_TTL_MS;
}

async function probeFreshMetricsForVisibleSources({
  sources,
  existingResults,
  rankedByKey,
  env,
  origin,
  now,
  upstreamProbesUsed,
}: {
  sources: SourcePreferenceRequest['sources'];
  existingResults: Map<string, SourcePreferenceResult>;
  rankedByKey: Map<string, SourcePreferenceResult>;
  env: RuntimeSource | undefined;
  origin: string;
  now: number;
  upstreamProbesUsed: number;
}): Promise<SourcePreferenceResult[]> {
  const freshProbeEnv = getFreshProbeEnv(env);
  if (!freshProbeEnv) {
    return [];
  }

  const remainingProbeBudget = Math.max(
    0,
    MAX_LIVE_PROBES_PER_REQUEST - upstreamProbesUsed
  );
  const candidates = sources
    .filter(
      (source) =>
        Boolean(source.sourceKey) &&
        Boolean(source.episodeUrl) &&
        !hasFreshSpeedMetric(existingResults.get(source.sourceKey), now) &&
        !hasFreshSpeedMetric(rankedByKey.get(source.sourceKey), now)
    )
    .slice(0, Math.min(FRESH_PROBE_METRICS_LIMIT, remainingProbeBudget));

  return mapWithConcurrency(
    candidates,
    FRESH_PROBE_METRICS_CONCURRENCY,
    async (source): Promise<SourcePreferenceResult | null> => {
      try {
        const result = await probePlaybackForRanking(
          source.episodeUrl as string,
          origin
        );
        if (
          isPlatformProbeFailure(result) ||
          (result.kind === 'unavailable' && result.upstreamStatus == null)
        ) {
          return null;
        }
        const measuredAt = Date.now();

        await persistOfflineProbeResult(
          freshProbeEnv,
          `panel-${measuredAt}`,
          {
            sourceKey: source.sourceKey,
            sourceName: source.sourceName || source.sourceKey,
            titleSample: source.titleSample || '',
            episodeUrl: source.episodeUrl as string,
          },
          result,
          measuredAt
        );

        const existing = existingResults.get(source.sourceKey);
        const ranked = rankedByKey.get(source.sourceKey);
        const speedLabel = formatSourceSpeedKbps(result.firstSegmentSpeedKbps);
        const resolvedSpeedLabel =
          speedLabel || existing?.speedLabel || ranked?.speedLabel || null;
        const baselineQualityLabel = mergeQualityLabel(
          existing?.qualityLabel,
          ranked?.qualityLabel
        );

        const isCfGeoBlocked =
          result.kind === 'unavailable' &&
          isCfDatacenterGeoBlockStatus(result.upstreamStatus);
        const resolvedKind: SourcePreferenceResult['kind'] = isCfGeoBlocked
          ? 'unknown'
          : result.kind;
        const resolvedReason = isCfGeoBlocked
          ? CF_GEOBLOCK_DOWNGRADED_REASON
          : result.reason || existing?.reason;

        return {
          ...(existing || {}),
          sourceKey: source.sourceKey,
          kind: resolvedKind,
          reason: resolvedReason,
          domain: result.domain || existing?.domain || null,
          upstreamStatus: result.upstreamStatus,
          probeTimeMs: result.probeTimeMs ?? existing?.probeTimeMs,
          qualityLabel: mergeQualityLabel(
            result.resolutionLabel,
            baselineQualityLabel
          ),
          speedLabel: resolvedSpeedLabel,
          speedSource: speedLabel
            ? 'backend'
            : existing?.speedSource || ranked?.speedSource || 'none',
          speedUpdatedAt: speedLabel
            ? measuredAt
            : existing?.speedUpdatedAt ?? ranked?.speedUpdatedAt,
          speedPending: speedLabel
            ? false
            : existing?.speedPending ??
              ranked?.speedPending ??
              !resolvedSpeedLabel,
          pingTimeMs:
            result.firstSegmentLatencyMs ??
            existing?.pingTimeMs ??
            ranked?.pingTimeMs ??
            result.probeTimeMs ??
            null,
          latencyMs:
            result.firstSegmentLatencyMs ??
            existing?.latencyMs ??
            ranked?.latencyMs ??
            null,
          speedKbps:
            result.firstSegmentSpeedKbps ??
            existing?.speedKbps ??
            ranked?.speedKbps ??
            null,
          effectiveBitrateKbps:
            result.effectiveBitrateKbps ??
            existing?.effectiveBitrateKbps ??
            ranked?.effectiveBitrateKbps ??
            null,
          headroomRatio:
            result.headroomRatio ??
            existing?.headroomRatio ??
            ranked?.headroomRatio ??
            undefined,
          stabilityScore: existing?.stabilityScore ?? ranked?.stabilityScore,
          updatedAt: Math.max(
            existing?.updatedAt || 0,
            ranked?.updatedAt || 0,
            measuredAt
          ),
          rankingSource: existing?.rankingSource || 'd1',
          rankScore: existing?.rankScore ?? ranked?.rankScore,
          rankScoreWithoutCron:
            existing?.rankScoreWithoutCron ?? ranked?.rankScoreWithoutCron,
        };
      } catch {
        return null;
      }
    }
  ).then((results) =>
    results.filter(
      (result): result is SourcePreferenceResult => result !== null
    )
  );
}

export async function POST(request: Request) {
  let payload: SourcePreferenceRequest | null = null;

  try {
    payload = (await request.json()) as SourcePreferenceRequest;
  } catch {
    const response = NextResponse.json(
      { error: 'Invalid JSON payload' },
      { status: 400 }
    );
    return addCorsHeaders(response);
  }

  if (!payload?.sources || !Array.isArray(payload.sources)) {
    const response = NextResponse.json(
      { error: 'Missing sources payload' },
      { status: 400 }
    );
    return addCorsHeaders(response);
  }

  if (payload.sources.length > MAX_SOURCE_PREFERENCE_ITEMS) {
    const response = NextResponse.json(
      { error: `Too many sources, max is ${MAX_SOURCE_PREFERENCE_ITEMS}` },
      { status: 400 }
    );
    return addCorsHeaders(response);
  }

  const requestUrl = new URL(request.url);
  const origin = request.headers.get('origin') || requestUrl.origin;
  const startup =
    payload.startupProbe === true && !payload.includeFreshProbeMetrics
      ? new AbortController()
      : undefined;
  const abortStartup = () => startup?.abort();
  const timer = startup
    ? setTimeout(abortStartup, STARTUP_PROBE_DEADLINE_MS)
    : undefined;
  if (startup) {
    if (request.signal?.aborted) abortStartup();
    else
      request.signal?.addEventListener('abort', abortStartup, { once: true });
  }
  try {
    const responseBody = await buildSourcePreferenceResponse(
      request,
      payload,
      origin,
      startup
    );
    return addCorsHeaders(NextResponse.json(responseBody, { status: 200 }));
  } finally {
    if (startup) {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', abortStartup);
      abortStartup();
    }
  }
}

async function buildSourcePreferenceResponse(
  request: Request,
  payload: SourcePreferenceRequest,
  origin: string,
  startup: AbortController | undefined
): Promise<SourcePreferenceResponse> {
  const context = getSourceRankingContext();
  const rankingEnv = context?.env as RuntimeSource | undefined;
  const contextCf = context?.cf as { country?: unknown } | undefined;
  const regionRequest =
    !(request as { cf?: { country?: unknown } }).cf?.country &&
    contextCf?.country
      ? ({ cf: contextCf, headers: request.headers } as unknown as Request)
      : request;
  const networkRegion = resolveRequestNetworkRegion(
    regionRequest,
    normalizeNetworkRegion(payload.networkRegion)
  );
  const runtime = getSourceRankingRuntime(
    rankingEnv || (process.env as unknown as RuntimeSource)
  );
  const validSourceKeys = payload.sources
    .map((source) => source.sourceKey)
    .filter(Boolean);
  const rankedResults =
    runtime.enabled && runtime.hasD1 && !startup?.signal.aborted
      ? await untilProbeAborts(
          readLatestSourceRanks(
            rankingEnv,
            validSourceKeys,
            '24h',
            Date.now(),
            { networkRegion }
          ).catch(() => []),
          startup?.signal,
          []
        )
      : [];

  const rankedByKey = new Map(
    rankedResults.map((result) => [result.sourceKey, result])
  );
  const missingSources = payload.sources.filter(
    (source) => source.sourceKey && !rankedByKey.has(source.sourceKey)
  );
  const primaryRankedMediaKeys = new Set<string>();
  const fallbackRankedMediaKeys = new Set<string>();
  if (payload.checkRankedAvailability !== false) {
    for (const source of payload.sources
      .filter(
        (source) => source.episodeUrl && rankedByKey.has(source.sourceKey)
      )
      .sort(
        (a, b) =>
          (rankedByKey.get(b.sourceKey)?.rankScore ?? 0) -
          (rankedByKey.get(a.sourceKey)?.rankScore ?? 0)
      )) {
      if (!source.episodeUrl) continue;
      const mediaKey = episodeMediaKey(source.episodeUrl);
      if (
        primaryRankedMediaKeys.has(mediaKey) ||
        fallbackRankedMediaKeys.has(mediaKey)
      ) {
        continue;
      }
      if (primaryRankedMediaKeys.size < INITIAL_RANKED_AVAILABILITY_CHECKS) {
        primaryRankedMediaKeys.add(mediaKey);
      } else if (
        primaryRankedMediaKeys.size + fallbackRankedMediaKeys.size <
        MAX_RANKED_AVAILABILITY_CHECKS
      ) {
        fallbackRankedMediaKeys.add(mediaKey);
      } else {
        break;
      }
    }
  }
  const rankedCandidates = payload.sources.filter(
    (source) =>
      source.episodeUrl &&
      primaryRankedMediaKeys.has(episodeMediaKey(source.episodeUrl)) &&
      rankedByKey.has(source.sourceKey)
  );
  const fallbackRankedCandidates = payload.sources.filter(
    (source) =>
      source.episodeUrl &&
      fallbackRankedMediaKeys.has(episodeMediaKey(source.episodeUrl)) &&
      rankedByKey.has(source.sourceKey)
  );
  const allowLiveProbeFallback =
    payload.allowLiveProbeFallback ?? runtime.fallbackToLive;
  const startupProbeOptions = startup
    ? {
        signal: startup.signal,
        waitUntil: (work: Promise<unknown>) => context?.ctx?.waitUntil?.(work),
      }
    : undefined;
  const probeState: LiveProbeSessionState = {
    probedByMediaKey: new Map(),
    upstreamProbes: 0,
  };
  const liveProbe =
    allowLiveProbeFallback && !startup?.signal.aborted
      ? await probeSourcesLive(
          [...rankedCandidates, ...missingSources],
          origin,
          startupProbeOptions,
          probeState
        )
      : { results: [], upstreamProbes: 0 };
  let liveResults = liveProbe.results;
  let totalUpstreamProbes = liveProbe.upstreamProbes;

  // When top-2 ranked checks fail to find a playable direct source, check up
  // to 2 more distinct ranked media keys (total 4) within the remaining budget
  // so warm-cache Episode 2+ doesn't collapse to all `unknown`.
  const hasDirectLiveResult = liveResults.some(
    (result) => result.kind === 'direct'
  );
  if (
    allowLiveProbeFallback &&
    !hasDirectLiveResult &&
    fallbackRankedCandidates.length > 0 &&
    !startup?.signal.aborted &&
    probeState.upstreamProbes < MAX_LIVE_PROBES_PER_REQUEST
  ) {
    const fallbackProbe = await probeSourcesLive(
      fallbackRankedCandidates,
      origin,
      startupProbeOptions,
      probeState
    );
    liveResults = [...liveResults, ...fallbackProbe.results];
    totalUpstreamProbes = fallbackProbe.upstreamProbes;
  }

  const resultMap = new Map<string, SourcePreferenceResult>();
  rankedResults.forEach((result) => {
    if (result.sourceKey) {
      // Preserve proven dead/evicted verdicts (negative rankScore from real
      // bucket eviction or dead-domain penalty); ordinary historical ranks
      // downgrade to 'unknown' until episode + Origin is verified.
      const keepUnavailable =
        result.kind === 'unavailable' &&
        typeof result.rankScore === 'number' &&
        Number.isFinite(result.rankScore) &&
        result.rankScore < 0;
      resultMap.set(result.sourceKey, {
        ...result,
        kind: keepUnavailable ? 'unavailable' : 'unknown',
        reason: keepUnavailable ? result.reason : undefined,
      });
    }
  });
  liveResults.forEach((result) => {
    if (result.sourceKey) {
      const merged = mergeLiveWithRankedResult(
        result,
        rankedByKey.get(result.sourceKey)
      );
      resultMap.set(result.sourceKey, {
        ...merged,
        routeProfile:
          merged.routeProfile ??
          getSourceRouteProfile(merged.sourceKey, merged.domain),
      });
    }
  });

  if (payload.includeFreshProbeMetrics && runtime.enabled && runtime.hasD1) {
    const freshMetricResults = await probeFreshMetricsForVisibleSources({
      sources: payload.sources,
      existingResults: resultMap,
      rankedByKey,
      env: rankingEnv,
      origin,
      now: Date.now(),
      upstreamProbesUsed: totalUpstreamProbes,
    });

    freshMetricResults.forEach((result) => {
      if (result.sourceKey) {
        resultMap.set(result.sourceKey, result);
      }
    });
  }

  const orderedResults = sortMergedSourcePreferenceResults(
    Array.from(resultMap.values()),
    networkRegion
  );
  const rankingSource =
    rankedResults.length > 0 && liveResults.length > 0
      ? 'mixed'
      : rankedResults.length > 0
      ? 'd1'
      : liveResults.length > 0
      ? 'live'
      : runtime.enabled && runtime.hasD1
      ? 'd1'
      : 'live';

  return {
    orderedSourceKeys: orderedResults.map((result) => result.sourceKey),
    results: orderedResults,
    generatedAt: Date.now(),
    rankingSource,
    confidence: rankedResults.length > 0 ? 'medium' : 'low',
    networkRegion,
  };
}
