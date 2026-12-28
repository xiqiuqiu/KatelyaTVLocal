/* eslint-disable react-hooks/exhaustive-deps, @typescript-eslint/no-explicit-any */
'use client';

import { ChevronUp, Search, Sparkles, X } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  addSearchHistory,
  clearSearchHistory,
  deleteSearchHistory,
  getSearchHistory,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import {
  type SearchCategory,
  buildSearchCategoryTabs,
  getSearchCardMeta,
} from '@/lib/search-category';
import { runTieredColdStartSearch } from '@/lib/search-early-return-client';
import { shouldSuggestAiFind } from '@/lib/search-result-ranking';
import {
  commitPendingReorder,
  createSearchStreamMergeState,
  mergeSearchStreamBatch,
  projectSearchStreamView,
} from '@/lib/search-stream-merge';
import { buildSourceSearchUrl, SOURCE_DATA_VERSION } from '@/lib/source-query';
import { buildTvModeHref, isTvMode } from '@/lib/tv-interaction';
import { SearchResult } from '@/lib/types';
import { pageMeta, pageSectionLabels } from '@/lib/ui/page-meta';
import {
  playbackPreferences,
  readBooleanPreference,
} from '@/lib/ui/preferences';
import useInfiniteLoadMore from '@/lib/ui/use-infinite-load-more';

import AiFindPanel from '@/components/AiFindPanel';
import CapsuleSwitch from '@/components/CapsuleSwitch';
import PageLayout from '@/components/PageLayout';
import TvSearchForm from '@/components/TvSearchForm';
import ActionLink from '@/components/ui/ActionLink';
import {
  SkeletonBlock,
  SkeletonResultCard,
} from '@/components/ui/LoadingPrimitives';
import PageHeader from '@/components/ui/PageHeader';
import PosterGrid from '@/components/ui/PosterGrid';
import SectionHeader from '@/components/ui/SectionHeader';
import Surface from '@/components/ui/Surface';
import Switch from '@/components/ui/Switch';
import VideoCard from '@/components/VideoCard';

export const runtime = 'edge';

const SEARCH_HISTORY_INITIAL_LIMIT = 10;
const SEARCH_RESULTS_PAGE_SIZE = 24;
const SEARCH_TIER1_DEADLINE_MS = 2000;
const SEARCH_TIER1_LIMIT = 5;

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function parseSearchCategory(value: string | null): SearchCategory | null {
  if (
    value === 'all' ||
    value === 'movie' ||
    value === 'tv' ||
    value === 'variety'
  ) {
    return value;
  }
  return null;
}

function parseViewMode(value: string | null): 'agg' | 'all' | null {
  if (value === 'agg' || value === 'all') {
    return value;
  }
  return null;
}

type SearchPageSession = {
  aggregatedResults: [string, SearchResult[]][];
  categoryTabOptions: any;
  changeResultCategory: (category: SearchCategory) => void;
  changeViewMode: (view: 'agg' | 'all') => void;
  commitPendingReorder: () => void;
  displayedResultCount: any;
  filteredSearchResults: SearchResult[];
  hasPendingReorder: boolean;
  historyLoaded: boolean;
  isLoading: any;
  isStreamingMore: boolean;
  modeHref: any;
  pendingBetterCount: number;
  refreshOrderButtonRef: RefObject<HTMLButtonElement>;
  resultCategory: SearchCategory;
  resultGridClass: any;
  resultSectionRef: RefObject<HTMLElement>;
  router: any;
  scrollToTop: any;
  searchError: any;
  searchHeaderSubtitle: any;
  searchHeaderTitle: any;
  searchHistory: string[];
  searchMode: 'normal' | 'ai';
  searchQuery: any;
  searchResults: any;
  setSearchAttempt: Dispatch<SetStateAction<number>>;
  setTvDraft: any;
  shouldShowAiFindGuide: any;
  showBackToTop: any;
  showResults: any;
  submitTvSearch: any;
  switchSearchMode: (mode: 'normal' | 'ai') => void;
  tvDraft: any;
  tvMode: any;
  viewMode: 'agg' | 'all';
};

function SearchPageHeading({ session }: { session: SearchPageSession }) {
  return (
    <PageHeader
      className='ui-search-header'
      subtitle={session.searchHeaderSubtitle}
      title={session.searchHeaderTitle}
    />
  );
}

function SearchModeBar({ session }: { session: SearchPageSession }) {
  return (
    <>
      <div className='ui-mode-tabs' aria-label='搜索方式'>
        {(['normal', 'ai'] as const).map((mode) => (
          <button
            key={mode}
            type='button'
            data-tv-focus-key={`search-mode:${mode}`}
            aria-pressed={session.searchMode === mode}
            onClick={() => session.switchSearchMode(mode)}
            className='ui-mode-tab inline-flex items-center gap-1.5'
          >
            {mode === 'ai' ? (
              <Sparkles
                aria-hidden='true'
                className='h-3.5 w-3.5'
                strokeWidth={2}
              />
            ) : (
              <Search
                aria-hidden='true'
                className='h-3.5 w-3.5'
                strokeWidth={2}
              />
            )}
            {mode === 'ai' ? 'AI 找片' : '普通搜索'}
          </button>
        ))}
      </div>

      {session.tvMode && session.searchMode === 'normal' ? (
        <TvSearchForm
          initialQuery={session.searchQuery}
          value={session.tvDraft}
          onQueryChange={session.setTvDraft}
          onSearch={session.submitTvSearch}
        />
      ) : null}
    </>
  );
}

function searchResultsViewKey(session: SearchPageSession) {
  if (session.searchMode === 'ai') return 'ai';
  return `normal-${session.isLoading ? 'loading' : 'ready'}`;
}

function SearchFilterBarSkeleton() {
  return (
    <div
      aria-hidden='true'
      className='flex flex-wrap items-center justify-between gap-3'
    >
      <div className='flex flex-wrap items-center gap-2'>
        {Array.from({ length: 4 }).map((_, index) => (
          <SkeletonBlock
            key={`search-filter-skeleton-${index}`}
            className='h-9 w-16 rounded-ui-sm'
          />
        ))}
      </div>
      <SkeletonBlock className='h-7 w-20 rounded-full' />
    </div>
  );
}

function SearchLoadingSection({ session }: { session: SearchPageSession }) {
  return (
    <section aria-label='搜索结果' aria-busy='true' className='space-y-4'>
      <SearchFilterBarSkeleton />
      <PosterGrid className={session.resultGridClass}>
        {Array.from({ length: 12 }).map((_, index) => (
          <SkeletonResultCard key={`search-skeleton-${index}`} />
        ))}
      </PosterGrid>
    </section>
  );
}

function SearchErrorSection({ session }: { session: SearchPageSession }) {
  return (
    <Surface className='space-y-4 p-6' variant='raised'>
      <p role='alert'>{session.searchError}</p>
      <button
        type='button'
        onClick={() => session.setSearchAttempt((attempt) => attempt + 1)}
        className='ui-primary-button'
      >
        重试搜索
      </button>
    </Surface>
  );
}

function SearchResultCards({ session }: { session: SearchPageSession }) {
  const [visibleCount, setVisibleCount] = useState(SEARCH_RESULTS_PAGE_SIZE);
  const listContainerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setVisibleCount(SEARCH_RESULTS_PAGE_SIZE);
  }, [session.searchQuery, session.viewMode, session.resultCategory]);

  const totalCount =
    session.viewMode === 'agg'
      ? session.aggregatedResults.length
      : session.filteredSearchResults.length;
  const visibleAggregated = session.aggregatedResults.slice(0, visibleCount);
  const visibleFiltered = session.filteredSearchResults.slice(0, visibleCount);
  const renderedCount =
    session.viewMode === 'agg'
      ? visibleAggregated.length
      : visibleFiltered.length;
  const hasMoreResults = totalCount > visibleCount;

  useInfiniteLoadMore({
    enabled: session.filteredSearchResults.length > 0,
    hasMore: hasMoreResults,
    itemCount: renderedCount,
    onLoadMore: () =>
      setVisibleCount((count) => count + SEARCH_RESULTS_PAGE_SIZE),
    tvMode: session.tvMode,
    tvPrefetchTailCount: 4,
    containerRef: listContainerRef,
    sentinelRef,
  });

  if (session.filteredSearchResults.length === 0) {
    return (
      <Surface className='ui-empty-state space-y-3' variant='raised'>
        <p>该分类下暂无结果</p>
        {session.resultCategory !== 'all' ? (
          <button
            type='button'
            onClick={() => session.changeResultCategory('all')}
            className='ui-secondary-button'
          >
            查看全部结果
          </button>
        ) : null}
      </Surface>
    );
  }

  return (
    <div className='space-y-6' ref={listContainerRef}>
      <PosterGrid
        key={`search-results-${session.viewMode}-${session.resultCategory}`}
        className={session.resultGridClass}
      >
        {session.viewMode === 'agg'
          ? visibleAggregated.map(([mapKey, group]) => {
              const meta = getSearchCardMeta(group[0]);
              const groupRate = group.find((entry) => entry.rate)?.rate;
              return (
                <div
                  key={`agg-${mapKey}`}
                  data-search-result-card='true'
                  className='w-full'
                >
                  <VideoCard
                    layout='result'
                    tvMode={session.tvMode}
                    from='search'
                    items={group}
                    query={
                      session.searchQuery.trim() !== group[0].title
                        ? session.searchQuery.trim()
                        : ''
                    }
                    statusText={meta.statusText}
                    typeName={meta.typeChip}
                    year={meta.year}
                    rate={groupRate}
                  />
                </div>
              );
            })
          : visibleFiltered.map((item) => {
              const meta = getSearchCardMeta(item);
              return (
                <div
                  key={`all-${item.source}-${item.id}`}
                  data-search-result-card='true'
                  className='w-full'
                >
                  <VideoCard
                    layout='result'
                    tvMode={session.tvMode}
                    description={item.desc}
                    id={item.id}
                    title={item.title}
                    poster={item.poster}
                    episodes={item.episodes.length}
                    source={item.source}
                    source_name={item.source_name}
                    douban_id={item.douban_id?.toString()}
                    query={
                      session.searchQuery.trim() !== item.title
                        ? session.searchQuery.trim()
                        : ''
                    }
                    year={meta.year}
                    from='search'
                    type={item.episodes.length > 1 ? 'tv' : 'movie'}
                    typeName={meta.typeChip}
                    statusText={meta.statusText}
                    rate={item.rate}
                  />
                </div>
              );
            })}
      </PosterGrid>
      {hasMoreResults ? (
        <div
          className='flex justify-center'
          data-tv-focus-band='true'
          ref={sentinelRef}
        >
          {!session.tvMode ? (
            <button
              type='button'
              onClick={() =>
                setVisibleCount((count) => count + SEARCH_RESULTS_PAGE_SIZE)
              }
              className='ui-secondary-button'
            >
              显示更多
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function SearchResultSection({ session }: { session: SearchPageSession }) {
  const showGuide = !session.tvMode && session.shouldShowAiFindGuide;
  return (
    <section ref={session.resultSectionRef} className='space-y-4'>
      {showGuide ? (
        <Surface className='ui-ai-search-guide p-4 sm:p-5' variant='raised'>
          <div className='flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between'>
            <div>
              <p className='text-sm font-semibold text-[rgb(var(--ui-text))]'>
                结果较多，可以用 AI 精准找片
              </p>
              <p className='mt-1 text-xs text-[rgb(var(--ui-text-muted))]'>
                会带入当前关键词，按片名线索重新整理候选结果。
              </p>
            </div>
            <button
              type='button'
              onClick={() => session.switchSearchMode('ai')}
              className='ui-secondary-button'
            >
              用 AI 精准找片
            </button>
          </div>
        </Surface>
      ) : null}
      {session.searchResults.length > 0 ? (
        <>
          <div className='flex flex-wrap items-center justify-between gap-3'>
            <CapsuleSwitch
              active={session.resultCategory}
              aria-label='结果分类'
              onChange={(value) =>
                session.changeResultCategory(value as SearchCategory)
              }
              options={session.categoryTabOptions}
            />
            {session.tvMode ? (
              <button
                type='button'
                aria-pressed={session.viewMode === 'agg'}
                onClick={() =>
                  session.changeViewMode(
                    session.viewMode === 'agg' ? 'all' : 'agg'
                  )
                }
                className='rounded-ui-sm border border-[rgb(var(--ui-border))] px-5 py-3 text-lg font-semibold'
              >
                聚合：{session.viewMode === 'agg' ? '开' : '关'}
              </button>
            ) : (
              <div className='inline-flex items-center gap-2.5'>
                <label
                  htmlFor='search-aggregate-switch'
                  className='cursor-pointer select-none text-sm text-[rgb(var(--ui-text-muted))]'
                >
                  聚合
                </label>
                <Switch
                  id='search-aggregate-switch'
                  checked={session.viewMode === 'agg'}
                  label='聚合'
                  onCheckedChange={(checked) =>
                    session.changeViewMode(checked ? 'agg' : 'all')
                  }
                />
              </div>
            )}
          </div>
          {session.isStreamingMore || session.hasPendingReorder ? (
            <div className='flex flex-wrap items-center justify-between gap-2'>
              {session.isStreamingMore ? (
                <div
                  role='status'
                  aria-live='polite'
                  className='inline-flex items-center gap-2 rounded-full border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface-strong))] px-3 py-1 text-xs text-[rgb(var(--ui-text-muted))]'
                >
                  <span
                    aria-hidden='true'
                    className='h-2 w-2 animate-pulse rounded-full bg-[rgb(var(--ui-accent))]'
                  />
                  <span>正在补充更多来源…</span>
                </div>
              ) : null}
              {session.hasPendingReorder ? (
                <div
                  role='status'
                  aria-live='polite'
                  data-tv-focus-band={session.tvMode ? 'true' : undefined}
                  className='inline-flex flex-wrap items-center gap-2.5 rounded-ui-sm border border-[rgb(var(--ui-accent)/0.38)] bg-[rgb(var(--ui-surface-strong))] px-3 py-1.5 text-xs sm:text-sm'
                >
                  <span className='text-[rgb(var(--ui-text))]'>
                    补充了 {session.pendingBetterCount} 条更匹配结果
                  </span>
                  <button
                    ref={session.refreshOrderButtonRef}
                    type='button'
                    data-tv-focus-key='search-refresh-order'
                    onClick={session.commitPendingReorder}
                    className={
                      session.tvMode
                        ? 'ui-secondary-button px-4 py-2 text-base font-semibold'
                        : 'ui-secondary-button px-3 py-1 text-xs font-medium'
                    }
                  >
                    刷新排序
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
          <SearchResultCards session={session} />
        </>
      ) : !session.isStreamingMore ? (
        <Surface className='ui-empty-state space-y-3' variant='raised'>
          <p>未找到相关结果</p>
          <button
            type='button'
            onClick={() => session.switchSearchMode('ai')}
            className='ui-secondary-button'
          >
            试试 AI 找片
          </button>
        </Surface>
      ) : null}
    </section>
  );
}

function SearchHistorySection({ session }: { session: SearchPageSession }) {
  const [showAllHistory, setShowAllHistory] = useState(false);
  const visibleHistory = showAllHistory
    ? session.searchHistory
    : session.searchHistory.slice(0, SEARCH_HISTORY_INITIAL_LIMIT);
  const hasMoreHistory =
    !showAllHistory &&
    session.searchHistory.length > SEARCH_HISTORY_INITIAL_LIMIT;

  return (
    <section className='space-y-4'>
      <SectionHeader
        action={
          session.searchHistory.length > 0 ? (
            <ActionLink
              onClick={() => {
                clearSearchHistory(); // 事件监听会自动更新界面
              }}
            >
              清空历史
            </ActionLink>
          ) : null
        }
        title={pageSectionLabels.searchHistory}
      />
      <Surface className='p-4 sm:p-5' variant='raised'>
        <div className='flex flex-wrap gap-2'>
          {visibleHistory.map((item) => (
            <div
              key={item}
              className='group inline-flex items-center overflow-hidden rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] transition-colors hover:border-[rgb(var(--ui-accent)/0.42)]'
            >
              <button
                onClick={() => {
                  const href = `/search?q=${encodeURIComponent(item.trim())}`;
                  session.router.push(
                    session.tvMode ? buildTvModeHref(href, true) : href
                  );
                }}
                className={
                  session.tvMode
                    ? 'inline-flex min-h-12 items-center px-4 py-2 text-lg font-medium text-[rgb(var(--ui-text))] transition-colors hover:bg-[rgb(var(--ui-surface-strong))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[rgb(var(--ui-focus))]'
                    : 'inline-flex min-h-10 items-center px-3 py-1.5 text-sm font-medium text-[rgb(var(--ui-text))] transition-colors hover:bg-[rgb(var(--ui-surface-strong))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[rgb(var(--ui-focus))]'
                }
                type='button'
              >
                {item}
              </button>
              <button
                aria-label={`删除搜索历史 ${item}`}
                onClick={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  deleteSearchHistory(item); // 事件监听会自动更新界面
                }}
                className={
                  session.tvMode
                    ? 'inline-flex min-h-12 w-12 items-center justify-center border-l border-[rgb(var(--ui-border)/0.65)] text-[rgb(var(--ui-text-muted))] transition-colors hover:bg-[rgb(var(--ui-critical)/0.08)] hover:text-[rgb(var(--ui-critical))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[rgb(var(--ui-focus))]'
                    : 'inline-flex min-h-10 w-9 items-center justify-center border-l border-[rgb(var(--ui-border)/0.65)] text-[rgb(var(--ui-text-muted))] transition-colors hover:bg-[rgb(var(--ui-critical)/0.08)] hover:text-[rgb(var(--ui-critical))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[rgb(var(--ui-focus))]'
                }
                type='button'
              >
                <X aria-hidden='true' className='h-3.5 w-3.5' strokeWidth={2} />
              </button>
            </div>
          ))}
        </div>
        {hasMoreHistory ? (
          <div className='mt-3'>
            <button
              type='button'
              onClick={() => setShowAllHistory(true)}
              className='ui-secondary-button'
            >
              显示更多
            </button>
          </div>
        ) : null}
      </Surface>
    </section>
  );
}

function SearchResultsSwitch({ session }: { session: SearchPageSession }) {
  let body = null;
  if (session.searchMode === 'ai') {
    body = (
      <AiFindPanel initialQuery={session.searchQuery} tvMode={session.tvMode} />
    );
  } else if (session.isLoading) {
    body = <SearchLoadingSection session={session} />;
  } else if (session.searchError) {
    body = <SearchErrorSection session={session} />;
  } else if (session.showResults) {
    body = <SearchResultSection session={session} />;
  } else if (session.searchHistory.length > 0) {
    body = <SearchHistorySection session={session} />;
  } else if (!session.historyLoaded) {
    body = null;
  } else {
    body = (
      <section aria-label='开始搜索' className='ui-search-start ui-empty-state'>
        <Search
          aria-hidden='true'
          className='h-8 w-8 text-[rgb(var(--ui-accent))]'
          strokeWidth={1.5}
        />
        <h2>搜索影片</h2>
        <p>输入片名、演员或年份，也可以切换到 AI 找片描述线索。</p>
      </section>
    );
  }

  return (
    <div key={searchResultsViewKey(session)} className='ui-search-view'>
      {body}
    </div>
  );
}

function SearchBackToTop({ session }: { session: SearchPageSession }) {
  return (
    <button
      onClick={() => {
        session.scrollToTop();
        if (session.tvMode) document.getElementById('tvSearchInput')?.focus();
      }}
      className={`ui-glass fixed bottom-20 right-6 z-[500] flex h-12 w-12 items-center justify-center rounded-full text-[rgb(var(--ui-text))] transition-[opacity,transform,border-color] duration-150 ease ui-hover-scale-md hover:border-[rgb(var(--ui-accent)/0.42)] md:bottom-6 group ${
        session.showBackToTop
          ? 'opacity-100 translate-y-0 pointer-events-auto'
          : 'opacity-0 translate-y-4 pointer-events-none'
      }`}
      aria-label='返回顶部'
      aria-hidden={!session.showBackToTop}
      tabIndex={session.showBackToTop ? 0 : -1}
    >
      <ChevronUp
        aria-hidden='true'
        className='h-6 w-6 transition-transform duration-150 ease ui-hover-scale-sm'
        strokeWidth={1.75}
      />
    </button>
  );
}

function getDefaultAggregate() {
  return readBooleanPreference(playbackPreferences[0]);
}

function scrollSearchPageToTop() {
  try {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch {
    window.scrollTo(0, 0);
  }
}

function buildSearchHeaderCopy({
  displayedResultCount,
  searchMode,
  showResults,
  searchQuery,
}: {
  displayedResultCount: number;
  searchMode: 'normal' | 'ai';
  showResults: boolean;
  searchQuery: string;
}) {
  const title =
    searchMode === 'ai'
      ? 'AI 找片'
      : showResults
      ? pageSectionLabels.searchResults
      : pageMeta['/search'].title;
  const subtitle =
    searchMode === 'ai'
      ? '描述片名线索、年代、演员或观影偏好'
      : showResults
      ? searchQuery
        ? `“${searchQuery}” · 共 ${displayedResultCount} 条`
        : undefined
      : undefined;
  return { title, subtitle };
}

function SearchPageClient() {
  // 搜索历史
  const [searchHistory, setSearchHistory] = useState<string[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  // 返回顶部按钮显示状态
  const [showBackToTop, setShowBackToTop] = useState(false);

  const router = useRouter();
  const searchParams = useSearchParams();
  const tvMode = isTvMode(searchParams);
  const modeHref = `/search?${searchParams.toString()}`;
  const [isLoading, setIsLoading] = useState(false);
  const [isStreamingMore, setIsStreamingMore] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [showResults, setShowResults] = useState(false);
  const [streamMergeState, setStreamMergeState] = useState(() =>
    createSearchStreamMergeState('')
  );
  const [reorderCommitVersion, setReorderCommitVersion] = useState(0);
  const refreshOrderButtonRef = useRef<HTMLButtonElement>(null);
  const resultSectionRef = useRef<HTMLElement>(null);
  const focusFirstCardAfterReorderRef = useRef(false);

  // 从 URL 参数获取搜索词与状态
  const searchQuery = searchParams.get('q') || '';
  const searchModeParam = searchParams.get('mode') || '';
  const searchCategoryParam = parseSearchCategory(searchParams.get('category'));
  const searchViewParam = parseViewMode(searchParams.get('view'));

  const [searchMode, setSearchMode] = useState<'normal' | 'ai'>(
    searchModeParam === 'ai' ? 'ai' : 'normal'
  );
  const [tvDraft, setTvDraft] = useState(searchQuery);
  const [restoredTvQuery, setRestoredTvQuery] = useState<string | null>(null);
  const previousSearchQueryRef = useRef(searchQuery);

  // 获取默认聚合设置：优先 URL 参数，其次读取用户本地设置，默认为 true
  const [viewMode, setViewMode] = useState<'agg' | 'all'>(() => {
    return searchViewParam ?? (getDefaultAggregate() ? 'agg' : 'all');
  });
  const [resultCategory, setResultCategory] = useState<SearchCategory>(
    () => searchCategoryParam ?? 'all'
  );

  useEffect(() => {
    if (!tvMode) return;
    setTvDraft(searchQuery);
    setResultCategory(searchCategoryParam ?? 'all');
    if (searchViewParam) {
      setViewMode(searchViewParam);
    }
    try {
      // ponytail: keep one last query per tab; add per-query snapshots only if needed.
      const saved = JSON.parse(
        sessionStorage.getItem('tv-search:normal') || 'null'
      );
      if (saved?.query === searchQuery) {
        if (typeof saved.draft === 'string') setTvDraft(saved.draft);
        if (
          !searchCategoryParam &&
          ['all', 'movie', 'tv', 'variety'].includes(saved.category)
        )
          setResultCategory(saved.category);
        if (
          !searchViewParam &&
          (saved.viewMode === 'agg' || saved.viewMode === 'all')
        )
          setViewMode(saved.viewMode);
      }
    } catch {
      /* Keep TV search usable without session storage. */
    }
    setRestoredTvQuery(searchQuery);
  }, [tvMode, searchQuery, searchCategoryParam, searchViewParam]);

  useEffect(() => {
    if (!tvMode || restoredTvQuery !== searchQuery) return;
    try {
      sessionStorage.setItem(
        'tv-search:normal',
        JSON.stringify({
          query: searchQuery,
          draft: tvDraft,
          category: resultCategory,
          viewMode,
        })
      );
    } catch {
      /* A blocked/full WebView store must not prevent searching. */
    }
  }, [tvMode, restoredTvQuery, searchQuery, tvDraft, resultCategory, viewMode]);

  const searchResults = useMemo(
    () => Array.from(streamMergeState.results),
    [streamMergeState.results]
  );

  const categoryTabs = useMemo(
    () => buildSearchCategoryTabs(searchResults),
    [searchResults]
  );

  const categoryTabOptions = useMemo(
    () =>
      categoryTabs.map((tab) => ({
        value: tab.value,
        label: `${tab.label} ${tab.count}`,
      })),
    [categoryTabs]
  );

  // Strategy C: 客户端稳定增量投影（分类过滤 + 锁定已渲染顺序 + 聚合分组 + 更高匹配提醒）
  const streamView = useMemo(
    () =>
      projectSearchStreamView(streamMergeState, {
        viewMode,
        category: resultCategory,
      }),
    [streamMergeState, viewMode, resultCategory]
  );

  const filteredSearchResults = streamView.filteredItems;
  const aggregatedResults = streamView.aggregatedGroups;
  const pendingBetterCount = streamView.pendingBetterCount;
  const hasPendingReorder = streamView.hasPendingReorder;

  const shouldShowAiFindGuide = useMemo(
    () =>
      searchMode === 'normal' &&
      showResults &&
      !isStreamingMore &&
      shouldSuggestAiFind(searchQuery, searchResults),
    [isStreamingMore, searchMode, searchQuery, searchResults, showResults]
  );

  useEffect(() => {
    let mounted = true;

    // 初始加载搜索历史
    getSearchHistory()
      .then((history) => {
        if (!mounted) return;
        setSearchHistory(history);
        setHistoryLoaded(true);
      })
      .catch(() => {
        if (mounted) setHistoryLoaded(true);
      });

    // 监听搜索历史更新事件
    const unsubscribe = subscribeToDataUpdates(
      'searchHistoryUpdated',
      (newHistory: string[]) => {
        setSearchHistory(newHistory);
        setHistoryLoaded(true);
      }
    );

    const handleScroll = () => {
      const scrollTop =
        window.scrollY ||
        document.documentElement.scrollTop ||
        document.body.scrollTop ||
        0;
      setShowBackToTop(scrollTop > 300);
    };

    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });

    return () => {
      mounted = false;
      unsubscribe();
      window.removeEventListener('scroll', handleScroll);
    };
  }, []);

  useEffect(() => {
    setSearchMode(searchModeParam === 'ai' ? 'ai' : 'normal');
  }, [searchModeParam]);

  useEffect(() => {
    if (searchCategoryParam) {
      setResultCategory(searchCategoryParam);
    }
  }, [searchCategoryParam]);

  useEffect(() => {
    if (searchViewParam) {
      setViewMode(searchViewParam);
    }
  }, [searchViewParam]);

  useEffect(() => {
    if (previousSearchQueryRef.current !== searchQuery) {
      previousSearchQueryRef.current = searchQuery;
      if (!tvMode && !searchCategoryParam) {
        setResultCategory('all');
      }
    }
  }, [searchQuery, searchCategoryParam, tvMode]);

  useEffect(() => {
    if (!focusFirstCardAfterReorderRef.current) return;
    focusFirstCardAfterReorderRef.current = false;
    const container = resultSectionRef.current;
    if (!container) return;
    const firstFocusable = container.querySelector<HTMLElement>(
      '[data-search-result-card="true"] [data-tv-focus-key], [data-search-result-card="true"] a[href], [data-search-result-card="true"] button'
    );
    firstFocusable?.focus();
  }, [reorderCommitVersion]);

  useEffect(() => {
    if (searchMode === 'ai') {
      setIsLoading(false);
      setIsStreamingMore(false);
      return;
    }
    const query = searchQuery;
    if (!query) {
      setShowResults(false);
      setSearchError('');
      setIsLoading(false);
      setIsStreamingMore(false);
      setStreamMergeState(createSearchStreamMergeState(''));
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    let tier1UnsupportedStatus: number | null = null;
    const isStale = () => cancelled || controller.signal.aborted;

    const trackedFetch: typeof fetch = async (input, init) => {
      const response = await fetch(input, init);
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (
        urlStr.includes('/api/search/tiered') &&
        urlStr.includes('tier=1') &&
        (response.status === 404 ||
          response.status === 405 ||
          response.status === 501)
      ) {
        tier1UnsupportedStatus = response.status;
      }
      return response;
    };

    (async () => {
      try {
        setIsLoading(true);
        setIsStreamingMore(false);
        setShowResults(false);
        setSearchError('');
        setStreamMergeState(createSearchStreamMergeState(query));

        const handle = await runTieredColdStartSearch({
          query,
          sourceDataVersion: SOURCE_DATA_VERSION,
          tier1DeadlineMs: SEARCH_TIER1_DEADLINE_MS,
          tier1Limit: SEARCH_TIER1_LIMIT,
          signal: controller.signal,
          fetchImpl: trackedFetch,
          onResultsBatch: (added, meta) => {
            if (isStale()) return;
            if (added.length > 0) {
              setStreamMergeState((prev) =>
                mergeSearchStreamBatch(prev, added)
              );
              setIsLoading(false);
              setShowResults(true);
            }
            if (meta.done) {
              setIsStreamingMore(false);
              setIsLoading(false);
              setShowResults(true);
            } else {
              setIsStreamingMore(true);
            }
          },
          onComplete: (meta) => {
            if (isStale() || meta.aborted) return;
            setIsStreamingMore(false);
            if (meta.tier2Error && meta.mergedResults.length === 0) {
              // eslint-disable-next-line no-console
              console.error(meta.tier2Error);
              setStreamMergeState(createSearchStreamMergeState(query));
              setSearchError('搜索失败，请重试。');
              setIsLoading(false);
              setShowResults(false);
              return;
            }
            setIsLoading(false);
            setShowResults(true);
          },
        });

        void handle.backgroundCompletion;
      } catch (error) {
        if (isStale() || isAbortError(error)) return;

        if (tier1UnsupportedStatus !== null) {
          try {
            const response = await fetch(buildSourceSearchUrl(query), {
              signal: controller.signal,
            });
            if (!response.ok) {
              throw new Error(`搜索失败 (${response.status})`);
            }
            const data = await response.json();
            if (isStale()) return;
            const results = Array.isArray(data?.results) ? data.results : [];
            setStreamMergeState(
              mergeSearchStreamBatch(
                createSearchStreamMergeState(query),
                results
              )
            );
            setIsStreamingMore(false);
            setShowResults(true);
            setIsLoading(false);
            return;
          } catch (legacyError) {
            if (isStale() || isAbortError(legacyError)) return;
            // eslint-disable-next-line no-console
            console.error(legacyError);
            setStreamMergeState(createSearchStreamMergeState(query));
            setSearchError('搜索失败，请重试。');
            setIsStreamingMore(false);
            setShowResults(false);
            setIsLoading(false);
            return;
          }
        }

        // eslint-disable-next-line no-console
        console.error(error);
        setStreamMergeState(createSearchStreamMergeState(query));
        setSearchError('搜索失败，请重试。');
        setIsStreamingMore(false);
        setShowResults(false);
        setIsLoading(false);
      }
    })();

    // 保存到搜索历史 (事件监听会自动更新界面)
    addSearchHistory(query);

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [searchQuery, searchMode, searchAttempt, tvMode]);

  const syncSearchUrlParams = (updates: {
    mode?: 'normal' | 'ai';
    category?: SearchCategory;
    view?: 'agg' | 'all';
  }) => {
    const params = new URLSearchParams(searchParams.toString());
    const nextMode = updates.mode ?? searchMode;
    const nextCategory = updates.category ?? resultCategory;
    const nextView = updates.view ?? viewMode;
    const defaultView = getDefaultAggregate() ? 'agg' : 'all';

    if (nextMode === 'ai') {
      params.set('mode', 'ai');
    } else {
      params.delete('mode');
    }

    if (nextCategory !== 'all') {
      params.set('category', nextCategory);
    } else {
      params.delete('category');
    }

    if (
      updates.view !== undefined ||
      params.has('view') ||
      nextView !== defaultView
    ) {
      params.set('view', nextView);
    }

    const qs = params.toString();
    router.replace(qs ? `/search?${qs}` : '/search', { scroll: false });
  };

  const switchSearchMode = (mode: 'normal' | 'ai') => {
    setSearchMode(mode);
    syncSearchUrlParams({ mode });
  };

  const changeResultCategory = (category: SearchCategory) => {
    setResultCategory(category);
    syncSearchUrlParams({ category });
  };

  const changeViewMode = (view: 'agg' | 'all') => {
    setViewMode(view);
    syncSearchUrlParams({ view });
  };

  const submitTvSearch = (query: string) => {
    if (query === searchQuery.trim()) {
      setSearchAttempt((attempt) => attempt + 1);
    } else {
      router.push(
        buildTvModeHref(`/search?q=${encodeURIComponent(query)}`, true)
      );
    }
  };

  const handleCommitPendingReorder = () => {
    if (
      tvMode ||
      (refreshOrderButtonRef.current &&
        document.activeElement === refreshOrderButtonRef.current)
    ) {
      focusFirstCardAfterReorderRef.current = true;
    }
    setStreamMergeState((prev) => commitPendingReorder(prev));
    setReorderCommitVersion((version) => version + 1);
  };

  const resultGridClass = 'ui-search-results';

  const displayedResultCount =
    viewMode === 'agg'
      ? aggregatedResults.length
      : filteredSearchResults.length;
  const { title: searchHeaderTitle, subtitle: searchHeaderSubtitle } =
    buildSearchHeaderCopy({
      displayedResultCount,
      searchMode,
      showResults,
      searchQuery,
    });

  const session: SearchPageSession = {
    aggregatedResults,
    categoryTabOptions,
    changeResultCategory,
    changeViewMode,
    commitPendingReorder: handleCommitPendingReorder,
    displayedResultCount,
    filteredSearchResults,
    hasPendingReorder,
    historyLoaded,
    isLoading,
    isStreamingMore,
    modeHref,
    pendingBetterCount,
    refreshOrderButtonRef,
    resultCategory,
    resultGridClass,
    resultSectionRef,
    router,
    scrollToTop: scrollSearchPageToTop,
    searchError,
    searchHeaderSubtitle,
    searchHeaderTitle,
    searchHistory,
    searchMode,
    searchQuery,
    searchResults,
    setSearchAttempt,
    setTvDraft,
    shouldShowAiFindGuide,
    showBackToTop,
    showResults,
    submitTvSearch,
    switchSearchMode,
    tvDraft,
    tvMode,
    viewMode,
  };

  return (
    <PageLayout activePath='/search' tvMode={tvMode} modeHref={modeHref}>
      <div className='ui-search-page space-y-6'>
        <SearchPageHeading session={session} />
        <div className='min-w-0 space-y-6'>
          <SearchModeBar session={session} />
          <SearchResultsSwitch session={session} />
        </div>
      </div>
      <SearchBackToTop session={session} />
    </PageLayout>
  );
}

const SearchFallback = () => {
  return (
    <PageLayout activePath='/search'>
      <div className='ui-search-page space-y-6'>
        <PageHeader
          className='ui-search-header'
          title={pageMeta['/search'].title}
        />
        <div className='min-w-0'>
          <section className='space-y-4'>
            <SearchFilterBarSkeleton />
            <PosterGrid className='ui-search-results'>
              {Array.from({ length: 12 }).map((_, index) => (
                <SkeletonResultCard key={`search-skeleton-fallback-${index}`} />
              ))}
            </PosterGrid>
          </section>
        </div>
      </div>
    </PageLayout>
  );
};

export default function SearchPage() {
  return (
    <Suspense fallback={<SearchFallback />}>
      <SearchPageClient />
    </Suspense>
  );
}
