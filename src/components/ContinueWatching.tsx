/* eslint-disable no-console */
'use client';

import { ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import type { PlayRecord } from '@/lib/db.client';
import {
  deletePlayRecordByKey,
  getRecentPlayRecords,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import {
  type ContinueWatchingRecord,
  buildContinueWatchingRecords,
  resolveContinueWatchingRoute,
} from '@/lib/play-records';
import {
  type SeriesIdentity,
  type SeriesRefreshCandidate,
  computeSeriesUpdateBadge,
  getCachedSeriesEpisodes,
  markSeriesUpdateSeen,
  refreshSeriesEpisodes,
  resolveSeriesContentKey,
  resolveSeriesWatchSummary,
  scheduleIdleTask,
  seedSeriesUpdateBaseline,
  subscribeToSeriesUpdates,
} from '@/lib/series-updates';
import { buildTvModeHref } from '@/lib/tv-interaction';

import ScrollableRow from '@/components/ScrollableRow';
import ActionLink from '@/components/ui/ActionLink';
import { SkeletonPosterCard } from '@/components/ui/LoadingPrimitives';
import PosterGrid from '@/components/ui/PosterGrid';
import SectionHeader from '@/components/ui/SectionHeader';
import VideoCard from '@/components/VideoCard';

const CONTINUE_WATCHING_RECORD_LIMIT = 50;
const CONTINUE_WATCHING_REFRESH_IDLE_DELAY_MS = 800;
const CONTINUE_WATCHING_REFRESH_CONCURRENCY = 2;
const CONTINUE_WATCHING_REFRESH_MAX_ITEMS = 12;

interface ContinueWatchingProps {
  className?: string;
  tvMode?: boolean;
}

interface ResolvedContinueWatchingCard {
  record: ContinueWatchingRecord;
  source: string;
  id: string;
  routeKey: string;
  contentKey: string;
  identity: SeriesIdentity;
  storedTotalEpisodes: number;
  maxWatchedEpisode: number;
  latestRecord: PlayRecord;
  maxEpisodeRecord: PlayRecord;
}

function buildCardMeta(
  record: ContinueWatchingRecord,
  allRecords: Record<string, PlayRecord>
): ResolvedContinueWatchingCard | null {
  const route = resolveContinueWatchingRoute(record);
  if (!route) {
    return null;
  }

  const { source, id } = route;
  const routeKey = `${source}+${id}`;
  const contentKey = resolveSeriesContentKey({
    routeKey,
    title: record.title,
    search_title: record.search_title,
    year: record.year,
  });
  const identity: SeriesIdentity = {
    routeKey,
    contentKey: contentKey || undefined,
    title: record.title,
    search_title: record.search_title,
    year: record.year,
  };
  const summary = resolveSeriesWatchSummary(
    {
      ...identity,
      storedTotalEpisodes: record.total_episodes,
    },
    allRecords
  );
  const storedTotalEpisodes = Math.max(
    record.total_episodes || 0,
    summary.latestTotalEpisodes
  );

  return {
    record,
    source,
    id,
    routeKey,
    contentKey,
    identity,
    storedTotalEpisodes,
    maxWatchedEpisode: Math.max(summary.maxWatchedEpisode, record.index || 0),
    latestRecord: summary.latestRecord ?? record,
    maxEpisodeRecord: summary.maxEpisodeRecord ?? record,
  };
}

export default function ContinueWatching({
  className,
  tvMode = false,
}: ContinueWatchingProps) {
  const [recordsMap, setRecordsMap] = useState<Record<string, PlayRecord>>({});
  const [playRecords, setPlayRecords] = useState<ContinueWatchingRecord[]>([]);
  const [fetchedEpisodes, setFetchedEpisodes] = useState<
    Record<string, number>
  >({});
  const [, setUpdatesRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  // 竖版海报卡：宽度收窄，让整行高度与原来的横卡接近
  const cardWidthClass = tvMode
    ? 'w-full'
    : 'w-[46vw] max-w-40 shrink-0 sm:w-36 xl:w-40';
  const Row = tvMode ? PosterGrid : ScrollableRow;

  // 处理播放记录数据更新的函数
  const updatePlayRecords = useCallback(
    (allRecords: Record<string, PlayRecord>) => {
      const nextRecords = buildContinueWatchingRecords(allRecords);
      const initialCached: Record<string, number> = {};

      for (const record of nextRecords) {
        const meta = buildCardMeta(record, allRecords);
        if (!meta || meta.storedTotalEpisodes <= 1) {
          continue;
        }
        seedSeriesUpdateBaseline(meta.identity, meta.storedTotalEpisodes);
        const cached = getCachedSeriesEpisodes(meta.identity);
        if (cached && cached > 0) {
          initialCached[meta.routeKey] = Math.max(
            initialCached[meta.routeKey] ?? 0,
            cached
          );
        }
      }

      setRecordsMap(allRecords);
      setPlayRecords(nextRecords);
      if (Object.keys(initialCached).length > 0) {
        setFetchedEpisodes((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const [routeKey, totalEpisodes] of Object.entries(
            initialCached
          )) {
            const merged = Math.max(prev[routeKey] ?? 0, totalEpisodes);
            if (merged !== prev[routeKey]) {
              next[routeKey] = merged;
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }
    },
    []
  );

  useEffect(() => {
    let cancelled = false;

    const fetchPlayRecords = async () => {
      try {
        setLoading(true);

        // 从缓存或API获取最近播放记录（保留 50 条限额）
        const allRecords = await getRecentPlayRecords(
          CONTINUE_WATCHING_RECORD_LIMIT
        );
        if (cancelled) return;
        updatePlayRecords(allRecords);
      } catch (error) {
        if (cancelled) return;
        console.error('获取播放记录失败:', error);
        setRecordsMap({});
        setPlayRecords([]);
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void fetchPlayRecords();

    // 监听播放记录更新事件
    const unsubscribeRecords = subscribeToDataUpdates(
      'playRecordsUpdated',
      (newRecords: Record<string, PlayRecord>) => {
        updatePlayRecords(newRecords);
      }
    );

    // 监听全局剧集更新已读事件（收藏 / 历史页标已读后立即同步首页）
    const unsubscribeSeriesUpdates = subscribeToSeriesUpdates(() => {
      setUpdatesRevision((rev) => rev + 1);
    });

    return () => {
      cancelled = true;
      unsubscribeRecords();
      unsubscribeSeriesUpdates();
    };
  }, [updatePlayRecords]);

  const resolvedCards = useMemo(
    () =>
      playRecords
        .map((record) => buildCardMeta(record, recordsMap))
        .filter((item): item is ResolvedContinueWatchingCard => item !== null),
    [playRecords, recordsMap]
  );

  const refreshTargets = useMemo<SeriesRefreshCandidate[]>(
    () =>
      resolvedCards
        .filter((item) => item.storedTotalEpisodes > 1)
        .map((item) => ({
          routeKey: item.routeKey,
          contentKey: item.contentKey || undefined,
          source: item.source,
          id: item.id,
          episodes: item.storedTotalEpisodes,
        })),
    [resolvedCards]
  );

  useEffect(() => {
    if (loading || refreshTargets.length === 0) {
      return;
    }

    let cancelled = false;
    const controller = new AbortController();

    const cancelIdle = scheduleIdleTask(() => {
      if (cancelled || controller.signal.aborted) {
        return;
      }
      void refreshSeriesEpisodes(refreshTargets, {
        signal: controller.signal,
        concurrency: CONTINUE_WATCHING_REFRESH_CONCURRENCY,
        maxItems: CONTINUE_WATCHING_REFRESH_MAX_ITEMS,
        onResult: (routeKey, totalEpisodes) => {
          if (cancelled || controller.signal.aborted) {
            return;
          }
          setFetchedEpisodes((prev) => {
            const merged = Math.max(prev[routeKey] ?? 0, totalEpisodes);
            if (merged === prev[routeKey]) {
              return prev;
            }
            return {
              ...prev,
              [routeKey]: merged,
            };
          });
        },
      });
    }, CONTINUE_WATCHING_REFRESH_IDLE_DELAY_MS);

    return () => {
      cancelled = true;
      cancelIdle();
      controller.abort();
    };
  }, [loading, refreshTargets]);

  // 如果没有播放记录，则不渲染组件
  if (!loading && playRecords.length === 0) {
    return null;
  }

  // 计算播放进度百分比
  const getProgress = (record: PlayRecord) => {
    if (record.total_time === 0) return 0;
    return (record.play_time / record.total_time) * 100;
  };

  return (
    <section className={className ? `space-y-4 ${className}` : 'space-y-4'}>
      <SectionHeader
        action={
          !loading && playRecords.length > 0 ? (
            <ActionLink
              href={tvMode ? buildTvModeHref('/history', true) : '/history'}
            >
              全部历史
              <ChevronRight className='h-4 w-4' />
            </ActionLink>
          ) : null
        }
        title='继续观看'
      />
      <Row
        className={
          tvMode
            ? 'grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5'
            : '[&>div:first-child]:pb-2'
        }
      >
        {loading
          ? // 加载状态显示灰色占位数据
            Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className={cardWidthClass}>
                <SkeletonPosterCard
                  aspectRatio='aspect-[2/3]'
                  className={tvMode ? 'ui-tv-resume-skeleton' : undefined}
                  delayIndex={index}
                  widths={['84%', '62%']}
                />
              </div>
            ))
          : // 显示真实数据
            resolvedCards.map((item, index) => {
              const {
                record,
                source,
                id,
                routeKey,
                identity,
                storedTotalEpisodes,
                maxWatchedEpisode,
                latestRecord,
                maxEpisodeRecord,
              } = item;
              const fetched = fetchedEpisodes[routeKey];
              const effectiveEpisodes = Math.max(
                storedTotalEpisodes,
                fetched ?? 0
              );
              const badge = computeSeriesUpdateBadge({
                ...identity,
                storedTotalEpisodes,
                fetchedEpisodes: fetched,
                maxWatchedEpisode,
                latestRecord,
                maxEpisodeRecord,
              });

              return (
                <div key={record.key} className={cardWidthClass}>
                  <VideoCard
                    layout='landscape'
                    imagePriority={index < 3}
                    tvMode={tvMode}
                    id={id}
                    title={record.title}
                    poster={record.cover}
                    year={record.year}
                    source={source}
                    source_name={record.source_name}
                    progress={getProgress(record)}
                    playedSeconds={record.play_time}
                    totalSeconds={record.total_time}
                    episodes={effectiveEpisodes}
                    currentEpisode={record.index}
                    query={record.search_title}
                    from='playrecord'
                    linkParams={
                      badge?.targetEpisode
                        ? { episode: String(badge.targetEpisode) }
                        : undefined
                    }
                    updateBadgeText={badge?.badgeText}
                    updateBadgeLabel={badge?.ariaLabel}
                    onBeforeNavigate={() => {
                      if (badge) {
                        markSeriesUpdateSeen(identity, badge.latestEpisodes);
                      }
                    }}
                    onDeleteRecord={async () => {
                      for (const groupedKey of record.groupedKeys) {
                        await deletePlayRecordByKey(groupedKey);
                      }
                    }}
                    onDelete={() => {
                      setPlayRecords((prev) =>
                        prev.filter((r) => r.key !== record.key)
                      );
                      setRecordsMap((prev) => {
                        const next = { ...prev };
                        for (const groupedKey of record.groupedKeys) {
                          delete next[groupedKey];
                        }
                        return next;
                      });
                    }}
                    type={effectiveEpisodes > 1 ? 'tv' : ''}
                  />
                </div>
              );
            })}
      </Row>
    </section>
  );
}
