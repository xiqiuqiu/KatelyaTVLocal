'use client';

import React, { useLayoutEffect, useRef, useState } from 'react';

import type { SourceAvailabilityItem } from '@/lib/source-availability/index';
import type { SearchResult } from '@/lib/types';
import { getSourceStatusDescription, getSourceStatusLabel } from '@/lib/utils';

interface EpisodeSelectorSourcesProps {
  tvMode?: boolean;
  totalEpisodes?: number;
  currentEpisodeNumber?: number;
  sourceSearchLoading: boolean;
  sourceSearchError: string | null;
  sourceAvailabilityList: SourceAvailabilityItem[];
  videoTitle?: string;
  currentPlaybackVerified?: boolean;
  onSourceClick: (source: SearchResult) => void;
  onSearchMismatchClick: () => void;
}

const INITIAL_VISIBLE_SOURCES = 8;

const stateActiveClass =
  'border-[rgb(var(--ui-accent))] bg-[rgb(var(--ui-accent)/0.1)] text-[rgb(var(--ui-accent))]';
const stateIdleClass =
  'border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text-muted))] hover:border-[rgb(var(--ui-accent)/0.45)] hover:bg-[rgb(var(--ui-surface-strong)/0.82)] hover:text-[rgb(var(--ui-text))]';
const stateMutedClass =
  'border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface-strong)/0.45)] text-[rgb(var(--ui-text-muted))] opacity-60';
const currentChipClass =
  'rounded-ui-xs border border-[rgb(var(--ui-accent)/0.35)] bg-[rgb(var(--ui-accent)/0.16)] px-1.5 py-0.5 text-xs font-semibold leading-none text-[rgb(var(--ui-accent))]';

function getStatusClassName(
  effectiveSourceStatus: SourceAvailabilityItem['effectiveStatus'],
  missingEpisode: boolean,
  sessionFailed = false
): string {
  if (missingEpisode || effectiveSourceStatus?.kind === 'unavailable') {
    return 'rounded-ui-xs bg-[rgb(var(--ui-critical)/0.16)] px-2 py-0.5 text-xs font-semibold text-[rgb(var(--ui-critical))] ring-1 ring-[rgb(var(--ui-critical)/0.38)]';
  }

  if (sessionFailed) {
    return 'rounded-ui-xs bg-[rgb(var(--ui-accent-warm)/0.16)] px-2 py-0.5 text-xs font-semibold text-[rgb(var(--ui-accent-warm))] ring-1 ring-[rgb(var(--ui-accent-warm)/0.38)]';
  }

  if (effectiveSourceStatus?.kind === 'probing') {
    return 'rounded-ui-xs bg-[rgb(var(--ui-accent-warm)/0.16)] px-2 py-0.5 text-xs font-semibold text-[rgb(var(--ui-accent-warm))] ring-1 ring-[rgb(var(--ui-accent-warm)/0.38)]';
  }

  if (effectiveSourceStatus?.kind === 'direct') {
    return 'text-xs font-medium text-[rgb(var(--ui-success))]';
  }

  if (effectiveSourceStatus?.kind === 'playable') {
    return 'text-xs font-medium text-[rgb(var(--ui-accent-warm))]';
  }

  return 'text-xs font-medium text-[rgb(var(--ui-text-muted))]';
}

const EpisodeSelectorSources: React.FC<EpisodeSelectorSourcesProps> = ({
  tvMode = false,
  totalEpisodes,
  currentEpisodeNumber,
  sourceSearchLoading,
  sourceSearchError,
  sourceAvailabilityList,
  videoTitle,
  currentPlaybackVerified,
  onSourceClick,
  onSearchMismatchClick,
}) => {
  const [showAllSources, setShowAllSources] = useState(false);
  const hasSources = sourceAvailabilityList.length > 0;
  const visibleSources =
    showAllSources || sourceAvailabilityList.length <= INITIAL_VISIBLE_SOURCES
      ? sourceAvailabilityList
      : sourceAvailabilityList.slice(0, INITIAL_VISIBLE_SOURCES);
  const hasHiddenSources =
    visibleSources.length < sourceAvailabilityList.length;
  const focusedSourceRef = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const focused = focusedSourceRef.current;
    // Reordering the newly selected row can blur it in TV Chromium.
    if (
      tvMode &&
      focused?.isConnected &&
      document.activeElement === document.body
    ) {
      focused.focus();
    }
  }, [tvMode, sourceAvailabilityList]);
  return (
    <div className='flex min-h-0 flex-1 flex-col'>
      {sourceSearchLoading && hasSources && (
        <p
          role='status'
          className='mb-2 text-sm text-[rgb(var(--ui-text-muted))]'
        >
          正在获取更多线路...
        </p>
      )}

      {sourceSearchError && hasSources && (
        <p
          role='status'
          className='mb-2 text-sm text-[rgb(var(--ui-text-muted))]'
        >
          更多线路获取失败，仍可使用已有线路。
        </p>
      )}

      {sourceSearchLoading && !hasSources && (
        <div className='flex items-center justify-center rounded-ui-md border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface-strong))] px-4 py-8'>
          <div className='h-7 w-7 animate-spin rounded-full border-2 border-[rgb(var(--ui-border))] border-b-[rgb(var(--ui-accent))]'></div>
          <span className='ml-3 text-sm text-[rgb(var(--ui-text-muted))]'>
            搜索中...
          </span>
        </div>
      )}

      {sourceSearchError && !hasSources && (
        <div className='flex items-center justify-center rounded-ui-md border border-[rgb(var(--ui-critical)/0.3)] bg-[rgb(var(--ui-critical)/0.08)] px-4 py-8'>
          <div className='text-center'>
            <p className='text-sm text-[rgb(var(--ui-critical))]'>
              {sourceSearchError}
            </p>
          </div>
        </div>
      )}

      {!sourceSearchLoading && !sourceSearchError && !hasSources && (
        <div className='flex items-center justify-center rounded-ui-md border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface-strong))] px-4 py-8'>
          <div className='text-center'>
            <p className='text-sm text-[rgb(var(--ui-text-muted))]'>
              暂无可用线路
            </p>
          </div>
        </div>
      )}

      {hasSources && (
        <div className='flex min-h-0 flex-1 flex-col'>
          <div className='ui-player-source-grid grid flex-1 auto-rows-min grid-cols-1 content-start gap-2 overflow-y-auto pb-3 pr-1 sm:grid-cols-2 xl:grid-cols-1'>
            {visibleSources.map((availability) => {
              const { source, sourceKey } = availability;
              const isCurrentSource = availability.isCurrent;
              const videoInfo = availability.measured;
              const playbackVerified =
                isCurrentSource && currentPlaybackVerified;
              const missingEpisode = !availability.episode.exists;
              const sessionFailed = Boolean(
                availability.sessionFailed &&
                  !playbackVerified &&
                  !missingEpisode &&
                  availability.effectiveStatus?.kind !== 'unavailable' &&
                  availability.effectiveStatus?.kind !== 'probing'
              );
              const effectiveSourceStatus = playbackVerified
                ? { kind: 'playable' as const }
                : availability.effectiveStatus;
              const isClickable = availability.manualSwitch.mode !== 'blocked';
              const statusLabel = playbackVerified
                ? '已验证可播'
                : missingEpisode
                ? currentEpisodeNumber && currentEpisodeNumber > 0
                  ? `缺第 ${currentEpisodeNumber} 集`
                  : '缺少当前集'
                : sessionFailed
                ? '本集失败（可重试）'
                : effectiveSourceStatus
                ? getSourceStatusLabel(effectiveSourceStatus)
                : '待检测';
              const qualityLabel =
                videoInfo &&
                !videoInfo.hasError &&
                videoInfo.quality !== '未知' &&
                videoInfo.quality !== '错误'
                  ? videoInfo.quality
                  : null;
              const showEpisodeCount =
                source.episodes.length > 1 &&
                (typeof totalEpisodes !== 'number' ||
                  source.episodes.length !== totalEpisodes);
              const showSourceTitle = Boolean(
                source.title?.trim() &&
                  source.title.trim() !== videoTitle?.trim()
              );

              const statusClassName = getStatusClassName(
                playbackVerified ? { kind: 'direct' } : effectiveSourceStatus,
                !playbackVerified && missingEpisode,
                sessionFailed
              );

              const sourceStatusText =
                playbackVerified && (!videoInfo || videoInfo.hasError)
                  ? '播放器已确认当前集可播'
                  : availability.episode.exists
                  ? getSourceStatusDescription(effectiveSourceStatus, videoInfo)
                  : availability.manualSwitch.reason;

              return (
                <button
                  key={sourceKey}
                  type='button'
                  disabled={!isClickable && !(tvMode && isCurrentSource)}
                  aria-disabled={!isClickable ? 'true' : undefined}
                  onFocus={(event) => {
                    focusedSourceRef.current = event.currentTarget;
                  }}
                  onBlur={(event) => {
                    if (event.relatedTarget instanceof HTMLElement) {
                      focusedSourceRef.current = null;
                    }
                  }}
                  aria-current={isCurrentSource ? 'true' : undefined}
                  aria-label={`${isCurrentSource ? '当前线路' : '切换线路'} ${
                    source.source_name
                  }`}
                  title={`${source.title} · ${sourceStatusText}`}
                  onClick={() => isClickable && onSourceClick(source)}
                  className={`group relative min-w-0 rounded-ui-sm border px-3 py-3 text-left transition-[border-color,background-color,color] duration-150
                          ${
                            isCurrentSource
                              ? `${stateActiveClass} cursor-default disabled:opacity-100`
                              : isClickable
                              ? stateIdleClass
                              : `${stateMutedClass} cursor-not-allowed`
                          }`.trim()}
                >
                  <div className='flex min-w-0 items-start justify-between gap-2'>
                    <div className='min-w-0'>
                      <div className='flex items-center gap-2'>
                        <span className='truncate text-sm font-semibold text-[rgb(var(--ui-text))]'>
                          {source.source_name}
                        </span>
                        {isCurrentSource && (
                          <span className={`shrink-0 ${currentChipClass}`}>
                            当前
                          </span>
                        )}
                      </div>
                      {showSourceTitle ? (
                        <p className='mt-1 truncate text-sm text-[rgb(var(--ui-text-muted))]'>
                          {source.title}
                        </p>
                      ) : null}
                    </div>
                    <span className={`${statusClassName} shrink-0`}>
                      {statusLabel}
                    </span>
                  </div>

                  {qualityLabel || showEpisodeCount ? (
                    <div className='mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[rgb(var(--ui-text-muted))]'>
                      {qualityLabel ? (
                        <span className='font-medium text-[rgb(var(--ui-text))]'>
                          {qualityLabel}
                        </span>
                      ) : null}
                      {showEpisodeCount ? (
                        <span>{source.episodes.length} 集</span>
                      ) : null}
                    </div>
                  ) : null}

                  <p className='mt-2 break-words text-sm font-medium text-[rgb(var(--ui-text-muted))]'>
                    {sourceStatusText}
                  </p>
                </button>
              );
            })}
          </div>

          {hasHiddenSources ? (
            <button
              type='button'
              onClick={() => setShowAllSources(true)}
              className='mt-2 min-h-11 w-full flex-shrink-0 rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] px-3 py-2 text-center text-xs font-medium text-[rgb(var(--ui-text-muted))] transition-colors hover:bg-[rgb(var(--ui-surface-strong))] hover:text-[rgb(var(--ui-text))]'
            >
              显示全部线路（共 {sourceAvailabilityList.length} 条）
            </button>
          ) : null}

          {videoTitle ? (
            <div className='mt-2 flex-shrink-0 border-t border-[rgb(var(--ui-border))] pt-2'>
              <button
                onClick={onSearchMismatchClick}
                className='min-h-11 w-full rounded-ui-sm px-3 py-2 text-center text-xs font-medium text-[rgb(var(--ui-text-muted))] transition-colors hover:bg-[rgb(var(--ui-surface-strong))] hover:text-[rgb(var(--ui-text))]'
                type='button'
              >
                影片匹配有误？点击去搜索
              </button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
};

export default EpisodeSelectorSources;
