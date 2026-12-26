import type { PlayRecord } from '@/lib/db.client';
import {
  computeFavoriteUpdateBadge,
  FAVORITE_DETAIL_CACHE_STORAGE_KEY,
  FAVORITE_DETAIL_CACHE_TTL_MS,
  FAVORITE_UPDATE_BASELINES_STORAGE_KEY,
  getCachedFavoriteEpisodes,
  markFavoriteUpdateSeen,
  refreshFavoriteEpisodes,
  resolveFavoriteWatchSummary,
} from '@/lib/favorite-updates';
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

describe('favorite-updates', () => {
  beforeEach(() => {
    localStorage.clear();
    jest.restoreAllMocks();
  });

  describe('resolveFavoriteWatchSummary', () => {
    it('matches direct key, wp: contentKey keys, and cross-source legacy keys while ignoring invalid indices', () => {
      const favKey = 'source-a+101';
      const fav = {
        title: '庆余年 第二季',
        search_title: '庆余年',
        year: '2024',
        total_episodes: 12,
      };
      const contentKey = buildWatchProgressContentKey({
        title: '庆余年',
        year: '2024',
      });

      const allPlayRecords: Record<string, PlayRecord> = {
        [favKey]: createPlayRecord({
          index: 2,
          total_episodes: 12,
          save_time: 100,
        }),
        [buildWatchProgressStorageKey(contentKey, 5)]: createPlayRecord({
          index: 6,
          total_episodes: 16,
          save_time: 200,
        }),
        'source-b+999': createPlayRecord({
          title: '庆余年',
          year: '2024',
          index: 4,
          total_episodes: 14,
          save_time: 300,
        }),
        'source-c+zero': createPlayRecord({
          title: '庆余年',
          year: '2024',
          index: 0,
          total_episodes: 14,
          save_time: 400,
        }),
        'source-c+invalid': createPlayRecord({
          title: '庆余年',
          year: '2024',
          index: -3,
          total_episodes: 14,
          save_time: 500,
        }),
        'source-d+other': createPlayRecord({
          title: '别的剧',
          year: '2024',
          index: 20,
          total_episodes: 40,
          save_time: 999,
        }),
      };

      const summary = resolveFavoriteWatchSummary(favKey, fav, allPlayRecords);

      expect(summary).toEqual({
        maxWatchedEpisode: 6,
        latestEpisode: 4,
        latestTotalEpisodes: 16,
      });
    });

    it('returns unwatched summary when only 0 or negative episode indices exist', () => {
      const summary = resolveFavoriteWatchSummary(
        'source-a+1',
        { title: '剧集', year: '2025', total_episodes: 10 },
        {
          'source-a+1': createPlayRecord({
            title: '剧集',
            year: '2025',
            index: 0,
            total_episodes: 10,
          }),
        }
      );

      expect(summary).toEqual({
        maxWatchedEpisode: 0,
        latestEpisode: undefined,
        latestTotalEpisodes: 10,
      });
    });
  });

  describe('computeFavoriteUpdateBadge & markFavoriteUpdateSeen', () => {
    it('never shows an update badge for movies or single-episode titles', () => {
      const badge = computeFavoriteUpdateBadge({
        favKey: 'source-a+movie',
        fav: { title: '电影', year: '2025', total_episodes: 1 },
        maxWatchedEpisode: 0,
        fetchedEpisodes: 1,
      });

      expect(badge).toBeNull();
      expect(
        localStorage.getItem(FAVORITE_UPDATE_BASELINES_STORAGE_KEY)
      ).toBeNull();
    });

    it('guards against episode count regressions below stored count', () => {
      localStorage.setItem(
        FAVORITE_UPDATE_BASELINES_STORAGE_KEY,
        JSON.stringify({ 'source-a+series': 12 })
      );

      const watchedBadge = computeFavoriteUpdateBadge({
        favKey: 'source-a+series',
        fav: { title: '剧集', year: '2025', total_episodes: 12 },
        maxWatchedEpisode: 10,
        fetchedEpisodes: 8,
      });

      expect(watchedBadge).toEqual({
        kind: 'unwatched-new',
        newCount: 2,
        latestEpisodes: 12,
        badgeText: '新 +2 集',
        ariaLabel: '有 2 集未看，更新至第 12 集',
      });

      const unwatchedBadge = computeFavoriteUpdateBadge({
        favKey: 'source-a+series',
        fav: { title: '剧集', year: '2025', total_episodes: 12 },
        maxWatchedEpisode: 0,
        fetchedEpisodes: 9,
      });

      expect(unwatchedBadge).toBeNull();
    });

    it('records initial baseline on first rollout without flooding existing unwatched favorites', () => {
      const favKey = 'source-a+unwatched';
      const fav = { title: '未看剧集', year: '2025', total_episodes: 12 };

      const firstPass = computeFavoriteUpdateBadge({
        favKey,
        fav,
        maxWatchedEpisode: 0,
      });

      expect(firstPass).toBeNull();
      expect(
        JSON.parse(
          localStorage.getItem(FAVORITE_UPDATE_BASELINES_STORAGE_KEY) || '{}'
        )
      ).toEqual({ [favKey]: 12 });

      // Merely viewing again with the same episode count stays silent.
      const secondPass = computeFavoriteUpdateBadge({
        favKey,
        fav,
        maxWatchedEpisode: 0,
        fetchedEpisodes: 12,
      });
      expect(secondPass).toBeNull();
    });

    it('shows updated badge when an unwatched series gains episodes and clears only after markFavoriteUpdateSeen', () => {
      const favKey = 'source-a+unwatched';
      const fav = { title: '未看剧集', year: '2025', total_episodes: 12 };

      // First rollout records baseline 12.
      expect(
        computeFavoriteUpdateBadge({
          favKey,
          fav,
          maxWatchedEpisode: 0,
        })
      ).toBeNull();

      // Later check sees 15 episodes.
      const badge = computeFavoriteUpdateBadge({
        favKey,
        fav,
        maxWatchedEpisode: 0,
        fetchedEpisodes: 15,
      });
      expect(badge).toEqual({
        kind: 'updated',
        newCount: 3,
        latestEpisodes: 15,
        badgeText: '更新至 15 集',
        ariaLabel: '新增 3 集，更新至第 15 集',
      });

      // Viewing the favorites list again does NOT clear the badge.
      expect(
        computeFavoriteUpdateBadge({
          favKey,
          fav,
          maxWatchedEpisode: 0,
          fetchedEpisodes: 15,
        })
      ).toEqual(badge);

      // Opening the card into /play advances the baseline and clears the badge.
      markFavoriteUpdateSeen(favKey, 15);
      expect(
        computeFavoriteUpdateBadge({
          favKey,
          fav,
          maxWatchedEpisode: 0,
          fetchedEpisodes: 15,
        })
      ).toBeNull();

      // Lower values never regress the stored baseline.
      markFavoriteUpdateSeen(favKey, 10);
      expect(
        computeFavoriteUpdateBadge({
          favKey,
          fav,
          maxWatchedEpisode: 0,
          fetchedEpisodes: 15,
        })
      ).toBeNull();
    });

    it('shows unseen count for watched series and clears automatically once caught up', () => {
      const favKey = 'source-a+watched';
      const fav = { title: '追更剧集', year: '2025', total_episodes: 12 };

      const badge = computeFavoriteUpdateBadge({
        favKey,
        fav,
        maxWatchedEpisode: 10,
        fetchedEpisodes: 14,
      });
      expect(badge).toEqual({
        kind: 'unwatched-new',
        newCount: 4,
        latestEpisodes: 14,
        badgeText: '新 +4 集',
        ariaLabel: '有 4 集未看，更新至第 14 集',
      });

      // Caught up to latest episode -> clears automatically.
      expect(
        computeFavoriteUpdateBadge({
          favKey,
          fav,
          maxWatchedEpisode: 14,
          fetchedEpisodes: 14,
        })
      ).toBeNull();
    });
  });

  describe('refreshFavoriteEpisodes', () => {
    it('uses 30-min TTL cache hits without calling fetch and skips single-episode movies', async () => {
      const nowMs = 1_700_000_000_000;
      localStorage.setItem(
        FAVORITE_DETAIL_CACHE_STORAGE_KEY,
        JSON.stringify({
          'source-a+cached': {
            totalEpisodes: 18,
            fetchedAt: nowMs - FAVORITE_DETAIL_CACHE_TTL_MS + 60_000,
          },
          'source-a+expired': {
            totalEpisodes: 10,
            fetchedAt: nowMs - FAVORITE_DETAIL_CACHE_TTL_MS - 1000,
          },
        })
      );

      expect(
        getCachedFavoriteEpisodes('source-a+cached', { now: () => nowMs })
      ).toBe(18);
      expect(
        getCachedFavoriteEpisodes('source-a+expired', { now: () => nowMs })
      ).toBeNull();

      const fetchImpl = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('id=expired')) {
          return {
            ok: true,
            json: async () => ({ episodes: new Array(15).fill('ep') }),
          } as Response;
        }
        return { ok: false, json: async () => ({}) } as Response;
      }) as unknown as typeof fetch;

      const onResult = jest.fn();
      const results = await refreshFavoriteEpisodes(
        [
          { source: 'source-a', id: 'movie', episodes: 1 },
          { source: 'source-a', id: 'cached', episodes: 12 },
          { source: 'source-a', id: 'expired', episodes: 12 },
          { source: 'source-a', id: 'failing', episodes: 12 },
        ],
        {
          now: () => nowMs,
          fetchImpl,
          onResult,
        }
      );

      expect(results).toEqual({
        'source-a+cached': 18,
        'source-a+expired': 15,
      });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(fetchImpl).not.toHaveBeenCalledWith(
        expect.stringContaining('id=cached'),
        expect.anything()
      );
      expect(fetchImpl).not.toHaveBeenCalledWith(
        expect.stringContaining('id=movie'),
        expect.anything()
      );
      expect(onResult).toHaveBeenCalledWith('source-a+cached', 18);
      expect(onResult).toHaveBeenCalledWith('source-a+expired', 15);
    });

    it('caps concurrency at <= 3, caps items at 24, and respects AbortSignal', async () => {
      let inFlight = 0;
      let maxInFlight = 0;
      const resolvers: Array<() => void> = [];
      const fetchedIds: string[] = [];

      const fetchImpl = jest.fn(
        (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(String(input), 'http://localhost');
          const id = url.searchParams.get('id') || '';
          fetchedIds.push(id);
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);

          return new Promise<Response>((resolve, reject) => {
            const finish = () => {
              inFlight -= 1;
              resolve({
                ok: true,
                json: async () => ({ episodes: ['1', '2', '3', '4'] }),
              } as Response);
            };

            if (init?.signal?.aborted) {
              inFlight -= 1;
              reject(new DOMException('Aborted', 'AbortError'));
              return;
            }

            init?.signal?.addEventListener(
              'abort',
              () => {
                inFlight -= 1;
                reject(new DOMException('Aborted', 'AbortError'));
              },
              { once: true }
            );

            resolvers.push(finish);
          });
        }
      ) as unknown as typeof fetch;

      // Test concurrency cap <= 3 and 24-item cap even when requesting higher concurrency.
      const candidates = Array.from({ length: 30 }, (_, index) => ({
        source: 'source-a',
        id: `show-${index + 1}`,
        episodes: 10,
      }));

      const controller = new AbortController();
      const promise = refreshFavoriteEpisodes(candidates, {
        concurrency: 10,
        maxItems: 30,
        signal: controller.signal,
        fetchImpl,
      });

      // Wait a microtask for initial worker batch to launch.
      await Promise.resolve();
      expect(maxInFlight).toBeLessThanOrEqual(3);
      expect(inFlight).toBe(3);

      // Resolve first 3 items, then abort before the rest finish.
      for (let i = 0; i < 3; i += 1) {
        resolvers.shift()?.();
      }
      await Promise.resolve();
      await Promise.resolve();
      expect(maxInFlight).toBeLessThanOrEqual(3);

      controller.abort();
      const partial = await promise;
      expect(maxInFlight).toBeLessThanOrEqual(3);
      expect(fetchedIds.length).toBeLessThanOrEqual(6);
      expect(Object.keys(partial).length).toBeGreaterThanOrEqual(1);
    });

    it('caps total refreshed items to at most 24 per pass', async () => {
      const fetchImpl = jest.fn(async () => ({
        ok: true,
        json: async () => ({ episodes: ['1', '2', '3'] }),
      })) as unknown as typeof fetch;

      const candidates = Array.from({ length: 30 }, (_, index) => ({
        source: 'source-a',
        id: `series-${index + 1}`,
        episodes: 12,
      }));

      const results = await refreshFavoriteEpisodes(candidates, {
        maxItems: 50,
        fetchImpl,
      });

      expect(fetchImpl).toHaveBeenCalledTimes(24);
      expect(Object.keys(results)).toHaveLength(24);
    });
  });
});
