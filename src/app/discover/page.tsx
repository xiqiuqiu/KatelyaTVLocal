'use client';

import { RefreshCw } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  type DiscoverFilters,
  type DiscoverMedia,
  buildDiscoverParams,
  createDefaultFilters,
  getYearOptions,
  hasActiveFilters,
  LANGUAGE_OPTIONS,
  mapDiscoverItem,
  RATING_OPTIONS,
  SORT_OPTIONS,
} from '@/lib/tmdb/discover';
import { buildTmdbImageUrl } from '@/lib/tmdb/matching';
import { buildTvModeHref, isTvMode } from '@/lib/tv-interaction';

import PageLayout from '@/components/PageLayout';
import ActionLink from '@/components/ui/ActionLink';
import {
  LoadingRing,
  SkeletonPosterCard,
} from '@/components/ui/LoadingPrimitives';
import PageHeader from '@/components/ui/PageHeader';
import PosterGrid from '@/components/ui/PosterGrid';
import VideoCard from '@/components/VideoCard';

export const runtime = 'edge';

interface GenreOption {
  id: number;
  name: string;
}

interface ChipGroupProps {
  label: string;
  children: React.ReactNode;
}

function ChipGroup({ label, children }: ChipGroupProps) {
  return (
    <div className='ui-filter-row'>
      <span className='ui-filter-row-label'>{label}</span>
      <div className='ui-filter-row-chips'>{children}</div>
    </div>
  );
}

function parseDiscoverFiltersFromParams(
  searchParams: Pick<URLSearchParams, 'get'>
): DiscoverFilters {
  const mediaParam = searchParams.get('media');
  const media: DiscoverMedia = mediaParam === 'tv' ? 'tv' : 'movie';
  const defaults = createDefaultFilters(media);

  const genresParam = searchParams.get('genres');
  const genres = genresParam
    ? genresParam
        .split(',')
        .map((entry) => Number.parseInt(entry, 10))
        .filter((id) => Number.isInteger(id) && id > 0)
    : [];

  const yearRangeParam = searchParams.get('yearRange');
  const validYearRange =
    yearRangeParam &&
    getYearOptions().some((option) => option.key === yearRangeParam)
      ? yearRangeParam
      : null;

  const minRatingParam = searchParams.get('minRating');
  const parsedRating = minRatingParam ? Number(minRatingParam) : NaN;
  const validMinRating = RATING_OPTIONS.some(
    (option) => option.value === parsedRating
  )
    ? parsedRating
    : null;

  const languageParam = searchParams.get('language');
  const validLanguage =
    languageParam &&
    LANGUAGE_OPTIONS.some((option) => option.value === languageParam)
      ? languageParam
      : null;

  const sortByParam = searchParams.get('sortBy');
  const validSortBy =
    sortByParam && SORT_OPTIONS.some((option) => option.value === sortByParam)
      ? sortByParam
      : defaults.sortBy;

  return {
    media,
    genres,
    yearRange: validYearRange,
    minRating: validMinRating,
    language: validLanguage,
    sortBy: validSortBy,
  };
}

function buildDiscoverHref(filters: DiscoverFilters, tvMode: boolean): string {
  const params = new URLSearchParams();
  if (filters.media !== 'movie') params.set('media', filters.media);
  if (filters.genres.length > 0) params.set('genres', filters.genres.join(','));
  if (filters.yearRange) params.set('yearRange', filters.yearRange);
  if (filters.minRating !== null) {
    params.set('minRating', String(filters.minRating));
  }
  if (filters.language) params.set('language', filters.language);
  if (filters.sortBy !== createDefaultFilters(filters.media).sortBy) {
    params.set('sortBy', filters.sortBy);
  }
  if (tvMode) params.set('tv', '1');
  const query = params.toString();
  return query ? `/discover?${query}` : '/discover';
}

function DiscoverPageClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tvMode = isTvMode(searchParams);

  const [filters, setFilters] = useState<DiscoverFilters>(() =>
    parseDiscoverFiltersFromParams(searchParams)
  );
  const [genres, setGenres] = useState<GenreOption[]>([]);
  const [items, setItems] = useState<ReturnType<typeof mapDiscoverItem>[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [disabled, setDisabled] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const media = filters.media;

  // 类型列表跟着 movie / tv 切换
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch(
          `/api/tmdb/genre/${media}/list?language=zh-CN`
        );
        if (!response.ok) return;
        const payload = (await response.json()) as { genres?: GenreOption[] };
        if (cancelled) return;
        setGenres(payload.genres ?? []);
      } catch {
        if (!cancelled) setGenres([]);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [media]);

  const fetchPage = useCallback(
    async (nextPage: number, current: DiscoverFilters) => {
      const params = buildDiscoverParams(current, nextPage);
      const query = new URLSearchParams(params);
      const response = await fetch(
        `/api/tmdb/discover/${current.media}?${query.toString()}`
      );
      if (!response.ok) {
        if (response.status === 503) {
          setDisabled(true);
          throw new Error('disabled');
        }
        throw new Error(`discover ${response.status}`);
      }
      const payload = (await response.json()) as {
        results?: unknown[];
        total_pages?: number;
      };
      const results = Array.isArray(payload.results) ? payload.results : [];
      return {
        items: results.map((item) =>
          mapDiscoverItem(item as Parameters<typeof mapDiscoverItem>[0])
        ),
        hasMore:
          results.length > 0 && nextPage < (payload.total_pages ?? nextPage),
      };
    },
    []
  );

  // 筛选变化 → 重新从第 1 页拉
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    setDisabled(false);
    // 保留上一批结果，等新数据到了再整体替换，避免网格整块消失造成闪屏
    setPage(1);
    setHasMore(true);

    fetchPage(1, filters)
      .then((result) => {
        if (cancelled) return;
        setItems(result.items);
        setHasMore(result.hasMore);
      })
      .catch((reason: Error) => {
        if (cancelled || reason.message === 'disabled') return;
        setError('筛选加载失败，请稍后重试');
        setHasMore(false);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [filters, fetchPage, retryToken]);

  const loadMore = useCallback(() => {
    if (loading || loadingMore || !hasMore || error || disabled) return;
    setLoadingMore(true);
    const nextPage = page + 1;
    fetchPage(nextPage, filters)
      .then((result) => {
        setItems((previous) => [...previous, ...result.items]);
        setPage(nextPage);
        setHasMore(result.hasMore);
      })
      .catch(() => setHasMore(false))
      .finally(() => setLoadingMore(false));
  }, [
    disabled,
    error,
    fetchPage,
    filters,
    hasMore,
    loading,
    loadingMore,
    page,
  ]);

  // 无限滚动
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (
      tvMode ||
      !sentinel ||
      loading ||
      loadingMore ||
      !hasMore ||
      error ||
      typeof IntersectionObserver === 'undefined'
    ) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        loadMore();
      },
      { rootMargin: '400px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [error, hasMore, loadMore, loading, loadingMore, tvMode]);

  const applyFilters = useCallback(
    (next: DiscoverFilters) => {
      setFilters(next);
      router.replace?.(buildDiscoverHref(next, tvMode), { scroll: false });
    },
    [router, tvMode]
  );

  const patchFilters = useCallback(
    (patch: Partial<DiscoverFilters>) => {
      applyFilters({ ...filters, ...patch });
    },
    [applyFilters, filters]
  );

  const toggleGenre = useCallback(
    (id: number) => {
      applyFilters({
        ...filters,
        genres: filters.genres.includes(id)
          ? filters.genres.filter((value) => value !== id)
          : [...filters.genres, id],
      });
    },
    [applyFilters, filters]
  );

  const resetFilters = useCallback(() => {
    applyFilters(createDefaultFilters(filters.media));
  }, [applyFilters, filters.media]);

  const active = hasActiveFilters(filters);
  const gridClass = tvMode
    ? 'grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-5'
    : 'grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6';

  const mediaTabs = useMemo(
    () =>
      [
        { key: 'movie' as DiscoverMedia, label: '电影' },
        { key: 'tv' as DiscoverMedia, label: '剧集' },
      ] as const,
    []
  );

  return (
    <PageLayout activePath='/discover' tvMode={tvMode}>
      <div className='ui-library-page space-y-6'>
        <PageHeader className='ui-library-header' title='筛选片库' />

        {!disabled ? (
          <section aria-label='筛选条件' className='ui-filter-panel'>
            <div className='ui-filter-panel-head'>
              <span className='ui-filter-panel-title'>筛选</span>
              {active ? (
                <button
                  className='ui-secondary-button ui-filter-reset'
                  onClick={resetFilters}
                  type='button'
                >
                  <RefreshCw aria-hidden className='h-3.5 w-3.5' />
                  重置筛选
                </button>
              ) : null}
            </div>

            <ChipGroup label='内容'>
              {mediaTabs.map((tab) => (
                <button
                  aria-pressed={media === tab.key}
                  className='ui-filter-chip'
                  key={tab.key}
                  onClick={() =>
                    // 电影与剧集的 genre id 不通用，切换时必须清空类型选择
                    applyFilters(createDefaultFilters(tab.key))
                  }
                  type='button'
                >
                  {tab.label}
                </button>
              ))}
            </ChipGroup>

            {genres.length > 0 ? (
              <ChipGroup label='类型'>
                {genres.map((genre) => (
                  <button
                    aria-pressed={filters.genres.includes(genre.id)}
                    className='ui-filter-chip'
                    key={genre.id}
                    onClick={() => toggleGenre(genre.id)}
                    type='button'
                  >
                    {genre.name}
                  </button>
                ))}
              </ChipGroup>
            ) : null}

            <ChipGroup label='年份'>
              <button
                aria-pressed={filters.yearRange === null}
                className='ui-filter-chip'
                onClick={() => patchFilters({ yearRange: null })}
                type='button'
              >
                不限
              </button>
              {getYearOptions().map(
                (option: { key: string; label: string }) => (
                  <button
                    aria-pressed={filters.yearRange === option.key}
                    className='ui-filter-chip'
                    key={option.key}
                    onClick={() =>
                      patchFilters({
                        yearRange:
                          filters.yearRange === option.key ? null : option.key,
                      })
                    }
                    type='button'
                  >
                    {option.label}
                  </button>
                )
              )}
            </ChipGroup>

            <ChipGroup label='评分'>
              <button
                aria-pressed={filters.minRating === null}
                className='ui-filter-chip'
                onClick={() => patchFilters({ minRating: null })}
                type='button'
              >
                不限
              </button>
              {RATING_OPTIONS.map((option) => (
                <button
                  aria-pressed={filters.minRating === option.value}
                  className='ui-filter-chip'
                  key={option.key}
                  onClick={() =>
                    patchFilters({
                      minRating:
                        filters.minRating === option.value
                          ? null
                          : option.value,
                    })
                  }
                  type='button'
                >
                  {option.label}
                </button>
              ))}
            </ChipGroup>

            <ChipGroup label='语言'>
              <button
                aria-pressed={filters.language === null}
                className='ui-filter-chip'
                onClick={() => patchFilters({ language: null })}
                type='button'
              >
                不限
              </button>
              {LANGUAGE_OPTIONS.map((option) => (
                <button
                  aria-pressed={filters.language === option.value}
                  className='ui-filter-chip'
                  key={option.key}
                  onClick={() =>
                    patchFilters({
                      language:
                        filters.language === option.value ? null : option.value,
                    })
                  }
                  type='button'
                >
                  {option.label}
                </button>
              ))}
            </ChipGroup>

            <ChipGroup label='排序'>
              {SORT_OPTIONS.map((option) => (
                <button
                  aria-pressed={filters.sortBy === option.value}
                  className='ui-filter-chip'
                  key={option.key}
                  onClick={() => patchFilters({ sortBy: option.value })}
                  type='button'
                >
                  {option.label}
                </button>
              ))}
            </ChipGroup>
          </section>
        ) : null}

        {disabled ? (
          <div className='ui-empty-state'>
            <p>筛选功能暂未开启</p>
            <ActionLink href={buildTvModeHref('/douban?type=movie', tvMode)}>
              浏览热门电影
            </ActionLink>
          </div>
        ) : error ? (
          <div className='ui-empty-state' role='alert'>
            <p>{error}</p>
            <button
              className='ui-secondary-button'
              onClick={() => setRetryToken((prev) => prev + 1)}
              type='button'
            >
              重试
            </button>
          </div>
        ) : loading && items.length === 0 ? (
          <PosterGrid className={gridClass}>
            {Array.from({ length: 12 }).map((_, index) => (
              <SkeletonPosterCard
                className='w-full'
                delayIndex={index}
                key={`skeleton-${index}`}
                widths={['76%', '52%']}
              />
            ))}
          </PosterGrid>
        ) : items.length === 0 ? (
          <div className='ui-empty-state'>
            <p>这个组合下没有找到影片。</p>
            <p className='ui-empty-state-hint'>试试放宽年份或评分条件。</p>
            {active ? (
              <button
                className='ui-secondary-button'
                onClick={resetFilters}
                type='button'
              >
                重置筛选
              </button>
            ) : null}
          </div>
        ) : (
          <div
            className='ui-discovery-grid'
            data-loading={loading || undefined}
          >
            <PosterGrid className={gridClass}>
              {items.map((item) => (
                <div className='w-full' key={item.id}>
                  <VideoCard
                    from='douban'
                    linkParams={{
                      from: 'discover',
                      alt: item.originalTitle,
                      stype: media,
                    }}
                    poster={buildTmdbImageUrl(item.posterPath, 'w342')}
                    rate={item.rate}
                    size={tvMode ? 'default' : 'small'}
                    title={item.title}
                    tvMode={tvMode}
                    type={media}
                    typeName={media === 'movie' ? '电影' : '剧集'}
                    year={item.year}
                  />
                </div>
              ))}
            </PosterGrid>
          </div>
        )}

        {tvMode && hasMore && !loading && !disabled ? (
          <div className='ui-discovery-more' data-tv-focus-band='true'>
            <button
              className='ui-secondary-button'
              disabled={loadingMore}
              onClick={loadMore}
              type='button'
            >
              {loadingMore ? '正在加载' : '加载更多'}
            </button>
          </div>
        ) : null}

        <div className='ui-discovery-sentinel' ref={sentinelRef} />
        {loadingMore ? (
          <div className='ui-discovery-loading'>
            <LoadingRing />
          </div>
        ) : null}
      </div>
    </PageLayout>
  );
}

function DiscoverFallback() {
  return (
    <PageLayout activePath='/discover'>
      <div className='ui-library-page space-y-6'>
        <PageHeader className='ui-library-header' title='筛选片库' />
        <PosterGrid className='grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6'>
          {Array.from({ length: 12 }).map((_, index) => (
            <SkeletonPosterCard
              className='w-full'
              delayIndex={index}
              key={`discover-fallback-${index}`}
              widths={['76%', '52%']}
            />
          ))}
        </PosterGrid>
      </div>
    </PageLayout>
  );
}

export default function DiscoverPage() {
  return (
    <Suspense fallback={<DiscoverFallback />}>
      <DiscoverPageClient />
    </Suspense>
  );
}
