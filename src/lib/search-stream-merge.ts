import {
  type SearchCategory,
  filterSearchResultsByCategory,
} from '@/lib/search-category';
import {
  getSearchResultGroupRankingScore,
  getSearchResultRankingScore,
  sortSearchResultGroupsByRanking,
  sortSearchResultsByRanking,
} from '@/lib/search-result-ranking';
import type { SearchResult } from '@/lib/types';

export const STRATEGY_C_TOP_RANK_WINDOW = 6;

export type SearchStreamViewMode = 'agg' | 'all';

export interface SearchStreamMergeState {
  readonly query: string;
  readonly results: readonly SearchResult[];
  readonly seenItemKeys: ReadonlySet<string>;
  readonly lockedGroupKeys: readonly string[];
  readonly baselineGroupKeys: ReadonlySet<string>;
  readonly lockedItemKeys: readonly string[];
  readonly baselineItemKeys: ReadonlySet<string>;
  readonly isOrderLocked: boolean;
}

export interface SearchStreamViewProjection {
  readonly filteredItems: SearchResult[];
  readonly aggregatedGroups: Array<[string, SearchResult[]]>;
  readonly pendingBetterCount: number;
  readonly hasPendingReorder: boolean;
  readonly displacesTopOne: boolean;
}

export function getSearchStreamItemKey(
  item: Pick<SearchResult, 'source' | 'id'>
): string {
  return `${item.source}-${item.id}`;
}

export function getSearchAggregateKey(item: SearchResult): string {
  return `${item.title.replaceAll(' ', '')}-${item.year || 'unknown'}-${
    item.episodes.length === 1 ? 'movie' : 'tv'
  }`;
}

function buildGroupedMap(
  items: ReadonlyArray<SearchResult>
): Map<string, SearchResult[]> {
  const map = new Map<string, SearchResult[]>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const key = getSearchAggregateKey(item);
    const group = map.get(key);
    if (group) {
      group.push(item);
    } else {
      map.set(key, [item]);
    }
  }
  return map;
}

function computePendingReorderMetrics(
  entries: ReadonlyArray<{ key: string; score: number }>,
  baselineKeys: ReadonlySet<string>
): { pendingBetterCount: number; displacesTopOne: boolean } {
  if (entries.length <= 1) {
    return { pendingBetterCount: 0, displacesTopOne: false };
  }

  let baselineCount = 0;
  for (let i = 0; i < entries.length; i += 1) {
    if (baselineKeys.has(entries[i].key)) {
      baselineCount += 1;
    } else {
      break;
    }
  }

  const top1Score = entries[0].score;
  let pendingBetterCount = 0;
  let displacesTopOne = false;

  if (baselineCount === 0) {
    let floor = entries[0].score;
    for (let i = 1; i < entries.length; i += 1) {
      const score = entries[i].score;
      const beatsTop1 = score > top1Score;
      if (beatsTop1) {
        displacesTopOne = true;
      }
      if (beatsTop1 || score > floor) {
        pendingBetterCount += 1;
      }
      if (i < STRATEGY_C_TOP_RANK_WINDOW && score < floor) {
        floor = score;
      }
    }
    return { pendingBetterCount, displacesTopOne };
  }

  const topWindowLength = Math.min(STRATEGY_C_TOP_RANK_WINDOW, baselineCount);
  let top6Floor = entries[0].score;
  for (let i = 1; i < topWindowLength; i += 1) {
    if (entries[i].score < top6Floor) {
      top6Floor = entries[i].score;
    }
  }

  for (let i = 1; i < entries.length; i += 1) {
    const score = entries[i].score;
    const beatsTop1 = score > top1Score;
    if (beatsTop1) {
      displacesTopOne = true;
    }

    if (i >= baselineCount) {
      if (beatsTop1 || score > top6Floor) {
        pendingBetterCount += 1;
      }
    } else if (
      beatsTop1 ||
      (i >= STRATEGY_C_TOP_RANK_WINDOW && score > top6Floor)
    ) {
      pendingBetterCount += 1;
    }
  }

  return { pendingBetterCount, displacesTopOne };
}

export function createSearchStreamMergeState(
  query: string
): SearchStreamMergeState {
  return {
    query,
    results: [],
    seenItemKeys: new Set<string>(),
    lockedGroupKeys: [],
    baselineGroupKeys: new Set<string>(),
    lockedItemKeys: [],
    baselineItemKeys: new Set<string>(),
    isOrderLocked: false,
  };
}

/**
 * Strategy C incremental merge:
 * - Deduplicates by `${source}-${id}` without mutating any item's `episodes` array (ADR 0009).
 * - Locks the ranked display order once the first non-empty batch renders.
 * - Enriches existing groups in-place without changing their display index.
 * - Appends newly discovered groups/items to the tail while tracking higher-ranked arrivals
 *   via `projectSearchStreamView`.
 */
export function mergeSearchStreamBatch(
  state: SearchStreamMergeState,
  incoming: ReadonlyArray<SearchResult>
): SearchStreamMergeState {
  if (incoming.length === 0) {
    return state;
  }

  const nextSeen = new Set(state.seenItemKeys);
  const added: SearchResult[] = [];

  for (let i = 0; i < incoming.length; i += 1) {
    const item = incoming[i];
    if (!item || typeof item.source !== 'string' || item.id === undefined) {
      continue;
    }
    const itemKey = getSearchStreamItemKey(item);
    if (nextSeen.has(itemKey)) {
      continue;
    }
    nextSeen.add(itemKey);
    added.push(item);
  }

  if (added.length === 0) {
    return state;
  }

  const nextResults = [...state.results, ...added];

  if (!state.isOrderLocked) {
    const initialGroups = sortSearchResultGroupsByRanking(
      state.query,
      Array.from(buildGroupedMap(nextResults).entries())
    );
    const lockedGroupKeys = initialGroups.map(([key]) => key);
    const initialItems = sortSearchResultsByRanking(state.query, nextResults);
    const lockedItemKeys = initialItems.map(getSearchStreamItemKey);

    return {
      query: state.query,
      results: nextResults,
      seenItemKeys: nextSeen,
      lockedGroupKeys,
      baselineGroupKeys: new Set(lockedGroupKeys),
      lockedItemKeys,
      baselineItemKeys: new Set(lockedItemKeys),
      isOrderLocked: true,
    };
  }

  const existingGroupKeySet = new Set(state.lockedGroupKeys);
  const newGroupMap = new Map<string, SearchResult[]>();
  for (let i = 0; i < added.length; i += 1) {
    const item = added[i];
    const groupKey = getSearchAggregateKey(item);
    if (existingGroupKeySet.has(groupKey)) {
      continue;
    }
    const bucket = newGroupMap.get(groupKey);
    if (bucket) {
      bucket.push(item);
    } else {
      newGroupMap.set(groupKey, [item]);
    }
  }

  const nextLockedGroupKeys =
    newGroupMap.size > 0
      ? [
          ...state.lockedGroupKeys,
          ...sortSearchResultGroupsByRanking(
            state.query,
            Array.from(newGroupMap.entries())
          ).map(([key]) => key),
        ]
      : state.lockedGroupKeys;

  const sortedAddedItems = sortSearchResultsByRanking(state.query, added);
  const nextLockedItemKeys = [
    ...state.lockedItemKeys,
    ...sortedAddedItems.map(getSearchStreamItemKey),
  ];

  return {
    query: state.query,
    results: nextResults,
    seenItemKeys: nextSeen,
    lockedGroupKeys: nextLockedGroupKeys,
    baselineGroupKeys: state.baselineGroupKeys,
    lockedItemKeys: nextLockedItemKeys,
    baselineItemKeys: state.baselineItemKeys,
    isOrderLocked: true,
  };
}

/**
 * Re-sorts the full accumulated list cleanly by ranking and promotes the sorted
 * order to the new locked baseline, clearing any pending reorder indicator.
 */
export function commitPendingReorder(
  state: SearchStreamMergeState
): SearchStreamMergeState {
  if (state.results.length === 0) {
    return state;
  }

  const rawResults = Array.from(state.results);
  const sortedGroups = sortSearchResultGroupsByRanking(
    state.query,
    Array.from(buildGroupedMap(rawResults).entries())
  );
  const nextLockedGroupKeys = sortedGroups.map(([key]) => key);

  const sortedItems = sortSearchResultsByRanking(state.query, rawResults);
  const nextLockedItemKeys = sortedItems.map(getSearchStreamItemKey);

  return {
    ...state,
    lockedGroupKeys: nextLockedGroupKeys,
    baselineGroupKeys: new Set(nextLockedGroupKeys),
    lockedItemKeys: nextLockedItemKeys,
    baselineItemKeys: new Set(nextLockedItemKeys),
    isOrderLocked: true,
  };
}

export function projectSearchStreamView(
  state: SearchStreamMergeState,
  options: {
    viewMode?: SearchStreamViewMode;
    category?: SearchCategory;
  } = {}
): SearchStreamViewProjection {
  const viewMode = options.viewMode ?? 'agg';
  const category = options.category ?? 'all';

  if (state.results.length === 0) {
    return {
      filteredItems: [],
      aggregatedGroups: [],
      pendingBetterCount: 0,
      hasPendingReorder: false,
      displacesTopOne: false,
    };
  }

  const filteredRaw = filterSearchResultsByCategory(
    Array.from(state.results),
    category
  );

  if (filteredRaw.length === 0) {
    return {
      filteredItems: [],
      aggregatedGroups: [],
      pendingBetterCount: 0,
      hasPendingReorder: false,
      displacesTopOne: false,
    };
  }

  const itemByKey = new Map<string, SearchResult>();
  for (let i = 0; i < filteredRaw.length; i += 1) {
    itemByKey.set(getSearchStreamItemKey(filteredRaw[i]), filteredRaw[i]);
  }

  const filteredItems: SearchResult[] = [];
  const emittedItemKeys = new Set<string>();
  for (let i = 0; i < state.lockedItemKeys.length; i += 1) {
    const key = state.lockedItemKeys[i];
    const item = itemByKey.get(key);
    if (item) {
      filteredItems.push(item);
      emittedItemKeys.add(key);
    }
  }
  if (emittedItemKeys.size < filteredRaw.length) {
    const remaining = sortSearchResultsByRanking(
      state.query,
      filteredRaw.filter(
        (item) => !emittedItemKeys.has(getSearchStreamItemKey(item))
      )
    );
    filteredItems.push(...remaining);
  }

  const groupedMap = buildGroupedMap(filteredItems);
  const aggregatedGroups: Array<[string, SearchResult[]]> = [];
  const emittedGroupKeys = new Set<string>();
  for (let i = 0; i < state.lockedGroupKeys.length; i += 1) {
    const groupKey = state.lockedGroupKeys[i];
    const group = groupedMap.get(groupKey);
    if (group && group.length > 0) {
      aggregatedGroups.push([
        groupKey,
        sortSearchResultsByRanking(state.query, group),
      ]);
      emittedGroupKeys.add(groupKey);
    }
  }
  if (emittedGroupKeys.size < groupedMap.size) {
    const remainingEntries: Array<[string, SearchResult[]]> = [];
    groupedMap.forEach((group, key) => {
      if (!emittedGroupKeys.has(key)) {
        remainingEntries.push([key, group]);
      }
    });
    aggregatedGroups.push(
      ...sortSearchResultGroupsByRanking(state.query, remainingEntries)
    );
  }

  const metrics =
    viewMode === 'agg'
      ? computePendingReorderMetrics(
          aggregatedGroups.map(([key, group]) => ({
            key,
            score: getSearchResultGroupRankingScore(state.query, group),
          })),
          state.baselineGroupKeys
        )
      : computePendingReorderMetrics(
          filteredItems.map((item) => ({
            key: getSearchStreamItemKey(item),
            score: getSearchResultRankingScore(state.query, item),
          })),
          state.baselineItemKeys
        );

  return {
    filteredItems,
    aggregatedGroups,
    pendingBetterCount: metrics.pendingBetterCount,
    hasPendingReorder: metrics.pendingBetterCount > 0,
    displacesTopOne: metrics.displacesTopOne,
  };
}
