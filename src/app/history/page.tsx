'use client';

import { CheckSquare, ChevronRight, Square, Trash2 } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import Swal from 'sweetalert2';

import {
  type PlayRecord,
  clearAllPlayRecords,
  deletePlayRecordByKey,
  getAllPlayRecords,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import {
  buildContinueWatchingRecords,
  resolveContinueWatchingRoute,
} from '@/lib/play-records';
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
import { buildTvModeHref, isTvMode } from '@/lib/tv-interaction';
import useInfiniteLoadMore from '@/lib/ui/use-infinite-load-more';

import PageLayout from '@/components/PageLayout';
import ActionLink from '@/components/ui/ActionLink';
import { SkeletonBlock } from '@/components/ui/LoadingPrimitives';
import PageHeader from '@/components/ui/PageHeader';

type HistoryItem = PlayRecord & {
  key: string;
  groupedKeys: string[];
  source: string;
  id: string;
  routeKey: string;
  contentKey: string;
  effectiveEpisodes: number;
  updateBadge: SeriesUpdateBadge | null;
};

export const runtime = 'edge';

const HISTORY_PAGE_SIZE = 20;

function formatProgress(record: PlayRecord): string {
  if (!record.total_time) return '未记录进度';

  const percent = Math.min(
    100,
    Math.max(0, Math.round((record.play_time / record.total_time) * 100))
  );
  return `已观看 ${percent}%`;
}

function buildPlayHref(item: HistoryItem, tvMode: boolean): string {
  const params = new URLSearchParams();
  params.set('source', item.source);
  params.set('id', item.id);
  params.set('title', item.title);
  if (item.year) params.set('year', item.year);
  if (item.search_title) params.set('stitle', item.search_title);
  params.set('stype', item.effectiveEpisodes > 1 ? 'tv' : '');
  params.set('from', 'playrecord');
  if (item.updateBadge?.targetEpisode) {
    params.set('episode', String(item.updateBadge.targetEpisode));
  }
  const href = `/play?${params.toString()}`;
  return tvMode ? buildTvModeHref(href, true) : href;
}

async function confirmDangerAction(options: {
  title: string;
  text: string;
  confirmButtonText: string;
  tvMode: boolean;
}): Promise<boolean> {
  const result = await Swal.fire({
    title: options.title,
    text: options.text,
    icon: 'warning',
    showCancelButton: true,
    confirmButtonText: options.confirmButtonText,
    cancelButtonText: '取消',
    confirmButtonColor: '#dc2626',
    focusCancel: true,
    customClass: { popup: options.tvMode ? 'tv-history-confirm' : '' },
  });

  return result.isConfirmed;
}

function HistorySkeleton() {
  return (
    <div aria-label='正在加载播放历史' aria-busy='true' className='space-y-3'>
      <SkeletonBlock className='h-6 w-16 rounded-ui-sm' />
      {Array.from({ length: 4 }).map((_, index) => (
        <div
          key={index}
          className='ui-history-row rounded-ui-md bg-[rgb(var(--ui-surface))] p-3'
        >
          <SkeletonBlock className='ui-history-image aspect-[2/3] w-[72px] shrink-0 rounded-ui-sm sm:w-24' />
          <div className='min-w-0 flex-1 space-y-2.5'>
            <SkeletonBlock className='h-4 w-2/3 rounded-ui-sm' />
            <SkeletonBlock className='h-3.5 w-1/3 rounded-ui-sm' />
            <SkeletonBlock className='h-1 w-full max-w-sm rounded-full' />
            <SkeletonBlock className='h-3 w-24 rounded-ui-sm' />
          </div>
        </div>
      ))}
    </div>
  );
}

function HistoryManageBar({
  allSelected,
  busy,
  items,
  managing,
  onClearAll,
  onDeleteSelected,
  onToggleSelectAll,
  selectedCount,
}: {
  allSelected: boolean;
  busy: boolean;
  items: HistoryItem[];
  managing: boolean;
  onClearAll: () => void;
  onDeleteSelected: () => void;
  onToggleSelectAll: () => void;
  selectedCount: number;
}) {
  if (!managing || items.length === 0) return null;

  return (
    <div className='flex flex-wrap items-center justify-between gap-3 border-y border-[rgb(var(--ui-border))] py-3'>
      <div className='flex flex-wrap items-center gap-3'>
        <button
          className='ui-secondary-button'
          disabled={busy}
          onClick={onToggleSelectAll}
          type='button'
        >
          {allSelected ? (
            <CheckSquare className='h-5 w-5' />
          ) : (
            <Square className='h-5 w-5' />
          )}
          {allSelected ? '取消全选' : '全选'}
        </button>
        <span className='ui-history-meta text-sm text-[rgb(var(--ui-text-muted))]'>
          已选 {selectedCount} 条
        </span>
      </div>
      <div className='flex flex-wrap gap-2'>
        <button
          className='ui-secondary-button ui-history-danger'
          disabled={busy || selectedCount === 0}
          onClick={onDeleteSelected}
          type='button'
        >
          删除已选
        </button>
        <button
          className='ui-secondary-button ui-history-danger'
          disabled={busy}
          onClick={onClearAll}
          type='button'
        >
          清空全部历史
        </button>
      </div>
    </div>
  );
}

function HistoryEntries({
  busy,
  dateGroups,
  hasMore,
  items,
  loading,
  managing,
  onDeleteOne,
  onLoadMore,
  onOpen,
  onToggleSelection,
  selectedKeys,
  tvMode,
}: {
  busy: boolean;
  dateGroups: { title: string; items: HistoryItem[] }[];
  hasMore: boolean;
  items: HistoryItem[];
  loading: boolean;
  managing: boolean;
  onDeleteOne: (item: HistoryItem) => void;
  onLoadMore: () => void;
  onOpen: (item: HistoryItem) => void;
  onToggleSelection: (key: string) => void;
  selectedKeys: Set<string>;
  tvMode: boolean;
}) {
  const listContainerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const renderedCount = dateGroups.reduce(
    (sum, group) => sum + group.items.length,
    0
  );

  useInfiniteLoadMore({
    enabled: !loading && items.length > 0,
    hasMore,
    itemCount: renderedCount,
    onLoadMore,
    tvMode,
    tvPrefetchTailCount: 3,
    containerRef: listContainerRef,
    sentinelRef,
  });

  return (
    <>
      {loading ? (
        <HistorySkeleton />
      ) : items.length === 0 ? (
        <div className='ui-empty-state'>
          <h2 className='text-lg font-semibold text-[rgb(var(--ui-text))]'>
            暂无播放历史
          </h2>
          <p className='text-sm text-[rgb(var(--ui-text-muted))]'>
            开始观看后，播放进度会保存在这里。
          </p>
          <ActionLink
            href={tvMode ? buildTvModeHref('/search', true) : '/search'}
          >
            搜索影片
            <ChevronRight className='h-4 w-4' />
          </ActionLink>
        </div>
      ) : (
        <div className='space-y-6' ref={listContainerRef}>
          {dateGroups.map((group) => (
            <section
              key={group.title}
              aria-label={group.title}
              className='ui-history-group space-y-3'
            >
              <h2 className='text-lg font-semibold text-[rgb(var(--ui-text))]'>
                {group.title}
              </h2>
              {group.items.map((item) => {
                const selected = selectedKeys.has(item.key);
                const progress =
                  item.total_time > 0
                    ? Math.min(
                        100,
                        Math.max(0, (item.play_time / item.total_time) * 100)
                      )
                    : 0;
                return (
                  <div
                    key={item.key}
                    data-selected={selected}
                    data-managing={managing || undefined}
                    className='ui-history-row rounded-ui-md bg-[rgb(var(--ui-surface))] p-3 transition-colors'
                  >
                    <button
                      aria-label={
                        managing
                          ? `${selected ? '取消选择' : '选择播放记录'} ${
                              item.title
                            }`
                          : `继续播放 ${item.title}`
                      }
                      aria-pressed={managing ? selected : undefined}
                      data-tv-primary={tvMode || undefined}
                      data-tv-focus-key={`history:${item.key}`}
                      className='ui-history-main rounded-ui-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgb(var(--ui-focus))]'
                      disabled={busy}
                      onClick={() =>
                        managing ? onToggleSelection(item.key) : onOpen(item)
                      }
                      type='button'
                    >
                      {managing ? (
                        <span
                          aria-hidden
                          className='ui-history-check inline-flex h-6 w-6 shrink-0 items-center justify-center text-[rgb(var(--ui-text-muted))]'
                        >
                          {selected ? (
                            <CheckSquare className='h-5 w-5 text-[rgb(var(--ui-accent))]' />
                          ) : (
                            <Square className='h-5 w-5' />
                          )}
                        </span>
                      ) : null}
                      <span className='ui-history-image relative block aspect-[2/3] w-[72px] shrink-0 overflow-hidden rounded-ui-sm bg-[rgb(var(--ui-surface-strong))] sm:w-24'>
                        {item.cover ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            alt=''
                            className='h-full w-full object-cover'
                            loading='lazy'
                            src={item.cover}
                          />
                        ) : (
                          <span className='flex h-full w-full items-center justify-center px-2 text-center text-sm text-[rgb(var(--ui-text-muted))]'>
                            {item.title}
                          </span>
                        )}
                      </span>
                      <span className='min-w-0 flex-1'>
                        <span className='ui-history-title line-clamp-2 block max-w-full text-base font-semibold text-[rgb(var(--ui-text))]'>
                          {item.title}
                        </span>
                        <span className='ui-history-meta mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[rgb(var(--ui-text-muted))]'>
                          {item.effectiveEpisodes > 1 ? (
                            <>
                              <span>第 {item.index} 集</span>
                              <span>共 {item.effectiveEpisodes} 集</span>
                              {item.updateBadge ? (
                                <span
                                  data-series-update-badge='true'
                                  data-favorite-update-badge='true'
                                  aria-label={item.updateBadge.ariaLabel}
                                  title={item.updateBadge.ariaLabel}
                                  className='inline-flex items-center rounded-full bg-[rgb(var(--ui-accent))] px-2 py-0.5 text-xs font-semibold text-[rgb(var(--ui-on-accent))]'
                                >
                                  {item.updateBadge.badgeText}
                                </span>
                              ) : null}
                            </>
                          ) : (
                            <span>电影</span>
                          )}
                          {item.year ? <span>{item.year}</span> : null}
                        </span>
                        <span
                          className='ui-history-progress mt-3 block h-1 max-w-sm overflow-hidden rounded-full bg-[rgb(var(--ui-surface-strong))]'
                          aria-hidden='true'
                        >
                          <span
                            className='block h-full bg-[rgb(var(--ui-accent))]'
                            style={{ width: `${progress}%` }}
                          />
                        </span>
                        <span className='ui-history-meta mt-2 block text-sm text-[rgb(var(--ui-text-muted))]'>
                          {formatProgress(item)}
                        </span>
                      </span>
                    </button>
                    <button
                      aria-label={`删除 ${item.title}`}
                      className='ui-icon-button ui-history-danger relative z-10 shrink-0'
                      disabled={busy}
                      onClick={(event) => {
                        event.stopPropagation();
                        onDeleteOne(item);
                      }}
                      type='button'
                    >
                      <Trash2 aria-hidden className='h-4 w-4' />
                    </button>
                  </div>
                );
              })}
            </section>
          ))}
          {hasMore ? (
            <div
              className='flex justify-center pt-2'
              data-tv-focus-band='true'
              ref={sentinelRef}
            >
              {!tvMode ? (
                <button
                  className='ui-secondary-button'
                  onClick={onLoadMore}
                  type='button'
                >
                  显示更多历史
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </>
  );
}

function HistoryClient() {
  const router = useRouter();
  const tvMode = isTvMode(useSearchParams());
  const [records, setRecords] = useState<Record<string, PlayRecord>>({});
  const [fetchedEpisodes, setFetchedEpisodes] = useState<
    Record<string, number>
  >({});
  const [seriesUpdatesVersion, setSeriesUpdatesVersion] = useState(0);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [managing, setManaging] = useState(false);
  const [visibleCount, setVisibleCount] = useState(HISTORY_PAGE_SIZE);
  const refreshedKeysRef = useRef<Set<string>>(new Set());

  const items = useMemo<HistoryItem[]>(() => {
    if (seriesUpdatesVersion < 0) {
      return [];
    }
    // 复用继续观看的归一逻辑：同一视频的不同源/wp+legacy 记录合并成一条
    return buildContinueWatchingRecords(records)
      .map((record) => {
        const route = resolveContinueWatchingRoute(record);
        if (!route) return null;
        const routeKey = `${route.source}+${route.id}`;
        const contentKey = resolveSeriesContentKey({
          routeKey,
          title: record.title,
          search_title: record.search_title,
          year: record.year,
        });
        const identity = {
          routeKey,
          contentKey,
          title: record.title,
          search_title: record.search_title,
          year: record.year,
        };
        const watchSummary = resolveSeriesWatchSummary(
          {
            ...identity,
            storedTotalEpisodes: record.total_episodes,
          },
          records
        );
        const storedTotalEpisodes = Math.max(
          record.total_episodes || 0,
          watchSummary.latestTotalEpisodes
        );
        seedSeriesUpdateBaseline(identity, storedTotalEpisodes);

        const cachedEpisodes = getCachedSeriesEpisodes(identity) ?? 0;
        const fetchedForItem = Math.max(
          fetchedEpisodes[routeKey] ?? 0,
          cachedEpisodes
        );
        const effectiveEpisodes = Math.max(
          record.total_episodes || 0,
          watchSummary.latestTotalEpisodes,
          fetchedForItem
        );
        const updateBadge = computeSeriesUpdateBadge({
          ...identity,
          storedTotalEpisodes,
          fetchedEpisodes: fetchedForItem,
          maxWatchedEpisode: watchSummary.maxWatchedEpisode,
          latestRecord: watchSummary.latestRecord,
          maxEpisodeRecord: watchSummary.maxEpisodeRecord,
        });

        return {
          ...record,
          source: route.source,
          id: route.id,
          routeKey,
          contentKey,
          effectiveEpisodes,
          updateBadge,
        };
      })
      .filter((item): item is HistoryItem => Boolean(item));
  }, [records, fetchedEpisodes, seriesUpdatesVersion]);

  const visibleItems = useMemo(
    () => items.slice(0, visibleCount),
    [items, visibleCount]
  );

  const visibleRefreshTargets = useMemo(() => {
    if (loading) {
      return [];
    }
    return visibleItems
      .filter((item) => item.effectiveEpisodes > 1 && item.source && item.id)
      .map((item) => ({
        routeKey: item.routeKey,
        contentKey: item.contentKey || undefined,
        source: item.source,
        id: item.id,
        episodes: item.effectiveEpisodes,
      }));
  }, [loading, visibleItems]);

  const visibleRefreshTargetsRef = useRef(visibleRefreshTargets);
  visibleRefreshTargetsRef.current = visibleRefreshTargets;

  const visibleRefreshKey = visibleRefreshTargets
    .map((item) => item.routeKey)
    .join('|');

  useEffect(() => {
    if (!visibleRefreshKey) {
      return;
    }

    const targets = visibleRefreshTargetsRef.current
      .filter((item) => !refreshedKeysRef.current.has(item.routeKey))
      .filter((item) => {
        const cached = getCachedSeriesEpisodes({
          routeKey: item.routeKey,
          contentKey: item.contentKey,
        });
        if (cached !== null) {
          refreshedKeysRef.current.add(item.routeKey);
          setFetchedEpisodes((prev) => {
            const previous = prev[item.routeKey] ?? 0;
            if (cached <= previous) {
              return prev;
            }
            return { ...prev, [item.routeKey]: cached };
          });
          return false;
        }
        return true;
      })
      .slice(0, HISTORY_PAGE_SIZE);

    if (targets.length === 0) {
      return;
    }

    const controller = new AbortController();

    void refreshSeriesEpisodes(targets, {
      signal: controller.signal,
      concurrency: 2,
      maxItems: HISTORY_PAGE_SIZE,
      onResult: (routeKey, totalEpisodes) => {
        if (controller.signal.aborted) {
          return;
        }
        refreshedKeysRef.current.add(routeKey);
        setFetchedEpisodes((prev) => {
          const previous = prev[routeKey] ?? 0;
          const next = Math.max(previous, totalEpisodes);
          if (next <= previous) {
            return prev;
          }
          return { ...prev, [routeKey]: next };
        });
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
  }, [visibleRefreshKey]);

  const dateGroups = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    return [
      {
        title: '今天',
        items: visibleItems.filter((item) => item.save_time >= today.getTime()),
      },
      {
        title: '昨天',
        items: visibleItems.filter(
          (item) =>
            item.save_time >= yesterday.getTime() &&
            item.save_time < today.getTime()
        ),
      },
      {
        title: '更早',
        items: visibleItems.filter(
          (item) => !item.save_time || item.save_time < yesterday.getTime()
        ),
      },
    ].filter((group) => group.items.length > 0);
  }, [visibleItems]);

  const selectedCount = selectedKeys.size;
  const allSelected = items.length > 0 && selectedCount === items.length;
  const hasMore = items.length > visibleCount;

  useEffect(() => {
    let mounted = true;

    const loadRecords = async () => {
      try {
        setLoading(true);
        const allRecords = await getAllPlayRecords();
        if (mounted) {
          setRecords(allRecords);
        }
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    };

    loadRecords();

    const unsubscribe = subscribeToDataUpdates(
      'playRecordsUpdated',
      (newRecords: Record<string, PlayRecord>) => {
        setRecords(newRecords);
        setSelectedKeys((prev) => {
          const next = new Set<string>();
          Object.keys(newRecords).forEach((key) => {
            if (prev.has(key)) next.add(key);
          });
          return next;
        });
      }
    );
    const unsubscribeSeriesUpdates = subscribeToSeriesUpdates(() => {
      setSeriesUpdatesVersion((prev) => prev + 1);
    });

    return () => {
      mounted = false;
      unsubscribe();
      unsubscribeSeriesUpdates();
    };
  }, []);

  const toggleSelection = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelectedKeys((prev) => {
      if (prev.size === items.length) {
        return new Set();
      }
      return new Set(items.map((item) => item.key));
    });
  };

  const removeItems = async (targets: HistoryItem[]) => {
    if (targets.length === 0) return;

    setBusy(true);
    try {
      for (const target of targets) {
        // 删除整组（wp 主键 + 各源 legacy 键），避免残留记录再次拆分显示
        for (const groupedKey of target.groupedKeys) {
          await deletePlayRecordByKey(groupedKey);
        }
      }
      setSelectedKeys(new Set());
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteOne = async (item: HistoryItem) => {
    const confirmed = await confirmDangerAction({
      tvMode,
      title: '删除这条播放记录？',
      text: item.title,
      confirmButtonText: '删除',
    });
    if (!confirmed) return;
    await removeItems([item]);
  };

  const handleDeleteSelected = async () => {
    const targets = items.filter((item) => selectedKeys.has(item.key));
    const confirmed = await confirmDangerAction({
      tvMode,
      title: `删除已选 ${targets.length} 条记录？`,
      text: '删除后这些播放进度不会再出现在继续观看和历史记录中。',
      confirmButtonText: '删除已选',
    });
    if (!confirmed) return;
    await removeItems(targets);
  };

  const handleClearAll = async () => {
    const confirmed = await confirmDangerAction({
      tvMode,
      title: '清空全部播放历史？',
      text: '这会删除当前账号的所有播放记录，操作不可撤销。',
      confirmButtonText: '清空全部历史',
    });
    if (!confirmed) return;

    setBusy(true);
    try {
      await clearAllPlayRecords();
      setRecords({});
      setFetchedEpisodes({});
      refreshedKeysRef.current.clear();
      setSelectedKeys(new Set());
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageLayout activePath='/history' tvMode={tvMode}>
      <div className='ui-history-page ui-library-page space-y-6'>
        <PageHeader
          className='ui-library-header'
          title='播放历史'
          action={
            items.length > 0 ? (
              <button
                className='ui-secondary-button'
                disabled={busy}
                onClick={() => {
                  setManaging((value) => !value);
                  setSelectedKeys(new Set());
                }}
                type='button'
              >
                {managing ? '完成管理' : '管理记录'}
              </button>
            ) : undefined
          }
        />
        <section className='space-y-6' aria-label='历史记录'>
          <HistoryManageBar
            allSelected={allSelected}
            busy={busy}
            items={items}
            managing={managing}
            onClearAll={() => void handleClearAll()}
            onDeleteSelected={() => void handleDeleteSelected()}
            onToggleSelectAll={toggleSelectAll}
            selectedCount={selectedCount}
          />
          <HistoryEntries
            busy={busy}
            dateGroups={dateGroups}
            hasMore={hasMore}
            items={items}
            loading={loading}
            managing={managing}
            onDeleteOne={(item) => void handleDeleteOne(item)}
            onLoadMore={() =>
              setVisibleCount((prev) => prev + HISTORY_PAGE_SIZE)
            }
            onOpen={(item) => {
              const href = buildPlayHref(item, tvMode);
              if (item.updateBadge) {
                markSeriesUpdateSeen(
                  {
                    routeKey: item.routeKey,
                    contentKey: item.contentKey,
                    title: item.title,
                    search_title: item.search_title,
                    year: item.year,
                  },
                  item.updateBadge.latestEpisodes
                );
              }
              router.push(href);
            }}
            onToggleSelection={toggleSelection}
            selectedKeys={selectedKeys}
            tvMode={tvMode}
          />
        </section>
      </div>
    </PageLayout>
  );
}

export default function HistoryPage() {
  return (
    <Suspense
      fallback={
        <PageLayout activePath='/history'>
          <div className='ui-history-page ui-library-page space-y-6'>
            <PageHeader className='ui-library-header' title='播放历史' />
            <HistorySkeleton />
          </div>
        </PageLayout>
      }
    >
      <HistoryClient />
    </Suspense>
  );
}
