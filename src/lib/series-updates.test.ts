import type { PlayRecord } from '@/lib/db.client';
import {
  computeSeriesUpdateBadge,
  getCachedSeriesEpisodes,
  markSeriesUpdateSeen,
  refreshSeriesEpisodes,
  resolveSeriesContentKey,
  resolveSeriesWatchSummary,
  seedSeriesUpdateBaseline,
  SERIES_DETAIL_CACHE_STORAGE_KEY,
  SERIES_DETAIL_CACHE_TTL_MS,
  SERIES_UPDATE_BASELINES_STORAGE_KEY,
  subscribeToSeriesUpdates,
} from '@/lib/series-updates';
import {
  buildWatchProgressContentKey,
  buildWatchProgressStorageKey,
} from '@/lib/watch-progress';

function createPlayRecord(overrides: Partial<PlayRecord> = {}): PlayRecord {
  return {
    title: '庆余年',
    source_name: '测试源',
    cover: 'https://img.example/poster.jpg',
    year: '2024',
    index: 1,
    total_episodes: 12,
    play_time: 120,
    total_time: 2400,
    save_time: 1000,
    ...overrides,
  };
}

describe('series-updates (unified M4 + 1A/2B/3A)', () => {
  beforeEach(() => {
    localStorage.clear();
    jest.restoreAllMocks();
  });

  describe('1A unified M4 false-positive / miss matrix', () => {
    it('never badges an old completed show being watched mid-way (in-progress or finished ep)', () => {
      const identity = {
        routeKey: 's1+old39',
        title: '老完结剧',
        year: '2020',
      };

      const inProgress = computeSeriesUpdateBadge({
        ...identity,
        storedTotalEpisodes: 39,
        fetchedEpisodes: 39,
        maxWatchedEpisode: 7,
        latestRecord: { index: 7, play_time: 900, total_time: 2700 },
      });
      expect(inProgress).toBeNull();

      const finishedEp7 = computeSeriesUpdateBadge({
        ...identity,
        storedTotalEpisodes: 39,
        fetchedEpisodes: 39,
        maxWatchedEpisode: 7,
        latestRecord: { index: 7, play_time: 2650, total_time: 2700 },
      });
      expect(finishedEp7).toBeNull();
    });

    it('detects new episodes after cron already overwrote D1 total_episodes when /play seeded baseline', () => {
      const identity = {
        routeKey: 's1+ongoing12',
        title: '热播连载',
        year: '2026',
      };

      // /play records baseline 12 while watching ep 12/12
      markSeriesUpdateSeen(identity, 12);

      // Overnight cron overwrites D1 total_episodes to 13 before user visits Home
      const badge = computeSeriesUpdateBadge({
        ...identity,
        storedTotalEpisodes: 13,
        fetchedEpisodes: 13,
        maxWatchedEpisode: 12,
        latestRecord: { index: 12, play_time: 2680, total_time: 2700 },
      });

      expect(badge).toEqual({
        kind: 'updated',
        newCount: 1,
        latestEpisodes: 13,
        badgeText: '新 +1 集',
        ariaLabel: '新增 1 集，更新至第 13 集',
        targetEpisode: 13,
      });
    });

    it('does not let seedSeriesUpdateBaseline overwrite a lower baseline created on /play', () => {
      const identity = {
        routeKey: 's1+ongoing12',
        title: '热播连载',
        year: '2026',
      };

      markSeriesUpdateSeen(identity, 12);
      // Home loads cron-updated record with total_episodes=14 and calls seed
      seedSeriesUpdateBaseline(identity, 14);

      const badge = computeSeriesUpdateBadge({
        ...identity,
        storedTotalEpisodes: 14,
        fetchedEpisodes: 14,
        maxWatchedEpisode: 10,
        latestRecord: { index: 10, play_time: 1000, total_time: 2700 },
      });

      expect(badge).toEqual({
        kind: 'updated',
        newCount: 2,
        latestEpisodes: 14,
        badgeText: '新 +2 集',
        ariaLabel: '新增 2 集，更新至第 14 集',
      });
    });

    it('detects live upstream growth on a brand-new device when cron has not run yet', () => {
      const identity = {
        routeKey: 's1+newdev',
        title: '跨设备追更',
        year: '2026',
      };

      // Pre-fetch seeds from storedTotalEpisodes=12
      seedSeriesUpdateBaseline(identity, 12);

      // Live /api/detail returns 13
      const badge = computeSeriesUpdateBadge({
        ...identity,
        storedTotalEpisodes: 12,
        fetchedEpisodes: 13,
        maxWatchedEpisode: 12,
        latestRecord: { index: 12, play_time: 2660, total_time: 2700 },
      });

      expect(badge).toEqual({
        kind: 'updated',
        newCount: 1,
        latestEpisodes: 13,
        badgeText: '新 +1 集',
        ariaLabel: '新增 1 集，更新至第 13 集',
        targetEpisode: 13,
      });
    });

    it('prevents false positives under getRecentPlayRecords(50) truncation when rewatching an older episode', () => {
      const identity = {
        routeKey: 's1+rewatch30',
        title: '重看老剧',
        year: '2024',
      };
      markSeriesUpdateSeen(identity, 30);

      // Truncated limit=50 only sees ep 2, not ep 30
      const noUpdate = computeSeriesUpdateBadge({
        ...identity,
        storedTotalEpisodes: 30,
        fetchedEpisodes: 30,
        maxWatchedEpisode: 2,
        latestRecord: { index: 2, play_time: 900, total_time: 2700 },
      });
      expect(noUpdate).toBeNull();

      // If ep 31 genuinely airs, it STILL detects +1 (without jumping to ep 3)
      const genuineUpdate = computeSeriesUpdateBadge({
        ...identity,
        storedTotalEpisodes: 30,
        fetchedEpisodes: 31,
        maxWatchedEpisode: 2,
        latestRecord: { index: 2, play_time: 900, total_time: 2700 },
      });
      expect(genuineUpdate).toEqual({
        kind: 'updated',
        newCount: 1,
        latestEpisodes: 31,
        badgeText: '新 +1 集',
        ariaLabel: '新增 1 集，更新至第 31 集',
      });
    });

    it('auto-clears badge when user caught up on another device even if local baseline lags', () => {
      const identity = {
        routeKey: 's1+sync',
        title: '异地看完',
        year: '2026',
      };
      markSeriesUpdateSeen(identity, 12);

      const badge = computeSeriesUpdateBadge({
        ...identity,
        storedTotalEpisodes: 13,
        fetchedEpisodes: 13,
        maxWatchedEpisode: 13,
        latestRecord: { index: 13, play_time: 2650, total_time: 2700 },
      });
      expect(badge).toBeNull();
    });

    it('shares baseline and seen-clearing across different sources via canonical contentKey', () => {
      const homeIdentity = {
        routeKey: 'source-b+202',
        title: '庆余年',
        year: '2024',
      };
      const favIdentity = {
        routeKey: 'source-a+101',
        title: '庆余年',
        year: '2024',
      };

      seedSeriesUpdateBaseline(favIdentity, 12);

      // Source B updates to 14 -> both Home and Favorites see +2
      expect(
        computeSeriesUpdateBadge({
          ...homeIdentity,
          storedTotalEpisodes: 12,
          fetchedEpisodes: 14,
          maxWatchedEpisode: 12,
          latestRecord: { index: 12, play_time: 2680, total_time: 2700 },
        })?.badgeText
      ).toBe('新 +2 集');

      const onChanged = jest.fn();
      const unsubscribe = subscribeToSeriesUpdates(onChanged);

      // Marking seen on Home clears Favorites immediately too
      markSeriesUpdateSeen(homeIdentity, 14);
      expect(onChanged).toHaveBeenCalledTimes(1);
      unsubscribe();

      expect(
        computeSeriesUpdateBadge({
          ...favIdentity,
          storedTotalEpisodes: 12,
          fetchedEpisodes: 14,
          maxWatchedEpisode: 12,
          latestRecord: { index: 12, play_time: 2680, total_time: 2700 },
        })
      ).toBeNull();
    });

    it('reads legacy routeKey baselines stored prior to contentKey migration', () => {
      localStorage.setItem(
        SERIES_UPDATE_BASELINES_STORAGE_KEY,
        JSON.stringify({ 'source-a+legacy1': 12 })
      );

      const badge = computeSeriesUpdateBadge({
        routeKey: 'source-a+legacy1',
        title: '旧基线剧',
        year: '2025',
        storedTotalEpisodes: 12,
        fetchedEpisodes: 15,
        maxWatchedEpisode: 0,
      });

      expect(badge).toEqual({
        kind: 'updated',
        newCount: 3,
        latestEpisodes: 15,
        badgeText: '新 +3 集',
        ariaLabel: '新增 3 集，更新至第 15 集',
      });
    });

    it('guards against movies and episode count regressions', () => {
      expect(
        computeSeriesUpdateBadge({
          routeKey: 's1+movie',
          title: '单集电影',
          year: '2025',
          storedTotalEpisodes: 1,
          fetchedEpisodes: 1,
          maxWatchedEpisode: 0,
        })
      ).toBeNull();

      markSeriesUpdateSeen(
        { routeKey: 's1+reg', title: '回退剧', year: '2025' },
        14
      );
      expect(
        computeSeriesUpdateBadge({
          routeKey: 's1+reg',
          title: '回退剧',
          year: '2025',
          storedTotalEpisodes: 14,
          fetchedEpisodes: 12,
          maxWatchedEpisode: 12,
        })
      ).toBeNull();
    });
  });

  describe('2B caught-up targetEpisode semantics', () => {
    it('sets targetEpisode=N+1 ONLY when caught up to previous frontier and episode N is watched', () => {
      const identity = { routeKey: 's1+2b', title: '追平剧', year: '2026' };
      markSeriesUpdateSeen(identity, 12);

      // Caught up (12 === baseline 12) + watched (2600/2700 >= 90%) + 2 new eps -> jump to 13
      const caughtUpWatched = computeSeriesUpdateBadge({
        ...identity,
        storedTotalEpisodes: 12,
        fetchedEpisodes: 14,
        maxWatchedEpisode: 12,
        latestRecord: { index: 12, play_time: 2600, total_time: 2700 },
      });
      expect(caughtUpWatched?.targetEpisode).toBe(13);

      // Caught up (12 === 12) BUT still in-progress (40%) -> no jump, keep ADR 0009 resume on ep 12
      const caughtUpInProgress = computeSeriesUpdateBadge({
        ...identity,
        storedTotalEpisodes: 12,
        fetchedEpisodes: 14,
        maxWatchedEpisode: 12,
        latestRecord: { index: 12, play_time: 1080, total_time: 2700 },
      });
      expect(caughtUpInProgress?.badgeText).toBe('新 +2 集');
      expect(caughtUpInProgress?.targetEpisode).toBeUndefined();

      // Behind frontier (watched ep 10 < baseline 12) -> no jump
      const behindFrontier = computeSeriesUpdateBadge({
        ...identity,
        storedTotalEpisodes: 12,
        fetchedEpisodes: 14,
        maxWatchedEpisode: 10,
        latestRecord: { index: 10, play_time: 2650, total_time: 2700 },
      });
      expect(behindFrontier?.badgeText).toBe('新 +2 集');
      expect(behindFrontier?.targetEpisode).toBeUndefined();
    });
  });

  describe('shared 30m TTL cache & singleflight deduplication', () => {
    it('deduplicates concurrent refreshes for the same routeKey via singleflight and shares counts across contentKey', async () => {
      const contentKey = resolveSeriesContentKey({
        title: '庆余年',
        year: '2024',
      });
      let resolveFetch!: (res: Response) => void;
      const originalFetch = globalThis.fetch;
      const mockFetch = jest.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          })
      );
      globalThis.fetch = mockFetch as unknown as typeof fetch;

      try {
        const p1 = refreshSeriesEpisodes([
          {
            routeKey: 'source-b+202',
            contentKey,
            source: 'source-b',
            id: '202',
            episodes: 12,
          },
        ]);
        const p2 = refreshSeriesEpisodes([
          {
            routeKey: 'source-b+202',
            contentKey,
            source: 'source-b',
            id: '202',
            episodes: 12,
          },
        ]);

        await Promise.resolve();
        expect(mockFetch).toHaveBeenCalledTimes(1);

        resolveFetch({
          ok: true,
          json: async () => ({ episodes: new Array(15).fill('ep') }),
        } as Response);

        const [r1, r2] = await Promise.all([p1, p2]);
        expect(r1).toEqual({ 'source-b+202': 15 });
        expect(r2).toEqual({ 'source-b+202': 15 });

        // Favorites on source-a+101 can read the cached count via shared contentKey
        expect(
          getCachedSeriesEpisodes({
            routeKey: 'source-a+101',
            title: '庆余年',
            year: '2024',
          })
        ).toBe(15);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('respects 30m TTL cache expiration', () => {
      const nowMs = 1_700_000_000_000;
      localStorage.setItem(
        SERIES_DETAIL_CACHE_STORAGE_KEY,
        JSON.stringify({
          's1+fresh': {
            totalEpisodes: 20,
            fetchedAt: nowMs - SERIES_DETAIL_CACHE_TTL_MS + 10_000,
          },
          's1+stale': {
            totalEpisodes: 20,
            fetchedAt: nowMs - SERIES_DETAIL_CACHE_TTL_MS - 1,
          },
        })
      );

      expect(getCachedSeriesEpisodes('s1+fresh', { now: () => nowMs })).toBe(
        20
      );
      expect(
        getCachedSeriesEpisodes('s1+stale', { now: () => nowMs })
      ).toBeNull();
    });
  });

  describe('resolveSeriesWatchSummary', () => {
    it('tracks both latestRecord and maxEpisodeRecord across wp: and legacy keys', () => {
      const contentKey = buildWatchProgressContentKey({
        title: '庆余年',
        year: '2024',
      });
      const ep12 = createPlayRecord({
        index: 12,
        total_episodes: 12,
        play_time: 2650,
        total_time: 2700,
        save_time: 2000,
      });
      const ep2Rewatch = createPlayRecord({
        index: 2,
        total_episodes: 12,
        play_time: 500,
        total_time: 2700,
        save_time: 3000,
      });

      const summary = resolveSeriesWatchSummary(
        {
          routeKey: 'source-a+101',
          title: '庆余年',
          year: '2024',
          storedTotalEpisodes: 12,
        },
        {
          [buildWatchProgressStorageKey(contentKey, 11)]: ep12,
          [buildWatchProgressStorageKey(contentKey, 1)]: ep2Rewatch,
        }
      );

      expect(summary.maxWatchedEpisode).toBe(12);
      expect(summary.latestEpisode).toBe(2);
      expect(summary.latestRecord).toEqual(ep2Rewatch);
      expect(summary.maxEpisodeRecord).toEqual(ep12);
    });
  });
});
