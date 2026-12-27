/* eslint-disable react-hooks/exhaustive-deps */

'use client';

import { ChevronRight } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

// 客户端收藏 API
import {
  type Favorite,
  type PlayRecord,
  clearAllFavorites,
  getAllFavorites,
  getAllPlayRecords,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import { getDoubanCategories } from '@/lib/douban.client';
import {
  type SeriesUpdateBadge,
  computeSeriesUpdateBadge,
  getCachedSeriesEpisodes,
  markSeriesUpdateSeen,
  refreshSeriesEpisodes,
  resolveSeriesContentKey,
  resolveSeriesWatchSummary,
  seedSeriesUpdateBaseline,
  subscribeToSeriesUpdates,
} from '@/lib/series-updates';
import { buildTopRated } from '@/lib/top-rated';
import { buildTvModeHref, isTvMode } from '@/lib/tv-interaction';
import { DoubanItem } from '@/lib/types';
import { catalogNavigationItems } from '@/lib/ui/navigation';
import { homeTabMeta, pageSectionLabels } from '@/lib/ui/page-meta';
import useInfiniteLoadMore from '@/lib/ui/use-infinite-load-more';
import { useMediaQuery } from '@/lib/ui/use-media-query';

import CapsuleSwitch from '@/components/CapsuleSwitch';
import ContinueWatching from '@/components/ContinueWatching';
import HomeHero, { HomeHeroSkeleton } from '@/components/HomeHero';
import HomePersonalizedRail from '@/components/HomePersonalizedRail';
import PageLayout from '@/components/PageLayout';
import TopRatedRail from '@/components/TopRatedRail';
import ActionLink from '@/components/ui/ActionLink';
import { SkeletonPosterCard } from '@/components/ui/LoadingPrimitives';
import PageHeader from '@/components/ui/PageHeader';
import PosterGrid from '@/components/ui/PosterGrid';
import SectionHeader from '@/components/ui/SectionHeader';
import useHomePersonalization from '@/components/useHomePersonalization';
import useHomeSignals from '@/components/useHomeSignals';
import VideoCard from '@/components/VideoCard';

export const runtime = 'edge';

function HomeCategoryLinks() {
  return (
    <nav aria-label='影片分类' className='ui-home-channels-actions'>
      {catalogNavigationItems.map((item) => (
        <ActionLink key={item.key} href={item.href}>
          {item.label}
          <ChevronRight aria-hidden className='h-3.5 w-3.5 opacity-60' />
        </ActionLink>
      ))}
    </nav>
  );
}

function HomePosterSection({
  actionLabel = pageSectionLabels.viewMore,
  href,
  items,
  loading,
  title,
  tvMode,
  type,
}: {
  actionLabel?: string;
  href: string;
  items: DoubanItem[];
  loading: boolean;
  title: string;
  tvMode: boolean;
  type?: string;
}) {
  return (
    <section
      aria-label={title}
      aria-busy={loading}
      className='ui-home-poster-section space-y-4'
    >
      <SectionHeader
        action={
          tvMode ? null : (
            <ActionLink href={href}>
              {actionLabel}
              <ChevronRight className='h-4 w-4' />
            </ActionLink>
          )
        }
        title={title}
      />
      {!loading && items.length === 0 ? (
        <div className='ui-home-empty'>
          <p>片单暂未显示，可以前往发现页继续浏览。</p>
          <ActionLink href={buildTvModeHref(href, tvMode)}>
            前往发现
            <ChevronRight aria-hidden className='h-4 w-4' />
          </ActionLink>
        </div>
      ) : (
        <PosterGrid
          className={
            tvMode
              ? 'grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-5'
              : 'grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6'
          }
        >
          {loading
            ? Array.from({ length: 12 }).map((_, index) => (
                <div key={index} className='w-full'>
                  <SkeletonPosterCard
                    delayIndex={index}
                    widths={['78%', '54%']}
                  />
                </div>
              ))
            : items.map((item, index) => (
                <div key={`${item.id}-${index}`} className='w-full'>
                  <VideoCard
                    douban_id={item.id}
                    from='douban'
                    poster={item.poster}
                    rate={item.rate}
                    size={tvMode ? 'default' : 'small'}
                    tvMode={tvMode}
                    title={item.title}
                    type={type}
                    typeName={
                      type === 'movie'
                        ? '电影'
                        : type === 'tv'
                        ? '剧集'
                        : '综艺'
                    }
                    year={item.year}
                  />
                </div>
              ))}
        </PosterGrid>
      )}
    </section>
  );
}

type FavoriteItem = {
  favKey: string;
  contentKey: string;
  id: string;
  source: string;
  title: string;
  poster: string;
  episodes: number;
  storedEpisodes: number;
  year?: string;
  source_name: string;
  currentEpisode?: number;
  maxWatchedEpisode: number;
  search_title?: string;
  updateBadge?: SeriesUpdateBadge | null;
};

const FAVORITES_PAGE_SIZE = 24;

function buildFavoriteItems(
  allFavorites: Record<string, Favorite>,
  allPlayRecords: Record<string, PlayRecord>,
  fetchedEpisodes: Record<string, number>
): FavoriteItem[] {
  return Object.entries(allFavorites)
    .sort(([, a], [, b]) => b.save_time - a.save_time)
    .map(([favKey, fav]) => {
      const plusIndex = favKey.indexOf('+');
      const source = plusIndex >= 0 ? favKey.slice(0, plusIndex) : '';
      const id = plusIndex >= 0 ? favKey.slice(plusIndex + 1) : favKey;

      const contentKey = resolveSeriesContentKey({
        routeKey: favKey,
        title: fav.title,
        search_title: fav.search_title,
        year: fav.year,
      });
      const identity = {
        routeKey: favKey,
        contentKey,
        title: fav.title,
        search_title: fav.search_title,
        year: fav.year,
      };

      const watchSummary = resolveSeriesWatchSummary(
        {
          ...identity,
          storedTotalEpisodes: fav.total_episodes,
        },
        allPlayRecords
      );
      const storedEpisodes = Math.max(
        fav.total_episodes || 0,
        watchSummary.latestTotalEpisodes
      );
      seedSeriesUpdateBaseline(identity, storedEpisodes);

      const cached = getCachedSeriesEpisodes(identity) ?? 0;
      const fetched = Math.max(fetchedEpisodes[favKey] ?? 0, cached);
      const effectiveEpisodes = Math.max(storedEpisodes, fetched);
      const updateBadge = computeSeriesUpdateBadge({
        ...identity,
        storedTotalEpisodes: storedEpisodes,
        fetchedEpisodes: fetched,
        maxWatchedEpisode: watchSummary.maxWatchedEpisode,
        latestRecord: watchSummary.latestRecord,
        maxEpisodeRecord: watchSummary.maxEpisodeRecord,
      });

      return {
        favKey,
        contentKey,
        id,
        source,
        title: fav.title,
        year: fav.year,
        poster: fav.cover,
        episodes: effectiveEpisodes,
        storedEpisodes,
        source_name: fav.source_name,
        currentEpisode: watchSummary.latestEpisode,
        maxWatchedEpisode: watchSummary.maxWatchedEpisode,
        search_title: fav?.search_title,
        updateBadge,
      };
    });
}

function parseFavoriteCategory(value: string | null): 'all' | 'movie' | 'tv' {
  if (value === 'movie' || value === 'tv') return value;
  return 'all';
}

function HomeFavorites({
  currentHeaderMeta,
  favoriteCategory,
  favoriteItems,
  favoritesAttempt,
  favoritesError,
  favoritesLoading,
  filteredFavorites,
  managingFavorites,
  onClearFavorites,
  onFavoriteCardOpen,
  onFavoriteCategoryChange,
  onFetchedEpisodes,
  setFavoritesAttempt,
  setManagingFavorites,
  tvMode,
}: {
  currentHeaderMeta: { title: string };
  favoriteCategory: 'all' | 'movie' | 'tv';
  favoriteItems: FavoriteItem[];
  favoritesAttempt: number;
  favoritesError: string;
  favoritesLoading: boolean;
  filteredFavorites: FavoriteItem[];
  managingFavorites: boolean;
  onClearFavorites: () => void;
  onFavoriteCardOpen: (item: FavoriteItem) => void;
  onFavoriteCategoryChange: (value: 'all' | 'movie' | 'tv') => void;
  onFetchedEpisodes: (favKey: string, totalEpisodes: number) => void;
  setFavoritesAttempt: (value: number) => void;
  setManagingFavorites: (value: boolean) => void;
  tvMode: boolean;
}) {
  const [visibleCount, setVisibleCount] = useState(FAVORITES_PAGE_SIZE);
  const listContainerRef = useRef<HTMLElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const refreshedKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setVisibleCount(FAVORITES_PAGE_SIZE);
  }, [favoriteCategory]);

  useEffect(() => {
    refreshedKeysRef.current.clear();
  }, [favoritesAttempt]);

  const visibleFavorites = filteredFavorites.slice(0, visibleCount);
  const hasMoreFavorites = filteredFavorites.length > visibleCount;

  const visibleRefreshTargets = useMemo(() => {
    if (favoritesLoading || favoritesError) {
      return [];
    }
    return visibleFavorites
      .filter((item) => item.episodes > 1 && item.source && item.id)
      .map((item) => ({
        routeKey: item.favKey,
        contentKey: item.contentKey || undefined,
        source: item.source,
        id: item.id,
        episodes: item.episodes,
      }));
  }, [favoritesError, favoritesLoading, visibleFavorites]);

  const visibleRefreshKey = visibleRefreshTargets
    .map((item) => item.routeKey)
    .join('|');

  useEffect(() => {
    if (!visibleRefreshKey) {
      return;
    }

    const targets = visibleRefreshTargets
      .filter((item) => !refreshedKeysRef.current.has(item.routeKey))
      .filter((item) => {
        const cached = getCachedSeriesEpisodes({
          routeKey: item.routeKey,
          contentKey: item.contentKey,
        });
        if (cached !== null) {
          refreshedKeysRef.current.add(item.routeKey);
          onFetchedEpisodes(item.routeKey, cached);
          return false;
        }
        return true;
      })
      .slice(0, FAVORITES_PAGE_SIZE);

    if (targets.length === 0) {
      return;
    }

    const controller = new AbortController();

    void refreshSeriesEpisodes(targets, {
      signal: controller.signal,
      concurrency: 3,
      maxItems: FAVORITES_PAGE_SIZE,
      onResult: (routeKey, totalEpisodes) => {
        if (controller.signal.aborted) {
          return;
        }
        refreshedKeysRef.current.add(routeKey);
        onFetchedEpisodes(routeKey, totalEpisodes);
      },
    }).then(() => {
      if (controller.signal.aborted) {
        return;
      }
      targets.forEach((target) => {
        refreshedKeysRef.current.add(target.routeKey);
      });
    });

    return () => {
      controller.abort();
    };
  }, [visibleRefreshKey, favoritesAttempt, onFetchedEpisodes]);

  useInfiniteLoadMore({
    enabled: !favoritesLoading && !favoritesError,
    hasMore: hasMoreFavorites,
    itemCount: visibleFavorites.length,
    onLoadMore: () => setVisibleCount((prev) => prev + FAVORITES_PAGE_SIZE),
    tvMode,
    tvPrefetchTailCount: 5,
    containerRef: listContainerRef,
    sentinelRef,
  });

  const handleClearAll = async () => {
    const { default: Swal } = await import('sweetalert2');
    const result = await Swal.fire({
      title: '清空全部收藏？',
      text: '清空后需要重新收藏影片。',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: '清空全部收藏',
      cancelButtonText: '取消',
      focusCancel: true,
      customClass: {
        popup: tvMode ? 'tv-history-confirm' : '',
      },
    });
    if (!result.isConfirmed) return;
    await clearAllFavorites();
    onClearFavorites();
  };

  return (
    <div className='ui-home-content ui-favorites-page ui-library-page'>
      <PageHeader
        className='ui-library-header'
        title={currentHeaderMeta.title}
      />
      <div className='ui-home-content'>
        <section
          aria-label='收藏片单'
          className='ui-library-posters space-y-4'
          ref={listContainerRef}
        >
          {favoriteItems.length > 0 && (
            <div className='flex flex-wrap items-center justify-between gap-3'>
              <CapsuleSwitch
                aria-label='收藏分类'
                active={favoriteCategory}
                onChange={(value) =>
                  onFavoriteCategoryChange(parseFavoriteCategory(value))
                }
                options={[
                  { value: 'all', label: '全部' },
                  { value: 'movie', label: '电影' },
                  { value: 'tv', label: '剧集' },
                ]}
              />
              <div className='flex flex-wrap items-center gap-2'>
                {managingFavorites ? (
                  <button
                    type='button'
                    className='ui-secondary-button ui-history-danger'
                    onClick={() => void handleClearAll()}
                  >
                    清空全部收藏
                  </button>
                ) : null}
                <button
                  type='button'
                  aria-pressed={managingFavorites}
                  onClick={() => setManagingFavorites(!managingFavorites)}
                  className='ui-secondary-button'
                >
                  {managingFavorites ? '完成管理' : '管理收藏'}
                </button>
              </div>
            </div>
          )}
          <PosterGrid
            className={
              tvMode
                ? 'grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-5'
                : 'grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6'
            }
          >
            {favoritesLoading
              ? Array.from({ length: 6 }, (_, index) => (
                  <SkeletonPosterCard key={index} widths={['78%', '54%']} />
                ))
              : visibleFavorites.map((item) => (
                  <div key={item.favKey} className='w-full'>
                    <VideoCard
                      currentEpisode={item.currentEpisode}
                      episodes={item.episodes}
                      from='favorite'
                      id={item.id}
                      linkParams={
                        item.updateBadge?.targetEpisode
                          ? { episode: String(item.updateBadge.targetEpisode) }
                          : undefined
                      }
                      onBeforeNavigate={() => onFavoriteCardOpen(item)}
                      poster={item.poster}
                      query={item.search_title}
                      showFavoriteAction={managingFavorites}
                      source={item.source}
                      source_name={item.source_name}
                      title={item.title}
                      tvMode={tvMode}
                      type={item.episodes > 1 ? 'tv' : ''}
                      updateBadgeLabel={item.updateBadge?.ariaLabel}
                      updateBadgeText={item.updateBadge?.badgeText}
                      year={item.year}
                    />
                  </div>
                ))}
            {!favoritesLoading &&
              (favoritesError || filteredFavorites.length === 0) && (
                <div className='ui-empty-state col-span-full'>
                  <p role={favoritesError ? 'alert' : 'status'}>
                    {favoritesError ||
                      (favoriteItems.length
                        ? '该分类下暂无收藏'
                        : '暂无收藏内容')}
                  </p>
                  {favoritesError ? (
                    <button
                      type='button'
                      className='ui-secondary-button'
                      onClick={() => setFavoritesAttempt(favoritesAttempt + 1)}
                    >
                      重试加载
                    </button>
                  ) : favoriteItems.length > 0 ? (
                    <button
                      type='button'
                      className='ui-secondary-button'
                      onClick={() => onFavoriteCategoryChange('all')}
                    >
                      查看全部收藏
                    </button>
                  ) : (
                    <ActionLink href={buildTvModeHref('/search', tvMode)}>
                      去搜索影片
                    </ActionLink>
                  )}
                </div>
              )}
          </PosterGrid>
          {!favoritesLoading && hasMoreFavorites ? (
            <div
              className='flex justify-center pt-2'
              data-tv-focus-band='true'
              ref={sentinelRef}
            >
              {!tvMode ? (
                <button
                  type='button'
                  className='ui-secondary-button'
                  onClick={() =>
                    setVisibleCount((prev) => prev + FAVORITES_PAGE_SIZE)
                  }
                >
                  显示更多收藏
                </button>
              ) : null}
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}

function HomeCatalog({
  hotMovies,
  hotTvShows,
  hotVarietyShows,
  loading,
  tvMode,
  testSession,
}: {
  hotMovies: DoubanItem[];
  hotTvShows: DoubanItem[];
  hotVarietyShows: DoubanItem[];
  loading: boolean;
  tvMode: boolean;
  testSession: boolean;
}) {
  // 侧栏从 768px 起出现，分类入口只在更窄的屏幕由首页承担
  const isDesktop = useMediaQuery('(min-width: 768px)');
  const signals = useHomeSignals();
  // 评分榜：三榜合池取前 10，纯展示排序，不涉及个人数据
  const topRated = useMemo(
    () =>
      buildTopRated({
        movies: hotMovies,
        tvShows: hotTvShows,
        varietyShows: hotVarietyShows,
      }),
    [hotMovies, hotTvShows, hotVarietyShows]
  );
  // 首屏个性化推荐与「猜你喜欢」横栏：融合本地历史口味、豆瓣种子召回与可选 AI 增强
  const personalization = useHomePersonalization({
    movies: hotMovies,
    tvShows: hotTvShows,
    varietyShows: hotVarietyShows,
    playRecords: signals.playRecords,
    favorites: signals.favorites,
    signalsLoading: signals.loading,
    catalogLoading: loading,
  });

  return (
    <div className='ui-home-content ui-home-catalog'>
      <HomeHero
        key={String(testSession)}
        testSession={testSession}
        // 热榜、本地信号与首屏种子召回就绪后才渲染，避免推荐列表变化导致首屏重排
        loading={loading || signals.loading || personalization.pending}
        recommendations={personalization.hero}
        tvMode={tvMode}
      />
      <h1 className='sr-only'>首页</h1>
      {/* 移动端没有侧栏，保留一行分类入口；桌面与 TV 由侧栏/顶部导航承担 */}
      {!tvMode && !isDesktop ? <HomeCategoryLinks /> : null}
      <ContinueWatching tvMode={tvMode} />

      <HomePersonalizedRail
        items={personalization.rail}
        tasteSummary={personalization.tasteSummary}
        tvMode={tvMode}
      />

      <TopRatedRail entries={topRated} tvMode={tvMode} />

      <HomePosterSection
        actionLabel='全部电影'
        href='/douban?type=movie'
        items={hotMovies.slice(0, 12)}
        loading={loading}
        title={pageSectionLabels.popularMovies}
        tvMode={tvMode}
        type='movie'
      />
      <HomePosterSection
        actionLabel='全部剧集'
        href='/douban?type=tv'
        items={hotTvShows.slice(0, 12)}
        loading={loading}
        title={pageSectionLabels.popularShows}
        tvMode={tvMode}
        type='tv'
      />
      <HomePosterSection
        actionLabel='全部综艺'
        href='/douban?type=show'
        items={hotVarietyShows.slice(0, 12)}
        loading={loading}
        title={pageSectionLabels.popularVariety}
        tvMode={tvMode}
      />
    </div>
  );
}

function HomeClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const activeTab =
    searchParams.get('tab') === 'favorites' ? 'favorites' : 'home';
  const tvMode = isTvMode(searchParams);
  const categoryFromUrl = parseFavoriteCategory(searchParams.get('category'));
  const [hotMovies, setHotMovies] = useState<DoubanItem[]>([]);
  const [hotTvShows, setHotTvShows] = useState<DoubanItem[]>([]);
  const [hotVarietyShows, setHotVarietyShows] = useState<DoubanItem[]>([]);
  const [loading, setLoading] = useState(true);

  // 收藏夹数据

  const [favoriteItems, setFavoriteItems] = useState<FavoriteItem[]>([]);
  const [favoriteCategory, setFavoriteCategory] = useState<
    'all' | 'movie' | 'tv'
  >(categoryFromUrl);
  const [managingFavorites, setManagingFavorites] = useState(false);
  const [favoritesLoading, setFavoritesLoading] = useState(true);
  const [favoritesError, setFavoritesError] = useState('');
  const [favoritesAttempt, setFavoritesAttempt] = useState(0);
  const favoritesMapRef = useRef<Record<string, Favorite>>({});
  const playRecordsMapRef = useRef<Record<string, PlayRecord>>({});
  const fetchedEpisodesRef = useRef<Record<string, number>>({});

  useEffect(() => {
    setFavoriteCategory(categoryFromUrl);
  }, [categoryFromUrl]);

  const handleFavoriteCategoryChange = useCallback(
    (nextCategory: 'all' | 'movie' | 'tv') => {
      setFavoriteCategory(nextCategory);
      const params = new URLSearchParams();
      params.set('tab', 'favorites');
      if (nextCategory !== 'all') {
        params.set('category', nextCategory);
      }
      if (tvMode) {
        params.set('tv', '1');
      }
      router.replace?.(`/?${params.toString()}`, { scroll: false });
    },
    [router, tvMode]
  );

  const filteredFavorites = favoriteItems.filter(
    (item) =>
      favoriteCategory === 'all' ||
      (favoriteCategory === 'tv' ? item.episodes > 1 : item.episodes <= 1)
  );

  useEffect(() => {
    const fetchDoubanData = async () => {
      try {
        setLoading(true);

        // 并行获取热门电影、热门剧集和热门综艺
        const [moviesData, tvShowsData, varietyShowsData] = await Promise.all([
          getDoubanCategories({
            kind: 'movie',
            category: '热门',
            type: '全部',
          }),
          getDoubanCategories({ kind: 'tv', category: 'tv', type: 'tv' }),
          getDoubanCategories({ kind: 'tv', category: 'show', type: 'show' }),
        ]);

        if (moviesData.code === 200) {
          setHotMovies(moviesData.list);
        }

        if (tvShowsData.code === 200) {
          setHotTvShows(tvShowsData.list);
        }

        if (varietyShowsData.code === 200) {
          setHotVarietyShows(varietyShowsData.list);
        }
      } catch (error) {
        // 静默处理错误，避免控制台警告
        // console.error('获取豆瓣数据失败:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchDoubanData();
  }, []);

  // 处理收藏数据更新的函数
  const hydrateCachedEpisodes = useCallback(
    (allFavorites: Record<string, Favorite>) => {
      for (const [favKey, fav] of Object.entries(allFavorites)) {
        const cached = getCachedSeriesEpisodes({
          routeKey: favKey,
          title: fav.title,
          search_title: fav.search_title,
          year: fav.year,
        });
        if (cached !== null) {
          const previous = fetchedEpisodesRef.current[favKey] ?? 0;
          if (cached > previous) {
            fetchedEpisodesRef.current[favKey] = cached;
          }
        }
      }
    },
    []
  );

  const rebuildFavoriteItems = useCallback(() => {
    setFavoriteItems(
      buildFavoriteItems(
        favoritesMapRef.current,
        playRecordsMapRef.current,
        fetchedEpisodesRef.current
      )
    );
  }, []);

  const handleFetchedEpisodes = useCallback(
    (favKey: string, totalEpisodes: number) => {
      const previous = fetchedEpisodesRef.current[favKey] ?? 0;
      const next = Math.max(previous, totalEpisodes);
      if (next <= previous) {
        return;
      }
      fetchedEpisodesRef.current[favKey] = next;
      rebuildFavoriteItems();
    },
    [rebuildFavoriteItems]
  );

  const handleFavoriteCardOpen = useCallback(
    (item: FavoriteItem) => {
      if (!item.updateBadge) {
        return;
      }
      markSeriesUpdateSeen(
        {
          routeKey: item.favKey,
          contentKey: item.contentKey,
          title: item.title,
          search_title: item.search_title,
          year: item.year,
        },
        item.updateBadge.latestEpisodes
      );
      rebuildFavoriteItems();
    },
    [rebuildFavoriteItems]
  );

  const handleClearFavorites = useCallback(() => {
    favoritesMapRef.current = {};
    fetchedEpisodesRef.current = {};
    setFavoriteItems([]);
  }, []);

  // 当切换到收藏夹时加载收藏数据
  useEffect(() => {
    if (activeTab !== 'favorites') return;

    let cancelled = false;

    const loadFavorites = async () => {
      setFavoritesLoading(true);
      setFavoritesError('');
      try {
        const [allFavorites, allPlayRecords] = await Promise.all([
          getAllFavorites(),
          getAllPlayRecords().catch(() => ({})),
        ]);
        if (cancelled) return;
        favoritesMapRef.current = allFavorites;
        playRecordsMapRef.current = allPlayRecords;
        hydrateCachedEpisodes(allFavorites);
        rebuildFavoriteItems();
      } catch {
        if (!cancelled) {
          setFavoritesError('收藏加载失败，请重试。');
        }
      } finally {
        if (!cancelled) {
          setFavoritesLoading(false);
        }
      }
    };

    loadFavorites();

    // 监听收藏和播放记录更新事件
    const unsubscribeFavorites = subscribeToDataUpdates(
      'favoritesUpdated',
      (newFavorites: Record<string, Favorite>) => {
        favoritesMapRef.current = newFavorites;
        hydrateCachedEpisodes(newFavorites);
        rebuildFavoriteItems();
      }
    );
    const unsubscribePlayRecords = subscribeToDataUpdates(
      'playRecordsUpdated',
      (newPlayRecords: Record<string, PlayRecord>) => {
        playRecordsMapRef.current = newPlayRecords;
        rebuildFavoriteItems();
      }
    );
    const unsubscribeSeriesUpdates = subscribeToSeriesUpdates(() => {
      rebuildFavoriteItems();
    });

    return () => {
      cancelled = true;
      unsubscribeFavorites();
      unsubscribePlayRecords();
      unsubscribeSeriesUpdates();
    };
  }, [
    activeTab,
    favoritesAttempt,
    hydrateCachedEpisodes,
    rebuildFavoriteItems,
  ]);

  const currentHeaderMeta =
    activeTab === 'favorites' ? homeTabMeta.favorites : homeTabMeta.home;

  if (activeTab === 'favorites') {
    return (
      <PageLayout activePath='/?tab=favorites' tvMode={tvMode}>
        <HomeFavorites
          currentHeaderMeta={currentHeaderMeta}
          favoriteCategory={favoriteCategory}
          favoriteItems={favoriteItems}
          favoritesAttempt={favoritesAttempt}
          favoritesError={favoritesError}
          favoritesLoading={favoritesLoading}
          filteredFavorites={filteredFavorites}
          managingFavorites={managingFavorites}
          onClearFavorites={handleClearFavorites}
          onFavoriteCardOpen={handleFavoriteCardOpen}
          onFavoriteCategoryChange={handleFavoriteCategoryChange}
          onFetchedEpisodes={handleFetchedEpisodes}
          setFavoritesAttempt={setFavoritesAttempt}
          setManagingFavorites={setManagingFavorites}
          tvMode={tvMode}
        />
      </PageLayout>
    );
  }

  return (
    <PageLayout activePath='/' tvMode={tvMode}>
      <HomeCatalog
        testSession={searchParams.get('playbackTest') === '1'}
        hotMovies={hotMovies}
        hotTvShows={hotTvShows}
        hotVarietyShows={hotVarietyShows}
        loading={loading}
        tvMode={tvMode}
      />
    </PageLayout>
  );
}

const HomeFallback = () => {
  return (
    <PageLayout activePath='/'>
      <div className='ui-home-content ui-home-catalog'>
        <HomeHeroSkeleton />
        <h1 className='sr-only'>首页</h1>
        <ContinueWatching />

        {[
          pageSectionLabels.popularMovies,
          pageSectionLabels.popularShows,
          pageSectionLabels.popularVariety,
        ].map((title, sectionIndex) => (
          <section key={sectionIndex} className='space-y-4'>
            <SectionHeader title={title} />
            <PosterGrid className='grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6'>
              {Array.from({ length: 12 }).map((_, index) => (
                <div key={index} className='w-full'>
                  <SkeletonPosterCard
                    delayIndex={index}
                    widths={['78%', '54%']}
                  />
                </div>
              ))}
            </PosterGrid>
          </section>
        ))}
      </div>
    </PageLayout>
  );
};

export default function Home() {
  return (
    <Suspense fallback={<HomeFallback />}>
      <HomeClient />
    </Suspense>
  );
}
