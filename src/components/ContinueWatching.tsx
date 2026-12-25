/* eslint-disable no-console */
'use client';

import { ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';

import type { PlayRecord } from '@/lib/db.client';
import {
  deletePlayRecordByKey,
  getRecentPlayRecords,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import {
  buildContinueWatchingRecords,
  resolveContinueWatchingRoute,
} from '@/lib/play-records';
import { buildTvModeHref } from '@/lib/tv-interaction';

import ScrollableRow from '@/components/ScrollableRow';
import ActionLink from '@/components/ui/ActionLink';
import { SkeletonPosterCard } from '@/components/ui/LoadingPrimitives';
import PosterGrid from '@/components/ui/PosterGrid';
import SectionHeader from '@/components/ui/SectionHeader';
import VideoCard from '@/components/VideoCard';

const CONTINUE_WATCHING_RECORD_LIMIT = 50;

interface ContinueWatchingProps {
  className?: string;
  tvMode?: boolean;
}

export default function ContinueWatching({
  className,
  tvMode = false,
}: ContinueWatchingProps) {
  const [playRecords, setPlayRecords] = useState<
    (PlayRecord & { key: string; groupedKeys: string[] })[]
  >([]);
  const [loading, setLoading] = useState(true);
  // 竖版海报卡：宽度收窄，让整行高度与原来的横卡接近
  const cardWidthClass = tvMode
    ? 'w-full'
    : 'w-[46vw] max-w-40 shrink-0 sm:w-36 xl:w-40';
  const Row = tvMode ? PosterGrid : ScrollableRow;

  // 处理播放记录数据更新的函数
  const updatePlayRecords = (allRecords: Record<string, PlayRecord>) => {
    setPlayRecords(buildContinueWatchingRecords(allRecords));
  };

  useEffect(() => {
    let cancelled = false;

    const fetchPlayRecords = async () => {
      try {
        setLoading(true);

        // 从缓存或API获取所有播放记录
        const allRecords = await getRecentPlayRecords(
          CONTINUE_WATCHING_RECORD_LIMIT
        );
        if (cancelled) return;
        updatePlayRecords(allRecords);
      } catch (error) {
        if (cancelled) return;
        console.error('获取播放记录失败:', error);
        setPlayRecords([]);
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void fetchPlayRecords();

    // 监听播放记录更新事件
    const unsubscribe = subscribeToDataUpdates(
      'playRecordsUpdated',
      (newRecords: Record<string, PlayRecord>) => {
        updatePlayRecords(newRecords);
      }
    );

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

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
    <section className={className}>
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
        className={tvMode ? 'mb-2' : 'mb-4'}
        title='继续观看'
      />
      <Row
        className={
          tvMode
            ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5'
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
            playRecords.map((record, index) => {
              const route = resolveContinueWatchingRoute(record);
              if (!route) {
                return null;
              }
              const { source, id } = route;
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
                    episodes={record.total_episodes}
                    currentEpisode={record.index}
                    query={record.search_title}
                    from='playrecord'
                    onDeleteRecord={async () => {
                      for (const groupedKey of record.groupedKeys) {
                        await deletePlayRecordByKey(groupedKey);
                      }
                    }}
                    onDelete={() =>
                      setPlayRecords((prev) =>
                        prev.filter((r) => r.key !== record.key)
                      )
                    }
                    type={record.total_episodes > 1 ? 'tv' : ''}
                  />
                </div>
              );
            })}
      </Row>
    </section>
  );
}
