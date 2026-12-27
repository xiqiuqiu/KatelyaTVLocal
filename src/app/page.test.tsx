import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import Swal from 'sweetalert2';

import * as dbClient from '@/lib/db.client';
import { getDoubanCategories, getDoubanRecommends } from '@/lib/douban.client';
import { writeCachedTitleMetadata } from '@/lib/home-taste-cache';
import {
  markSeriesUpdateSeen,
  resolveSeriesContentKey,
  SERIES_DETAIL_CACHE_STORAGE_KEY,
  SERIES_UPDATE_BASELINES_STORAGE_KEY,
} from '@/lib/series-updates';
import {
  buildWatchProgressContentKey,
  buildWatchProgressStorageKey,
} from '@/lib/watch-progress';

import HomePage from '@/app/page';

jest.mock('sweetalert2', () => ({
  __esModule: true,
  default: { fire: jest.fn() },
}));

const push = jest.fn();
const replace = jest.fn();
let mockSearchParams = new URLSearchParams();
const mockSearchParamsAdapter = {
  get: (key: string) => mockSearchParams.get(key),
};

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push,
    replace,
  }),
  useSearchParams: () => mockSearchParamsAdapter,
}));

jest.mock('next/image', () => ({
  __esModule: true,
  default: (props: { alt: string; src: string }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img alt={props.alt} src={props.src} />
  ),
}));

jest.mock('@/lib/db.client', () => ({
  clearAllFavorites: jest.fn(),
  deletePlayRecordByKey: jest.fn(),
  getAllFavorites: jest.fn().mockResolvedValue({}),
  getAllPlayRecords: jest.fn().mockResolvedValue({}),
  getRecentPlayRecords: jest.fn().mockResolvedValue({
    'source-a+1': {
      title: '续看示例',
      source_name: '测试源',
      year: '2026',
      cover: 'https://img.example/continue.jpg',
      index: 1,
      total_episodes: 12,
      play_time: 60,
      total_time: 1800,
      save_time: 1,
      search_title: '续看示例',
    },
  }),
  subscribeToDataUpdates: jest.fn(() => jest.fn()),
}));

jest.mock('@/lib/douban.client', () => ({
  getDoubanCategories: jest.fn(async ({ kind }: { kind: string }) => {
    if (kind === 'movie') {
      return {
        code: 200,
        message: 'ok',
        list: [
          {
            id: 'hero-1',
            title: '庆余年',
            poster: 'https://img.example/hero.jpg',
            rate: '9.4',
            year: '2024',
          },
        ],
      };
    }
    return { code: 200, message: 'ok', list: [] };
  }),
  getDoubanRecommends: jest.fn(async () => ({
    code: 200,
    message: 'ok',
    alsoLiked: [],
    genreFallback: [],
  })),
}));

jest.mock(
  '@/components/PageLayout',
  () =>
    ({ children, tvMode }: { children: React.ReactNode; tvMode?: boolean }) =>
      (
        <div data-testid='page-layout' data-tv-mode={tvMode}>
          {children}
        </div>
      )
);

jest.mock('@/components/ScrollableRow', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

jest.mock('@/components/VideoCard', () => ({
  __esModule: true,
  default: ({
    title,
    tvMode,
    showFavoriteAction,
    type,
    typeName,
    episodes,
    currentEpisode,
    linkParams,
    updateBadgeText,
    updateBadgeLabel,
    onBeforeNavigate,
  }: {
    title: string;
    tvMode?: boolean;
    showFavoriteAction?: boolean;
    type?: string;
    typeName?: string;
    episodes?: number;
    currentEpisode?: number;
    linkParams?: Record<string, string>;
    updateBadgeText?: string;
    updateBadgeLabel?: string;
    onBeforeNavigate?: () => void;
  }) => (
    <div>
      <div
        data-tv-card-mode={tvMode}
        data-show-favorite-action={showFavoriteAction}
        data-type={type}
        data-type-name={typeName}
        data-episodes={episodes}
        data-current-episode={currentEpisode}
        data-link-episode={linkParams?.episode}
        data-update-badge={updateBadgeText}
        onClick={onBeforeNavigate}
      >
        {title}
      </div>
      {updateBadgeText ? (
        <span data-favorite-update-badge='true' aria-label={updateBadgeLabel}>
          {updateBadgeText}
        </span>
      ) : null}
      {typeName ? <span>{typeName}</span> : null}
    </div>
  ),
}));

describe('Home page composition', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    mockSearchParams = new URLSearchParams();
    push.mockReset();
    replace.mockReset();
    jest.mocked(dbClient.clearAllFavorites).mockReset();
    jest.mocked(dbClient.getAllPlayRecords).mockReset();
    jest.mocked(dbClient.getAllPlayRecords).mockResolvedValue({});
    jest.mocked(dbClient.subscribeToDataUpdates).mockReset();
    jest
      .mocked(dbClient.subscribeToDataUpdates)
      .mockImplementation(() => jest.fn());
    jest.mocked(getDoubanRecommends).mockReset();
    jest.mocked(getDoubanRecommends).mockResolvedValue({
      code: 200,
      message: 'ok',
      alsoLiked: [],
      genreFallback: [],
    });
    jest.mocked(Swal.fire).mockReset();
  });

  afterEach(() => {
    delete (global as { fetch?: typeof fetch }).fetch;
  });

  it('leads with the personalized hero, then Continue Watching, then the catalog', async () => {
    render(<HomePage />);
    await screen.findAllByText('庆余年');

    // 首屏推荐：热榜里评分最高的条目，带一句可读的推荐理由
    // （首屏在等待 TMDB 与本地信号时先渲染骨架，所以要等标题出现）
    await screen.findByRole('heading', { name: '庆余年' });
    const hero = screen.getByRole('region', { name: '为你推荐' });
    expect(
      within(hero).getByRole('heading', { name: '庆余年' })
    ).toBeInTheDocument();
    expect(within(hero).getByText('本周口碑高分')).toBeInTheDocument();
    expect(
      within(hero).getByRole('link', { name: /立即播放/i })
    ).toHaveAttribute(
      'href',
      '/play?title=%E5%BA%86%E4%BD%99%E5%B9%B4&year=2024&stype=movie&from=home-banner'
    );

    const continueHeading = await screen.findByRole('heading', {
      name: '继续观看',
    });
    const continueSection = continueHeading.closest('section');
    expect(continueSection).not.toBeNull();
    expect(
      within(continueSection as HTMLElement).getByRole('link', {
        name: /全部历史/i,
      })
    ).toHaveAttribute('href', '/history');

    // 首屏推荐在最上，继续观看在片库之前
    const catalogSection = screen
      .getByRole('heading', { name: '热门电影' })
      .closest('section');
    expect(catalogSection).not.toBeNull();
    expect(
      within(catalogSection as HTMLElement).getByRole('link', {
        name: /全部电影/i,
      })
    ).toHaveAttribute('href', '/douban?type=movie');
    expect(
      hero.compareDocumentPosition(catalogSection as HTMLElement) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      (continueSection as HTMLElement).compareDocumentPosition(
        catalogSection as HTMLElement
      ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    expect(
      screen.getByRole('heading', { name: '首页', level: 1 })
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('navigation', { name: '影片分类' })).getByRole(
        'link',
        { name: '电影' }
      )
    ).toHaveAttribute('href', '/douban?type=movie');
    expect(
      screen.queryByText('影视聚合搜索与在线播放')
    ).not.toBeInTheDocument();
  });

  it('passes type="tv" to popular TV show cards so they display 剧集 instead of 综艺', async () => {
    jest
      .mocked(getDoubanCategories)
      .mockResolvedValueOnce({
        code: 200,
        message: 'ok',
        list: [
          {
            id: 'movie-1',
            title: '热门电影示例',
            poster: 'https://img.example/movie.jpg',
            rate: '8.5',
            year: '2025',
          },
        ],
      })
      .mockResolvedValueOnce({
        code: 200,
        message: 'ok',
        list: [
          {
            id: 'tv-1',
            title: '热门剧集示例',
            poster: 'https://img.example/tv.jpg',
            rate: '8.9',
            year: '2025',
          },
        ],
      })
      .mockResolvedValueOnce({
        code: 200,
        message: 'ok',
        list: [
          {
            id: 'show-1',
            title: '热门综艺示例',
            poster: 'https://img.example/show.jpg',
            rate: '8.2',
            year: '2025',
          },
        ],
      });

    render(<HomePage />);

    const tvSection = screen.getByRole('region', { name: '热门剧集' });
    const tvCard = await within(tvSection).findByText('热门剧集示例');
    expect(tvCard).toHaveAttribute('data-type', 'tv');
    expect(tvCard).toHaveAttribute('data-type-name', '剧集');
    expect(within(tvSection).getByText('剧集')).toBeInTheDocument();
    expect(within(tvSection).queryByText('综艺')).not.toBeInTheDocument();

    const varietySection = screen.getByRole('region', { name: '热门综艺' });
    expect(within(varietySection).getByText('综艺')).toBeInTheDocument();
  });

  it('keeps TV mode on catalog cards, continue watching and history', async () => {
    mockSearchParams.set('tv', '1');
    render(<HomePage />);
    await screen.findAllByText('庆余年');
    expect(screen.getByTestId('page-layout')).toHaveAttribute(
      'data-tv-mode',
      'true'
    );
    // 页面上有两处「庆余年」：首屏推荐标题 + 片库卡片，这里断言卡片本身
    const catalogCard = screen
      .getAllByText('庆余年')
      .find((element) => element.hasAttribute('data-tv-card-mode'));
    expect(catalogCard).toHaveAttribute('data-tv-card-mode', 'true');
    // 电视端首屏同样是可聚焦的推荐区，播放入口带电视参数
    await screen.findByRole('link', { name: /立即播放/i });
    const hero = screen.getByRole('region', { name: '为你推荐' });
    expect(
      within(hero).getByRole('link', { name: /立即播放/i })
    ).toHaveAttribute(
      'href',
      '/play?title=%E5%BA%86%E4%BD%99%E5%B9%B4&year=2024&stype=movie&from=home-banner&tv=1'
    );
    expect(
      screen.queryByRole('navigation', { name: '影片分类' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '全部历史' })).toHaveAttribute(
      'href',
      '/history?tv=1'
    );
    expect(await screen.findByText('续看示例')).toHaveAttribute(
      'data-tv-card-mode',
      'true'
    );
  });

  it.each([false, true])(
    'offers discovery when a catalog is empty, preserving TV mode (%s)',
    async (tvMode) => {
      if (tvMode) mockSearchParams.set('tv', '1');
      render(<HomePage />);
      await screen.findAllByText('庆余年');

      const section = screen.getByRole('region', { name: '热门剧集' });
      expect(section).toHaveAttribute('aria-busy', 'false');
      expect(
        within(section).getByText('片单暂未显示，可以前往发现页继续浏览。')
      ).toBeInTheDocument();
      expect(
        within(section).getByRole('link', { name: '前往发现' })
      ).toHaveAttribute('href', `/douban?type=tv&tv=${tvMode ? '1' : '0'}`);
    }
  );

  it('keeps TV favorites accessible and confirms before clearing the collection', async () => {
    mockSearchParams = new URLSearchParams('tab=favorites&tv=1');
    jest.mocked(dbClient.getAllFavorites).mockResolvedValueOnce({
      'source-a+1': {
        title: '收藏示例',
        source_name: '测试源',
        year: '2026',
        cover: 'https://img.example/favorite.jpg',
        total_episodes: 12,
        save_time: 1,
      },
    });
    jest.mocked(Swal.fire).mockResolvedValueOnce({
      isConfirmed: false,
      isDenied: false,
      isDismissed: true,
    });
    render(<HomePage />);
    expect(await screen.findByText('收藏示例')).toHaveAttribute(
      'data-tv-card-mode',
      'true'
    );
    expect(screen.getByTestId('page-layout')).toHaveAttribute(
      'data-tv-mode',
      'true'
    );
    expect(
      screen.queryByRole('button', { name: '清空全部收藏' })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '管理收藏' }));
    fireEvent.click(screen.getByRole('button', { name: '清空全部收藏' }));
    await waitFor(() =>
      expect(Swal.fire).toHaveBeenCalledWith(
        expect.objectContaining({ focusCancel: true })
      )
    );
    expect(dbClient.clearAllFavorites).not.toHaveBeenCalled();
    jest.mocked(Swal.fire).mockResolvedValueOnce({
      isConfirmed: true,
      isDenied: false,
      isDismissed: false,
    });
    fireEvent.click(screen.getByRole('button', { name: '清空全部收藏' }));
    await waitFor(() =>
      expect(dbClient.clearAllFavorites).toHaveBeenCalledTimes(1)
    );
  });

  it('filters favorites, syncs category to URL, and exposes removal only during management', async () => {
    mockSearchParams = new URLSearchParams('tab=favorites');
    jest.mocked(dbClient.getAllFavorites).mockResolvedValueOnce({
      'source-a+movie': {
        title: '收藏电影',
        source_name: '测试源',
        year: '2026',
        cover: '',
        total_episodes: 1,
        save_time: 2,
      },
      'source-a+series': {
        title: '收藏剧集',
        source_name: '测试源',
        year: '2026',
        cover: '',
        total_episodes: 12,
        save_time: 1,
      },
    });
    render(<HomePage />);
    expect(await screen.findByText('收藏电影')).toHaveAttribute(
      'data-show-favorite-action',
      'false'
    );
    expect(screen.queryByText(/部已收藏影片/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '电影' }));
    expect(replace).toHaveBeenLastCalledWith('/?tab=favorites&category=movie', {
      scroll: false,
    });
    expect(screen.getByText('收藏电影')).toBeInTheDocument();
    expect(screen.queryByText('收藏剧集')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '管理收藏' }));
    expect(screen.getByText('收藏电影')).toHaveAttribute(
      'data-show-favorite-action',
      'true'
    );
    fireEvent.click(screen.getByRole('button', { name: '剧集' }));
    expect(replace).toHaveBeenLastCalledWith('/?tab=favorites&category=tv', {
      scroll: false,
    });
    expect(screen.getByText('收藏剧集')).toBeInTheDocument();
    expect(screen.queryByText('收藏电影')).not.toBeInTheDocument();
    expect(dbClient.clearAllFavorites).not.toHaveBeenCalled();
  });

  it('offers 查看全部收藏 when a filtered favorites category is empty and paginates beyond 24 items', async () => {
    mockSearchParams = new URLSearchParams('tab=favorites&category=tv');
    const manyMovies: Record<string, dbClient.Favorite> = {};
    for (let i = 1; i <= 26; i += 1) {
      manyMovies[`source-a+movie-${i}`] = {
        title: `电影${i}`,
        source_name: '测试源',
        year: '2026',
        cover: '',
        total_episodes: 1,
        save_time: 100 - i,
      };
    }
    jest.mocked(dbClient.getAllFavorites).mockResolvedValueOnce(manyMovies);

    render(<HomePage />);

    expect(await screen.findByText('该分类下暂无收藏')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看全部收藏' }));
    expect(replace).toHaveBeenLastCalledWith('/?tab=favorites', {
      scroll: false,
    });

    expect(screen.getByText('电影1')).toBeInTheDocument();
    expect(screen.getByText('电影24')).toBeInTheDocument();
    expect(screen.queryByText('电影25')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '显示更多收藏' }));
    expect(screen.getByText('电影25')).toBeInTheDocument();
    expect(screen.getByText('电影26')).toBeInTheDocument();
  });

  it('applies unified 1A M4 update rules, exposes 2B targetEpisode, ignores old mid-watch shows and regressions, and clears badges on click or catch-up', async () => {
    mockSearchParams = new URLSearchParams('tab=favorites');
    const watchedContentKey = buildWatchProgressContentKey({
      title: '庆余年',
      year: '2024',
    });
    const oldShowContentKey = buildWatchProgressContentKey({
      title: '老完结剧',
      year: '2020',
    });

    // Seed baseline for the unwatched show so an episode increase surfaces a badge.
    localStorage.setItem(
      SERIES_UPDATE_BASELINES_STORAGE_KEY,
      JSON.stringify({ 'source-a+unwatched': 12 })
    );

    jest.mocked(dbClient.getAllFavorites).mockResolvedValueOnce({
      'source-a+watched': {
        title: '庆余年',
        source_name: '测试源',
        year: '2024',
        cover: '',
        total_episodes: 12,
        save_time: 4,
      },
      'source-a+unwatched': {
        title: '未看追更剧',
        source_name: '测试源',
        year: '2025',
        cover: '',
        total_episodes: 12,
        save_time: 3,
      },
      'source-a+old39': {
        title: '老完结剧',
        source_name: '测试源',
        year: '2020',
        cover: '',
        total_episodes: 39,
        save_time: 2,
      },
      'source-a+regressed': {
        title: '回退保护剧',
        source_name: '测试源',
        year: '2025',
        cover: '',
        total_episodes: 12,
        save_time: 1,
      },
    });

    jest.mocked(dbClient.getAllPlayRecords).mockResolvedValueOnce({
      [buildWatchProgressStorageKey(watchedContentKey, 11)]: {
        title: '庆余年',
        source_name: '另一源',
        year: '2024',
        cover: '',
        index: 12,
        total_episodes: 12,
        play_time: 2300,
        total_time: 2400,
        save_time: 100,
      },
      [buildWatchProgressStorageKey(oldShowContentKey, 6)]: {
        title: '老完结剧',
        source_name: '测试源',
        year: '2020',
        cover: '',
        index: 7,
        total_episodes: 39,
        play_time: 900,
        total_time: 2700,
        save_time: 90,
      },
    });

    const listenerRef: {
      current: ((records: Record<string, dbClient.PlayRecord>) => void) | null;
    } = { current: null };
    jest
      .mocked(dbClient.subscribeToDataUpdates)
      .mockImplementation((eventType, callback) => {
        if (eventType === 'playRecordsUpdated') {
          listenerRef.current = callback as (
            records: Record<string, dbClient.PlayRecord>
          ) => void;
        }
        return jest.fn();
      });

    (global as { fetch?: typeof fetch }).fetch = jest.fn(
      async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('id=watched')) {
          return {
            ok: true,
            json: async () => ({ episodes: new Array(14).fill('ep') }),
          } as Response;
        }
        if (url.includes('id=unwatched')) {
          return {
            ok: true,
            json: async () => ({ episodes: new Array(13).fill('ep') }),
          } as Response;
        }
        if (url.includes('id=old39')) {
          return {
            ok: true,
            json: async () => ({ episodes: new Array(39).fill('ep') }),
          } as Response;
        }
        if (url.includes('id=regressed')) {
          return {
            ok: true,
            json: async () => ({ episodes: new Array(8).fill('ep') }),
          } as Response;
        }
        return { ok: false, json: async () => ({}) } as Response;
      }
    ) as unknown as typeof fetch;

    render(<HomePage />);

    // Cross-source wp: play record sets currentEpisode=12 immediately.
    const watchedCard = await screen.findByText('庆余年');
    expect(watchedCard).toHaveAttribute('data-current-episode', '12');

    // Progressive refresh surfaces compact 新 +N 集 badges for caught-up and unwatched series.
    await waitFor(() => {
      expect(screen.getByText('新 +2 集')).toBeInTheDocument();
      expect(screen.getByText('新 +1 集')).toBeInTheDocument();
    });

    // Caught-up 12/12 (watched) growing to 14 passes 2B targetEpisode=13.
    expect(watchedCard).toHaveAttribute('data-link-episode', '13');
    expect(watchedCard).toHaveAttribute('data-episodes', '14');

    // Unwatched growing 12 -> 13 shows 新 +1 集 without targetEpisode.
    const unwatchedCard = screen.getByText('未看追更剧');
    expect(unwatchedCard).toHaveAttribute('data-episodes', '13');
    expect(unwatchedCard).not.toHaveAttribute('data-link-episode');

    // Old 39-ep show watched mid-way at ep 7 never shows a false-positive badge.
    const oldCard = screen.getByText('老完结剧');
    expect(oldCard).toHaveAttribute('data-episodes', '39');
    expect(oldCard).not.toHaveAttribute('data-update-badge');

    // Regression response (8 < 12) does not lower episodes or show a false badge.
    const regressedCard = screen.getByText('回退保护剧');
    expect(regressedCard).toHaveAttribute('data-episodes', '12');
    expect(regressedCard).not.toHaveAttribute('data-update-badge');

    // Clicking an updated favorite marks it seen and clears its badge.
    fireEvent.click(unwatchedCard);
    expect(screen.queryByText('新 +1 集')).not.toBeInTheDocument();

    // playRecordsUpdated catching up to ep 14 clears the watched badge automatically.
    await waitFor(() => expect(listenerRef.current).not.toBeNull());
    act(() => {
      listenerRef.current?.({
        [buildWatchProgressStorageKey(watchedContentKey, 13)]: {
          title: '庆余年',
          source_name: '另一源',
          year: '2024',
          cover: '',
          index: 14,
          total_episodes: 14,
          play_time: 500,
          total_time: 2400,
          save_time: 200,
        },
      });
    });

    await waitFor(() => {
      expect(screen.queryByText('新 +2 集')).not.toBeInTheDocument();
    });
  });

  it('hydrates cross-source shared cache from Home with zero detail fetches and syncs external markSeriesUpdateSeen', async () => {
    mockSearchParams = new URLSearchParams('tab=favorites');
    const contentKey = resolveSeriesContentKey({
      title: '跨源缓存剧',
      year: '2026',
    });

    localStorage.setItem(
      SERIES_DETAIL_CACHE_STORAGE_KEY,
      JSON.stringify({
        'source-home+999': {
          totalEpisodes: 15,
          fetchedAt: Date.now(),
          contentKey,
        },
      })
    );

    jest.mocked(dbClient.getAllFavorites).mockResolvedValueOnce({
      'source-fav+1': {
        title: '跨源缓存剧',
        source_name: '收藏源',
        year: '2026',
        cover: '',
        total_episodes: 12,
        save_time: 10,
      },
    });

    const mockFetch = jest.fn();
    (global as { fetch?: typeof fetch }).fetch =
      mockFetch as unknown as typeof fetch;

    render(<HomePage />);

    const card = await screen.findByText('跨源缓存剧');
    expect(card).toHaveAttribute('data-episodes', '15');
    expect(screen.getByText('新 +3 集')).toBeInTheDocument();
    expect(mockFetch).not.toHaveBeenCalled();

    // Marking seen from another view (e.g. Home/History) clears Favorites badge immediately.
    act(() => {
      markSeriesUpdateSeen(
        { routeKey: 'source-home+999', title: '跨源缓存剧', year: '2026' },
        15
      );
    });

    await waitFor(() => {
      expect(screen.queryByText('新 +3 集')).not.toBeInTheDocument();
    });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('renders 3+2 personalized Hero and 猜你喜欢 rail between Continue Watching and TopRatedRail for deep watch history', async () => {
    const now = Date.now();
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

    jest.mocked(dbClient.getRecentPlayRecords).mockResolvedValue({
      'source-a+fr': {
        title: '凡人修仙传 年番4',
        source_name: '测试源',
        year: '2024',
        cover: 'https://img.example/fr.jpg',
        index: 16,
        total_episodes: 100,
        play_time: 1200,
        total_time: 1400,
        save_time: now - 60_000,
      },
      'source-a+xn': {
        title: '仙逆',
        source_name: '测试源',
        year: '2023',
        cover: 'https://img.example/xn.jpg',
        index: 10,
        total_episodes: 80,
        play_time: 1000,
        total_time: 1200,
        save_time: now - 120_000,
      },
    });
    jest.mocked(dbClient.getAllFavorites).mockResolvedValueOnce({
      'source-a+jl': {
        title: '剑来',
        source_name: '测试源',
        year: '2024',
        cover: 'https://img.example/jl.jpg',
        total_episodes: 26,
        save_time: now - 180_000,
      },
    });

    jest
      .mocked(getDoubanCategories)
      .mockResolvedValueOnce({
        code: 200,
        message: 'ok',
        list: [
          {
            id: 'm-1',
            title: '奥本海默',
            poster: 'https://img.example/m1.jpg',
            rate: '8.9',
            year: '2023',
            regions: ['美国'],
            genres: ['传记', '历史'],
          },
          {
            id: 'm-2',
            title: '沙丘2',
            poster: 'https://img.example/m2.jpg',
            rate: '8.6',
            year: '2024',
            regions: ['美国'],
            genres: ['科幻', '动作'],
          },
        ],
      })
      .mockResolvedValueOnce({
        code: 200,
        message: 'ok',
        list: [
          {
            id: 't-1',
            title: '漫长的季节',
            poster: 'https://img.example/t1.jpg',
            rate: '9.4',
            year: '2023',
            regions: ['中国大陆'],
            genres: ['悬疑', '犯罪'],
          },
        ],
      })
      .mockResolvedValueOnce({
        code: 200,
        message: 'ok',
        list: [],
      });

    jest.mocked(getDoubanRecommends).mockImplementation(async ({ title }) => {
      if (title.includes('凡人修仙传')) {
        return {
          code: 200,
          message: 'ok',
          alsoLiked: [
            {
              id: 'rec-1',
              title: '牧神记',
              poster: 'https://img.example/rec1.jpg',
              rate: '8.8',
              year: '2024',
              regions: ['中国大陆'],
              genres: ['动画', '奇幻'],
            },
            {
              id: 'rec-2',
              title: '沧元图',
              poster: 'https://img.example/rec2.jpg',
              rate: '8.7',
              year: '2023',
              regions: ['中国大陆'],
              genres: ['动画', '奇幻'],
            },
            {
              id: 'rec-3',
              title: '吞噬星空',
              poster: 'https://img.example/rec3.jpg',
              rate: '8.5',
              year: '2024',
              regions: ['中国大陆'],
              genres: ['动画', '科幻'],
            },
            {
              id: 'rec-4',
              title: '遮天',
              poster: 'https://img.example/rec4.jpg',
              rate: '8.3',
              year: '2023',
              regions: ['中国大陆'],
              genres: ['动画', '奇幻'],
            },
            {
              id: 'rec-5',
              title: '完美世界',
              poster: 'https://img.example/rec5.jpg',
              rate: '8.1',
              year: '2021',
              regions: ['中国大陆'],
              genres: ['动画', '奇幻'],
            },
          ],
          genreFallback: [],
        };
      }
      return {
        code: 200,
        message: 'ok',
        alsoLiked: [],
        genreFallback: [],
        resolvedSubject: {
          id: '36094711',
          title,
          kind: 'tv',
          year: '2024',
          rate: '8.4',
          poster: 'https://img.example/jl.jpg',
          regions: ['中国大陆'],
          genres: ['动画', '武侠'],
        },
      };
    });

    try {
      render(<HomePage />);

      // Hero leads with personalized seed recall and keeps 5 slides (3 personalized + 2 mainstream hot)
      await screen.findByRole('heading', { name: '牧神记' });
      const hero = screen.getByRole('region', { name: '为你推荐' });
      expect(
        within(hero).getByText('看过《凡人修仙传》的人也喜欢')
      ).toBeInTheDocument();

      const dotButtons = within(hero).getAllByRole('button', {
        name: /^第 \d+ 张推荐：/,
      });
      expect(dotButtons).toHaveLength(5);
      const dotLabels = dotButtons.map(
        (btn) => btn.getAttribute('aria-label') || ''
      );
      expect(dotLabels.slice(0, 3)).toEqual([
        '第 1 张推荐：牧神记',
        '第 2 张推荐：沧元图',
        '第 3 张推荐：遮天',
      ]);
      expect(dotLabels.slice(3)).toEqual(
        expect.arrayContaining([
          expect.stringContaining('奥本海默'),
          expect.stringContaining('沙丘2'),
        ])
      );

      // 「猜你喜欢」 sits between 「继续观看」 and 「豆瓣高分 Top 10」
      const railSection = screen.getByRole('region', { name: '猜你喜欢' });
      expect(within(railSection).getByText('常看国产动画')).toBeInTheDocument();
      expect(within(railSection).getByText('吞噬星空')).toBeInTheDocument();
      expect(within(railSection).getByText('完美世界')).toBeInTheDocument();
      expect(within(railSection).queryByText('牧神记')).not.toBeInTheDocument();

      const continueSection = screen
        .getByRole('heading', { name: '继续观看' })
        .closest('section') as HTMLElement;
      const topRatedSection = screen.getByRole('region', {
        name: '豆瓣高分 Top 10',
      });
      expect(
        continueSection.compareDocumentPosition(railSection) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      expect(
        railSection.compareDocumentPosition(topRatedSection) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    } finally {
      jest.mocked(dbClient.getRecentPlayRecords).mockResolvedValue({
        'source-a+1': {
          title: '续看示例',
          source_name: '测试源',
          year: '2026',
          cover: 'https://img.example/continue.jpg',
          index: 1,
          total_episodes: 12,
          play_time: 60,
          total_time: 1800,
          save_time: 1,
          search_title: '续看示例',
        },
      });
    }
  });

  it('hides 猜你喜欢 rail and falls back to hot lists on cold-start or accidental 30s bounce', async () => {
    jest.mocked(dbClient.getRecentPlayRecords).mockResolvedValue({
      'source-a+bounce': {
        title: '误点剧集',
        source_name: '测试源',
        year: '2025',
        cover: 'https://img.example/bounce.jpg',
        index: 1,
        total_episodes: 24,
        play_time: 30,
        total_time: 2400,
        save_time: Date.now(),
      },
    });
    jest.mocked(dbClient.getAllFavorites).mockResolvedValueOnce({});

    try {
      render(<HomePage />);

      await screen.findByRole('heading', { name: '庆余年' });
      const hero = screen.getByRole('region', { name: '为你推荐' });
      expect(within(hero).getByText('本周口碑高分')).toBeInTheDocument();
      expect(
        screen.queryByRole('region', { name: '猜你喜欢' })
      ).not.toBeInTheDocument();
      expect(getDoubanRecommends).not.toHaveBeenCalled();
    } finally {
      jest.mocked(dbClient.getRecentPlayRecords).mockResolvedValue({
        'source-a+1': {
          title: '续看示例',
          source_name: '测试源',
          year: '2026',
          cover: 'https://img.example/continue.jpg',
          index: 1,
          total_episodes: 12,
          play_time: 60,
          total_time: 1800,
          save_time: 1,
          search_title: '续看示例',
        },
      });
    }
  });
});
