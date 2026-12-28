'use client';

import { ArrowUpDown, Check } from 'lucide-react';
import React, { useEffect, useRef } from 'react';

import { formatEpisodeDisplayLabel } from '@/lib/episode-alignment';
import type {
  EpisodeWatchState,
  EpisodeWatchStatus,
} from '@/lib/episode-watch-status';

interface EpisodeSelectorEpisodesProps {
  totalEpisodes: number;
  episodesPerPage: number;
  pageCount: number;
  value: number;
  currentPage: number;
  descending: boolean;
  episodeTitles?: string[];
  episodeWatchStatusMap?: ReadonlyMap<number, EpisodeWatchStatus>;
  onCategoryClick: (index: number) => void;
  onToggleDescending: () => void;
  onEpisodeClick: (episodeNumber: number) => void;
}

const stateActiveClass =
  'border-[rgb(var(--ui-accent))] bg-[rgb(var(--ui-accent)/0.1)] text-[rgb(var(--ui-accent))]';
const stateIdleClass =
  'border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text-muted))] hover:border-[rgb(var(--ui-accent)/0.45)] hover:bg-[rgb(var(--ui-surface-strong)/0.82)] hover:text-[rgb(var(--ui-text))]';
const episodeWatchedClass =
  'border-[rgb(var(--ui-border)/0.75)] bg-[rgb(var(--ui-surface-strong)/0.78)] text-[rgb(var(--ui-text-muted)/0.72)] hover:border-[rgb(var(--ui-accent)/0.45)] hover:bg-[rgb(var(--ui-surface-strong))] hover:text-[rgb(var(--ui-text))]';
const episodeInProgressClass =
  'border-[rgb(var(--ui-accent)/0.38)] bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))] hover:border-[rgb(var(--ui-accent)/0.6)] hover:bg-[rgb(var(--ui-surface-strong)/0.82)] hover:text-[rgb(var(--ui-text))]';

function buildEpisodeAriaLabel(
  episodeNumber: number,
  watchStatus?: EpisodeWatchStatus,
  rawTitle?: string
): string {
  const trimmedTitle = rawTitle?.trim() || '';
  const baseLabel = trimmedTitle
    ? /^0*\d{1,4}$/.test(trimmedTitle)
      ? `第${formatEpisodeDisplayLabel(trimmedTitle, episodeNumber - 1)}集`
      : trimmedTitle
    : `第${episodeNumber}集`;
  if (watchStatus?.state === 'watched') {
    return `${baseLabel}，已看完`;
  }
  if (watchStatus?.state === 'in-progress') {
    return `${baseLabel}，已看${watchStatus.progressPercent}%`;
  }
  return baseLabel;
}

function buildCategories(
  pageCount: number,
  episodesPerPage: number,
  totalEpisodes: number
): string[] {
  return Array.from({ length: pageCount }, (_, i) => {
    const start = i * episodesPerPage + 1;
    const end = Math.min(start + episodesPerPage - 1, totalEpisodes);

    if (start === end) {
      return `${start}`;
    }
    if (start >= 1000 || end >= 1000) {
      const formatNumber = (num: number) => {
        if (num >= 1000) {
          return `${Math.floor(num / 100) / 10}k`;
        }
        return num.toString();
      };
      return `${formatNumber(start)}-${formatNumber(end)}`;
    }
    return `${start}-${end}`;
  });
}

const EpisodeSelectorEpisodes: React.FC<EpisodeSelectorEpisodesProps> = ({
  totalEpisodes,
  episodesPerPage,
  pageCount,
  value,
  currentPage,
  descending,
  episodeTitles,
  episodeWatchStatusMap,
  onCategoryClick,
  onToggleDescending,
  onEpisodeClick,
}) => {
  const categoryContainerRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const categories = buildCategories(pageCount, episodesPerPage, totalEpisodes);

  const currentStart = currentPage * episodesPerPage + 1;
  const currentEnd = Math.min(
    currentStart + episodesPerPage - 1,
    totalEpisodes
  );

  useEffect(() => {
    if (categoryContainerRef.current && buttonRefs.current[currentPage]) {
      const container = categoryContainerRef.current;
      const button = buttonRefs.current[currentPage];

      if (button) {
        const containerRect = container.getBoundingClientRect();
        const buttonRect = button.getBoundingClientRect();
        const scrollLeft = container.scrollLeft;

        if (buttonRect.left < containerRect.left) {
          container.scrollTo({
            left: scrollLeft - (containerRect.left - buttonRect.left) - 20,
            behavior: 'smooth',
          });
        } else if (buttonRect.right > containerRect.right) {
          container.scrollTo({
            left: scrollLeft + (buttonRect.right - containerRect.right) + 20,
            behavior: 'smooth',
          });
        }
      }
    }
  }, [currentPage]);

  const len = currentEnd - currentStart + 1;
  const episodes = Array.from({ length: len }, (_, i) =>
    descending ? currentEnd - i : currentStart + i
  );
  const hasWideLabels = episodes.some((episodeNumber) => {
    const rawTitle = episodeTitles?.[episodeNumber - 1]?.trim();
    if (!rawTitle) return false;
    return formatEpisodeDisplayLabel(rawTitle, episodeNumber - 1).length > 3;
  });

  return (
    <div className='flex min-h-0 flex-1 flex-col'>
      <div className='mb-3 flex flex-shrink-0 items-center gap-2'>
        <div className='relative min-w-0 flex-1 overflow-hidden rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface-strong))]'>
          <div
            className='snap-x snap-mandatory touch-pan-x overflow-x-auto overflow-y-hidden scroll-smooth scrollbar-thin scrollbar-track-transparent scrollbar-thumb-[rgb(var(--ui-border))] hover:scrollbar-thumb-[rgb(var(--ui-border))] [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[rgb(var(--ui-border))] hover:[&::-webkit-scrollbar-thumb]:bg-[rgb(var(--ui-border))] [&::-webkit-scrollbar-track]:bg-transparent'
            ref={categoryContainerRef}
            style={{
              scrollbarWidth: 'thin',
              scrollbarColor: 'rgb(var(--ui-border)) transparent',
              msOverflowStyle: 'none',
              WebkitOverflowScrolling: 'touch',
            }}
          >
            <div className='ui-player-category-list flex min-w-max gap-1.5 p-1'>
              {categories.map((label, idx) => {
                const isActive = idx === currentPage;
                const buttonWidth =
                  label.length <= 2 ? 'min-w-12 w-auto' : 'min-w-16 w-auto';

                return (
                  <button
                    key={label}
                    ref={(el) => {
                      buttonRefs.current[idx] = el;
                    }}
                    onClick={() => onCategoryClick(idx)}
                    aria-current={isActive ? 'true' : undefined}
                    className={`${buttonWidth} relative flex-shrink-0 whitespace-nowrap rounded-ui-sm border min-h-11 px-2.5 py-2 text-center text-sm font-semibold transition-[border-color,background-color,color] duration-150
                          ${isActive ? stateActiveClass : stateIdleClass}
                        `.trim()}
                    title={`第 ${idx * episodesPerPage + 1}-${Math.min(
                      (idx + 1) * episodesPerPage,
                      totalEpisodes
                    )} 集`}
                  >
                    <span className='relative z-10 flex items-center justify-center'>
                      <span>{label}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        <button
          className='flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text-muted))] transition-[border-color,background-color,color] duration-150 hover:border-[rgb(var(--ui-accent)/0.45)] hover:bg-[rgb(var(--ui-surface-strong)/0.82)] hover:text-[rgb(var(--ui-text))]'
          aria-label='切换集数排序'
          aria-pressed={descending}
          title={descending ? '切换为正序' : '切换为倒序'}
          onClick={onToggleDescending}
          type='button'
        >
          <ArrowUpDown
            className='h-4 w-4'
            strokeWidth={1.75}
            aria-hidden='true'
          />
        </button>
      </div>

      <div
        className={`ui-player-episode-grid grid flex-1 justify-center gap-2 overflow-y-auto pb-1 pr-1 ${
          hasWideLabels
            ? 'grid-cols-[repeat(auto-fill,minmax(76px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(84px,1fr))]'
            : 'grid-cols-[repeat(auto-fill,minmax(44px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(48px,1fr))]'
        }`}
      >
        {episodes.map((episodeNumber) => {
          const episodeIndex = episodeNumber - 1;
          const isActive = episodeNumber === value;
          const watchStatus = episodeWatchStatusMap?.get(episodeNumber);
          const watchState: EpisodeWatchState =
            watchStatus?.state ?? 'unwatched';
          const rawTitle = episodeTitles?.[episodeIndex]?.trim() || '';
          const hasCustomTitle = rawTitle.length > 0;
          const displayLabel = hasCustomTitle
            ? formatEpisodeDisplayLabel(rawTitle, episodeIndex)
            : String(episodeNumber);
          const ariaLabel = buildEpisodeAriaLabel(
            episodeNumber,
            watchStatus,
            rawTitle
          );
          const buttonTitle = hasCustomTitle
            ? rawTitle
            : watchState !== 'unwatched'
            ? ariaLabel
            : undefined;
          const stateClass = isActive
            ? 'border-[rgb(var(--ui-accent))] bg-[rgb(var(--ui-accent))] text-[rgb(var(--ui-on-accent))]'
            : watchState === 'watched'
            ? episodeWatchedClass
            : watchState === 'in-progress'
            ? episodeInProgressClass
            : stateIdleClass;

          return (
            <button
              key={episodeNumber}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onEpisodeClick(episodeNumber);
              }}
              className={`relative flex h-11 w-full cursor-pointer items-center justify-center overflow-hidden rounded-ui-sm border px-1.5 text-sm font-medium transition-[border-color,background-color,color] duration-150 ${stateClass}`.trim()}
              type='button'
              data-watch-state={watchState}
              aria-current={isActive ? 'true' : undefined}
              aria-label={ariaLabel}
              title={buttonTitle}
            >
              <span className='relative z-10 block max-w-full truncate'>
                {displayLabel}
              </span>
              {!isActive && watchState === 'watched' ? (
                <span
                  aria-hidden='true'
                  className='pointer-events-none absolute right-1 top-1 flex h-3 w-3 items-center justify-center text-[rgb(var(--ui-success))]'
                >
                  <Check
                    className='h-3 w-3'
                    strokeWidth={2.2}
                    aria-hidden='true'
                  />
                </span>
              ) : null}
              {!isActive &&
              watchState === 'in-progress' &&
              watchStatus &&
              watchStatus.progressPercent > 0 ? (
                <span
                  aria-hidden='true'
                  className='pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-[rgb(var(--ui-border)/0.65)]'
                >
                  <span
                    data-testid={`episode-progress-bar-${episodeNumber}`}
                    className='block h-full bg-[rgb(var(--ui-accent))]'
                    style={{ width: `${watchStatus.progressPercent}%` }}
                  />
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default EpisodeSelectorEpisodes;
