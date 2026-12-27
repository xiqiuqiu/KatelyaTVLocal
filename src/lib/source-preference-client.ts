import {
  type LocalNetworkRegion,
  applyLocalDomainPreferenceOrdering,
  inferLocalMediaNetworkRegion,
} from './local-media-route-memory';
import {
  SourcePreferenceRequest,
  SourcePreferenceResponse,
  SourcePreferenceResult,
} from './types';

const DEFAULT_SOURCE_PREFERENCE_BATCH_SIZE = 6;

type Fetcher = typeof fetch;

type RegionalSourcePreferenceResponse = SourcePreferenceResponse & {
  networkRegion?: LocalNetworkRegion;
};

export interface FetchSourcePreferencesOptions {
  allowLiveProbeFallback?: boolean;
  includeFreshProbeMetrics?: boolean;
  networkRegion?: LocalNetworkRegion | null;
  fetcher?: Fetcher;
  batchSize?: number;
  endpoint?: string;
  signal?: AbortSignal;
  background?: boolean;
  startupProbe?: boolean;
  /** Called with the merged results so far after each successful batch. */
  onBatch?: (response: SourcePreferenceResponse) => void;
  /** Optional gate invoked before each batch (e.g. defer background batches during critical playback windows). */
  waitBeforeBatch?: (batchIndex: number, signal?: AbortSignal) => Promise<void>;
}

function getRankingSource(
  responses: SourcePreferenceResponse[]
): SourcePreferenceResponse['rankingSource'] {
  const sources = new Set(responses.map((response) => response.rankingSource));
  if (sources.has('mixed')) {
    return 'mixed';
  }

  if (sources.has('d1') && sources.has('live')) {
    return 'mixed';
  }

  if (sources.has('d1')) {
    return 'd1';
  }

  return 'live';
}

function getResponseNetworkRegion(
  responses: RegionalSourcePreferenceResponse[]
): LocalNetworkRegion | null {
  for (let i = responses.length - 1; i >= 0; i -= 1) {
    const region = responses[i]?.networkRegion;
    if (region === 'cn' || region === 'overseas') {
      return region;
    }
  }
  return null;
}

export async function fetchSourcePreferencesInBatches(
  sources: SourcePreferenceRequest['sources'],
  options: FetchSourcePreferencesOptions = {}
): Promise<SourcePreferenceResponse> {
  const fetcher = options.fetcher || fetch;
  const endpoint = options.endpoint || '/api/source-preference';
  const batchSize = Math.max(
    1,
    Math.floor(options.batchSize || DEFAULT_SOURCE_PREFERENCE_BATCH_SIZE)
  );
  const inferredRegion =
    options.networkRegion ?? inferLocalMediaNetworkRegion();
  const sourceUrlMap = new Map<string, string>();
  sources.forEach((source) => {
    if (source.sourceKey && source.episodeUrl) {
      sourceUrlMap.set(source.sourceKey, source.episodeUrl);
    }
  });
  const responses: RegionalSourcePreferenceResponse[] = [];

  const mergedResponse = (): SourcePreferenceResponse => {
    const resultMap = new Map<string, SourcePreferenceResult>();
    responses.forEach((response) => {
      response.results.forEach((result) => {
        if (
          result.sourceKey &&
          (result.kind === 'direct' ||
            result.kind === 'unknown' ||
            result.kind === 'unavailable')
        ) {
          resultMap.set(result.sourceKey, result);
        }
      });
    });
    const responseNetworkRegion = getResponseNetworkRegion(responses);
    const orderedResults = applyLocalDomainPreferenceOrdering(
      Array.from(resultMap.values()),
      {
        networkRegion: inferredRegion ?? responseNetworkRegion,
        resolveDomain: (item) => sourceUrlMap.get(item.sourceKey),
      }
    );
    const merged: RegionalSourcePreferenceResponse = {
      orderedSourceKeys: orderedResults.map((result) => result.sourceKey),
      results: orderedResults,
      generatedAt: Date.now(),
      rankingSource: getRankingSource(responses),
      confidence: responses.some((response) => response.confidence === 'medium')
        ? 'medium'
        : 'low',
      ...(responseNetworkRegion
        ? { networkRegion: responseNetworkRegion }
        : {}),
    };
    return merged;
  };

  for (
    let start = 0, batchIndex = 0;
    start < sources.length;
    start += batchSize, batchIndex += 1
  ) {
    if (options.signal?.aborted) {
      break;
    }
    if (options.waitBeforeBatch) {
      await options.waitBeforeBatch(batchIndex, options.signal);
      if (options.signal?.aborted) {
        break;
      }
    }
    const batch = sources.slice(start, start + batchSize);
    const hasVerifiedCandidate =
      options.startupProbe &&
      responses.some((response) =>
        response.results.some((result) => result.kind === 'direct')
      );
    const checksStartupAvailability =
      options.startupProbe && !options.background && !hasVerifiedCandidate;
    let response: Response;
    try {
      response = await fetcher(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        cache: 'no-store',
        ...(options.background || hasVerifiedCandidate
          ? { priority: 'low' }
          : {}),
        signal: options.signal,
        body: JSON.stringify({
          sources: batch,
          ...(inferredRegion ? { networkRegion: inferredRegion } : {}),
          ...(checksStartupAvailability ? { startupProbe: true } : {}),
          ...(start > 0 &&
          !checksStartupAvailability &&
          options.allowLiveProbeFallback !== false
            ? { checkRankedAvailability: false }
            : {}),
          ...(options.allowLiveProbeFallback === undefined
            ? {}
            : { allowLiveProbeFallback: options.allowLiveProbeFallback }),
          ...(options.includeFreshProbeMetrics === undefined
            ? {}
            : { includeFreshProbeMetrics: options.includeFreshProbeMetrics }),
        }),
      });
    } catch (error) {
      if (options.signal?.aborted) {
        break;
      }
      throw error;
    }

    if (!response.ok) {
      continue;
    }

    responses.push((await response.json()) as RegionalSourcePreferenceResponse);
    options.onBatch?.(mergedResponse());
  }

  if (responses.length === 0) {
    throw new Error('批量探测失败');
  }

  return mergedResponse();
}
