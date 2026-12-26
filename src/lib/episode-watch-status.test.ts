import type { PlayRecord } from '@/lib/types';
import {
  buildWatchProgressContentKey,
  buildWatchProgressStorageKey,
} from '@/lib/watch-progress';

import {
  buildEpisodeWatchStatusMap,
  classifyEpisodeWatchRecord,
  upsertEpisodeWatchRecord,
} from './episode-watch-status';

function makeRecord(overrides: Partial<PlayRecord> = {}): PlayRecord {
  return {
    title: '三体',
    source_name: '测试源',
    cover: 'https://img.example/cover.jpg',
    year: '2023',
    index: 1,
    total_episodes: 30,
    play_time: 0,
    total_time: 2400,
    save_time: 1000,
    ...overrides,
  };
}

describe('classifyEpisodeWatchRecord', () => {
  it('guards against invalid, negative, or zero play_time and total_time', () => {
    expect(
      classifyEpisodeWatchRecord({ play_time: 0, total_time: 2400 })
    ).toEqual({
      state: 'unwatched',
      progressPercent: 0,
      playTime: 0,
      totalTime: 2400,
    });

    expect(
      classifyEpisodeWatchRecord({ play_time: -10, total_time: 2400 })
    ).toEqual({
      state: 'unwatched',
      progressPercent: 0,
      playTime: 0,
      totalTime: 2400,
    });

    expect(
      classifyEpisodeWatchRecord({ play_time: Number.NaN, total_time: 2400 })
    ).toEqual({
      state: 'unwatched',
      progressPercent: 0,
      playTime: 0,
      totalTime: 2400,
    });

    expect(
      classifyEpisodeWatchRecord({ play_time: 120, total_time: 0 })
    ).toEqual({
      state: 'unwatched',
      progressPercent: 0,
      playTime: 120,
      totalTime: 0,
    });

    expect(
      classifyEpisodeWatchRecord({ play_time: 120, total_time: Number.NaN })
    ).toEqual({
      state: 'unwatched',
      progressPercent: 0,
      playTime: 120,
      totalTime: 0,
    });
  });

  it('treats accidental <15s misclicks as unwatched', () => {
    expect(
      classifyEpisodeWatchRecord({ play_time: 3, total_time: 2400 })
    ).toEqual({
      state: 'unwatched',
      progressPercent: 0,
      playTime: 3,
      totalTime: 2400,
    });

    expect(
      classifyEpisodeWatchRecord({ play_time: 14.9, total_time: 2400 })
    ).toEqual({
      state: 'unwatched',
      progressPercent: 0,
      playTime: 14.9,
      totalTime: 2400,
    });
  });

  it('marks exactly 15s as in-progress with progressPercent clamped to at least 1', () => {
    expect(
      classifyEpisodeWatchRecord({ play_time: 15, total_time: 2400 })
    ).toEqual({
      state: 'in-progress',
      progressPercent: 1,
      playTime: 15,
      totalTime: 2400,
    });
  });

  it('computes rounded progressPercent for mid-episode playback', () => {
    expect(
      classifyEpisodeWatchRecord({ play_time: 1080, total_time: 2400 })
    ).toEqual({
      state: 'in-progress',
      progressPercent: 45,
      playTime: 1080,
      totalTime: 2400,
    });
  });

  it('marks >= 90% progress as watched', () => {
    expect(
      classifyEpisodeWatchRecord({ play_time: 2160, total_time: 2400 })
    ).toEqual({
      state: 'watched',
      progressPercent: 100,
      playTime: 2160,
      totalTime: 2400,
    });
  });

  it('marks last 120s outro as watched when total_time > 180s even if ratio < 90%', () => {
    expect(
      classifyEpisodeWatchRecord({ play_time: 880, total_time: 1000 })
    ).toEqual({
      state: 'watched',
      progressPercent: 100,
      playTime: 880,
      totalTime: 1000,
    });

    expect(
      classifyEpisodeWatchRecord({ play_time: 879, total_time: 1000 })
    ).toEqual({
      state: 'in-progress',
      progressPercent: 88,
      playTime: 879,
      totalTime: 1000,
    });
  });

  it('does not prematurely mark short videos (<= 180s) watched via the 120s outro rule', () => {
    expect(
      classifyEpisodeWatchRecord({ play_time: 70, total_time: 170 })
    ).toEqual({
      state: 'in-progress',
      progressPercent: 41,
      playTime: 70,
      totalTime: 170,
    });

    expect(
      classifyEpisodeWatchRecord({ play_time: 70, total_time: 180 })
    ).toEqual({
      state: 'in-progress',
      progressPercent: 39,
      playTime: 70,
      totalTime: 180,
    });

    expect(
      classifyEpisodeWatchRecord({ play_time: 162, total_time: 180 })
    ).toEqual({
      state: 'watched',
      progressPercent: 100,
      playTime: 162,
      totalTime: 180,
    });
  });

  it('marks records sealed by video:ended (play_time >= total_time) as watched even for <15s clips', () => {
    expect(
      classifyEpisodeWatchRecord({ play_time: 2400, total_time: 2400 })
    ).toEqual({
      state: 'watched',
      progressPercent: 100,
      playTime: 2400,
      totalTime: 2400,
    });

    expect(
      classifyEpisodeWatchRecord({ play_time: 10, total_time: 10 })
    ).toEqual({
      state: 'watched',
      progressPercent: 100,
      playTime: 10,
      totalTime: 10,
    });
  });
});

describe('buildEpisodeWatchStatusMap', () => {
  const contentKey = buildWatchProgressContentKey({
    title: '三体',
    year: '2023',
  });

  it('reads wp: entries and matching same-content legacy records in content-key mode, merging duplicates by save_time/play_time', () => {
    const records: Record<string, PlayRecord> = {
      // Ep 1: older wp: in-progress vs newer legacy watched -> legacy wins
      [buildWatchProgressStorageKey(contentKey, 0)]: makeRecord({
        index: 1,
        play_time: 600,
        total_time: 2400,
        save_time: 1000,
      }),
      'srcB+200': makeRecord({
        index: 1,
        play_time: 2300,
        total_time: 2400,
        save_time: 2000,
      }),
      // Ep 2: newer wp: in-progress vs older legacy watched -> newer wp: wins
      [buildWatchProgressStorageKey(contentKey, 1)]: makeRecord({
        index: 2,
        play_time: 1080,
        total_time: 2400,
        save_time: 3000,
      }),
      'srcA+100': makeRecord({
        index: 2,
        play_time: 2350,
        total_time: 2400,
        save_time: 1500,
      }),
      // Ep 3: accidental 3s click -> omitted as unwatched
      [buildWatchProgressStorageKey(contentKey, 2)]: makeRecord({
        index: 3,
        play_time: 3,
        total_time: 2400,
        save_time: 4000,
      }),
      // Ep 4: cross-source legacy-only record with search_title matching contentKey
      'srcC+300': makeRecord({
        title: '三体 4K版',
        search_title: '三体',
        year: '2023',
        index: 4,
        play_time: 2400,
        total_time: 2400,
        save_time: 2500,
      }),
      // Unrelated title records must be ignored
      [buildWatchProgressStorageKey(
        buildWatchProgressContentKey({ title: '庆余年', year: '2019' }),
        4
      )]: makeRecord({
        title: '庆余年',
        year: '2019',
        index: 5,
        play_time: 2400,
        total_time: 2400,
        save_time: 5000,
      }),
      'srcD+400': makeRecord({
        title: '庆余年',
        year: '2019',
        index: 6,
        play_time: 1200,
        total_time: 2400,
        save_time: 5000,
      }),
    };

    const statusMap = buildEpisodeWatchStatusMap({
      records,
      contentKey,
      legacyRoute: { source: 'srcA', id: '100' },
      authorityMode: 'content-key',
    });

    expect(Array.from(statusMap.keys()).sort((a, b) => a - b)).toEqual([
      1, 2, 4,
    ]);
    expect(statusMap.get(1)).toEqual({
      state: 'watched',
      progressPercent: 100,
      playTime: 2300,
      totalTime: 2400,
    });
    expect(statusMap.get(2)).toEqual({
      state: 'in-progress',
      progressPercent: 45,
      playTime: 1080,
      totalTime: 2400,
    });
    expect(statusMap.has(3)).toBe(false);
    expect(statusMap.get(4)).toEqual({
      state: 'watched',
      progressPercent: 100,
      playTime: 2400,
      totalTime: 2400,
    });
    expect(statusMap.has(5)).toBe(false);
    expect(statusMap.has(6)).toBe(false);
  });

  it('in legacy mode only inspects the single legacyRoute record and never fabricates watched state for earlier episodes', () => {
    const records: Record<string, PlayRecord> = {
      'srcA+100': makeRecord({
        index: 5,
        play_time: 1080,
        total_time: 2400,
        save_time: 2000,
      }),
      // Even if wp: or other-route records exist, legacy mode ignores them
      [buildWatchProgressStorageKey(contentKey, 0)]: makeRecord({
        index: 1,
        play_time: 2400,
        total_time: 2400,
        save_time: 3000,
      }),
      'srcB+200': makeRecord({
        index: 2,
        play_time: 2400,
        total_time: 2400,
        save_time: 3000,
      }),
    };

    const statusMap = buildEpisodeWatchStatusMap({
      records,
      contentKey,
      legacyRoute: { source: 'srcA', id: '100' },
      authorityMode: 'legacy',
    });

    expect(Array.from(statusMap.keys())).toEqual([5]);
    expect(statusMap.get(1)).toBeUndefined();
    expect(statusMap.get(2)).toBeUndefined();
    expect(statusMap.get(3)).toBeUndefined();
    expect(statusMap.get(4)).toBeUndefined();
    expect(statusMap.get(5)).toEqual({
      state: 'in-progress',
      progressPercent: 45,
      playTime: 1080,
      totalTime: 2400,
    });
  });

  it('returns an empty map in legacy mode when legacyRoute is missing or record is below misclick threshold', () => {
    expect(
      buildEpisodeWatchStatusMap({
        records: {
          'srcA+100': makeRecord({ index: 3, play_time: 10, total_time: 2400 }),
        },
        contentKey,
        legacyRoute: { source: 'srcA', id: '100' },
        authorityMode: 'legacy',
      }).size
    ).toBe(0);

    expect(
      buildEpisodeWatchStatusMap({
        records: {
          'srcA+100': makeRecord({
            index: 3,
            play_time: 1200,
            total_time: 2400,
          }),
        },
        contentKey,
        legacyRoute: null,
        authorityMode: 'legacy',
      }).size
    ).toBe(0);
  });
});

describe('upsertEpisodeWatchRecord', () => {
  it('returns a new map immutably when adding, upgrading, or removing an episode status', () => {
    const initial = new Map();

    const afterHeartbeat = upsertEpisodeWatchRecord(initial, 2, {
      play_time: 1080,
      total_time: 2400,
    });
    expect(initial.size).toBe(0);
    expect(afterHeartbeat.get(2)).toEqual({
      state: 'in-progress',
      progressPercent: 45,
      playTime: 1080,
      totalTime: 2400,
    });

    const afterEnded = upsertEpisodeWatchRecord(afterHeartbeat, 2, {
      play_time: 2400,
      total_time: 2400,
    });
    expect(afterHeartbeat.get(2)?.state).toBe('in-progress');
    expect(afterEnded.get(2)).toEqual({
      state: 'watched',
      progressPercent: 100,
      playTime: 2400,
      totalTime: 2400,
    });

    const afterReset = upsertEpisodeWatchRecord(afterEnded, 2, {
      play_time: 5,
      total_time: 2400,
    });
    expect(afterEnded.get(2)?.state).toBe('watched');
    expect(afterReset.has(2)).toBe(false);
  });
});
