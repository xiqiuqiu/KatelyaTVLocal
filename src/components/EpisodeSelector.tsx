'use client';

/* eslint-disable @next/next/no-img-element */

import { useRouter } from 'next/navigation';
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { resolveSourceSwitchTargetEpisode } from '@/lib/episode-alignment';
import type { EpisodeWatchStatus } from '@/lib/episode-watch-status';
import type { PlaybackProbeCoordinator } from '@/lib/playback-probe-coordinator';
import { buildSourceAvailabilityList } from '@/lib/source-availability/index';
import { fetchSourcePreferencesInBatches } from '@/lib/source-preference-client';
import {
  buildVideoInfoFromPreferenceResult,
  isBrowserSourceMeasurement,
} from '@/lib/source-preference-video-info';
import {
  sortSourcesBySelectionScore,
  SourceSelectionScore,
} from '@/lib/source-selection';
import {
  SearchResult,
  SOURCE_CORS_BLOCKED_REASON,
  SourcePreferenceRequest,
  SourceStatus,
  SourceVideoInfo,
} from '@/lib/types';
import {
  createPlayableSourceStatus,
  createSourceStatus,
  getRememberedSourceStatusForSource,
  getSourceIdentityKey,
  getVideoResolutionFromM3u8,
  markBrowserSpeedUnmeasured,
  probeSourcePlayback,
  rememberSourcePlaybackQuality,
  SourceSpeedProbeTimeoutError,
} from '@/lib/utils';

import EpisodeSelectorEpisodes from '@/components/player/EpisodeSelectorEpisodes';
import EpisodeSelectorSources from '@/components/player/EpisodeSelectorSources';

/** Stable default — inline `= []` would break memo/deps identity every render. */
const EMPTY_SOURCES: SearchResult[] = [];

function resolveSourceEpisodeTarget(
  source: SearchResult,
  currentEpisodeIndex: number,
  currentEpisodeTitles: readonly string[] | null | undefined,
  isCurrentSource: boolean
): { episodeIndex: number; episodeUrl: string | null } {
  const safeIndex = Math.max(0, currentEpisodeIndex);
  if (isCurrentSource) {
    const raw = source.episodes?.[safeIndex];
    return {
      episodeIndex: safeIndex,
      episodeUrl: raw?.trim() ? raw : null,
    };
  }

  const resolution = resolveSourceSwitchTargetEpisode({
    currentEpisodeIndex: safeIndex,
    episodeCount: source.episodes?.length ?? 0,
    episodes: source.episodes,
    currentEpisodeTitles,
    targetEpisodeTitles: source.episode_titles,
    requireCurrentEpisode: true,
  });

  if (resolution.targetEpisodeIndex === null) {
    return { episodeIndex: safeIndex, episodeUrl: null };
  }

  const raw = source.episodes?.[resolution.targetEpisodeIndex];
  return {
    episodeIndex: resolution.targetEpisodeIndex,
    episodeUrl: raw?.trim() ? raw : null,
  };
}

function mergeVideoInfoMaps(
  precomputed: Map<string, SourceVideoInfo> | undefined,
  local: Map<string, SourceVideoInfo>
): Map<string, SourceVideoInfo> {
  if (!precomputed || precomputed.size === 0) {
    return local;
  }

  const next = new Map(precomputed);
  local.forEach((value, key) => {
    const existing = next.get(key);
    if (!existing) {
      next.set(key, value);
      return;
    }

    // Local browser metrics win over backend (same rule as preference merge).
    if (
      isBrowserSourceMeasurement(value) &&
      (!isBrowserSourceMeasurement(existing) ||
        (value.speedUpdatedAt ?? 0) >= (existing.speedUpdatedAt ?? 0))
    ) {
      next.set(key, value);
    } else if (
      existing.browserSpeedUnmeasured &&
      value.speedSource === 'backend' &&
      !value.speedPending
    ) {
      next.set(key, markBrowserSpeedUnmeasured(value));
    } else if (value.browserSpeedUnmeasured) {
      next.set(key, markBrowserSpeedUnmeasured(existing));
    }
  });

  return next;
}

function isParentOwnedSourceKey(
  sourceKey: string,
  precomputedSourceStatuses?: Map<string, SourceStatus>,
  precomputedVideoInfo?: Map<string, SourceVideoInfo>
): boolean {
  if (precomputedVideoInfo?.has(sourceKey)) {
    return true;
  }

  const status = precomputedSourceStatuses?.get(sourceKey);
  if (!status) {
    return false;
  }

  // idle / probing / fromMemory are scaffolding, not final owned results.
  if (
    status.kind === 'idle' ||
    status.kind === 'probing' ||
    status.fromMemory
  ) {
    return false;
  }

  return true;
}

function mergeStatusMaps(
  precomputed: Map<string, SourceStatus> | undefined,
  local: Map<string, SourceStatus>
): Map<string, SourceStatus> {
  const next = new Map(local);

  if (!precomputed || precomputed.size === 0) {
    return next;
  }

  precomputed.forEach((status, key) => {
    const previous = next.get(key);
    const parentMeasurement = status.measured;
    const localMeasurement = previous?.measured;
    const newerBrowserStatus =
      isBrowserSourceMeasurement(parentMeasurement) &&
      (!isBrowserSourceMeasurement(localMeasurement) ||
        (parentMeasurement.speedUpdatedAt ?? 0) >
          (localMeasurement.speedUpdatedAt ?? 0));
    if (
      newerBrowserStatus ||
      (!isBrowserSourceMeasurement(localMeasurement) &&
        (!previous ||
          previous.kind === 'idle' ||
          previous.kind === 'probing' ||
          previous.fromMemory))
    ) {
      next.set(key, status);
    }
  });

  return next;
}

interface EpisodeSelectorProps {
  activeTab?: 'episodes' | 'sources';
  onTabChange?: (tab: 'episodes' | 'sources') => void;
  tvMode?: boolean;
  /** 总集数 */
  totalEpisodes: number;
  /** 每集原始标题（与集数 1:1 对应，用于选集展示与跨源对齐） */
  episodeTitles?: string[];
  /** 每页显示多少集，默认 10 */
  episodesPerPage?: number;
  /** 当前选中的集数（1 开始） */
  value?: number;
  /** 用户点击选集后的回调 */
  onChange?: (episodeNumber: number) => void;
  /** 换源相关 */
  onSourceChange?: (source: string, id: string, title: string) => void;
  currentSource?: string;
  currentId?: string;
  currentPlaybackVerified?: boolean;
  videoTitle?: string;
  availableSources?: SearchResult[];
  sourceSearchLoading?: boolean;
  sourceSearchError?: string | null;
  /** 预计算的测速结果，避免重复测速 */
  precomputedVideoInfo?: Map<string, SourceVideoInfo>;
  /** 预计算的播放源状态，避免重复服务端探测 */
  precomputedSourceStatuses?: Map<string, SourceStatus>;
  /** 预计算的播放源评分，用于线路面板排序 */
  sourceSelectionScores?: Map<string, SourceSelectionScore>;
  /** 统一临界窗口探测调度器（Exp 2A Arm C） */
  probeCoordinator?: PlaybackProbeCoordinator;
  /** 本会话中当前集播放失败过的线路（Decision 5A） */
  sessionFailedSourceKeys?: Set<string>;
  /** 每集观看状态（1-based 集号 -> 状态） */
  episodeWatchStatusMap?: ReadonlyMap<number, EpisodeWatchStatus>;
  /** 将面板探测结果回传给播放页与 PlaybackSession */
  onProbeOutcome?: (update: {
    statuses?: Map<string, SourceStatus>;
    videoInfo?: Map<string, SourceVideoInfo>;
  }) => void;
}

/**
 * 选集组件，支持分页、自动滚动聚焦当前分页标签，以及换源功能。
 */
function useEpisodeSelectorState({
  activeTab: controlledTab,
  onTabChange,
  tvMode = false,
  totalEpisodes,
  episodeTitles,
  episodesPerPage = 10,
  value = 1,
  onChange,
  onSourceChange,
  currentSource,
  currentId,
  videoTitle,
  availableSources = EMPTY_SOURCES,
  sourceSearchLoading = false,
  sourceSearchError = null,
  precomputedVideoInfo,
  precomputedSourceStatuses,
  sourceSelectionScores,
  probeCoordinator,
  sessionFailedSourceKeys,
  onProbeOutcome,
}: EpisodeSelectorProps) {
  const router = useRouter();
  const pageCount = Math.ceil(totalEpisodes / episodesPerPage);

  // Local maps only for incremental UI probes; parent owns precomputed*.
  const [videoInfoMap, setVideoInfoMap] = useState<
    Map<string, SourceVideoInfo>
  >(new Map());
  const [sourceStatusMap, setSourceStatusMap] = useState<
    Map<string, SourceStatus>
  >(new Map());
  const [attemptedSources, setAttemptedSources] = useState<Set<string>>(
    new Set()
  );

  const displayVideoInfoMap = mergeVideoInfoMaps(
    precomputedVideoInfo,
    videoInfoMap
  );
  const displaySourceStatusMap = mergeStatusMaps(
    precomputedSourceStatuses,
    sourceStatusMap
  );

  // 使用 ref 来避免闭包问题 — keep in sync with merged display maps
  const attemptedSourcesRef = useRef<Set<string>>(new Set());
  const videoInfoMapRef = useRef<Map<string, SourceVideoInfo>>(new Map());
  const sourceStatusMapRef = useRef<Map<string, SourceStatus>>(new Map());
  const sourcePreferenceProbeKeyRef = useRef<string>('');
  const sourcePreferenceFreshProbeKeyRef = useRef<string>('');
  const manualProbeAbortRef = useRef<AbortController | null>(null);
  const onProbeOutcomeRef = useRef(onProbeOutcome);
  useEffect(() => {
    onProbeOutcomeRef.current = onProbeOutcome;
  }, [onProbeOutcome]);
  const currentSourceKey =
    currentSource && currentId
      ? getSourceIdentityKey(currentSource, currentId)
      : null;
  const currentSourceEntry = currentSourceKey
    ? availableSources.find(
        (source) =>
          getSourceIdentityKey(source.source, source.id) === currentSourceKey
      )
    : undefined;
  const resolvedEpisodeTitles =
    episodeTitles ?? currentSourceEntry?.episode_titles;
  const episodeGenerationRef = useRef(0);
  const currentEpisodeIndex = Math.max(0, value - 1);
  const episodeScope = JSON.stringify(
    availableSources.map((source) => {
      const sourceKey = getSourceIdentityKey(source.source, source.id);
      const { episodeUrl } = resolveSourceEpisodeTarget(
        source,
        currentEpisodeIndex,
        resolvedEpisodeTitles,
        sourceKey === currentSourceKey
      );
      return [source.source, source.id, episodeUrl];
    })
  );

  useLayoutEffect(() => {
    sourcePreferenceProbeKeyRef.current = '';
    sourcePreferenceFreshProbeKeyRef.current = '';
    manualProbeAbortRef.current?.abort();
    manualProbeAbortRef.current = null;
    setVideoInfoMap(new Map());
    setSourceStatusMap(new Map());
    setAttemptedSources(new Set());
    return () => {
      episodeGenerationRef.current += 1;
      manualProbeAbortRef.current?.abort();
      manualProbeAbortRef.current = null;
    };
  }, [episodeScope, value]);

  // Keep refs aligned with merged display maps for async probe callbacks.
  useEffect(() => {
    const next = new Set(attemptedSources);
    precomputedVideoInfo?.forEach((_, key) => {
      next.add(key);
    });
    attemptedSourcesRef.current = next;
  }, [attemptedSources, precomputedVideoInfo]);

  useEffect(() => {
    videoInfoMapRef.current = displayVideoInfoMap;
  }, [displayVideoInfoMap]);

  useEffect(() => {
    sourceStatusMapRef.current = displaySourceStatusMap;
  }, [displaySourceStatusMap]);

  // 主要的 tab 状态：'episodes' 或 'sources'
  // 当只有一集时默认展示 "换源"，并隐藏 "选集" 标签
  const [localTab, setLocalTab] = useState<'episodes' | 'sources'>(
    totalEpisodes > 1 ? 'episodes' : 'sources'
  );
  const activeTab = totalEpisodes <= 1 ? 'sources' : controlledTab ?? localTab;
  const setActiveTab = onTabChange ?? setLocalTab;

  // 当前分页索引（0 开始）
  const initialPage = Math.floor((value - 1) / episodesPerPage);
  const [currentPage, setCurrentPage] = useState<number>(initialPage);

  // 是否倒序显示
  const [descending, setDescending] = useState<boolean>(false);

  const canReplaceSourceStatus = useCallback(
    (status: SourceStatus | null | undefined) =>
      !status ||
      status.kind === 'idle' ||
      status.kind === 'probing' ||
      Boolean(status.fromMemory),
    []
  );

  const getKnownSourceStatus = useCallback(
    (sourceKey: string) =>
      sourceStatusMapRef.current.get(sourceKey) ||
      precomputedSourceStatuses?.get(sourceKey),
    [precomputedSourceStatuses]
  );

  const hasBackendRescueMetrics = useCallback(
    (
      videoInfo: SourceVideoInfo | null | undefined
    ): videoInfo is SourceVideoInfo =>
      Boolean(
        videoInfo &&
          !videoInfo.hasError &&
          videoInfo.speedSource === 'backend' &&
          !videoInfo.speedPending
      ),
    []
  );

  const hasBrowserRescueMetrics = useCallback(
    (
      videoInfo: SourceVideoInfo | null | undefined
    ): videoInfo is SourceVideoInfo =>
      Boolean(
        videoInfo &&
          !videoInfo.hasError &&
          videoInfo.speedSource === 'browser' &&
          !videoInfo.speedPending &&
          typeof videoInfo.pingTime === 'number' &&
          videoInfo.pingTime > 0
      ),
    []
  );

  const createBackendRescuedStatus = useCallback(
    (
      previousStatus: SourceStatus | null | undefined,
      videoInfo: SourceVideoInfo
    ) =>
      createPlayableSourceStatus({
        reason:
          videoInfo.speedSource === 'browser'
            ? '本机测速可用，可尝试播放'
            : '后端测速可用，可尝试播放',
        playbackMode: previousStatus?.playbackMode || 'direct',
        domain: previousStatus?.domain || null,
        measured: videoInfo,
        updatedAt: Math.max(
          previousStatus?.updatedAt || 0,
          videoInfo.speedUpdatedAt || Date.now()
        ),
        rankingSource: previousStatus?.rankingSource,
        rankScore: previousStatus?.rankScore,
      }),
    []
  );

  const getBackendRescuedStatus = useCallback(
    (sourceKey: string, status: SourceStatus | null | undefined) => {
      if (
        status?.kind !== 'unavailable' ||
        status.reason === SOURCE_CORS_BLOCKED_REASON
      ) {
        return null;
      }

      const videoInfo = videoInfoMapRef.current.get(sourceKey);
      if (
        !hasBackendRescueMetrics(videoInfo) &&
        !hasBrowserRescueMetrics(videoInfo)
      ) {
        return null;
      }

      return createBackendRescuedStatus(status, videoInfo);
    },
    [
      createBackendRescuedStatus,
      hasBackendRescueMetrics,
      hasBrowserRescueMetrics,
    ]
  );

  const canPreferenceResultRescueUnavailable = useCallback(
    (
      previousStatus: SourceStatus | null | undefined,
      result: Awaited<
        ReturnType<typeof fetchSourcePreferencesInBatches>
      >['results'][number]
    ) => previousStatus?.kind === 'unavailable' && result.kind === 'direct',
    []
  );

  const createRescuedSourceStatus = useCallback(
    (
      previousStatus: SourceStatus | null | undefined,
      result: Awaited<
        ReturnType<typeof fetchSourcePreferencesInBatches>
      >['results'][number],
      measured: SourceVideoInfo | null
    ) => {
      const commonOptions = {
        reason: result.reason,
        playbackMode:
          result.kind === 'direct' ? ('direct' as const) : undefined,
        domain: result.domain || previousStatus?.domain || null,
        measured: measured || undefined,
        updatedAt: result.updatedAt,
        rankingSource: result.rankingSource,
        rankScore: result.rankScore,
      };

      if (
        previousStatus?.kind === 'unavailable' &&
        result.kind === 'direct' &&
        !hasBackendRescueMetrics(measured)
      ) {
        return createPlayableSourceStatus({
          ...commonOptions,
          reason: result.reason || '后端检测通过，可尝试播放',
        });
      }

      return createSourceStatus(
        result.kind === 'unknown' ? 'idle' : result.kind,
        commonOptions
      );
    },
    [hasBackendRescueMetrics]
  );

  const probeSourceDirectPlayback = useCallback(
    async (source: SearchResult) => {
      const generation = episodeGenerationRef.current;
      const sourceKey = getSourceIdentityKey(source.source, source.id);
      const existingStatus = sourceStatusMapRef.current.get(sourceKey);
      const { episodeIndex: probeEpisodeIndex, episodeUrl } =
        resolveSourceEpisodeTarget(
          source,
          currentEpisodeIndex,
          resolvedEpisodeTitles,
          sourceKey === currentSourceKey
        );
      const rememberedStatus = getRememberedSourceStatusForSource(
        sourceKey,
        source.episodes,
        probeEpisodeIndex
      );

      if (existingStatus?.kind === 'probing') {
        return existingStatus;
      }

      // 使用 ref 获取最新的状态，避免闭包问题
      if (
        attemptedSourcesRef.current.has(sourceKey) &&
        existingStatus &&
        existingStatus.kind !== 'idle'
      ) {
        return existingStatus;
      }

      // 使用当前选中的集数做探测，避免第 1 集可播但第 2 集异常时误判整个源
      if (!source.episodes || source.episodes.length === 0 || !episodeUrl) {
        const missingEpisodeStatus = createSourceStatus('unavailable', {
          reason: '该播放源没有可用剧集',
          domain: rememberedStatus?.domain || null,
        });
        setSourceStatusMap((prev) =>
          new Map(prev).set(sourceKey, missingEpisodeStatus)
        );
        return missingEpisodeStatus;
      }
      const knownStatus =
        existingStatus && existingStatus.kind !== 'idle'
          ? existingStatus
          : rememberedStatus;

      if (knownStatus?.kind === 'unavailable') {
        return getBackendRescuedStatus(sourceKey, knownStatus) || knownStatus;
      }

      manualProbeAbortRef.current?.abort();
      const manualController = new AbortController();
      manualProbeAbortRef.current = manualController;

      const runManualProbeTask = <T,>(
        task: (signal: AbortSignal) => Promise<T>,
        idSuffix: string
      ): Promise<T> => {
        if (probeCoordinator) {
          return probeCoordinator.scheduleUrgent(({ signal }) => task(signal), {
            id: `selector-manual-${idSuffix}-${sourceKey}`,
            signal: manualController.signal,
          });
        }
        return task(manualController.signal);
      };

      const isManualProbeStale = () =>
        manualController.signal.aborted ||
        generation !== episodeGenerationRef.current;

      let serverProbeResult: Awaited<ReturnType<typeof probeSourcePlayback>>;
      if (knownStatus?.kind === 'direct') {
        serverProbeResult = {
          kind: 'direct' as const,
          reason: knownStatus.reason || '初始化检测通过',
          domain: knownStatus.domain || rememberedStatus?.domain || null,
        };
      } else {
        try {
          serverProbeResult = await runManualProbeTask(
            (signal) => probeSourcePlayback(episodeUrl, { signal }),
            'server'
          );
        } catch (error) {
          if (
            isManualProbeStale() ||
            (error instanceof Error && error.name === 'AbortError')
          ) {
            return createSourceStatus('idle');
          }
          serverProbeResult = {
            kind: 'unavailable',
            reason: error instanceof Error ? error.message : '服务端探测失败',
            domain: rememberedStatus?.domain || null,
          };
        }
      }

      if (isManualProbeStale()) return createSourceStatus('idle');

      if (serverProbeResult.kind === 'unavailable') {
        const unavailableInfo: SourceVideoInfo = {
          quality: '错误',
          loadSpeed: '未知',
          pingTime: 0,
          hasError: true,
        };

        setVideoInfoMap((prev) =>
          new Map(prev).set(sourceKey, unavailableInfo)
        );

        const unavailableStatus = createSourceStatus('unavailable', {
          reason: serverProbeResult.reason || '服务端探测失败',
          domain: serverProbeResult.domain || rememberedStatus?.domain || null,
          measured: unavailableInfo,
        });
        setSourceStatusMap((prev) =>
          new Map(prev).set(sourceKey, unavailableStatus)
        );
        onProbeOutcomeRef.current?.({
          statuses: new Map([[sourceKey, unavailableStatus]]),
          videoInfo: new Map([[sourceKey, unavailableInfo]]),
        });
        rememberSourcePlaybackQuality(
          sourceKey,
          unavailableStatus.domain || null,
          {
            mode: 'unavailable',
            episodeUrl,
            lastError: serverProbeResult.reason || '服务端探测失败',
            confidence: 'medium',
          }
        );
        return unavailableStatus;
      }

      // 标记为已尝试
      setAttemptedSources((prev) => new Set(prev).add(sourceKey));
      setSourceStatusMap((prev) => {
        const next = new Map(prev);
        next.set(
          sourceKey,
          createSourceStatus('probing', {
            reason: '正在检测浏览器是否可直连',
            domain:
              serverProbeResult.domain || rememberedStatus?.domain || null,
          })
        );
        return next;
      });

      try {
        const result = await runManualProbeTask(
          (signal) => getVideoResolutionFromM3u8(episodeUrl, { signal }),
          'm3u8'
        );
        if (isManualProbeStale()) return createSourceStatus('idle');
        const existing = videoInfoMapRef.current.get(sourceKey);
        const browserInfo =
          result.browserSpeedUnmeasured && existing?.speedSource === 'backend'
            ? markBrowserSpeedUnmeasured(existing)
            : result;
        setVideoInfoMap((prev) => new Map(prev).set(sourceKey, browserInfo));

        if (result.browserSpeedUnmeasured) {
          // A manual choice can proceed without creating a high-confidence memory.
          const retainedStatus = {
            ...(knownStatus ||
              createPlayableSourceStatus({
                reason: '速度未测得，可尝试播放',
                playbackMode: 'direct',
                domain: serverProbeResult.domain || null,
              })),
            measured: browserInfo,
          };
          setSourceStatusMap((prev) =>
            new Map(prev).set(sourceKey, retainedStatus)
          );
          onProbeOutcomeRef.current?.({
            statuses: new Map([[sourceKey, retainedStatus]]),
            videoInfo: new Map([[sourceKey, browserInfo]]),
          });
          return retainedStatus;
        }

        const directStatus = createSourceStatus('direct', {
          reason: '浏览器可直接播放',
          playbackMode: 'direct',
          measured: browserInfo,
          domain: serverProbeResult.domain || rememberedStatus?.domain || null,
        });
        setSourceStatusMap((prev) =>
          new Map(prev).set(sourceKey, directStatus)
        );
        onProbeOutcomeRef.current?.({
          statuses: new Map([[sourceKey, directStatus]]),
          videoInfo: new Map([[sourceKey, browserInfo]]),
        });
        rememberSourcePlaybackQuality(sourceKey, directStatus.domain || null, {
          mode: 'direct',
          episodeUrl,
          browserSpeedLabel: isBrowserSourceMeasurement(result)
            ? result.loadSpeed
            : undefined,
          confidence: 'high',
        });
        return directStatus;
      } catch (error) {
        if (
          isManualProbeStale() ||
          (error instanceof Error && error.name === 'AbortError')
        ) {
          return createSourceStatus('idle');
        }
        if (error instanceof SourceSpeedProbeTimeoutError) {
          const latestStatus = sourceStatusMapRef.current.get(sourceKey);
          const status =
            (latestStatus && latestStatus.kind !== 'probing'
              ? latestStatus
              : knownStatus) ||
            createPlayableSourceStatus({
              reason: '速度未测得，可尝试播放',
              playbackMode: 'direct',
              domain: serverProbeResult.domain || null,
            });
          const info = markBrowserSpeedUnmeasured(
            videoInfoMapRef.current.get(sourceKey) || status.measured
          );
          const retainedStatus = { ...status, measured: info };
          setSourceStatusMap((prev) =>
            new Map(prev).set(sourceKey, retainedStatus)
          );
          setVideoInfoMap((prev) => new Map(prev).set(sourceKey, info));
          onProbeOutcomeRef.current?.({
            statuses: new Map([[sourceKey, retainedStatus]]),
            videoInfo: new Map([[sourceKey, info]]),
          });
          return retainedStatus;
        }
        const failureReason =
          error instanceof Error ? error.message : '浏览器直连检测失败';
        const unavailableInfo: SourceVideoInfo = {
          quality: '错误',
          loadSpeed: '未知',
          pingTime: 0,
          hasError: true,
          errorReason: failureReason,
        };

        // 失败时保存错误状态
        setVideoInfoMap((prev) =>
          new Map(prev).set(sourceKey, {
            ...unavailableInfo,
          })
        );

        const playableStatus = createPlayableSourceStatus({
          reason: '测速失败，可尝试播放',
          playbackMode: 'direct',
          domain: serverProbeResult.domain || rememberedStatus?.domain || null,
          measured: unavailableInfo,
        });
        setSourceStatusMap((prev) =>
          new Map(prev).set(sourceKey, playableStatus)
        );
        onProbeOutcomeRef.current?.({
          statuses: new Map([[sourceKey, playableStatus]]),
          videoInfo: new Map([[sourceKey, unavailableInfo]]),
        });
        rememberSourcePlaybackQuality(
          sourceKey,
          playableStatus.domain || null,
          {
            mode: 'unavailable',
            episodeUrl,
            lastError: failureReason,
            confidence: 'low',
          }
        );
        return playableStatus;
      }
    },
    [
      currentEpisodeIndex,
      currentSourceKey,
      getBackendRescuedStatus,
      probeCoordinator,
      resolvedEpisodeTitles,
    ]
  );

  const handleSourceCardClick = useCallback(
    async (source: SearchResult) => {
      const generation = episodeGenerationRef.current;
      const sourceKey = getSourceIdentityKey(source.source, source.id);
      let status = sourceStatusMapRef.current.get(sourceKey);
      let availability = buildSourceAvailabilityList({
        sources: [source],
        currentSourceKey,
        currentEpisodeIndex,
        currentEpisodeTitles: resolvedEpisodeTitles,
        statuses: sourceStatusMapRef.current,
        measured: videoInfoMapRef.current,
        sessionFailedSourceKeys,
      })[0];

      if (availability.manualSwitch.mode === 'probe-first') {
        status = await probeSourceDirectPlayback(source);
        if (generation !== episodeGenerationRef.current) return;
        availability = buildSourceAvailabilityList({
          sources: [source],
          currentSourceKey,
          currentEpisodeIndex,
          currentEpisodeTitles: resolvedEpisodeTitles,
          statuses: new Map(sourceStatusMapRef.current).set(sourceKey, status),
          measured: videoInfoMapRef.current,
          sessionFailedSourceKeys,
        })[0];
      }

      if (availability.manualSwitch.mode !== 'switch-now') {
        return;
      }

      onSourceChange?.(source.source, source.id, source.title);
    },
    [
      currentEpisodeIndex,
      currentSourceKey,
      onSourceChange,
      probeSourceDirectPlayback,
      resolvedEpisodeTitles,
      sessionFailedSourceKeys,
    ]
  );

  useEffect(() => {
    setSourceStatusMap((prev) => {
      const next = new Map<string, SourceStatus>();

      availableSources.forEach((source) => {
        const sourceKey = getSourceIdentityKey(source.source, source.id);
        const previousStatus = prev.get(sourceKey);
        const isCurrentSource =
          source.source?.toString() === currentSource?.toString() &&
          source.id?.toString() === currentId?.toString();
        const { episodeIndex: alignedEpisodeIndex } =
          resolveSourceEpisodeTarget(
            source,
            currentEpisodeIndex,
            resolvedEpisodeTitles,
            isCurrentSource
          );
        const rememberedStatus = getRememberedSourceStatusForSource(
          sourceKey,
          source.episodes,
          alignedEpisodeIndex
        );

        if (previousStatus && previousStatus.kind !== 'idle') {
          next.set(sourceKey, previousStatus);
          return;
        }

        if (rememberedStatus) {
          next.set(sourceKey, rememberedStatus);
          return;
        }

        if (isCurrentSource) {
          next.set(
            sourceKey,
            createSourceStatus('direct', {
              reason: '当前播放源',
              playbackMode: 'direct',
            })
          );
          return;
        }

        next.set(sourceKey, createSourceStatus('idle'));
      });

      return next;
    });
  }, [
    availableSources,
    currentEpisodeIndex,
    currentId,
    currentSource,
    resolvedEpisodeTitles,
  ]);

  useEffect(() => {
    if (activeTab !== 'sources' || availableSources.length === 0) {
      return;
    }

    // Parent already owns final preference/probe results — do not re-fetch those keys.
    const uncoveredSources = availableSources.filter(
      (source) =>
        !isParentOwnedSourceKey(
          getSourceIdentityKey(source.source, source.id),
          precomputedSourceStatuses,
          precomputedVideoInfo
        )
    );
    if (uncoveredSources.length === 0) {
      return;
    }

    const toPreferenceRequestSource = (
      source: SearchResult
    ): SourcePreferenceRequest['sources'][number] => {
      const sourceKey = getSourceIdentityKey(source.source, source.id);
      const { episodeUrl } = resolveSourceEpisodeTarget(
        source,
        currentEpisodeIndex,
        resolvedEpisodeTitles,
        sourceKey === currentSourceKey
      );
      return {
        sourceKey,
        episodeUrl,
        sourceName: source.source_name,
        titleSample: source.title,
      };
    };
    const requestSources = uncoveredSources.map(toPreferenceRequestSource);
    const requestKey = requestSources
      .map((source) => `${source.sourceKey}:${source.episodeUrl || ''}`)
      .join('|');

    if (sourcePreferenceProbeKeyRef.current === requestKey) {
      return;
    }
    sourcePreferenceProbeKeyRef.current = requestKey;

    let cancelled = false;
    const effectController = new AbortController();
    const generation = episodeGenerationRef.current;
    const stillCurrent = () =>
      !cancelled &&
      !effectController.signal.aborted &&
      generation === episodeGenerationRef.current;

    const runCoordinatedBackground = <T,>(
      task: (signal: AbortSignal) => Promise<T>,
      id: string
    ): Promise<T> => {
      if (probeCoordinator) {
        return probeCoordinator.scheduleBackground(
          ({ signal }) => task(signal),
          {
            id,
            signal: effectController.signal,
            requeueOnPreempt: true,
          }
        );
      }
      return task(effectController.signal);
    };

    const probeFallbackSources = async (targetSourceKeys?: Set<string>) => {
      const fallbackSources = targetSourceKeys
        ? uncoveredSources.filter((source) =>
            targetSourceKeys.has(getSourceIdentityKey(source.source, source.id))
          )
        : uncoveredSources;

      for (const source of fallbackSources) {
        if (!stillCurrent()) {
          return;
        }
        const sourceKey = getSourceIdentityKey(source.source, source.id);
        const knownStatus = getKnownSourceStatus(sourceKey);
        if (!canReplaceSourceStatus(knownStatus)) {
          continue;
        }

        const { episodeUrl } = resolveSourceEpisodeTarget(
          source,
          currentEpisodeIndex,
          resolvedEpisodeTitles,
          sourceKey === currentSourceKey
        );

        if (!episodeUrl) {
          const missingStatus = createSourceStatus('unavailable', {
            reason: '该播放源没有可用剧集',
          });
          setSourceStatusMap((prev) => {
            const previousStatus = prev.get(sourceKey);
            if (!canReplaceSourceStatus(previousStatus)) {
              return prev;
            }

            return new Map(prev).set(sourceKey, missingStatus);
          });
          onProbeOutcomeRef.current?.({
            statuses: new Map([[sourceKey, missingStatus]]),
          });
          continue;
        }

        let probeResult: Awaited<ReturnType<typeof probeSourcePlayback>>;
        try {
          probeResult = await runCoordinatedBackground(
            (signal) => probeSourcePlayback(episodeUrl, { signal }),
            `selector-fallback-${sourceKey}`
          );
        } catch (error) {
          if (
            !stillCurrent() ||
            (error instanceof Error && error.name === 'AbortError')
          ) {
            return;
          }
          continue;
        }
        if (!stillCurrent()) {
          return;
        }

        const nextStatus = createSourceStatus(probeResult.kind, {
          reason: probeResult.reason,
          playbackMode:
            probeResult.kind === 'unavailable' ? undefined : probeResult.kind,
          domain: probeResult.domain || null,
        });
        setSourceStatusMap((prev) => {
          const previousStatus = prev.get(sourceKey);
          if (!canReplaceSourceStatus(previousStatus)) {
            return prev;
          }

          return new Map(prev).set(sourceKey, nextStatus);
        });
        onProbeOutcomeRef.current?.({
          statuses: new Map([[sourceKey, nextStatus]]),
        });
      }
    };

    const mergePreferenceResults = (
      results: Awaited<
        ReturnType<typeof fetchSourcePreferencesInBatches>
      >['results']
    ) => {
      const outcomeStatuses = new Map<string, SourceStatus>();
      const outcomeVideoInfo = new Map<string, SourceVideoInfo>();

      setVideoInfoMap((prev) => {
        const next = new Map(prev);

        results.forEach((result) => {
          const measured = buildVideoInfoFromPreferenceResult(result);
          if (!measured) {
            return;
          }

          const previous = next.get(result.sourceKey);
          if (isBrowserSourceMeasurement(previous)) {
            return;
          }

          const mergedInfo = previous?.browserSpeedUnmeasured
            ? markBrowserSpeedUnmeasured(measured)
            : measured;
          next.set(result.sourceKey, mergedInfo);
          outcomeVideoInfo.set(result.sourceKey, mergedInfo);
        });

        return next;
      });

      setSourceStatusMap((prev) => {
        const next = new Map(prev);

        results.forEach((result) => {
          const localStatus = next.get(result.sourceKey);
          const precomputedStatus = precomputedSourceStatuses?.get(
            result.sourceKey
          );
          // Prefer live local results; otherwise inherit parent scaffolding
          // (e.g. fromMemory unavailable) so rescue rules still apply.
          const previousStatus =
            localStatus &&
            localStatus.kind !== 'idle' &&
            localStatus.kind !== 'probing' &&
            !localStatus.fromMemory
              ? localStatus
              : precomputedStatus || localStatus;
          if (result.kind === 'unknown') {
            const unknownStatus: SourceStatus = {
              ...(previousStatus?.kind === 'probing'
                ? createSourceStatus('idle')
                : previousStatus || createSourceStatus('idle')),
              rankScore: result.rankScore,
              rankingSource: result.rankingSource,
            };
            next.set(result.sourceKey, unknownStatus);
            outcomeStatuses.set(result.sourceKey, unknownStatus);
            return;
          }
          if (isBrowserSourceMeasurement(previousStatus?.measured)) {
            return;
          }
          const measured = buildVideoInfoFromPreferenceResult(result);
          if (
            !canReplaceSourceStatus(previousStatus) &&
            !canPreferenceResultRescueUnavailable(previousStatus, result) &&
            result.kind !== 'unavailable'
          ) {
            return;
          }

          const rescuedStatus = createRescuedSourceStatus(
            previousStatus,
            result,
            measured
          );
          next.set(result.sourceKey, rescuedStatus);
          outcomeStatuses.set(result.sourceKey, rescuedStatus);
        });

        return next;
      });

      if (outcomeStatuses.size > 0 || outcomeVideoInfo.size > 0) {
        onProbeOutcomeRef.current?.({
          ...(outcomeStatuses.size > 0 ? { statuses: outcomeStatuses } : {}),
          ...(outcomeVideoInfo.size > 0 ? { videoInfo: outcomeVideoInfo } : {}),
        });
      }
    };

    const requestFreshMetricsForVisibleSources = async (
      knownResults: Awaited<
        ReturnType<typeof fetchSourcePreferencesInBatches>
      >['results']
    ) => {
      const knownResultByKey = new Map(
        knownResults.map((result) => [result.sourceKey, result])
      );
      const visibleSources = sortSourcesBySelectionScore(
        availableSources,
        sourceSelectionScores || new Map(),
        (source) => getSourceIdentityKey(source.source, source.id),
        currentSourceKey
      )
        .slice(0, 8)
        .map(toPreferenceRequestSource)
        .filter((source) => {
          if (!source.episodeUrl) {
            return false;
          }

          const existingInfo = videoInfoMapRef.current.get(source.sourceKey);
          const knownResult = knownResultByKey.get(source.sourceKey);
          const knownMeasured = knownResult
            ? buildVideoInfoFromPreferenceResult(knownResult)
            : null;
          if (
            knownMeasured &&
            !knownMeasured.speedPending &&
            knownMeasured.speedSource !== 'none'
          ) {
            return false;
          }

          return (
            !existingInfo ||
            existingInfo.speedPending ||
            existingInfo.speedSource === 'none'
          );
        });

      if (visibleSources.length === 0) {
        return;
      }

      const freshRequestKey = visibleSources
        .map((source) => `${source.sourceKey}:${source.episodeUrl || ''}`)
        .join('|');
      if (sourcePreferenceFreshProbeKeyRef.current === freshRequestKey) {
        return;
      }
      sourcePreferenceFreshProbeKeyRef.current = freshRequestKey;

      const previousStatusByKey = new Map<string, SourceStatus | undefined>();

      setSourceStatusMap((prev) => {
        const next = new Map(prev);

        visibleSources.forEach((source) => {
          const previousStatus = next.get(source.sourceKey);
          previousStatusByKey.set(source.sourceKey, previousStatus);
          const backendRescuedStatus = getBackendRescuedStatus(
            source.sourceKey,
            previousStatus
          );
          if (previousStatus?.kind === 'unavailable' && !backendRescuedStatus) {
            return;
          }

          next.set(
            source.sourceKey,
            createSourceStatus('probing', {
              reason: '后端测速中，可切换',
              playbackMode:
                backendRescuedStatus?.playbackMode ||
                previousStatus?.playbackMode ||
                'direct',
              domain:
                backendRescuedStatus?.domain || previousStatus?.domain || null,
              measured:
                backendRescuedStatus?.measured || previousStatus?.measured,
              rankingSource:
                backendRescuedStatus?.rankingSource ||
                previousStatus?.rankingSource,
              rankScore:
                backendRescuedStatus?.rankScore ?? previousStatus?.rankScore,
            })
          );
        });

        return next;
      });

      try {
        const preferenceData = await runCoordinatedBackground(
          (signal) =>
            fetchSourcePreferencesInBatches(visibleSources, {
              allowLiveProbeFallback: false,
              includeFreshProbeMetrics: true,
              background: true,
              signal,
            }),
          `selector-fresh-${value}`
        );
        if (stillCurrent()) {
          mergePreferenceResults(preferenceData.results);

          const returnedSourceKeys = new Set(
            preferenceData.results.map((result) => result.sourceKey)
          );
          const missingSourceKeys = visibleSources
            .filter((source) => !returnedSourceKeys.has(source.sourceKey))
            .map((source) => source.sourceKey);

          if (missingSourceKeys.length > 0) {
            const missingVisibleSources = visibleSources.filter((source) =>
              missingSourceKeys.includes(source.sourceKey)
            );

            setSourceStatusMap((prev) => {
              const next = new Map(prev);

              missingSourceKeys.forEach((sourceKey) => {
                const previousStatus = previousStatusByKey.get(sourceKey);
                if (previousStatus) {
                  next.set(sourceKey, previousStatus);
                } else {
                  next.delete(sourceKey);
                }
              });

              return next;
            });
            sourcePreferenceFreshProbeKeyRef.current = '';

            void runCoordinatedBackground(
              (signal) =>
                fetchSourcePreferencesInBatches(missingVisibleSources, {
                  allowLiveProbeFallback: false,
                  includeFreshProbeMetrics: true,
                  background: true,
                  signal,
                }),
              `selector-fresh-retry-${value}`
            )
              .then((retryPreferenceData) => {
                if (stillCurrent()) {
                  mergePreferenceResults(retryPreferenceData.results);
                }
              })
              .catch(() => {
                if (stillCurrent())
                  sourcePreferenceFreshProbeKeyRef.current = '';
              });
          }
        }
      } catch {
        if (stillCurrent()) sourcePreferenceFreshProbeKeyRef.current = '';
      }
    };

    void runCoordinatedBackground(
      (signal) =>
        fetchSourcePreferencesInBatches(requestSources, {
          allowLiveProbeFallback: true,
          background: true,
          signal,
        }),
      `selector-pref-${value}`
    )
      .then((preferenceData) => {
        if (!stillCurrent()) {
          return;
        }

        mergePreferenceResults(preferenceData.results);

        const returnedSourceKeys = new Set(
          preferenceData.results.map((result) => result.sourceKey)
        );
        const missingSourceKeys = requestSources
          .filter((source) => !returnedSourceKeys.has(source.sourceKey))
          .map((source) => source.sourceKey);

        if (missingSourceKeys.length > 0) {
          void probeFallbackSources(new Set(missingSourceKeys));
        }

        void requestFreshMetricsForVisibleSources(preferenceData.results);
      })
      .catch((error) => {
        if (
          !stillCurrent() ||
          (error instanceof Error && error.name === 'AbortError')
        ) {
          return;
        }
        sourcePreferenceProbeKeyRef.current = '';
        void probeFallbackSources();
      });

    return () => {
      cancelled = true;
      effectController.abort();
    };
  }, [
    activeTab,
    availableSources,
    canReplaceSourceStatus,
    canPreferenceResultRescueUnavailable,
    currentEpisodeIndex,
    currentSourceKey,
    createRescuedSourceStatus,
    getKnownSourceStatus,
    getBackendRescuedStatus,
    precomputedSourceStatuses,
    precomputedVideoInfo,
    probeCoordinator,
    resolvedEpisodeTitles,
    sourceSelectionScores,
    value,
  ]);

  // 线路 Tab 不再一打开就对本机做 HLS 深测：会与正在播放的分片抢带宽，
  // 容易把正常播放打成 soft-stall → R3 自动切源。状态以 preference / 播放页
  // 渐进测速为准；用户点击卡片时仍走 probeSourceDirectPlayback。

  // 处理换源tab点击，只在点击时才搜索
  const handleSourceTabClick = () => {
    setActiveTab('sources');
  };

  const handleCategoryClick = useCallback((index: number) => {
    setCurrentPage(index);
  }, []);

  const handleEpisodeClick = useCallback(
    (episodeNumber: number) => {
      onChange?.(episodeNumber);
    },
    [onChange]
  );

  const handleSourceClick = useCallback(
    (source: SearchResult) => {
      void handleSourceCardClick(source);
    },
    [handleSourceCardClick]
  );

  const sourceAvailabilityList = buildSourceAvailabilityList({
    sources: availableSources,
    currentSourceKey,
    currentEpisodeIndex,
    currentEpisodeTitles: resolvedEpisodeTitles,
    statuses: displaySourceStatusMap,
    measured: displayVideoInfoMap,
    sourceSelectionScores,
    sessionFailedSourceKeys,
  });

  const handleSearchMismatchClick = () => {
    if (videoTitle) {
      router.push(`/search?q=${encodeURIComponent(videoTitle)}`);
    }
  };

  return {
    activeTab,
    currentPage,
    descending,
    episodesPerPage,
    handleCategoryClick,
    handleEpisodeClick,
    handleSearchMismatchClick,
    handleSourceClick,
    handleSourceTabClick,
    pageCount,
    resolvedEpisodeTitles,
    setActiveTab,
    setDescending,
    sourceAvailabilityList,
    sourceSearchError,
    sourceSearchLoading,
    totalEpisodes,
    tvMode,
    value,
    videoTitle,
  };
}

const EpisodeSelector: React.FC<EpisodeSelectorProps> = (props) => {
  const {
    activeTab,
    currentPage,
    descending,
    episodesPerPage,
    handleCategoryClick,
    handleEpisodeClick,
    handleSearchMismatchClick,
    handleSourceClick,
    handleSourceTabClick,
    pageCount,
    resolvedEpisodeTitles,
    setActiveTab,
    setDescending,
    sourceAvailabilityList,
    sourceSearchError,
    sourceSearchLoading,
    totalEpisodes,
    tvMode,
    value,
    videoTitle,
  } = useEpisodeSelectorState(props);

  return (
    <div
      data-tv-mode={tvMode ? 'true' : undefined}
      className='ui-player-selector flex max-h-[640px] min-h-[260px] flex-col text-[rgb(var(--ui-text))]'
    >
      {/* 主要的 Tab 切换（单集影片仅展示线路，无需单标签 Tab 栏） */}
      {totalEpisodes > 1 ? (
        <div
          className='mb-3 grid flex-shrink-0 grid-cols-2 gap-1 rounded-ui-sm bg-[rgb(var(--ui-surface-strong))] p-1'
          role='tablist'
          aria-label='播放控制'
        >
          <button
            type='button'
            role='tab'
            aria-selected={activeTab === 'episodes'}
            onClick={() => setActiveTab('episodes')}
            className={`min-h-11 rounded-ui-sm px-4 py-2.5 text-center text-sm font-semibold transition-colors duration-150
                ${
                  activeTab === 'episodes'
                    ? 'bg-[rgb(var(--ui-accent))] text-[rgb(var(--ui-on-accent))]'
                    : 'text-[rgb(var(--ui-text-muted))] hover:bg-[rgb(var(--ui-surface))] hover:text-[rgb(var(--ui-text))]'
                }
            `.trim()}
          >
            选集
          </button>
          <button
            type='button'
            role='tab'
            aria-selected={activeTab === 'sources'}
            onClick={handleSourceTabClick}
            className={`min-h-11 rounded-ui-sm px-4 py-2.5 text-center text-sm font-semibold transition-colors duration-150
                ${
                  activeTab === 'sources'
                    ? 'bg-[rgb(var(--ui-accent))] text-[rgb(var(--ui-on-accent))]'
                    : 'text-[rgb(var(--ui-text-muted))] hover:bg-[rgb(var(--ui-surface))] hover:text-[rgb(var(--ui-text))]'
                }
            `.trim()}
          >
            线路
          </button>
        </div>
      ) : null}

      {activeTab === 'episodes' && (
        <EpisodeSelectorEpisodes
          totalEpisodes={totalEpisodes}
          episodesPerPage={episodesPerPage}
          pageCount={pageCount}
          value={value}
          currentPage={currentPage}
          descending={descending}
          episodeTitles={resolvedEpisodeTitles}
          episodeWatchStatusMap={props.episodeWatchStatusMap}
          onCategoryClick={handleCategoryClick}
          onToggleDescending={() => setDescending((prev) => !prev)}
          onEpisodeClick={handleEpisodeClick}
        />
      )}

      {activeTab === 'sources' && (
        <EpisodeSelectorSources
          tvMode={tvMode}
          totalEpisodes={totalEpisodes}
          currentEpisodeNumber={value}
          sourceSearchLoading={sourceSearchLoading}
          sourceSearchError={sourceSearchError}
          sourceAvailabilityList={sourceAvailabilityList}
          currentPlaybackVerified={props.currentPlaybackVerified}
          videoTitle={videoTitle}
          onSourceClick={handleSourceClick}
          onSearchMismatchClick={handleSearchMismatchClick}
        />
      )}
    </div>
  );
};

export default EpisodeSelector;
