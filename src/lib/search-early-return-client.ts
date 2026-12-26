import { normalizeSourceQuery, SOURCE_DATA_VERSION } from '@/lib/source-query';
import type { SearchResult } from '@/lib/types';

export const DEFAULT_TIER2_CLIENT_CHUNK_SIZE = 15;
const MAX_TIER2_CLIENT_CHUNK_SIZE = 18;

export interface TieredSearchTier1Response {
  results: SearchResult[];
  tier1SiteKeys: string[];
  remainingSiteKeys: string[];
  tier2ChunkSize: number;
  totalSites: number;
  timedOut: boolean;
  cacheStatus: string;
}

export type Tier2NdjsonEvent =
  | {
      type: 'batch';
      siteKeys: string[];
      results: SearchResult[];
    }
  | {
      type: 'done';
      completedSiteKeys: string[];
      totalResults: number;
    };

export interface TieredSearchBatchMeta {
  phase: 'tier1' | 'tier2';
  done: boolean;
  addedResults: SearchResult[];
  mergedResults: SearchResult[];
  tier1TimedOut?: boolean;
  tier1CacheStatus?: string;
  siteKeys?: string[];
}

export interface TieredSearchCompleteMeta {
  mergedResults: SearchResult[];
  tier1SiteKeys: string[];
  completedTier2SiteKeys: string[];
  totalSites: number;
  aborted: boolean;
  tier2Error?: Error;
}

export interface RunTieredColdStartSearchOptions {
  query: string;
  sourceDataVersion?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  tier1Limit?: number;
  tier1DeadlineMs?: number;
  tier2MaxPages?: number;
  waitForBackgroundWindow?: (signal?: AbortSignal) => Promise<void>;
  hasSufficientCandidate?: (mergedResults: SearchResult[]) => boolean;
  onResultsBatch?: (
    results: SearchResult[],
    meta: TieredSearchBatchMeta
  ) => void;
  onComplete?: (meta: TieredSearchCompleteMeta) => void;
}

export interface TieredColdStartSearchHandle {
  tier1Results: SearchResult[];
  tier1SiteKeys: string[];
  remainingSiteKeys: string[];
  tier2ChunkSize: number;
  totalSites: number;
  tier1TimedOut: boolean;
  tier1CacheStatus: string;
  backgroundCompletion: Promise<TieredSearchCompleteMeta>;
}

function createAbortError(message = 'Search aborted'): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, 'AbortError');
  }
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export function buildTieredSearchTier1Url(options: {
  query: string;
  sourceDataVersion?: string;
  limit?: number;
  deadlineMs?: number;
}): string {
  const normalizedQuery = normalizeSourceQuery(options.query);
  const version = options.sourceDataVersion || SOURCE_DATA_VERSION;
  const params = new URLSearchParams();
  params.set('q', normalizedQuery);
  params.set('tier', '1');
  params.set('v', version);
  if (typeof options.limit === 'number' && Number.isFinite(options.limit)) {
    params.set('limit', String(Math.floor(options.limit)));
  }
  if (
    typeof options.deadlineMs === 'number' &&
    Number.isFinite(options.deadlineMs)
  ) {
    params.set('deadlineMs', String(Math.floor(options.deadlineMs)));
  }
  return `/api/search/tiered?${params.toString()}`;
}

export function buildTieredSearchTier2Url(options: {
  query: string;
  siteKeys: ReadonlyArray<string>;
  sourceDataVersion?: string;
  maxPages?: number;
  stream?: boolean;
}): string {
  const normalizedQuery = normalizeSourceQuery(options.query);
  const version = options.sourceDataVersion || SOURCE_DATA_VERSION;
  const params = new URLSearchParams();
  params.set('q', normalizedQuery);
  params.set('tier', '2');
  params.set('sites', options.siteKeys.join(','));
  params.set('stream', options.stream === false ? '0' : '1');
  params.set('v', version);
  if (
    typeof options.maxPages === 'number' &&
    Number.isFinite(options.maxPages)
  ) {
    params.set('maxPages', String(Math.floor(options.maxPages)));
  }
  return `/api/search/tiered?${params.toString()}`;
}

export function getSearchResultIdentityKey(
  item: Pick<SearchResult, 'source' | 'id'>
): string {
  return `${item.source}-${item.id}`;
}

/**
 * Deduplicates incoming results by `${source}-${id}` and appends unique entries
 * to `mergedResults` without mutating any item's `episodes` array (ADR 0009).
 */
export function dedupeAndAppendSearchResults(
  mergedResults: SearchResult[],
  incoming: ReadonlyArray<SearchResult>,
  seenKeys: Set<string>
): SearchResult[] {
  const added: SearchResult[] = [];

  for (let i = 0; i < incoming.length; i += 1) {
    const item = incoming[i];
    if (!item || typeof item.source !== 'string' || item.id === undefined) {
      continue;
    }
    const key = getSearchResultIdentityKey(item);
    if (seenKeys.has(key)) {
      continue;
    }
    seenKeys.add(key);
    mergedResults.push(item);
    added.push(item);
  }

  return added;
}

export function chunkSiteKeys(
  siteKeys: ReadonlyArray<string>,
  chunkSize = DEFAULT_TIER2_CLIENT_CHUNK_SIZE
): string[][] {
  if (siteKeys.length === 0) return [];
  const normalizedSize = Math.max(
    1,
    Math.min(
      MAX_TIER2_CLIENT_CHUNK_SIZE,
      Number.isFinite(chunkSize)
        ? Math.floor(chunkSize)
        : DEFAULT_TIER2_CLIENT_CHUNK_SIZE
    )
  );
  const chunks: string[][] = [];
  for (let i = 0; i < siteKeys.length; i += normalizedSize) {
    chunks.push(siteKeys.slice(i, i + normalizedSize));
  }
  return chunks;
}

export function parseTier2NdjsonLine(line: string): Tier2NdjsonEvent | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  try {
    const parsed = JSON.parse(trimmed) as Partial<Tier2NdjsonEvent>;
    if (parsed.type === 'batch' && Array.isArray(parsed.results)) {
      return {
        type: 'batch',
        siteKeys: Array.isArray(parsed.siteKeys) ? parsed.siteKeys : [],
        results: parsed.results,
      };
    }
    if (parsed.type === 'done') {
      return {
        type: 'done',
        completedSiteKeys: Array.isArray(parsed.completedSiteKeys)
          ? parsed.completedSiteKeys
          : [],
        totalResults:
          typeof parsed.totalResults === 'number' ? parsed.totalResults : 0,
      };
    }
    return null;
  } catch {
    return null;
  }
}

async function consumeTier2Response(
  response: Response,
  signal: AbortSignal | undefined,
  onEvent: (event: Tier2NdjsonEvent) => void
): Promise<void> {
  const contentType = (
    response.headers?.get?.('content-type') || ''
  ).toLowerCase();
  const isNdjsonContentType =
    contentType.includes('application/x-ndjson') ||
    contentType.includes('application/ndjson');
  const reader = response.body?.getReader?.();

  if (isNdjsonContentType && reader) {
    const decoder = new TextDecoder();
    let buffer = '';

    const onAbort = () => {
      void reader.cancel().catch(() => undefined);
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    try {
      let streamDone = false;
      while (!streamDone) {
        if (signal?.aborted) {
          return;
        }
        const { done, value } = await reader.read();
        if (done) {
          streamDone = true;
          break;
        }
        if (value) {
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (let i = 0; i < lines.length; i += 1) {
            if (signal?.aborted) return;
            const event = parseTier2NdjsonLine(lines[i]);
            if (event) {
              onEvent(event);
            }
          }
        }
      }

      if (!signal?.aborted) {
        buffer += decoder.decode();
        const trailingLines = buffer.split('\n');
        for (let i = 0; i < trailingLines.length; i += 1) {
          const event = parseTier2NdjsonLine(trailingLines[i]);
          if (event) {
            onEvent(event);
          }
        }
      }
    } finally {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      try {
        reader.releaseLock();
      } catch {
        // Ignore if reader already released or locked
      }
    }
    return;
  }

  // Graceful fallback: plain JSON response or non-streaming NDJSON text payload.
  if (typeof response.text === 'function') {
    const rawText = await response.text();
    if (signal?.aborted || !rawText.trim()) return;

    if (isNdjsonContentType) {
      const lines = rawText.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        if (signal?.aborted) return;
        const event = parseTier2NdjsonLine(lines[i]);
        if (event) {
          onEvent(event);
        }
      }
      return;
    }

    try {
      const parsed = JSON.parse(rawText) as {
        results?: SearchResult[];
        completedSiteKeys?: string[];
      };
      if (Array.isArray(parsed?.results)) {
        const siteKeys = Array.isArray(parsed.completedSiteKeys)
          ? parsed.completedSiteKeys
          : [];
        if (parsed.results.length > 0) {
          onEvent({
            type: 'batch',
            siteKeys,
            results: parsed.results,
          });
        }
        onEvent({
          type: 'done',
          completedSiteKeys: siteKeys,
          totalResults: parsed.results.length,
        });
        return;
      }
    } catch {
      // Fallback: attempt line-by-line NDJSON parse if text had multiple JSON lines.
      const lines = rawText.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        if (signal?.aborted) return;
        const event = parseTier2NdjsonLine(lines[i]);
        if (event) {
          onEvent(event);
        }
      }
    }
    return;
  }

  if (typeof response.json === 'function') {
    const parsed = (await response.json()) as {
      results?: SearchResult[];
      completedSiteKeys?: string[];
    };
    if (signal?.aborted) return;
    if (Array.isArray(parsed?.results)) {
      const siteKeys = Array.isArray(parsed.completedSiteKeys)
        ? parsed.completedSiteKeys
        : [];
      if (parsed.results.length > 0) {
        onEvent({
          type: 'batch',
          siteKeys,
          results: parsed.results,
        });
      }
      onEvent({
        type: 'done',
        completedSiteKeys: siteKeys,
        totalResults: parsed.results.length,
      });
    }
  }
}

export async function runTieredColdStartSearch(
  options: RunTieredColdStartSearchOptions
): Promise<TieredColdStartSearchHandle> {
  const {
    query,
    sourceDataVersion = SOURCE_DATA_VERSION,
    signal,
    fetchImpl = fetch,
    tier1Limit,
    tier1DeadlineMs,
    tier2MaxPages,
    waitForBackgroundWindow,
    hasSufficientCandidate,
    onResultsBatch,
    onComplete,
  } = options;

  const normalizedQuery = normalizeSourceQuery(query);
  if (signal?.aborted) {
    throw createAbortError();
  }

  if (!normalizedQuery) {
    const emptyComplete: TieredSearchCompleteMeta = {
      mergedResults: [],
      tier1SiteKeys: [],
      completedTier2SiteKeys: [],
      totalSites: 0,
      aborted: false,
    };
    onResultsBatch?.([], {
      phase: 'tier1',
      done: true,
      addedResults: [],
      mergedResults: [],
      tier1TimedOut: false,
      tier1CacheStatus: 'bypass',
      siteKeys: [],
    });
    onComplete?.(emptyComplete);

    return {
      tier1Results: [],
      tier1SiteKeys: [],
      remainingSiteKeys: [],
      tier2ChunkSize: DEFAULT_TIER2_CLIENT_CHUNK_SIZE,
      totalSites: 0,
      tier1TimedOut: false,
      tier1CacheStatus: 'bypass',
      backgroundCompletion: Promise.resolve(emptyComplete),
    };
  }

  const tier1Url = buildTieredSearchTier1Url({
    query: normalizedQuery,
    sourceDataVersion,
    limit: tier1Limit,
    deadlineMs: tier1DeadlineMs,
  });

  const tier1Response = await fetchImpl(tier1Url, {
    cache: 'no-store',
    signal,
  });

  if (!tier1Response.ok) {
    throw new Error(`Tier-1 search failed: ${tier1Response.status}`);
  }

  const tier1Data =
    (await tier1Response.json()) as Partial<TieredSearchTier1Response>;

  if (signal?.aborted) {
    throw createAbortError();
  }

  const mergedResults: SearchResult[] = [];
  const seenKeys = new Set<string>();
  const tier1Results = dedupeAndAppendSearchResults(
    mergedResults,
    Array.isArray(tier1Data.results) ? tier1Data.results : [],
    seenKeys
  );
  const tier1SiteKeys = Array.isArray(tier1Data.tier1SiteKeys)
    ? tier1Data.tier1SiteKeys
    : [];
  const remainingSiteKeys = Array.isArray(tier1Data.remainingSiteKeys)
    ? tier1Data.remainingSiteKeys
    : [];
  const tier2ChunkSize =
    typeof tier1Data.tier2ChunkSize === 'number' &&
    Number.isFinite(tier1Data.tier2ChunkSize)
      ? Math.max(
          1,
          Math.min(
            MAX_TIER2_CLIENT_CHUNK_SIZE,
            Math.floor(tier1Data.tier2ChunkSize)
          )
        )
      : DEFAULT_TIER2_CLIENT_CHUNK_SIZE;
  const totalSites =
    typeof tier1Data.totalSites === 'number' &&
    Number.isFinite(tier1Data.totalSites)
      ? tier1Data.totalSites
      : tier1SiteKeys.length + remainingSiteKeys.length;
  const tier1TimedOut = Boolean(tier1Data.timedOut);
  const tier1CacheStatus = tier1Data.cacheStatus || 'miss';

  const tier1Done = remainingSiteKeys.length === 0;
  onResultsBatch?.(tier1Results, {
    phase: 'tier1',
    done: tier1Done,
    addedResults: tier1Results,
    mergedResults: [...mergedResults],
    tier1TimedOut,
    tier1CacheStatus,
    siteKeys: tier1SiteKeys,
  });

  if (tier1Done) {
    const completeMeta: TieredSearchCompleteMeta = {
      mergedResults: [...mergedResults],
      tier1SiteKeys,
      completedTier2SiteKeys: [],
      totalSites,
      aborted: false,
    };
    onComplete?.(completeMeta);

    return {
      tier1Results,
      tier1SiteKeys,
      remainingSiteKeys,
      tier2ChunkSize,
      totalSites,
      tier1TimedOut,
      tier1CacheStatus,
      backgroundCompletion: Promise.resolve(completeMeta),
    };
  }

  const chunks = chunkSiteKeys(remainingSiteKeys, tier2ChunkSize);
  const completedTier2SiteKeys: string[] = [];

  const backgroundCompletion = (async (): Promise<TieredSearchCompleteMeta> => {
    let tier2Error: Error | undefined;

    try {
      for (let i = 0; i < chunks.length; i += 1) {
        if (signal?.aborted) {
          const abortedMeta: TieredSearchCompleteMeta = {
            mergedResults: [...mergedResults],
            tier1SiteKeys,
            completedTier2SiteKeys: [...completedTier2SiteKeys],
            totalSites,
            aborted: true,
          };
          onComplete?.(abortedMeta);
          return abortedMeta;
        }

        const hasSufficient = hasSufficientCandidate
          ? hasSufficientCandidate([...mergedResults])
          : false;

        if (hasSufficient && waitForBackgroundWindow) {
          await waitForBackgroundWindow(signal);
          if (signal?.aborted) {
            const abortedMeta: TieredSearchCompleteMeta = {
              mergedResults: [...mergedResults],
              tier1SiteKeys,
              completedTier2SiteKeys: [...completedTier2SiteKeys],
              totalSites,
              aborted: true,
            };
            onComplete?.(abortedMeta);
            return abortedMeta;
          }
        }

        const chunk = chunks[i];
        const tier2Url = buildTieredSearchTier2Url({
          query: normalizedQuery,
          siteKeys: chunk,
          sourceDataVersion,
          maxPages: tier2MaxPages,
          stream: true,
        });

        const tier2Response = await fetchImpl(tier2Url, {
          cache: 'no-store',
          signal,
        });

        if (!tier2Response.ok) {
          tier2Error = new Error(
            `Tier-2 search failed: ${tier2Response.status}`
          );
          continue;
        }

        await consumeTier2Response(tier2Response, signal, (event) => {
          if (signal?.aborted) return;

          if (event.type === 'batch') {
            const added = dedupeAndAppendSearchResults(
              mergedResults,
              event.results,
              seenKeys
            );
            if (added.length > 0) {
              onResultsBatch?.(added, {
                phase: 'tier2',
                done: false,
                addedResults: added,
                mergedResults: [...mergedResults],
                siteKeys: event.siteKeys,
              });
            }
          } else if (event.type === 'done') {
            for (let k = 0; k < event.completedSiteKeys.length; k += 1) {
              completedTier2SiteKeys.push(event.completedSiteKeys[k]);
            }
          }
        });
      }
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) {
        const abortedMeta: TieredSearchCompleteMeta = {
          mergedResults: [...mergedResults],
          tier1SiteKeys,
          completedTier2SiteKeys: [...completedTier2SiteKeys],
          totalSites,
          aborted: true,
        };
        onComplete?.(abortedMeta);
        return abortedMeta;
      }
      tier2Error =
        error instanceof Error ? error : new Error('Tier-2 search failed');
    }

    if (signal?.aborted) {
      const abortedMeta: TieredSearchCompleteMeta = {
        mergedResults: [...mergedResults],
        tier1SiteKeys,
        completedTier2SiteKeys: [...completedTier2SiteKeys],
        totalSites,
        aborted: true,
      };
      onComplete?.(abortedMeta);
      return abortedMeta;
    }

    onResultsBatch?.([], {
      phase: 'tier2',
      done: true,
      addedResults: [],
      mergedResults: [...mergedResults],
      siteKeys: [...completedTier2SiteKeys],
    });

    const completeMeta: TieredSearchCompleteMeta = {
      mergedResults: [...mergedResults],
      tier1SiteKeys,
      completedTier2SiteKeys: [...completedTier2SiteKeys],
      totalSites,
      aborted: false,
      ...(tier2Error ? { tier2Error } : {}),
    };
    onComplete?.(completeMeta);
    return completeMeta;
  })();

  return {
    tier1Results,
    tier1SiteKeys,
    remainingSiteKeys,
    tier2ChunkSize,
    totalSites,
    tier1TimedOut,
    tier1CacheStatus,
    backgroundCompletion,
  };
}
