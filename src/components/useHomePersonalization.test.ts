import { act, renderHook, waitFor } from '@testing-library/react';

import { buildAiHomeHistoryFingerprint } from '@/lib/ai-home-recommendations';
import { getDoubanRecommends } from '@/lib/douban.client';
import type {
  EnrichedDoubanItem,
  HomeRecommendationSignal,
} from '@/lib/home-recommendations';
import {
  readCachedAiHomeRecs,
  readCachedSeedAlsoLiked,
  readCachedTitleMetadata,
  writeCachedAiHomeRecs,
  writeCachedSeedAlsoLiked,
  writeCachedTitleMetadata,
} from '@/lib/home-taste-cache';

import useHomePersonalization, {
  HOME_AI_DISABLED_SESSION_KEY,
} from '@/components/useHomePersonalization';

jest.mock('@/lib/douban.client', () => ({
  getDoubanRecommends: jest.fn(),
}));

const mockedGetDoubanRecommends = jest.mocked(getDoubanRecommends);

const makeItem = (
  id: string,
  title: string,
  overrides: Partial<EnrichedDoubanItem> = {}
): EnrichedDoubanItem => ({
  id,
  title,
  poster: `https://img.example/${id}.jpg`,
  rate: '8.8',
  year: '2024',
  ...overrides,
});

const HOT_MOVIES: EnrichedDoubanItem[] = [
  makeItem('m-1', '奥本海默', {
    rate: '8.9',
    year: '2023',
    regions: ['美国'],
    genres: ['传记', '历史'],
  }),
  makeItem('m-2', '沙丘2', {
    rate: '8.6',
    year: '2024',
    regions: ['美国'],
    genres: ['科幻', '动作'],
  }),
  makeItem('m-3', '周处除三害', {
    rate: '8.2',
    year: '2024',
    regions: ['中国台湾'],
    genres: ['犯罪', '动作'],
  }),
];

const HOT_TV: EnrichedDoubanItem[] = [
  makeItem('t-1', '繁花', {
    rate: '8.7',
    year: '2024',
    regions: ['中国大陆'],
    genres: ['爱情'],
  }),
  makeItem('t-2', '漫长的季节', {
    rate: '9.4',
    year: '2023',
    regions: ['中国大陆'],
    genres: ['悬疑', '犯罪'],
  }),
];

const HOT_SHOWS: EnrichedDoubanItem[] = [
  makeItem('s-1', '歌手2024', {
    rate: '7.8',
    year: '2024',
    regions: ['中国大陆'],
    genres: ['真人秀', '音乐'],
  }),
];

const NOW = Date.now();

const DEEP_PLAY_RECORDS: HomeRecommendationSignal[] = [
  {
    title: '凡人修仙传 年番4',
    year: '2024',
    index: 18,
    totalEpisodes: 100,
    playTime: 1200,
    totalTime: 1400,
    saveTime: NOW - 60_000,
    sourceKind: 'play',
  },
  {
    title: '仙逆',
    year: '2023',
    index: 12,
    totalEpisodes: 80,
    playTime: 1000,
    totalTime: 1200,
    saveTime: NOW - 120_000,
    sourceKind: 'play',
  },
];

const DEEP_FAVORITES: HomeRecommendationSignal[] = [
  {
    title: '剑来',
    year: '2024',
    totalEpisodes: 26,
    saveTime: NOW - 180_000,
    sourceKind: 'favorite',
  },
  {
    title: '斗罗大陆',
    year: '2018',
    totalEpisodes: 260,
    saveTime: NOW - 30 * 24 * 3600 * 1000,
    sourceKind: 'favorite',
  },
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('useHomePersonalization', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    mockedGetDoubanRecommends.mockReset();
    delete (global as { fetch?: typeof fetch }).fetch;
  });

  afterEach(() => {
    jest.useRealTimers();
    if (originalFetch) {
      global.fetch = originalFetch;
    } else {
      delete (global as { fetch?: typeof fetch }).fetch;
    }
  });

  it('stays pending while signalsLoading is true and skips network recall', () => {
    const { result } = renderHook(() =>
      useHomePersonalization({
        movies: HOT_MOVIES,
        tvShows: HOT_TV,
        varietyShows: HOT_SHOWS,
        playRecords: [],
        favorites: [],
        signalsLoading: true,
        catalogLoading: false,
      })
    );

    expect(result.current.pending).toBe(true);
    expect(mockedGetDoubanRecommends).not.toHaveBeenCalled();
  });

  it('uses warm seed and metadata caches immediately on first render without refetching', () => {
    writeCachedTitleMetadata({
      title: '凡人修仙传 年番4',
      year: '2024',
      doubanId: '35131346',
      kind: 'tv',
      regions: ['中国大陆'],
      genres: ['动画', '奇幻'],
    });
    writeCachedTitleMetadata({
      title: '仙逆',
      year: '2023',
      doubanId: '35588123',
      kind: 'tv',
      regions: ['中国大陆'],
      genres: ['动画', '奇幻'],
    });
    writeCachedTitleMetadata({
      title: '剑来',
      year: '2024',
      doubanId: '36094711',
      kind: 'tv',
      regions: ['中国大陆'],
      genres: ['动画', '武侠'],
    });

    writeCachedSeedAlsoLiked('凡人修仙传', [
      makeItem('d-1', '牧神记', {
        rate: '8.7',
        regions: ['中国大陆'],
        genres: ['动画', '奇幻'],
      }),
      makeItem('d-2', '沧元图', {
        rate: '8.6',
        regions: ['中国大陆'],
        genres: ['动画', '奇幻'],
      }),
      makeItem('d-3', '完美世界', {
        rate: '8.1',
        regions: ['中国大陆'],
        genres: ['动画', '奇幻'],
      }),
      makeItem('d-4', '吞噬星空', {
        rate: '8.5',
        regions: ['中国大陆'],
        genres: ['动画', '科幻'],
      }),
    ]);
    writeCachedSeedAlsoLiked('仙逆', [
      makeItem('d-5', '遮天', {
        rate: '8.3',
        regions: ['中国大陆'],
        genres: ['动画', '奇幻'],
      }),
    ]);
    writeCachedSeedAlsoLiked('剑来', []);

    const { result } = renderHook(() =>
      useHomePersonalization({
        movies: HOT_MOVIES,
        tvShows: HOT_TV,
        varietyShows: HOT_SHOWS,
        playRecords: DEEP_PLAY_RECORDS,
        favorites: DEEP_FAVORITES,
        signalsLoading: false,
        catalogLoading: false,
      })
    );

    expect(result.current.pending).toBe(false);
    expect(mockedGetDoubanRecommends).not.toHaveBeenCalled();
    expect(result.current.tasteSummary).toBe('国产动画');
    expect(result.current.hero).toHaveLength(5);

    // Top 3 personalized + 2 mainstream hot discovery slots
    const heroTitles = result.current.hero.map((entry) => entry.item.title);
    const personalizedInHero = heroTitles.filter((title) =>
      ['牧神记', '沧元图', '完美世界', '吞噬星空', '遮天'].includes(title)
    );
    expect(personalizedInHero).toHaveLength(3);
    expect(
      result.current.hero.some((entry) =>
        ['漫长的季节', '奥本海默', '沙丘2'].includes(entry.item.title)
      )
    ).toBe(true);

    // Remaining personalized items move to rail without duplicating hero
    expect(result.current.rail.length).toBeGreaterThanOrEqual(2);
    for (const railItem of result.current.rail) {
      expect(heroTitles).not.toContain(railItem.item.title);
    }
  });

  it('fetches up to Top-3 cold seeds in parallel, caches metadata and misses, and releases pending once settled', async () => {
    const d1 = deferred<{
      code: number;
      message: string;
      alsoLiked: EnrichedDoubanItem[];
      genreFallback: EnrichedDoubanItem[];
      resolvedSubject?: {
        id: string;
        title: string;
        kind: 'movie' | 'tv';
        year: string;
        rate: string;
        poster: string;
        regions: string[];
        genres: string[];
      };
    }>();
    const d2 =
      deferred<
        typeof d1 extends ReturnType<typeof deferred<infer U>> ? U : never
      >();
    const d3 =
      deferred<
        typeof d1 extends ReturnType<typeof deferred<infer U>> ? U : never
      >();

    mockedGetDoubanRecommends
      .mockImplementationOnce(() => d1.promise)
      .mockImplementationOnce(() => d2.promise)
      .mockImplementationOnce(() => d3.promise);

    const { result } = renderHook(() =>
      useHomePersonalization({
        movies: HOT_MOVIES,
        tvShows: HOT_TV,
        varietyShows: HOT_SHOWS,
        playRecords: DEEP_PLAY_RECORDS,
        favorites: DEEP_FAVORITES,
        signalsLoading: false,
        catalogLoading: false,
      })
    );

    expect(result.current.pending).toBe(true);
    expect(mockedGetDoubanRecommends).toHaveBeenCalledTimes(3);
    expect(mockedGetDoubanRecommends).toHaveBeenNthCalledWith(1, {
      title: '凡人修仙传 年番4',
      year: '2024',
      type: 'tv',
    });

    await act(async () => {
      d1.resolve({
        code: 200,
        message: 'ok',
        alsoLiked: [
          makeItem('r-1', '牧神记', {
            rate: '8.7',
            regions: ['中国大陆'],
            genres: ['动画', '奇幻'],
          }),
          makeItem('r-2', '沧元图', {
            rate: '8.6',
            regions: ['中国大陆'],
            genres: ['动画', '奇幻'],
          }),
          makeItem('r-3', '遮天', {
            rate: '8.3',
            regions: ['中国大陆'],
            genres: ['动画', '奇幻'],
          }),
          makeItem('r-4', '吞噬星空', {
            rate: '8.5',
            regions: ['中国大陆'],
            genres: ['动画', '科幻'],
          }),
        ],
        genreFallback: [],
        resolvedSubject: {
          id: '35131346',
          title: '凡人修仙传',
          kind: 'tv',
          year: '2020',
          rate: '9.5',
          poster: 'https://img.example/fr.jpg',
          regions: ['中国大陆'],
          genres: ['动画', '奇幻'],
        },
      });
      d2.resolve({
        code: 200,
        message: 'ok',
        alsoLiked: [],
        genreFallback: [],
        resolvedSubject: {
          id: '35588123',
          title: '仙逆',
          kind: 'tv',
          year: '2023',
          rate: '8.4',
          poster: 'https://img.example/xn.jpg',
          regions: ['中国大陆'],
          genres: ['动画', '奇幻'],
        },
      });
      d3.resolve({
        code: 200,
        message: 'ok',
        alsoLiked: [],
        genreFallback: [],
      });
    });

    await waitFor(() => expect(result.current.pending).toBe(false));

    expect(readCachedTitleMetadata('凡人修仙传 年番4', '2024')).toMatchObject({
      doubanId: '35131346',
      regions: ['中国大陆'],
      genres: ['动画', '奇幻'],
    });
    // Empty arrays are persisted so misses do not trigger endless refetches
    expect(readCachedSeedAlsoLiked('仙逆')).toEqual([]);
    expect(readCachedSeedAlsoLiked('剑来')).toEqual([]);

    expect(result.current.tasteSummary).toBe('国产动画');
    expect(result.current.hero[0].item.title).toBe('牧神记');
    expect(result.current.hero[0].reason).toBe('看过《凡人修仙传》的人也喜欢');
    expect(result.current.rail.length).toBeGreaterThanOrEqual(1);
  });

  it('releases pending after 1200ms timeout cap without stalling hero and keeps settled hero stable when slow seed resolves late', async () => {
    jest.useFakeTimers();
    const slowSeed = deferred<{
      code: number;
      message: string;
      alsoLiked: EnrichedDoubanItem[];
      genreFallback: EnrichedDoubanItem[];
    }>();

    mockedGetDoubanRecommends.mockReturnValue(slowSeed.promise);

    const { result } = renderHook(() =>
      useHomePersonalization({
        movies: HOT_MOVIES,
        tvShows: HOT_TV,
        varietyShows: HOT_SHOWS,
        playRecords: [DEEP_PLAY_RECORDS[0]],
        favorites: [],
        signalsLoading: false,
        catalogLoading: false,
      })
    );

    expect(result.current.pending).toBe(true);

    act(() => {
      jest.advanceTimersByTime(1200);
    });

    expect(result.current.pending).toBe(false);
    const settledHeroTitles = result.current.hero.map(
      (entry) => entry.item.title
    );
    expect(settledHeroTitles.length).toBeGreaterThan(0);

    // Late resolution populates cache and rail, but NEVER shifts the already-painted hero
    await act(async () => {
      slowSeed.resolve({
        code: 200,
        message: 'ok',
        alsoLiked: [
          makeItem('late-1', '灵笼', {
            rate: '9.6',
            regions: ['中国大陆'],
            genres: ['动画', '科幻'],
          }),
        ],
        genreFallback: [],
      });
    });

    expect(readCachedSeedAlsoLiked('凡人修仙传')).toHaveLength(1);
    expect(result.current.hero.map((entry) => entry.item.title)).toEqual(
      settledHeroTitles
    );
    expect(result.current.rail.map((entry) => entry.item.title)).toContain(
      '灵笼'
    );
  });

  it('handles seed recall errors cleanly without console noise and releases pending', async () => {
    const errorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const warnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    mockedGetDoubanRecommends.mockRejectedValue(new Error('network down'));

    const { result } = renderHook(() =>
      useHomePersonalization({
        movies: HOT_MOVIES,
        tvShows: HOT_TV,
        varietyShows: HOT_SHOWS,
        playRecords: [DEEP_PLAY_RECORDS[0]],
        favorites: [],
        signalsLoading: false,
        catalogLoading: false,
      })
    );

    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.hero.length).toBeGreaterThan(0);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('runs Route 2 AI enhancement strictly in background, caches result, updates rail without shifting painted hero, and feeds hero on warm cache', async () => {
    writeCachedSeedAlsoLiked('凡人修仙传', []);
    writeCachedSeedAlsoLiked('仙逆', []);
    writeCachedSeedAlsoLiked('剑来', []);

    const aiDeferred = deferred<Response>();
    const fetchMock = jest.fn<
      Promise<Response>,
      [RequestInfo | URL, RequestInit?]
    >(() => aiDeferred.promise);
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result, unmount } = renderHook(() =>
      useHomePersonalization({
        movies: HOT_MOVIES,
        tvShows: HOT_TV,
        varietyShows: HOT_SHOWS,
        playRecords: DEEP_PLAY_RECORDS,
        favorites: DEEP_FAVORITES,
        signalsLoading: false,
        catalogLoading: false,
      })
    );

    // AI fetch NEVER blocks pending
    expect(result.current.pending).toBe(false);
    const initialHeroTitles = result.current.hero.map(
      (entry) => entry.item.title
    );
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/ai/home-recommendations',
      expect.objectContaining({
        method: 'POST',
      })
    );

    const requestBody = JSON.parse(
      String(fetchMock.mock.calls[0]?.[1]?.body ?? '{}')
    );
    expect(requestBody.seeds).toHaveLength(4);

    await act(async () => {
      aiDeferred.resolve({
        ok: true,
        json: async () => ({
          enabled: true,
          items: [
            {
              id: 'ai-1',
              title: '一念永恒',
              poster: 'https://img.example/ai-1.jpg',
              rate: '8.9',
              year: '2020',
              type: 'tv',
              regions: ['中国大陆'],
              genres: ['动画', '奇幻'],
              reason: '同款轻松高燃国漫修仙',
            },
          ],
        }),
      } as Response);
    });

    await waitFor(() =>
      expect(result.current.rail.map((entry) => entry.item.title)).toContain(
        '一念永恒'
      )
    );

    // Already-painted Hero NEVER flashes or re-sorts when background AI arrives
    expect(result.current.hero.map((entry) => entry.item.title)).toEqual(
      initialHeroTitles
    );

    const fp = buildAiHomeHistoryFingerprint([
      { title: '凡人修仙传 年番4' },
      { title: '仙逆' },
      { title: '剑来' },
      { title: '斗罗大陆' },
    ]);
    expect(readCachedAiHomeRecs(fp)).toHaveLength(1);

    // Next visit with warm AI cache feeds AI candidates into Hero immediately without re-POSTing
    unmount();
    fetchMock.mockClear();

    const { result: warmResult } = renderHook(() =>
      useHomePersonalization({
        movies: HOT_MOVIES,
        tvShows: HOT_TV,
        varietyShows: HOT_SHOWS,
        playRecords: DEEP_PLAY_RECORDS,
        favorites: DEEP_FAVORITES,
        signalsLoading: false,
        catalogLoading: false,
      })
    );

    expect(warmResult.current.pending).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warmResult.current.hero.map((entry) => entry.item.title)).toContain(
      '一念永恒'
    );
  });

  it('sets sessionStorage disabled flag when AI endpoint returns enabled: false and skips subsequent requests', async () => {
    writeCachedSeedAlsoLiked('凡人修仙传', []);
    writeCachedSeedAlsoLiked('仙逆', []);

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ enabled: false, items: [] }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const { unmount } = renderHook(() =>
      useHomePersonalization({
        movies: HOT_MOVIES,
        tvShows: HOT_TV,
        varietyShows: HOT_SHOWS,
        playRecords: DEEP_PLAY_RECORDS,
        favorites: [],
        signalsLoading: false,
        catalogLoading: false,
      })
    );

    await waitFor(() =>
      expect(window.sessionStorage.getItem(HOME_AI_DISABLED_SESSION_KEY)).toBe(
        '1'
      )
    );

    unmount();
    fetchMock.mockClear();

    renderHook(() =>
      useHomePersonalization({
        movies: HOT_MOVIES,
        tvShows: HOT_TV,
        varietyShows: HOT_SHOWS,
        playRecords: DEEP_PLAY_RECORDS,
        favorites: [],
        signalsLoading: false,
        catalogLoading: false,
      })
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips seed recall and AI enhancement on accidental 30s bounce and hides rail', () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    writeCachedAiHomeRecs('old-fp', [
      {
        id: 'stale-ai',
        title: '旧缓存AI片',
        poster: 'https://img.example/stale.jpg',
        rate: '9.0',
        year: '2024',
        type: 'movie',
        regions: ['中国大陆'],
        genres: ['科幻'],
        reason: '旧推荐',
      },
    ]);

    const { result } = renderHook(() =>
      useHomePersonalization({
        movies: HOT_MOVIES,
        tvShows: HOT_TV,
        varietyShows: HOT_SHOWS,
        playRecords: [
          {
            title: '误点剧',
            year: '2025',
            index: 1,
            totalEpisodes: 24,
            playTime: 30,
            totalTime: 2400,
            saveTime: NOW,
            sourceKind: 'play',
          },
        ],
        favorites: [],
        signalsLoading: false,
        catalogLoading: false,
      })
    );

    expect(result.current.pending).toBe(false);
    expect(mockedGetDoubanRecommends).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.rail).toEqual([]);
    expect(result.current.hero.map((entry) => entry.item.title)).not.toContain(
      '旧缓存AI片'
    );
  });

  it('includes cold seeds resolved after 1200ms if catalogLoading is still true and holds hero empty until ready', async () => {
    jest.useFakeTimers();
    const slowSeed = deferred<{
      code: number;
      message: string;
      alsoLiked: EnrichedDoubanItem[];
      genreFallback: EnrichedDoubanItem[];
      resolvedSubject?: {
        id: string;
        title: string;
        kind: 'movie' | 'tv';
        year: string;
        rate: string;
        poster: string;
        regions: string[];
        genres: string[];
      };
    }>();
    mockedGetDoubanRecommends.mockReturnValueOnce(slowSeed.promise);

    const { result, rerender } = renderHook(
      ({ catalogLoading }: { catalogLoading: boolean }) =>
        useHomePersonalization({
          movies: catalogLoading ? [] : HOT_MOVIES,
          tvShows: catalogLoading ? [] : HOT_TV,
          varietyShows: catalogLoading ? [] : HOT_SHOWS,
          playRecords: [
            {
              title: '完美世界',
              year: '2021',
              index: 100,
              totalEpisodes: 288,
              playTime: 1000,
              totalTime: 1200,
              saveTime: NOW - 86400 * 1000,
              sourceKind: 'play' as const,
            },
          ],
          favorites: [],
          signalsLoading: false,
          catalogLoading,
        }),
      { initialProps: { catalogLoading: true } }
    );

    expect(result.current.pending).toBe(true);
    expect(result.current.hero).toEqual([]);

    // 1200ms timer expires while hot lists are still loading
    act(() => {
      jest.advanceTimersByTime(1200);
    });
    expect(result.current.pending).toBe(true);
    expect(result.current.hero).toEqual([]);

    // Seed arrives at 2.2s while catalog is STILL loading
    await act(async () => {
      slowSeed.resolve({
        code: 200,
        message: 'ok',
        resolvedSubject: {
          id: '35312003',
          title: '完美世界',
          kind: 'tv',
          year: '2021',
          rate: '7.8',
          poster: 'https://img.example/wanmei.jpg',
          regions: ['中国大陆'],
          genres: ['动画', '奇幻'],
        },
        alsoLiked: [
          makeItem('al-wm-1', '武动乾坤 第二季', {
            rate: '8.2',
            year: '2020',
            regions: ['中国大陆'],
            genres: ['动画', '奇幻'],
          }),
        ],
        genreFallback: [],
      });
      await Promise.resolve();
    });

    // Now catalog finishes loading -> Hero should immediately include the seed pick!
    rerender({ catalogLoading: false });

    expect(result.current.pending).toBe(false);
    expect(result.current.hero.map((entry) => entry.item.title)).toContain(
      '武动乾坤 第二季'
    );
  });
});
