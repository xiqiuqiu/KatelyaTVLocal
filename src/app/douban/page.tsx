/* eslint-disable no-console,react-hooks/exhaustive-deps */

'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';

import { getDoubanCategories } from '@/lib/douban.client';
import { buildTvModeHref, isTvMode } from '@/lib/tv-interaction';
import { DoubanItem } from '@/lib/types';
import {
  catalogNavigationItems,
  isNavigationItemActive,
} from '@/lib/ui/navigation';
import { getDoubanPageMeta } from '@/lib/ui/page-meta';

import DoubanSelector, {
  resolveDoubanSelections,
} from '@/components/DoubanSelector';
import PageLayout from '@/components/PageLayout';
import {
  LoadingRing,
  SkeletonPosterCard,
} from '@/components/ui/LoadingPrimitives';
import PageHeader from '@/components/ui/PageHeader';
import PosterGrid from '@/components/ui/PosterGrid';
import Surface from '@/components/ui/Surface';
import VideoCard from '@/components/VideoCard';

export const runtime = 'edge';

function DoubanPageClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tvMode = isTvMode(searchParams);
  const type = searchParams.get('type') || 'movie';
  const tagParam = searchParams.get('tag');
  const regionParam = searchParams.get('region');
  const initialSelections = resolveDoubanSelections(
    type,
    tagParam,
    regionParam
  );

  const [error, setError] = useState('');
  const [doubanData, setDoubanData] = useState<DoubanItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentPage, setCurrentPage] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const loadingRef = useRef<HTMLDivElement>(null);

  const [primarySelection, setPrimarySelection] = useState<string>(
    initialSelections.primary
  );
  const [secondarySelection, setSecondarySelection] = useState<string>(
    initialSelections.secondary
  );

  // URL 参数变化时同步筛选状态（切换类型或浏览器前进/后退）
  useEffect(() => {
    const resolved = resolveDoubanSelections(type, tagParam, regionParam);
    setPrimarySelection(resolved.primary);
    setSecondarySelection(resolved.secondary);
    setCurrentPage(0);
  }, [type, tagParam, regionParam]);

  // 生成骨架屏数据
  const skeletonData = Array.from({ length: 25 }, (_, index) => index);

  // 生成API请求参数的辅助函数
  const getRequestParams = useCallback(
    (pageStart: number) => {
      // 当type为tv或show时，kind统一为'tv'，category使用type本身
      if (type === 'tv' || type === 'show') {
        return {
          kind: 'tv' as const,
          category: type,
          type: secondarySelection,
          pageLimit: 25,
          pageStart,
        };
      }

      // 电影类型保持原逻辑
      return {
        kind: type as 'tv' | 'movie',
        category: primarySelection,
        type: secondarySelection,
        pageLimit: 25,
        pageStart,
      };
    },
    [type, primarySelection, secondarySelection]
  );

  // 条件变化时加载首页数据
  useEffect(() => {
    let cancelled = false;
    setDoubanData([]);
    setCurrentPage(0);
    setHasMore(true);
    setIsLoadingMore(false);
    setLoading(true);
    setError('');

    const load = async () => {
      try {
        const data = await getDoubanCategories(getRequestParams(0));
        if (cancelled) return;

        if (data.code === 200) {
          setDoubanData(data.list);
          setHasMore(data.list.length === 25);
        } else {
          throw new Error(data.message || '获取数据失败');
        }
      } catch (err) {
        if (cancelled) return;
        console.error(err);
        setError('内容暂时加载失败，请重试。');
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void load();

    return () => {
      cancelled = true;
    };
  }, [getRequestParams, retryToken]);

  // 单独处理 currentPage 变化（加载更多）
  useEffect(() => {
    if (currentPage <= 0) return;

    let cancelled = false;
    const fetchMoreData = async () => {
      try {
        setIsLoadingMore(true);

        const data = await getDoubanCategories(
          getRequestParams(currentPage * 25)
        );
        if (cancelled) return;

        if (data.code === 200) {
          setDoubanData((prev) => [...prev, ...data.list]);
          setHasMore(data.list.length === 25);
        } else {
          throw new Error(data.message || '获取数据失败');
        }
      } catch (err) {
        if (!cancelled) {
          console.error(err);
        }
      } finally {
        if (!cancelled) {
          setIsLoadingMore(false);
        }
      }
    };

    void fetchMoreData();
    return () => {
      cancelled = true;
    };
  }, [currentPage, getRequestParams]);

  // 设置滚动监听
  useEffect(() => {
    // 如果没有更多数据或正在加载，则不设置监听
    if (
      tvMode ||
      error ||
      !hasMore ||
      isLoadingMore ||
      loading ||
      typeof IntersectionObserver === 'undefined'
    ) {
      return;
    }

    // 确保 loadingRef 存在
    if (!loadingRef.current) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && hasMore && !isLoadingMore) {
          setCurrentPage((prev) => prev + 1);
        }
      },
      { threshold: 0.1 }
    );

    observer.observe(loadingRef.current);

    return () => {
      observer.disconnect();
    };
  }, [tvMode, error, hasMore, isLoadingMore, loading]);

  const syncSelectionsToUrl = useCallback(
    (nextPrimary: string, nextSecondary: string) => {
      const params = new URLSearchParams();
      params.set('type', type);
      if (type === 'movie' && nextPrimary) {
        params.set('tag', nextPrimary);
      }
      if (nextSecondary) {
        params.set('region', nextSecondary);
      }
      if (tvMode) {
        params.set('tv', '1');
      }
      router.replace?.(`/douban?${params.toString()}`, { scroll: false });
    },
    [router, tvMode, type]
  );

  // 处理选择器变化
  const handlePrimaryChange = useCallback(
    (value: string) => {
      if (value !== primarySelection) {
        setCurrentPage(0);
        setPrimarySelection(value);
        syncSelectionsToUrl(value, secondarySelection);
      }
    },
    [primarySelection, secondarySelection, syncSelectionsToUrl]
  );

  const handleSecondaryChange = useCallback(
    (value: string) => {
      if (value !== secondarySelection) {
        setCurrentPage(0);
        setSecondarySelection(value);
        syncSelectionsToUrl(primarySelection, value);
      }
    },
    [primarySelection, secondarySelection, syncSelectionsToUrl]
  );

  const getActivePath = () => {
    const params = new URLSearchParams();
    if (type) params.set('type', type);

    const queryString = params.toString();
    const activePath = `/douban${queryString ? `?${queryString}` : ''}`;
    return activePath;
  };

  const pageHeaderMeta = getDoubanPageMeta(type);
  const activePath = getActivePath();

  return (
    <PageLayout
      activePath={activePath}
      tvMode={tvMode}
      modeHref={`/douban?${searchParams.toString()}`}
    >
      <div className='ui-discovery-page ui-library-page space-y-8'>
        <PageHeader
          className='ui-library-header'
          title={pageHeaderMeta.title}
          action={
            tvMode ? undefined : (
              <nav aria-label='影片分类' className='ui-kind-switch md:hidden'>
                {catalogNavigationItems.map((item) => (
                  <Link
                    key={item.key}
                    href={buildTvModeHref(item.href, tvMode)}
                    data-active={isNavigationItemActive(activePath, item.href)}
                    aria-current={
                      isNavigationItemActive(activePath, item.href)
                        ? 'page'
                        : undefined
                    }
                    className='ui-nav-item'
                  >
                    {item.label}
                  </Link>
                ))}
              </nav>
            )
          }
        />

        <section className='space-y-4'>
          <Surface className='ui-discovery-controls' variant='plain'>
            <DoubanSelector
              type={type as 'movie' | 'tv' | 'show'}
              primarySelection={primarySelection}
              secondarySelection={secondarySelection}
              onPrimaryChange={handlePrimaryChange}
              onSecondaryChange={handleSecondaryChange}
            />
          </Surface>
        </section>

        <div className='ui-library-posters min-w-0'>
          {/* 内容网格 */}
          <PosterGrid className='grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6'>
            {loading
              ? // 显示骨架屏
                skeletonData.map((index) => (
                  <SkeletonPosterCard
                    key={index}
                    className='w-full'
                    delayIndex={index}
                    lines={2}
                    widths={['76%', '52%']}
                  />
                ))
              : // 显示实际数据
                doubanData.map((item, index) => (
                  <div key={`${item.title}-${index}`} className='w-full'>
                    <VideoCard
                      from='douban'
                      tvMode={tvMode}
                      title={item.title}
                      poster={item.poster}
                      douban_id={item.id}
                      rate={item.rate}
                      year={item.year}
                      typeName={
                        type === 'movie'
                          ? '电影'
                          : type === 'tv'
                          ? '剧集'
                          : '综艺'
                      }
                      type={type === 'movie' ? 'movie' : ''} // 电影类型严格控制，tv 不控
                    />
                  </div>
                ))}
          </PosterGrid>

          {/* 加载更多指示器 */}
          {hasMore && !loading && !error && (
            <div
              ref={(el) => {
                if (el && el.offsetParent !== null) {
                  (
                    loadingRef as React.MutableRefObject<HTMLDivElement | null>
                  ).current = el;
                }
              }}
              className='flex justify-center mt-12 py-8'
              data-tv-focus-band='true'
            >
              {tvMode ? (
                <button
                  type='button'
                  className='ui-secondary-button'
                  disabled={isLoadingMore}
                  data-tv-focus-key='discovery-more'
                  onClick={() => setCurrentPage((prev) => prev + 1)}
                >
                  {isLoadingMore ? '加载中…' : '加载更多'}
                </button>
              ) : isLoadingMore ? (
                <div
                  role='status'
                  className='flex items-center gap-3 text-[rgb(var(--ui-text-muted))]'
                >
                  <LoadingRing className='h-5 w-5' />
                  <span>加载中…</span>
                </div>
              ) : null}
            </div>
          )}

          {/* 没有更多数据提示 */}
          {!hasMore && doubanData.length > 0 && (
            <Surface
              className='ui-discovery-end mt-8 px-6 py-5 text-center text-[rgb(var(--ui-text-muted))]'
              variant='plain'
            >
              已加载全部内容
            </Surface>
          )}

          {/* 空状态 */}
          {error && !loading && (
            <div className='ui-empty-state' role='alert'>
              <p>{error}</p>
              <button
                type='button'
                className='ui-primary-button'
                onClick={() => setRetryToken((prev) => prev + 1)}
              >
                重新加载
              </button>
            </div>
          )}
          {!loading && !error && doubanData.length === 0 && (
            <Surface className='ui-empty-state mt-8' variant='plain'>
              暂无相关内容
            </Surface>
          )}
        </div>
      </div>
    </PageLayout>
  );
}

const DoubanFallback = () => {
  return (
    <PageLayout activePath='/douban'>
      <div className='ui-discovery-page ui-library-page space-y-8'>
        <PageHeader
          className='ui-library-header'
          title={getDoubanPageMeta('movie').title}
        />
        <div
          className='ui-library-posters min-w-0'
          aria-label='正在加载片单'
          aria-busy='true'
        >
          <PosterGrid className='grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6'>
            {Array.from({ length: 25 }, (_, index) => index).map((index) => (
              <SkeletonPosterCard
                key={index}
                className='w-full'
                delayIndex={index}
                lines={2}
                widths={['76%', '52%']}
              />
            ))}
          </PosterGrid>
        </div>
      </div>
    </PageLayout>
  );
};

export default function DoubanPage() {
  return (
    <Suspense fallback={<DoubanFallback />}>
      <DoubanPageClient />
    </Suspense>
  );
}
