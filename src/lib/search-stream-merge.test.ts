import {
  commitPendingReorder,
  createSearchStreamMergeState,
  getSearchAggregateKey,
  getSearchStreamItemKey,
  mergeSearchStreamBatch,
  projectSearchStreamView,
} from '@/lib/search-stream-merge';
import type { SearchResult } from '@/lib/types';

function makeItem(
  overrides: Partial<SearchResult> & {
    source: string;
    id: string;
    title: string;
  }
): SearchResult {
  const episodeCount = overrides.episodes?.length;
  return {
    poster: `https://${overrides.source}.example/${overrides.id}.jpg`,
    episodes:
      overrides.episodes ??
      Array.from(
        { length: episodeCount ?? 2 },
        (_, i) =>
          `https://${overrides.source}.example/${overrides.id}/${i + 1}.m3u8`
      ),
    source_name: overrides.source_name ?? overrides.source,
    year: overrides.year ?? '2024',
    type_name: overrides.type_name ?? '电视剧',
    ...overrides,
  };
}

describe('search-stream-merge (Strategy C)', () => {
  it('locks display order after first non-empty batch and keeps locked indices stable across subsequent batches', () => {
    const query = '三体';
    let state = createSearchStreamMergeState(query);

    // Leading empty batch does not lock order
    state = mergeSearchStreamBatch(state, []);
    expect(state.isOrderLocked).toBe(false);

    // First non-empty batch with 6 groups (varying scores)
    const batch1 = [
      makeItem({
        source: 's1',
        id: '1',
        title: '三体：番外篇',
        year: '2023',
        episodes: ['1', '2'],
      }),
      makeItem({
        source: 's1',
        id: '2',
        title: '三体动画',
        year: '2022',
        episodes: Array.from({ length: 12 }, (_, i) => `e${i}`),
      }),
      makeItem({
        source: 's1',
        id: '3',
        title: '三体前传',
        year: '2023',
        episodes: Array.from({ length: 12 }, (_, i) => `e${i}`),
      }),
      makeItem({
        source: 's1',
        id: '4',
        title: '走进三体',
        year: '2023',
        episodes: ['1', '2'],
      }),
      makeItem({
        source: 's1',
        id: '5',
        title: '三体世界',
        year: '2021',
        episodes: ['1', '2'],
      }),
      makeItem({
        source: 's1',
        id: '6',
        title: '三体解说',
        year: '2020',
        episodes: ['1'],
        type_name: '电影',
      }),
    ];

    state = mergeSearchStreamBatch(state, batch1);
    expect(state.isOrderLocked).toBe(true);

    const view1 = projectSearchStreamView(state, {
      viewMode: 'agg',
      category: 'all',
    });
    const initialGroupOrder = view1.aggregatedGroups.map(([key]) => key);
    expect(initialGroupOrder).toHaveLength(6);
    expect(view1.pendingBetterCount).toBe(0);
    expect(view1.hasPendingReorder).toBe(false);

    // Batch 2 arrives with an exact-match #1 result AND a noisy low-ranked result
    const exactMatch = makeItem({
      source: 's2',
      id: '100',
      title: '三体',
      year: '2023',
      douban_id: 26647087,
      episodes: Array.from({ length: 30 }, (_, i) => `ep${i}`),
    });
    const lowRanked = makeItem({
      source: 's2',
      id: '101',
      title: '三体预告片解说',
      year: '2019',
      episodes: ['1'],
      type_name: '电影',
    });

    state = mergeSearchStreamBatch(state, [lowRanked, exactMatch]);

    const view2 = projectSearchStreamView(state, {
      viewMode: 'agg',
      category: 'all',
    });

    // Previously rendered 6 groups MUST NOT shift display index!
    expect(view2.aggregatedGroups.slice(0, 6).map(([key]) => key)).toEqual(
      initialGroupOrder
    );
    expect(view2.aggregatedGroups).toHaveLength(8);

    // Exact match outranks Top-6 floor AND displaces #1; noisy trailer does not
    expect(view2.pendingBetterCount).toBe(1);
    expect(view2.hasPendingReorder).toBe(true);
    expect(view2.displacesTopOne).toBe(true);

    // Commit reorder -> exact match moves cleanly to #1 and pending count resets
    state = commitPendingReorder(state);
    const view3 = projectSearchStreamView(state, {
      viewMode: 'agg',
      category: 'all',
    });

    expect(view3.aggregatedGroups[0][0]).toBe(
      getSearchAggregateKey(exactMatch)
    );
    expect(view3.aggregatedGroups[view3.aggregatedGroups.length - 1][0]).toBe(
      getSearchAggregateKey(lowRanked)
    );
    expect(view3.pendingBetterCount).toBe(0);
    expect(view3.hasPendingReorder).toBe(false);
    expect(view3.displacesTopOne).toBe(false);
  });

  it('enriches existing groups in-place with additional sources, metadata, and higher episode counts without changing index', () => {
    const query = '庆余年';
    let state = createSearchStreamMergeState(query);

    const groupA_s1 = makeItem({
      source: 's1',
      id: '10',
      title: '庆余年',
      year: '2019',
      episodes: ['1', '2'],
    });
    const groupB_s1 = makeItem({
      source: 's1',
      id: '20',
      title: '庆余年第二季',
      year: '2024',
      episodes: Array.from({ length: 12 }, (_, i) => `e${i}`),
    });

    state = mergeSearchStreamBatch(state, [groupA_s1, groupB_s1]);
    const before = projectSearchStreamView(state, { viewMode: 'agg' });
    const keyA = getSearchAggregateKey(groupA_s1);
    const keyB = getSearchAggregateKey(groupB_s1);
    const indexABefore = before.aggregatedGroups.findIndex(([k]) => k === keyA);
    const indexBBefore = before.aggregatedGroups.findIndex(([k]) => k === keyB);

    // Batch 2 adds a richer source to groupA (more episodes + rate + douban_id)
    const groupA_s2 = makeItem({
      source: 's2',
      id: '10-b',
      title: '庆余年',
      year: '2019',
      episodes: Array.from({ length: 46 }, (_, i) => `ep${i}`),
      douban_id: 25853071,
      rate: '8.0',
    });

    state = mergeSearchStreamBatch(state, [groupA_s2]);
    const after = projectSearchStreamView(state, { viewMode: 'agg' });

    expect(after.aggregatedGroups.findIndex(([k]) => k === keyA)).toBe(
      indexABefore
    );
    expect(after.aggregatedGroups.findIndex(([k]) => k === keyB)).toBe(
      indexBBefore
    );

    const enrichedGroupA = after.aggregatedGroups[indexABefore][1];
    expect(enrichedGroupA).toHaveLength(2);
    // Richer source floats to group[0] so card reflects 46 episodes & rate
    expect(enrichedGroupA[0].source).toBe('s2');
    expect(enrichedGroupA[0].episodes).toHaveLength(46);
    expect(enrichedGroupA[0].rate).toBe('8.0');
  });

  it('appends lower-ranked new groups to tail without triggering pending reorder prompt', () => {
    const query = '繁花';
    let state = createSearchStreamMergeState(query);

    const batch1 = [
      makeItem({
        source: 's1',
        id: '1',
        title: '繁花',
        year: '2023',
        douban_id: 34874432,
        episodes: Array.from({ length: 30 }, (_, i) => `e${i}`),
      }),
      makeItem({
        source: 's1',
        id: '2',
        title: '繁花似锦',
        year: '2023',
        episodes: Array.from({ length: 24 }, (_, i) => `e${i}`),
      }),
    ];

    state = mergeSearchStreamBatch(state, batch1);

    const lowerTail = makeItem({
      source: 's2',
      id: '99',
      title: '繁花花絮解说',
      year: '2023',
      episodes: ['1'],
      type_name: '电影',
    });

    state = mergeSearchStreamBatch(state, [lowerTail]);
    const view = projectSearchStreamView(state, { viewMode: 'agg' });

    expect(view.aggregatedGroups).toHaveLength(3);
    expect(view.aggregatedGroups[2][0]).toBe(getSearchAggregateKey(lowerTail));
    expect(view.pendingBetterCount).toBe(0);
    expect(view.hasPendingReorder).toBe(false);
    expect(view.displacesTopOne).toBe(false);
  });

  it('works in flat ("all") mode and scopes pending reorder detection to active category', () => {
    const query = '流浪地球';
    let state = createSearchStreamMergeState(query);

    const movieWeak = makeItem({
      source: 's1',
      id: 'm1',
      title: '流浪地球解说',
      year: '2019',
      episodes: ['1'],
      type_name: '电影',
    });
    const tvInitial = makeItem({
      source: 's1',
      id: 't1',
      title: '流浪地球纪录片',
      year: '2023',
      episodes: ['1', '2', '3'],
      type_name: '电视剧',
    });

    state = mergeSearchStreamBatch(state, [movieWeak, tvInitial]);

    // Tier-2 arrives with a much stronger movie match
    const movieExact = makeItem({
      source: 's2',
      id: 'm2',
      title: '流浪地球',
      year: '2019',
      douban_id: 26266893,
      episodes: ['1'],
      type_name: '电影',
    });

    state = mergeSearchStreamBatch(state, [movieExact]);

    // In flat 'all' mode + category 'movie': movieWeak stays locked at index 0, movieExact at index 1, pendingBetterCount = 1
    const movieView = projectSearchStreamView(state, {
      viewMode: 'all',
      category: 'movie',
    });
    expect(movieView.filteredItems.map(getSearchStreamItemKey)).toEqual([
      's1-m1',
      's2-m2',
    ]);
    expect(movieView.pendingBetterCount).toBe(1);
    expect(movieView.hasPendingReorder).toBe(true);
    expect(movieView.displacesTopOne).toBe(true);

    // In category 'tv': no new TV item arrived -> pendingBetterCount = 0
    const tvView = projectSearchStreamView(state, {
      viewMode: 'all',
      category: 'tv',
    });
    expect(tvView.filteredItems.map(getSearchStreamItemKey)).toEqual(['s1-t1']);
    expect(tvView.pendingBetterCount).toBe(0);
    expect(tvView.hasPendingReorder).toBe(false);

    // Commit reorder -> movieExact moves to index 0 in flat mode
    state = commitPendingReorder(state);
    const reorderedMovieView = projectSearchStreamView(state, {
      viewMode: 'all',
      category: 'movie',
    });
    expect(
      reorderedMovieView.filteredItems.map(getSearchStreamItemKey)
    ).toEqual(['s2-m2', 's1-m1']);
    expect(reorderedMovieView.pendingBetterCount).toBe(0);
    expect(reorderedMovieView.hasPendingReorder).toBe(false);
  });

  it('deduplicates by source-id and never mutates any item episodes array (ADR 0009)', () => {
    const query = '三体';
    const ep1 = Object.freeze([
      'https://s1.example/ep1.m3u8',
      'https://s1.example/ep2.m3u8',
    ]);
    const ep2 = Object.freeze([
      'https://s2.example/ep1.m3u8',
      'https://s2.example/ep2.m3u8',
      'https://s2.example/ep3.m3u8',
    ]);

    const item1 = Object.freeze(
      makeItem({
        source: 's1',
        id: '101',
        title: '三体',
        episodes: ep1 as string[],
      })
    );
    const duplicateItem1 = Object.freeze(
      makeItem({
        source: 's1',
        id: '101',
        title: '三体',
        episodes: ['https://s1.example/different.m3u8'],
      })
    );
    const item2 = Object.freeze(
      makeItem({
        source: 's2',
        id: '202',
        title: '三体',
        episodes: ep2 as string[],
      })
    );

    let state = createSearchStreamMergeState(query);
    state = mergeSearchStreamBatch(state, [item1]);
    const sameState = mergeSearchStreamBatch(state, [duplicateItem1]);
    // Pure duplicate batch preserves state reference
    expect(sameState).toBe(state);

    state = mergeSearchStreamBatch(state, [duplicateItem1, item2]);
    expect(state.results).toHaveLength(2);
    expect(state.results[0].episodes).toBe(ep1);
    expect(state.results[1].episodes).toBe(ep2);

    state = commitPendingReorder(state);
    const view = projectSearchStreamView(state, { viewMode: 'agg' });
    expect(view.aggregatedGroups).toHaveLength(1);
    expect(view.aggregatedGroups[0][1]).toHaveLength(2);
    expect(
      view.aggregatedGroups[0][1].find((entry) => entry.source === 's1')
        ?.episodes
    ).toBe(ep1);
    expect(
      view.aggregatedGroups[0][1].find((entry) => entry.source === 's2')
        ?.episodes
    ).toBe(ep2);
  });
});
