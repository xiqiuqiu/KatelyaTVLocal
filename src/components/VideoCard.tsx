import {
  ChevronDown,
  ExternalLink,
  Film,
  Heart,
  Loader2,
  Play,
  Trash2,
} from 'lucide-react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import React, {
  useCallback,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react';

import {
  deleteFavorite,
  deletePlayRecord,
  generateStorageKey,
  saveFavorite,
} from '@/lib/db.client';
import { useFavoriteStatus } from '@/lib/favorites-store.client';
import { buildHomeHeroPlayHref } from '@/lib/home-hero';
import { buildTvModeHref } from '@/lib/tv-interaction';
import { SearchResult } from '@/lib/types';
import { type ImageProxyOptions, processImageUrl } from '@/lib/utils';

import { ImagePlaceholder } from '@/components/ImagePlaceholder';
import { usePlaybackPreparation } from '@/components/playback-preparation/PlaybackPreparationProvider';
import CardActions from '@/components/ui/CardActions';
import Surface from '@/components/ui/Surface';

interface VideoCardProps {
  id?: string;
  source?: string;
  title?: string;
  query?: string;
  poster?: string;
  episodes?: number;
  source_name?: string;
  progress?: number;
  /** 已播放秒数与本集总时长，用来在继续观看卡上标「还剩多久」 */
  playedSeconds?: number;
  totalSeconds?: number;
  year?: string;
  from: 'playrecord' | 'favorite' | 'search' | 'douban';
  currentEpisode?: number;
  douban_id?: string;
  onDelete?: () => void;
  onDeleteRecord?: () => Promise<void> | void;
  rate?: string;
  items?: SearchResult[];
  type?: string;
  typeName?: string;
  statusText?: string;
  description?: string;
  showFavoriteAction?: boolean;
  size?: 'default' | 'small';
  imagePriority?: boolean;
  imageSize?: ImageProxyOptions;
  tvMode?: boolean;
  layout?: 'poster' | 'landscape' | 'result';
  /** 追加到 /play 链接上的参数（例如筛选页带过来的原名与来源） */
  linkParams?: Record<string, string>;
  /** 收藏更新角标文案（例如「新 +2 集」「更新至 14 集」） */
  updateBadgeText?: string;
  /** 收藏更新角标的可访问性说明 / 悬浮提示 */
  updateBadgeLabel?: string;
  /** 卡片即将跳转到播放页前的回调 */
  onBeforeNavigate?: () => void;
  /** 聚合结果展开后的单源子行使用次按钮，保持单主按钮层级 */
  secondaryResultCta?: boolean;
}

interface FavoriteHeartButtonProps {
  storageKey: string;
  actualSource: string;
  actualId: string;
  actualTitle: string;
  actualPoster: string;
  actualYear?: string;
  actualEpisodes?: number;
  source_name?: string;
  iconButtonClass: string;
  isSmall: boolean;
}

function FavoriteHeartButton({
  storageKey,
  actualSource,
  actualId,
  actualTitle,
  actualPoster,
  actualYear,
  actualEpisodes,
  source_name,
  iconButtonClass,
  isSmall,
}: FavoriteHeartButtonProps) {
  const favorited = useFavoriteStatus(storageKey);

  const handleToggleFavorite = useCallback(
    async (event: React.MouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();

      try {
        if (favorited) {
          await deleteFavorite(actualSource, actualId);
        } else {
          await saveFavorite(actualSource, actualId, {
            title: actualTitle,
            source_name: source_name || '',
            year: actualYear || '',
            cover: actualPoster,
            total_episodes: actualEpisodes ?? 1,
            save_time: Date.now(),
          });
        }
      } catch (err) {
        throw new Error('切换收藏状态失败');
      }
    },
    [
      actualEpisodes,
      actualId,
      actualPoster,
      actualSource,
      actualTitle,
      actualYear,
      favorited,
      source_name,
    ]
  );

  return (
    <button
      aria-label='切换收藏'
      className={`${iconButtonClass} ${
        favorited
          ? 'border-[rgb(var(--ui-critical)/0.42)] bg-[rgb(var(--ui-critical)/0.2)] text-[rgb(var(--ui-critical))]'
          : ''
      }`}
      onClick={handleToggleFavorite}
      type='button'
    >
      <Heart
        aria-hidden='true'
        className={`${isSmall ? 'h-4 w-4' : 'h-5 w-5'} ${
          favorited ? 'fill-current' : ''
        }`.trim()}
        strokeWidth={1.75}
      />
    </button>
  );
}

const videoCardIconButtonClass =
  'ui-video-icon-button inline-flex h-11 w-11 items-center justify-center rounded-ui-sm bg-black/80 text-white transition-colors duration-150 hover:bg-black focus-visible:outline-white';
const videoCardDoubanLinkClass =
  'ui-video-icon-button absolute left-2 top-2 z-20 inline-flex h-11 w-11 items-center justify-center rounded-ui-sm bg-black/80 text-white opacity-0 transition-opacity duration-150 hover:bg-black group-hover:opacity-100 group-focus-within:opacity-100 max-md:opacity-100';

function buildVideoCardFacts({
  id,
  title,
  query,
  poster,
  episodes,
  source,
  source_name,
  progress,
  year,
  from,
  currentEpisode,
  douban_id,
  rate,
  items,
  type,
  typeName,
  statusText,
  description,
  showFavoriteAction,
  size,
  imagePriority,
  imageSize,
  tvMode,
  layout,
  updateBadgeText,
  updateBadgeLabel,
  aggregateData,
  imageState,
  showOpeningState,
  sourcesOpen,
  isAggregate,
  remainingLabel,
  secondaryResultCta,
}: {
  id?: string;
  title: string;
  query: string;
  poster: string;
  episodes?: number;
  source?: string;
  source_name?: string;
  progress: number;
  year?: string;
  from: VideoCardProps['from'];
  currentEpisode?: number;
  douban_id?: string;
  rate?: string;
  items?: SearchResult[];
  type: string;
  typeName?: string;
  statusText?: string;
  description?: string;
  showFavoriteAction: boolean;
  size: 'default' | 'small';
  imagePriority: boolean;
  imageSize?: ImageProxyOptions;
  tvMode: boolean;
  layout: 'poster' | 'landscape' | 'result';
  updateBadgeText?: string;
  updateBadgeLabel?: string;
  aggregateData: {
    first: SearchResult;
    mostFrequentDoubanId?: string | number;
    mostFrequentEpisodes: number;
  } | null;
  imageState: { poster: string; status: 'loaded' | 'error' } | null;
  showOpeningState: boolean;
  sourcesOpen: boolean;
  isAggregate: boolean;
  remainingLabel: string;
  secondaryResultCta: boolean;
}) {
  const actualTitle = aggregateData?.first.title ?? title;
  const actualPoster = aggregateData?.first.poster ?? poster;
  const hasImageLoaded = imageState?.poster === actualPoster;
  const hasImageError = hasImageLoaded && imageState?.status === 'error';
  const actualSource = aggregateData?.first.source ?? source;
  const actualId = aggregateData?.first.id ?? id;
  const resolvedDoubanId = aggregateData?.mostFrequentDoubanId ?? douban_id;
  const actualDoubanId =
    resolvedDoubanId && String(resolvedDoubanId) !== '0'
      ? String(resolvedDoubanId)
      : '';
  const actualEpisodes = aggregateData?.mostFrequentEpisodes ?? episodes;
  const actualYear = aggregateData?.first.year ?? year;
  const displayYear =
    (year && year !== 'unknown' ? year : undefined) ||
    (actualYear && actualYear !== 'unknown' ? actualYear : undefined);
  const actualQuery = query || '';
  const actualSearchType = isAggregate
    ? aggregateData?.first.episodes?.length === 1
      ? 'movie'
      : 'tv'
    : type;
  const favoriteStorageKey =
    from !== 'douban' && actualSource && actualId
      ? generateStorageKey(actualSource, actualId)
      : null;
  const playbackCardKey = `${from}:${actualSource || 'douban'}:${
    actualId || actualDoubanId || actualTitle
  }`;
  const config = {
    playrecord: {
      showSourceName: true,
      showProgress: true,
      showPlayButton: true,
      showHeart: true,
      showDeleteRecord: true,
      showDoubanLink: false,
      showRating: false,
    },
    favorite: {
      showSourceName: true,
      showProgress: false,
      showPlayButton: true,
      showHeart: true,
      showDeleteRecord: false,
      showDoubanLink: false,
      showRating: false,
    },
    search: {
      showSourceName: true,
      showProgress: false,
      showPlayButton: true,
      showHeart: !isAggregate,
      showDeleteRecord: false,
      showDoubanLink: !!actualDoubanId,
      showRating: false,
    },
    douban: {
      showSourceName: false,
      showProgress: false,
      showPlayButton: true,
      showHeart: false,
      showDeleteRecord: false,
      showDoubanLink: true,
      showRating: !!rate,
    },
  }[from];
  const isSmall = size === 'small';
  const isLandscape = layout === 'landscape';
  const isResult = layout === 'result';
  const showHeartButton = !!(
    config.showHeart &&
    showFavoriteAction &&
    favoriteStorageKey &&
    actualSource &&
    actualId
  );
  const alwaysShowFavoriteBar =
    tvMode || (from === 'favorite' && showFavoriteAction);
  const defaultImageSize = isSmall
    ? { width: 240, height: 360, quality: 76 }
    : { width: 360, height: 540, quality: 78 };
  const resolvedImageSize = imageSize || defaultImageSize;
  const cappedProgress = Math.min(Math.max(progress, 0), 100);

  return {
    actualDoubanId,
    actualEpisodes,
    actualId,
    actualPoster,
    actualQuery,
    actualSearchType,
    actualSource,
    actualTitle,
    actualYear,
    aggregateCountText: `${items?.length ?? 0} 个来源`,
    articleClass: `ui-video-card group relative w-full ${
      isLandscape ? 'ui-resume-card' : ''
    } ${isResult ? 'ui-search-card' : ''} ${
      !isResult && !isLandscape ? 'ui-video-card-poster' : ''
    }`,
    // 来源只提供竖版海报，横卡也按 2:3 显示，避免裁掉半截
    aspectRatio: 'aspect-[2/3]',
    badgeSizeClass: isSmall ? 'text-xs px-2 py-0.5' : 'text-xs px-2.5 py-1',
    continueLabel: showOpeningState ? '正在打开' : '继续播放',
    description,
    displayYear,
    doubanLinkClass: videoCardDoubanLinkClass,
    episodeBadgeText: currentEpisode
      ? `第 ${currentEpisode} 集`
      : `共 ${actualEpisodes ?? ''} 集`,
    favoriteBarClass: `ui-video-card-actions ${
      isLandscape ? 'ui-video-card-actions-top' : ''
    } ${alwaysShowFavoriteBar ? '!opacity-100' : ''}`.trim(),
    favoriteStorageKey,
    hasImageError,
    hasImageLoaded,
    iconButtonClass: videoCardIconButtonClass,
    imageLoading: imagePriority ? undefined : ('lazy' as const),
    imagePriority,
    imageSizes: isSmall
      ? '(max-width: 640px) 33vw, (max-width: 1024px) 25vw, 180px'
      : '(max-width: 640px) 50vw, (max-width: 1024px) 25vw, 240px',
    imageSrc: processImageUrl(actualPoster, resolvedImageSize),
    isAggregate,
    isLandscape,
    isResult,
    isSmall,
    items,
    remainingLabel,
    actionIconClass: isSmall ? 'h-4 w-4' : 'h-5 w-5',
    landscapeStatusParts: buildLandscapeStatusParts({
      currentEpisode,
      totalEpisodes: actualEpisodes,
    }),
    linkIconClass: isSmall ? 'h-3.5 w-3.5' : 'h-4 w-4',
    linkIconStrokeWidth: isSmall ? 2 : 1.75,
    metaClass: `ui-video-meta text-left ${
      isResult ? 'ui-search-meta' : 'ui-video-footer'
    }`,
    footerMetaParts: isLandscape
      ? []
      : [
          typeName || '',
          displayYear || '',
          statusText ||
            ((actualEpisodes ?? 0) > 1 ? `共 ${actualEpisodes} 集` : ''),
          source_name || '',
        ].filter(Boolean),
    showInlineProgress: config.showProgress && !isResult,
    playOverlayClass: `pointer-events-none absolute inset-0 z-10 flex items-center justify-center transition-opacity duration-150 ease ${
      showOpeningState
        ? 'opacity-100'
        : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
    }`,
    playbackCardKey,
    posterActionLabel: `打开 ${actualTitle} 海报`,
    posterCardPrimary: (tvMode && !isLandscape && !isResult) || undefined,
    posterFocusKey:
      !isLandscape && !isResult ? `play:${playbackCardKey}` : undefined,
    posterTabIndex: tvMode && (isLandscape || isResult) ? -1 : undefined,
    primaryActionLabel: showOpeningState ? '正在打开' : '查看并播放',
    progressScale: cappedProgress / 100,
    query,
    rate,
    resultDescription: description || aggregateData?.first.desc || '',
    searchMetaClass:
      'ui-video-facts mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-[rgb(var(--ui-text-muted))]',
    secondaryResultCta,
    showAggregateCount: isResult && isAggregate,
    showAggregateToggle: isResult && isAggregate,
    showDeleteRecord: config.showDeleteRecord,
    footerIsAction: isLandscape && !tvMode,
    showContinue: isLandscape && tvMode,
    showDoubanLink: !tvMode && config.showDoubanLink && !!actualDoubanId,
    showEpisodeBadge: !isLandscape && !!actualEpisodes && actualEpisodes > 1,
    showPosterUpdateBadge:
      Boolean(updateBadgeText?.trim()) && !(isLandscape && tvMode),
    showInlineUpdateBadge:
      Boolean(updateBadgeText?.trim()) && isLandscape && tvMode,
    updateBadgeText: updateBadgeText?.trim() || '',
    updateBadgeLabel: updateBadgeLabel?.trim() || updateBadgeText?.trim() || '',
    showFavoriteBar:
      !(tvMode && isLandscape) && (showHeartButton || config.showDeleteRecord),
    showHeartButton,
    showLandscapeStatus: isLandscape,
    showOpeningState,
    showPlayOverlay: config.showPlayButton || showOpeningState,
    showProgress: config.showProgress,
    showRating: !!rate && (config.showRating || !!isResult),
    showResultDescription: !!(description || aggregateData?.first.desc),
    showSearchMeta:
      from === 'search' && !!(typeName || displayYear || statusText),
    showSourceChip: !!(config.showSourceName && source_name && !isLandscape),
    showSourceList: isResult && isAggregate && sourcesOpen,
    sourceChipClass: 'mt-1 block text-xs text-[rgb(var(--ui-text-muted))]',
    source_name,
    sourcesOpen,
    sourcesToggleLabel: sourcesOpen ? '收起来源' : '展开来源',
    statusText,
    surfaceClass: `ui-video-poster relative overflow-hidden ${
      isResult ? 'ui-search-poster' : ''
    }`,
    titleActionLabel: `打开 ${actualTitle}`,
    titleTabIndex: tvMode ? -1 : undefined,
    tvCardPrimary: tvMode || undefined,
    tvMode,
    typeName,
  };
}

function useVideoCardModel({
  id,
  title = '',
  query = '',
  poster = '',
  episodes,
  source,
  source_name,
  progress = 0,
  playedSeconds,
  totalSeconds,
  linkParams,
  year,
  from,
  currentEpisode,
  douban_id,
  onDelete,
  onDeleteRecord,
  rate,
  items,
  type = '',
  typeName,
  statusText,
  description,
  showFavoriteAction = true,
  size = 'default',
  imagePriority = false,
  imageSize,
  tvMode = false,
  layout = 'poster',
  updateBadgeText,
  updateBadgeLabel,
  onBeforeNavigate,
  secondaryResultCta = false,
}: VideoCardProps) {
  const router = useRouter();
  const posterRef = useRef<HTMLDivElement>(null);
  const playbackPreparation = usePlaybackPreparation();
  const [imageState, setImageState] = useState<{
    poster: string;
    status: 'loaded' | 'error';
  } | null>(null);
  const [isOpening, setIsOpening] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [isNavigationPending, startNavigationTransition] = useTransition();
  const showOpeningState = isOpening || isNavigationPending;
  const isAggregate = from === 'search' && !!items?.length;

  const aggregateData = useMemo(() => {
    if (!isAggregate || !items) return null;

    const countMap = new Map<string | number, number>();
    const episodeCountMap = new Map<number, number>();

    items.forEach((item) => {
      if (item.douban_id && item.douban_id !== 0) {
        countMap.set(item.douban_id, (countMap.get(item.douban_id) || 0) + 1);
      }

      const length = item.episodes?.length || 0;
      if (length > 0) {
        episodeCountMap.set(length, (episodeCountMap.get(length) || 0) + 1);
      }
    });

    const getMostFrequent = <T extends string | number>(
      map: Map<T, number>
    ) => {
      let maxCount = 0;
      let result: T | undefined;

      map.forEach((count, key) => {
        if (count > maxCount) {
          maxCount = count;
          result = key;
        }
      });

      return result;
    };

    return {
      first: items[0],
      mostFrequentDoubanId: getMostFrequent(countMap),
      mostFrequentEpisodes: getMostFrequent(episodeCountMap) || 0,
    };
  }, [isAggregate, items]);

  const remainingLabel =
    layout === 'landscape'
      ? buildRemainingLabel({
          playedSeconds: playedSeconds ?? 0,
          totalSeconds: totalSeconds ?? 0,
          totalEpisodes: episodes,
        })
      : '';

  const facts = buildVideoCardFacts({
    aggregateData,
    currentEpisode,
    description,
    douban_id,
    episodes,
    from,
    id,
    imagePriority,
    imageSize,
    imageState,
    isAggregate,
    items,
    layout,
    poster,
    progress,
    query,
    rate,
    remainingLabel,
    secondaryResultCta,
    showFavoriteAction,
    showOpeningState,
    size,
    source,
    source_name,
    sourcesOpen,
    statusText,
    title,
    tvMode,
    type,
    typeName,
    updateBadgeLabel,
    updateBadgeText,
    year,
  });
  const {
    actualId,
    actualPoster,
    actualQuery,
    actualSearchType,
    actualSource,
    actualTitle,
    actualYear,
    isAggregate: aggregateCard,
    playbackCardKey,
  } = facts;

  const handleDeleteRecord = useCallback(
    async (event: React.MouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();

      if (from !== 'playrecord' || !actualSource || !actualId) return;

      try {
        if (onDeleteRecord) {
          await onDeleteRecord();
        } else {
          await deletePlayRecord(actualSource, actualId);
        }
        onDelete?.();
      } catch (err) {
        throw new Error('删除播放记录失败');
      }
    },
    [actualId, actualSource, from, onDelete, onDeleteRecord]
  );

  const handleClick = useCallback(() => {
    if (showOpeningState) return;

    let href = '';

    if (from === 'douban') {
      const base = buildHomeHeroPlayHref(
        { title: actualTitle, year: actualYear || '' },
        actualSearchType === 'movie' ||
          actualSearchType === 'tv' ||
          actualSearchType === 'show'
          ? actualSearchType
          : ''
      );
      if (linkParams && Object.keys(linkParams).length > 0) {
        const params = new URLSearchParams(base.split('?')[1] ?? '');
        for (const [key, value] of Object.entries(linkParams)) {
          if (value) params.set(key, value);
        }
        href = `/play?${params.toString()}`;
      } else {
        href = base;
      }
    } else if (actualSource && actualId) {
      const params = new URLSearchParams();
      params.set('source', actualSource);
      params.set('id', actualId);
      params.set('title', actualTitle);
      if (actualYear) params.set('year', actualYear);
      if (aggregateCard) params.set('prefer', 'true');
      if (actualQuery) params.set('stitle', actualQuery.trim());
      if (actualSearchType) params.set('stype', actualSearchType);
      if (from === 'playrecord') params.set('from', 'playrecord');
      if (linkParams) {
        for (const [key, value] of Object.entries(linkParams)) {
          if (value) params.set(key, value);
        }
      }
      href = `/play?${params.toString()}`;
    }

    if (!href) return;
    if (
      new URLSearchParams(window.location.search).get('playbackTest') === '1'
    ) {
      const target = new URL(href, window.location.origin);
      target.searchParams.set('playbackTest', '1');
      href = target.pathname + target.search + target.hash;
    }
    if (tvMode) href = buildTvModeHref(href, true);

    onBeforeNavigate?.();
    setIsOpening(true);
    if (playbackPreparation.active) {
      const rect = posterRef.current?.getBoundingClientRect();
      playbackPreparation.start({
        href,
        cardKey: playbackCardKey,
        title: actualTitle,
        poster: actualPoster,
        year: actualYear,
        rect: {
          top: rect?.top ?? 0,
          left: rect?.left ?? 0,
          width: rect?.width || 120,
          height: rect?.height || 180,
        },
      });
      return;
    }
    startNavigationTransition(() => {
      router.push(href);
    });
  }, [
    actualId,
    actualPoster,
    actualQuery,
    actualSearchType,
    actualSource,
    actualTitle,
    actualYear,
    aggregateCard,
    from,
    playbackCardKey,
    linkParams,
    onBeforeNavigate,
    playbackPreparation,
    router,
    showOpeningState,
    tvMode,
  ]);

  return {
    ...facts,
    handleClick,
    handleDeleteRecord,
    posterRef,
    setImageState,
    setSourcesOpen,
  };
}

type VideoCardModel = ReturnType<typeof useVideoCardModel>;

function VideoCardImage({ model }: { model: VideoCardModel }) {
  if (!model.hasImageLoaded) {
    return (
      <>
        <ImagePlaceholder aspectRatio={model.aspectRatio} />
        <Image
          alt={model.actualTitle}
          className='object-cover'
          fill
          loading={model.imageLoading}
          onLoad={() =>
            model.setImageState({
              poster: model.actualPoster,
              status: 'loaded',
            })
          }
          onError={() =>
            model.setImageState({ poster: model.actualPoster, status: 'error' })
          }
          priority={model.imagePriority}
          referrerPolicy='no-referrer'
          sizes={model.imageSizes}
          src={model.imageSrc}
        />
      </>
    );
  }

  if (model.hasImageError) {
    return (
      <div
        role='img'
        aria-label={`${model.actualTitle} 海报暂不可用`}
        className='absolute inset-0 flex items-center justify-center bg-[rgb(var(--ui-surface-strong))] text-[rgb(var(--ui-text-muted))]'
      >
        <Film aria-hidden='true' className='h-8 w-8' strokeWidth={1.5} />
      </div>
    );
  }

  return (
    <Image
      alt={model.actualTitle}
      className='object-cover'
      fill
      loading={model.imageLoading}
      onLoad={() =>
        model.setImageState({ poster: model.actualPoster, status: 'loaded' })
      }
      onError={() =>
        model.setImageState({ poster: model.actualPoster, status: 'error' })
      }
      priority={model.imagePriority}
      referrerPolicy='no-referrer'
      sizes={model.imageSizes}
      src={model.imageSrc}
    />
  );
}

function VideoCardHitTarget({ model }: { model: VideoCardModel }) {
  return (
    <button
      data-tv-focus-key={model.posterFocusKey}
      data-tv-card-primary={model.posterCardPrimary}
      aria-label={model.posterActionLabel}
      aria-busy={model.showOpeningState}
      tabIndex={model.posterTabIndex}
      className='absolute inset-0 z-10 rounded-[inherit]'
      disabled={model.showOpeningState}
      onClick={model.handleClick}
      type='button'
    />
  );
}

function VideoCardPlayOverlay({ model }: { model: VideoCardModel }) {
  if (!model.showPlayOverlay) return null;
  return (
    <div className={model.playOverlayClass}>
      {model.showOpeningState ? (
        <span className='inline-flex items-center gap-2 rounded-full border border-white/15 bg-black/55 px-3 py-2 text-xs font-medium text-white shadow-ui-soft backdrop-blur-md'>
          <Loader2
            aria-hidden='true'
            className='h-4 w-4 animate-spin'
            strokeWidth={1.75}
          />
          正在打开
        </span>
      ) : (
        <span className='ui-video-play-button'>
          <Play
            aria-hidden='true'
            className='h-4 w-4 fill-current'
            strokeWidth={1.75}
          />
        </span>
      )}
    </div>
  );
}

function VideoCardDoubanLink({ model }: { model: VideoCardModel }) {
  if (!model.showDoubanLink || !model.actualDoubanId) return null;
  return (
    <a
      aria-label='打开豆瓣页面'
      className={model.doubanLinkClass}
      href={`https://movie.douban.com/subject/${model.actualDoubanId}`}
      onClick={(event) => event.stopPropagation()}
      rel='noopener noreferrer'
      target='_blank'
    >
      <ExternalLink
        aria-hidden='true'
        className={model.linkIconClass}
        strokeWidth={model.linkIconStrokeWidth}
      />
    </a>
  );
}

function VideoCardBadges({ model }: { model: VideoCardModel }) {
  if (model.isLandscape) {
    if (!model.showPosterUpdateBadge) {
      return null;
    }

    return (
      <span
        aria-label={model.updateBadgeLabel}
        className='ui-video-update-badge pointer-events-none absolute right-2 top-2 z-20 inline-flex max-w-[calc(100%-82px)] items-center justify-center truncate rounded-full bg-[rgb(var(--ui-accent))] px-2 py-0.5 text-xs font-semibold leading-tight tracking-[0.01em] text-[rgb(var(--ui-on-accent))] shadow-sm ring-1 ring-black/15'
        data-favorite-update-badge='true'
        data-series-update-badge='true'
        title={model.updateBadgeLabel}
      >
        {model.updateBadgeText}
      </span>
    );
  }

  if (!model.showEpisodeBadge && !model.showPosterUpdateBadge) {
    return null;
  }

  const updateBadge = model.showPosterUpdateBadge ? (
    <span
      aria-label={model.updateBadgeLabel}
      className={`ui-video-update-badge pointer-events-none inline-flex max-w-full items-center justify-center truncate rounded-full bg-[rgb(var(--ui-accent))] font-semibold tracking-[0.01em] text-[rgb(var(--ui-on-accent))] shadow-sm ring-1 ring-black/15 ${model.badgeSizeClass}`}
      data-favorite-update-badge='true'
      data-series-update-badge='true'
      title={model.updateBadgeLabel}
    >
      {model.updateBadgeText}
    </span>
  ) : null;

  const episodeBadge = model.showEpisodeBadge ? (
    <span
      className={`ui-video-episode-badge inline-flex items-center justify-center rounded-md bg-black/80 font-semibold text-white ${model.badgeSizeClass}`}
    >
      {model.episodeBadgeText}
    </span>
  ) : null;

  if (updateBadge && !model.showDoubanLink) {
    return (
      <div className='pointer-events-none absolute inset-x-2 top-2 z-20 flex flex-wrap items-start justify-between gap-1.5'>
        {updateBadge}
        {episodeBadge ? <span className='ml-auto'>{episodeBadge}</span> : null}
      </div>
    );
  }

  return (
    <div className='pointer-events-none absolute right-2 top-2 z-20 flex flex-col items-end gap-2'>
      {updateBadge}
      {episodeBadge}
    </div>
  );
}

function VideoCardFavoriteActions({ model }: { model: VideoCardModel }) {
  if (!model.showFavoriteBar) return null;
  return (
    <CardActions className={model.favoriteBarClass}>
      {model.showDeleteRecord ? (
        <button
          aria-label='删除播放记录'
          className={model.iconButtonClass}
          onClick={model.handleDeleteRecord}
          type='button'
        >
          <Trash2
            aria-hidden='true'
            className={model.actionIconClass}
            strokeWidth={1.75}
          />
        </button>
      ) : null}
      {model.showHeartButton &&
      model.favoriteStorageKey &&
      model.actualSource &&
      model.actualId ? (
        <FavoriteHeartButton
          actualEpisodes={model.actualEpisodes}
          actualId={model.actualId}
          actualPoster={model.actualPoster}
          actualSource={model.actualSource}
          actualTitle={model.actualTitle}
          actualYear={model.actualYear}
          iconButtonClass={model.iconButtonClass}
          isSmall={model.isSmall}
          source_name={model.source_name}
          storageKey={model.favoriteStorageKey}
        />
      ) : null}
    </CardActions>
  );
}

function VideoCardPoster({ model }: { model: VideoCardModel }) {
  return (
    <Surface className={model.surfaceClass} variant='raised'>
      <div
        className={`ui-video-frame relative ${model.aspectRatio} overflow-hidden rounded-[inherit]`}
        ref={model.posterRef}
      >
        <VideoCardImage model={model} />
        <VideoCardHitTarget model={model} />
        <VideoCardPlayOverlay model={model} />
        <VideoCardDoubanLink model={model} />
        <VideoCardBadges model={model} />
        <VideoCardFavoriteActions model={model} />
        {model.remainingLabel ? (
          <span className='ui-video-remaining rounded-md font-medium text-white'>
            {model.remainingLabel}
          </span>
        ) : null}
        {model.showInlineProgress ? (
          <VideoCardProgress inline model={model} />
        ) : null}
      </div>
    </Surface>
  );
}

function VideoCardProgress({
  inline = false,
  model,
}: {
  inline?: boolean;
  model: VideoCardModel;
}) {
  if (!model.showProgress) return null;
  return (
    <div
      className={
        inline
          ? 'ui-video-progress ui-video-progress-inline absolute inset-x-0 bottom-0 z-20 h-1 w-full overflow-hidden bg-white/25'
          : 'ui-video-progress mt-3 h-1 w-full overflow-hidden rounded-full bg-[rgb(var(--ui-surface-strong))]'
      }
    >
      <div
        className='h-full w-full origin-left rounded-full bg-[rgb(var(--ui-accent))] transition-transform duration-200 ease-out'
        style={{ transform: `scaleX(${model.progressScale})` }}
      />
    </div>
  );
}

function VideoCardTitle({
  asButton = true,
  model,
}: {
  asButton?: boolean;
  model: VideoCardModel;
}) {
  const content = (
    <span className='inline-flex min-w-0 items-center gap-1.5'>
      {model.showOpeningState ? (
        <Loader2
          aria-hidden='true'
          className='h-3.5 w-3.5 shrink-0 animate-spin'
          strokeWidth={2}
        />
      ) : null}
      <span>{model.actualTitle}</span>
    </span>
  );

  if (!asButton) {
    return (
      <span
        className='ui-video-title block w-full text-base font-semibold text-[rgb(var(--ui-text))] transition-colors duration-150'
        title={model.actualTitle}
      >
        {content}
      </span>
    );
  }

  return (
    <button
      tabIndex={model.titleTabIndex}
      aria-label={model.titleActionLabel}
      className='ui-video-title w-full text-base font-semibold text-[rgb(var(--ui-text))] transition-colors duration-150 hover:text-[rgb(var(--ui-accent))]'
      disabled={model.showOpeningState}
      onClick={model.handleClick}
      title={model.actualTitle}
      type='button'
    >
      {content}
    </button>
  );
}

function VideoCardSearchMeta({ model }: { model: VideoCardModel }) {
  if (!model.showSearchMeta) return null;
  return (
    <div className={model.searchMetaClass}>
      {model.typeName ? (
        <span className='inline-flex items-center rounded-md bg-[rgb(var(--ui-surface-strong))] px-2 py-0.5'>
          {model.typeName}
        </span>
      ) : null}
      {model.displayYear ? <span>{model.displayYear}</span> : null}
      {model.statusText ? <span>{model.statusText}</span> : null}
    </div>
  );
}

function VideoCardSourceChip({ model }: { model: VideoCardModel }) {
  if (!model.showSourceChip) return null;
  return <span className={model.sourceChipClass}>{model.source_name}</span>;
}

function VideoCardResultPanel({ model }: { model: VideoCardModel }) {
  if (!model.isResult) return null;
  return (
    <>
      {model.showAggregateCount ? (
        <p className='mt-2 text-sm text-[rgb(var(--ui-text-muted))]'>
          {model.aggregateCountText}
        </p>
      ) : null}
      {model.showResultDescription ? (
        <p className='ui-search-description'>{model.resultDescription}</p>
      ) : null}
      <div className='ui-search-actions mt-4 flex flex-wrap gap-2'>
        <button
          type='button'
          aria-label={`查看并播放 ${model.actualTitle}`}
          aria-busy={model.showOpeningState}
          disabled={model.showOpeningState}
          onClick={model.handleClick}
          data-tv-focus-key={`play:${model.playbackCardKey}`}
          data-tv-card-primary={model.tvCardPrimary}
          className={
            model.secondaryResultCta
              ? 'ui-secondary-button'
              : 'ui-primary-button'
          }
        >
          {model.showOpeningState ? (
            <Loader2
              aria-hidden='true'
              className='h-4 w-4 animate-spin'
              strokeWidth={1.75}
            />
          ) : (
            <Play
              aria-hidden='true'
              className={
                model.secondaryResultCta ? 'h-4 w-4' : 'h-4 w-4 fill-current'
              }
              strokeWidth={1.75}
            />
          )}
          {model.primaryActionLabel}
        </button>
        {model.showAggregateToggle ? (
          <button
            type='button'
            aria-expanded={model.sourcesOpen}
            aria-controls={`sources-${model.playbackCardKey}`}
            onClick={() => model.setSourcesOpen(!model.sourcesOpen)}
            className='ui-secondary-button'
          >
            {model.sourcesToggleLabel}
            <ChevronDown
              aria-hidden='true'
              className={`h-4 w-4 transition-transform duration-150 ${
                model.sourcesOpen ? 'rotate-180' : ''
              }`.trim()}
              strokeWidth={1.75}
            />
          </button>
        ) : null}
      </div>
    </>
  );
}

function VideoCardContinue({ model }: { model: VideoCardModel }) {
  if (!model.showContinue) return null;
  return (
    <button
      type='button'
      aria-label={`继续播放 ${model.actualTitle}`}
      aria-busy={model.showOpeningState}
      disabled={model.showOpeningState}
      onClick={model.handleClick}
      data-tv-focus-key={`play:${model.playbackCardKey}`}
      data-tv-card-primary={model.tvCardPrimary}
      data-tv-primary={model.tvCardPrimary}
      className='ui-video-continue mt-3 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-ui-sm bg-[rgb(var(--ui-accent))] px-4 py-2 text-sm font-semibold text-[rgb(var(--ui-on-accent))] transition-[filter] duration-150 hover:brightness-110 disabled:opacity-60'
    >
      {model.showOpeningState ? (
        <Loader2
          aria-hidden='true'
          className='h-4 w-4 animate-spin'
          strokeWidth={1.75}
        />
      ) : (
        <Play
          aria-hidden='true'
          className='h-4 w-4 fill-current'
          strokeWidth={1.75}
        />
      )}
      {model.continueLabel}
    </button>
  );
}

function formatRemainingDuration(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
}

/**
 * 继续观看卡上的剩余时长（Netflix 式信息）：
 * 单集片写「还剩 23 分钟」，剧集写「本集还剩 23 分钟」。
 */
function buildRemainingLabel(input: {
  playedSeconds: number;
  totalSeconds: number;
  totalEpisodes?: number;
}): string {
  const { playedSeconds, totalSeconds, totalEpisodes } = input;
  if (!(totalSeconds > 0)) return '';

  const remaining = totalSeconds - playedSeconds;
  if (remaining <= 0) return '';

  const series = (totalEpisodes ?? 0) > 1;
  return `${series ? '本集还剩' : '还剩'} ${formatRemainingDuration(
    remaining
  )}`;
}

/** 横卡（继续观看）的集数说明：自然中文分项，避免重复进度百分比与来源名。 */
function buildLandscapeStatusParts({
  currentEpisode,
  totalEpisodes,
}: {
  currentEpisode?: number;
  totalEpisodes?: number;
}): string[] {
  if (!currentEpisode) return [];
  if (totalEpisodes && totalEpisodes > 1) {
    return [`第 ${currentEpisode} 集`, `共 ${totalEpisodes} 集`];
  }
  return [`第 ${currentEpisode} 集`];
}

function VideoCardMeta({ model }: { model: VideoCardModel }) {
  const renderFooterContent = (insideButton: boolean) => {
    const HeadTag = insideButton ? 'span' : 'div';
    const MetaTag = insideButton ? 'span' : 'p';
    const metaClassName =
      'ui-video-footer-meta flex flex-wrap items-center gap-x-2 gap-y-0.5';
    const metaParts = model.isLandscape
      ? model.landscapeStatusParts
      : model.footerMetaParts;

    return (
      <>
        <HeadTag className='ui-video-footer-head'>
          <VideoCardTitle asButton={!insideButton} model={model} />
          {model.showRating ? (
            <span className='ui-video-score'>{model.rate}</span>
          ) : null}
        </HeadTag>
        {metaParts.length || model.showInlineUpdateBadge ? (
          <MetaTag className={metaClassName}>
            {metaParts.map((part, index) => (
              <span key={`${part}-${index}`}>{part}</span>
            ))}
            {model.showInlineUpdateBadge ? (
              <span
                aria-label={model.updateBadgeLabel}
                className='ui-video-update-badge-inline'
                data-favorite-update-badge='true'
                data-series-update-badge='true'
                title={model.updateBadgeLabel}
              >
                {model.updateBadgeText}
              </span>
            ) : null}
          </MetaTag>
        ) : null}
      </>
    );
  };

  if (!model.isResult) {
    return (
      <div className={model.metaClass}>
        {model.footerIsAction ? (
          // 网页与手机没有脚部按钮，整块文案就是点按区域
          <button
            aria-busy={model.showOpeningState}
            aria-label={`继续播放 ${model.actualTitle}`}
            className='ui-video-footer-text ui-video-footer-action'
            disabled={model.showOpeningState}
            onClick={model.handleClick}
            type='button'
          >
            {renderFooterContent(true)}
          </button>
        ) : (
          <div className='ui-video-footer-text'>
            {renderFooterContent(false)}
          </div>
        )}
        <VideoCardContinue model={model} />
      </div>
    );
  }

  return (
    <div className={model.metaClass}>
      <div className='ui-video-result-head'>
        <VideoCardTitle model={model} />
        {model.showRating ? (
          <span className='ui-video-search-score'>豆瓣 {model.rate}</span>
        ) : null}
      </div>
      <VideoCardSearchMeta model={model} />
      <VideoCardSourceChip model={model} />
      <VideoCardResultPanel model={model} />
    </div>
  );
}

function VideoCardSourceList({ model }: { model: VideoCardModel }) {
  if (!model.showSourceList) return null;
  return (
    <div className='ui-search-sources' id={`sources-${model.playbackCardKey}`}>
      {model.items?.map((item) => (
        <VideoCard
          key={`${item.source}:${item.id}`}
          from='search'
          layout='result'
          secondaryResultCta
          tvMode={model.tvMode}
          id={item.id}
          source={item.source}
          source_name={item.source_name}
          title={item.title}
          poster={item.poster}
          episodes={item.episodes.length}
          year={item.year}
          query={model.query}
          type={item.episodes.length > 1 ? 'tv' : 'movie'}
        />
      ))}
    </div>
  );
}

export default function VideoCard(props: VideoCardProps) {
  const model = useVideoCardModel(props);
  return (
    <article
      className={model.articleClass}
      data-playback-preparation-card={model.playbackCardKey}
    >
      <VideoCardPoster model={model} />
      {!model.showInlineProgress ? <VideoCardProgress model={model} /> : null}
      <VideoCardMeta model={model} />
      <VideoCardSourceList model={model} />
    </article>
  );
}
