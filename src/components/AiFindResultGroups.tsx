'use client';

import { CheckCircle2, RefreshCw, Trash2 } from 'lucide-react';
import Link from 'next/link';

import type { AiFindCandidateQuery, AiFindResponse } from '@/lib/ai-find/types';
import { buildTvModeHref } from '@/lib/tv-interaction';

import { SkeletonResultCard } from '@/components/ui/LoadingPrimitives';
import PosterGrid from '@/components/ui/PosterGrid';
import SectionHeader from '@/components/ui/SectionHeader';
import Surface from '@/components/ui/Surface';
import VideoCard from '@/components/VideoCard';

type GroupLoadErrors = Record<string, string>;

interface AiFindResultGroupsProps {
  tvMode?: boolean;
  actionsDisabled?: boolean;
  result: AiFindResponse;
  loadingGroups: string[];
  groupErrors: GroupLoadErrors;
  activeSavedRecordId: string | null;
  hasResults: boolean;
  hasPendingGroups: boolean;
  onRefresh: () => void;
  onRetryGroup?: (groupQuery: string) => void;
  onDeleteRecord: () => void | Promise<void>;
  onSuggestionClick: (suggestion: string) => void;
}

function getConfidenceLabel(confidence: AiFindCandidateQuery['confidence']) {
  if (confidence === 'high') return '高匹配';
  if (confidence === 'medium') return '可参考';
  return '待确认';
}

function buildNormalSearchHref(query: string, tvMode: boolean) {
  const href = `/search?q=${encodeURIComponent(query.trim())}`;
  return tvMode ? buildTvModeHref(href, true) : href;
}

function AiFindResultToolbar({
  actionsDisabled,
  activeSavedRecordId,
  hasPendingGroups,
  hasResults,
  onDeleteRecord,
  onRefresh,
  result,
  tvMode,
}: Pick<
  AiFindResultGroupsProps,
  | 'actionsDisabled'
  | 'activeSavedRecordId'
  | 'hasPendingGroups'
  | 'hasResults'
  | 'onDeleteRecord'
  | 'onRefresh'
  | 'result'
  | 'tvMode'
>) {
  const showSuccessIcon = hasResults && !result.degraded && !hasPendingGroups;

  return (
    <div
      className={
        tvMode
          ? 'flex flex-wrap items-center gap-6'
          : 'flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between'
      }
    >
      <div className='min-w-0 space-y-3'>
        <div className='flex items-start gap-3'>
          {showSuccessIcon ? (
            <CheckCircle2
              aria-hidden
              className='mt-0.5 h-5 w-5 shrink-0 text-[rgb(var(--ui-success))]'
            />
          ) : null}
          <div>
            <h2
              className={
                tvMode
                  ? 'text-2xl font-semibold'
                  : 'text-lg font-semibold text-[rgb(var(--ui-text))]'
              }
            >
              候选影片
            </h2>
            {!tvMode && result.answer ? (
              <p className='mt-1 text-sm leading-6 text-[rgb(var(--ui-text-muted))]'>
                {result.answer}
              </p>
            ) : null}
          </div>
        </div>
      </div>
      {activeSavedRecordId ? (
        <div className='flex shrink-0 flex-wrap gap-2'>
          <button
            disabled={actionsDisabled}
            data-tv-focus-key='ai-refresh'
            className={
              tvMode
                ? 'inline-flex min-h-12 items-center gap-2 rounded-ui-sm border border-[rgb(var(--ui-border))] px-5 py-3 text-lg disabled:opacity-60'
                : 'ui-secondary-button'
            }
            onClick={onRefresh}
            type='button'
          >
            <RefreshCw className='h-4 w-4' />
            刷新结果
          </button>
          <button
            disabled={actionsDisabled}
            data-tv-focus-key='ai-delete'
            className={
              tvMode
                ? 'inline-flex min-h-12 items-center gap-2 rounded-ui-sm border border-[rgb(var(--ui-critical)/0.45)] bg-[rgb(var(--ui-critical)/0.08)] px-5 py-3 text-lg text-[rgb(var(--ui-critical))] disabled:opacity-60'
                : 'inline-flex min-h-11 items-center gap-2 rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface-strong))] px-3 py-2 text-sm text-[rgb(var(--ui-text-muted))] transition hover:border-[rgb(var(--ui-critical)/0.34)] hover:bg-[rgb(var(--ui-critical)/0.08)] hover:text-[rgb(var(--ui-critical))]'
            }
            onClick={() => void onDeleteRecord()}
            type='button'
          >
            <Trash2 className='h-4 w-4' />
            删除记录
          </button>
        </div>
      ) : null}
    </div>
  );
}

function AiFindCandidateNotes({
  result,
  tvMode,
}: Pick<AiFindResultGroupsProps, 'result' | 'tvMode'>) {
  return (
    <div className={tvMode ? 'space-y-3' : 'mt-4 space-y-3'}>
      {result.degraded ? (
        <p
          className={`${
            tvMode ? 'text-base' : 'text-xs'
          } text-[rgb(var(--ui-text-muted))]`}
        >
          部分候选未能完成查询
        </p>
      ) : null}
      {!tvMode && result.candidateQueries.length > 0 ? (
        <div className='flex flex-wrap items-center gap-2'>
          {result.candidateQueries.map((candidate) => (
            <span
              className='inline-flex items-center gap-1.5 rounded-full bg-[rgb(var(--ui-surface-strong)/0.75)] px-2.5 py-0.5 text-xs text-[rgb(var(--ui-text-muted))]'
              key={`${candidate.query}-${candidate.reason}`}
            >
              <span className='font-medium text-[rgb(var(--ui-text))]'>
                {candidate.query}
              </span>
              <span className='hidden sm:inline'>
                {getConfidenceLabel(candidate.confidence)}
              </span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function aiFindGroupSubtitle(group: AiFindResponse['groups'][number]) {
  if (group.notFound || group.groupedCount === 0) return group.reason;
  return `${group.reason} · ${group.groupedCount} 部影片`;
}

function aiFindGroupTextClass(tvMode: boolean) {
  return tvMode ? 'text-lg' : 'text-sm';
}

function AiFindGroupHeading({
  group,
  tvMode,
}: {
  group: AiFindResponse['groups'][number];
  tvMode: boolean;
}) {
  if (tvMode) {
    return (
      <div className='space-y-2'>
        <h3 className='text-2xl font-semibold'>{group.query}</h3>
        <p className='line-clamp-2 text-lg leading-relaxed text-[rgb(var(--ui-text-muted))]'>
          {group.reason}
        </p>
      </div>
    );
  }

  return (
    <SectionHeader subtitle={aiFindGroupSubtitle(group)} title={group.query} />
  );
}

function AiFindGroupMatches({
  group,
  tvMode,
}: {
  group: AiFindResponse['groups'][number];
  tvMode: boolean;
}) {
  return (
    <div className={tvMode ? undefined : 'ui-ai-group-enter'}>
      <PosterGrid className='ui-search-results'>
        {group.groups.map((item) => (
          <div className='w-full' key={item.groupKey}>
            <VideoCard
              layout='result'
              tvMode={tvMode}
              from='search'
              items={item.items}
              query={
                group.query.trim() !== item.title ? group.query.trim() : ''
              }
            />
          </div>
        ))}
      </PosterGrid>
    </div>
  );
}

function AiFindGroupStatus({
  actionsDisabled,
  group,
  groupErrors,
  loadingGroups,
  onRetryGroup,
  tvMode,
}: {
  actionsDisabled: boolean;
  group: AiFindResponse['groups'][number];
  groupErrors: GroupLoadErrors;
  loadingGroups: string[];
  onRetryGroup?: (groupQuery: string) => void;
  tvMode: boolean;
}) {
  if (group.groups.length > 0) {
    return <AiFindGroupMatches group={group} tvMode={tvMode} />;
  }

  const textClass = aiFindGroupTextClass(tvMode);
  const actionClass = tvMode
    ? 'inline-flex min-h-12 items-center rounded-ui-sm border border-[rgb(var(--ui-border))] px-5 py-3 text-lg disabled:opacity-60'
    : 'ui-secondary-button';
  const normalSearchHref = buildNormalSearchHref(group.query, tvMode);

  if (loadingGroups.includes(group.query)) {
    return (
      <div aria-busy='true' aria-label={`正在查询 ${group.query}`}>
        <PosterGrid className='ui-search-results'>
          {Array.from({ length: 2 }).map((_, index) => (
            <SkeletonResultCard key={`${group.query}-skeleton-${index}`} />
          ))}
        </PosterGrid>
      </div>
    );
  }

  if (groupErrors[group.query]) {
    return (
      <Surface
        className={`flex flex-col items-center justify-center gap-3 px-6 py-8 text-center ${textClass} text-[rgb(var(--ui-text-muted))]`}
        variant='raised'
      >
        <p>{groupErrors[group.query]}</p>
        <div className='flex flex-wrap items-center justify-center gap-2'>
          {onRetryGroup ? (
            <button
              type='button'
              disabled={actionsDisabled}
              onClick={() => onRetryGroup(group.query)}
              className={actionClass}
            >
              重试
            </button>
          ) : null}
          <Link href={normalSearchHref} className={actionClass}>
            普通搜索
          </Link>
        </div>
      </Surface>
    );
  }

  return (
    <Surface
      className={`flex flex-col items-center justify-center gap-3 px-6 py-8 text-center ${textClass} text-[rgb(var(--ui-text-muted))]`}
      variant='raised'
    >
      <p>暂未找到片源</p>
      <div className='flex flex-wrap items-center justify-center gap-2'>
        <Link href={normalSearchHref} className={actionClass}>
          普通搜索
        </Link>
      </div>
    </Surface>
  );
}

function AiFindResultGroup({
  actionsDisabled,
  group,
  groupErrors,
  loadingGroups,
  onRetryGroup,
  tvMode,
}: {
  actionsDisabled: boolean;
  group: AiFindResponse['groups'][number];
  groupErrors: GroupLoadErrors;
  loadingGroups: string[];
  onRetryGroup?: (groupQuery: string) => void;
  tvMode: boolean;
}) {
  return (
    <section className='space-y-4' key={group.query}>
      <AiFindGroupHeading group={group} tvMode={tvMode} />
      <AiFindGroupStatus
        actionsDisabled={actionsDisabled}
        group={group}
        groupErrors={groupErrors}
        loadingGroups={loadingGroups}
        onRetryGroup={onRetryGroup}
        tvMode={tvMode}
      />
    </section>
  );
}

function AiFindSuggestions({
  hasPendingGroups,
  hasResults,
  onSuggestionClick,
  result,
  tvMode,
}: Pick<
  AiFindResultGroupsProps,
  'hasPendingGroups' | 'hasResults' | 'onSuggestionClick' | 'result' | 'tvMode'
>) {
  return (
    <>
      {!hasResults && !hasPendingGroups && result.suggestions.length > 0 ? (
        <Surface className='p-4 sm:p-5' variant='raised'>
          <div className='space-y-3'>
            <div
              className={`${
                tvMode ? 'text-lg' : 'text-sm'
              } text-[rgb(var(--ui-text-muted))]`}
            >
              可以尝试这些关键词：
            </div>
            <div className='flex flex-wrap gap-2'>
              {result.suggestions.map((suggestion) => (
                <button
                  className={
                    tvMode
                      ? 'min-h-12 rounded-ui-sm border border-[rgb(var(--ui-border))] px-5 py-3 text-lg'
                      : 'ui-secondary-button'
                  }
                  key={suggestion}
                  data-tv-focus-key={`ai-suggestion:${suggestion}`}
                  onClick={() => onSuggestionClick(suggestion)}
                  type='button'
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        </Surface>
      ) : null}
    </>
  );
}

export default function AiFindResultGroups({
  tvMode = false,
  actionsDisabled = false,
  result,
  loadingGroups,
  groupErrors,
  activeSavedRecordId,
  hasResults,
  hasPendingGroups,
  onRefresh,
  onRetryGroup,
  onDeleteRecord,
  onSuggestionClick,
}: AiFindResultGroupsProps) {
  return (
    <div className={tvMode ? 'space-y-8' : 'space-y-6'}>
      <Surface className='p-4 sm:p-5' variant='raised'>
        <AiFindResultToolbar
          actionsDisabled={actionsDisabled}
          activeSavedRecordId={activeSavedRecordId}
          hasPendingGroups={hasPendingGroups}
          hasResults={hasResults}
          onDeleteRecord={onDeleteRecord}
          onRefresh={onRefresh}
          result={result}
          tvMode={tvMode}
        />
        <AiFindCandidateNotes result={result} tvMode={tvMode} />
      </Surface>
      {tvMode && result.groups.length === 0 && !hasPendingGroups ? (
        <p className='text-lg leading-relaxed' role='status'>
          {result.answer || '没有找到候选影片，请补充片名线索后重试。'}
        </p>
      ) : null}
      {result.groups.map((group) => (
        <AiFindResultGroup
          actionsDisabled={actionsDisabled}
          group={group}
          groupErrors={groupErrors}
          key={group.query}
          loadingGroups={loadingGroups}
          onRetryGroup={onRetryGroup}
          tvMode={tvMode}
        />
      ))}
      <AiFindSuggestions
        hasPendingGroups={hasPendingGroups}
        hasResults={hasResults}
        onSuggestionClick={onSuggestionClick}
        result={result}
        tvMode={tvMode}
      />
    </div>
  );
}
