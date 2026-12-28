/* eslint-disable @typescript-eslint/ban-ts-comment, @typescript-eslint/no-explicit-any, react-hooks/exhaustive-deps, no-console, @next/next/no-img-element */

'use client';

import Hls from 'hls.js';
import {
  AlertCircle,
  ArrowLeft,
  Languages,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';

import { shouldShowMarkAdControl } from '@/lib/ad-skip-mark-control';
import {
  type PersistedAdSkipWindow,
  mergeAdSkipWindowsForLoad,
} from '@/lib/ad-skip-window';
import { getRuntimeCurrentUser } from '@/lib/auth';
import type { CastStatus } from '@/lib/cast';
import { castControlIcon, requestCastPlayback } from '@/lib/cast';
import {
  getAdSkipConfig,
  getPlayRecordsForContent,
  recordAdSkipWindowConfirmation,
  requestPlayRecordsForContent,
  savePlayRecordKeys,
} from '@/lib/db.client';
import { buildEpisodeWatchStatusMap } from '@/lib/episode-watch-status';
import type { M3U8AdFilterDebugInfo } from '@/lib/hls-ad-filter';
import {
  analyzeM3U8AdCandidates,
  formatM3U8AdFilterDebugMessage,
  observeM3U8AdSignals,
  snapClickToAdStructureBlock,
} from '@/lib/hls-ad-filter';
import {
  type HlsAdSkipWindow,
  getHlsAdSkipWindowKey,
  toHlsAdSkipWindows,
  toUserMarkAdSkipWindow,
} from '@/lib/hls-ad-skip';
import { resolveDeadDiscontinuityEscape } from '@/lib/hls-dead-discontinuity';
import { getNearbyHlsSegmentDurationSeconds } from '@/lib/hls-nearby-segment-duration';
import type { HlsPlaybackPolicyResult } from '@/lib/hls-playback-policy';
import {
  buildHlsPlaybackConfig,
  detectAppleDevice,
  detectPlaybackProbePlatform,
  getInitialHlsBandwidthEstimate,
  isTerminalDeadHttpStatus,
  isTransientTimeoutErrorDetails,
  RECOVERY_SEEK_SETTLE_TTFB_TIMEOUT_MS,
  resolveHlsPlaybackPolicy,
  resolveRecoverySeekSettleDeadlineMs,
} from '@/lib/hls-playback-policy';
import {
  type HlsRecoveryAction,
  classifyVideoSeekedOwnership,
  getHlsPlaybackNudgeTime,
  getHlsRecoveryGuardPlaybackUrl,
  getHlsRecoveryPlan,
  getHlsRecoveryProgressUpdate,
  isCollapsedMediaTimeline,
  resolveHlsRecoveryIsSeeking,
  resolveHlsRestartLoadPosition,
  resolveRememberedPlayhead,
  shouldResetHlsStallWindowAfterProgress,
  shouldTriggerHlsWaitingRecovery,
} from '@/lib/hls-recovery';
import { createHlsResumeFragmentLoader } from '@/lib/hls-resume-fragment-loader';
import { takeBannerClick } from '@/lib/home-banner.client';
import { recordPlayTasteMetadata } from '@/lib/home-taste-cache';
import {
  type SeriesIntroOutroConfig,
  clearSeriesIntroOutroConfig,
  computeEffectiveOutroStartSec,
  evaluateOutroSkipState,
  isSeekBackIntoSuppressedZone,
  readSeriesIntroOutroConfig,
  shouldAutoSkipIntro,
  writeSeriesIntroOutroConfig,
} from '@/lib/intro-outro-skip';
import {
  inferLocalMediaNetworkRegion,
  recordLocalDomainOutcome,
} from '@/lib/local-media-route-memory';
import { stopVideoElementLoading } from '@/lib/media-cleanup';
import {
  type NetworkInformationLike,
  type NextEpisodePrewarmController,
  type NextEpisodePrewarmIdentity,
  createNextEpisodePrewarmController,
  createPrewarmAwareLoaderClass,
  isSamePrewarmIdentity,
  resolveNextEpisodePrewarmPolicy,
  shouldStartNextEpisodePrewarm,
} from '@/lib/next-episode-prewarm';
import {
  buildPlayIdentityKey,
  consumePlayIdentityInitSkip,
  consumeSystemPause,
  isArtPlayerBoundToContainer,
  resolveEpisodeProgressSnapshot,
  resolvePlayUrlTitle,
  shouldApplyQueuedResumeForEpisode,
  shouldAutoAdvanceEndedEpisode,
  shouldSkipLeavingProgressSave,
  shouldSkipPlayIdentityInitForUrlRewrite,
} from '@/lib/play-page-player-lifecycle';
import {
  type PlayRecordSaveReason,
  type PlayRecordSaveSnapshot,
  getPlayRecordHeartbeatIntervalMs,
  resolvePlayTimeForWatchProgressSave,
  shouldSavePlayRecord,
} from '@/lib/play-record-save-policy';
import {
  type PlaybackAttemptEvent,
  type PlaybackAttemptReporter,
  createPlaybackAttemptReporter,
  isPlaybackAttemptEnhancedReportingEnabled,
  preferLogicalPlaybackUrl,
  sanitizePlaybackEvidenceUrl,
  summarizeUserAgent,
} from '@/lib/playback-attempt';
import { createPlaybackBufferProgress } from '@/lib/playback-buffer-progress';
import {
  type PlaybackHistoryRecord,
  resolvePlaybackHistoryRecovery,
} from '@/lib/playback-history-recovery';
import { consumePrefetchedLaunchResponse } from '@/lib/playback-launch-prefetch';
import {
  type PlaybackProbeCoordinator,
  createPlaybackProbeCoordinator,
} from '@/lib/playback-probe-coordinator';
import {
  createPlaybackQoeObserver,
  PLAYBACK_INTERRUPTION_MS,
  playbackQoeMessages,
} from '@/lib/playback-qoe.client';
import {
  consumePlaybackPageEntryTime,
  createPlaybackQualityReporter,
  observePlaybackFirstFrame,
} from '@/lib/playback-quality.client';
import {
  AUTO_QUALITY_UPGRADE_ROLLBACK_TIMEOUT_MS,
  evaluateAutoQualityUpgrade,
  parseSpeedLabelToBps,
  resolveVideoQualityLabel,
} from '@/lib/playback-quality-upgrade';
import { shouldUseDirectInitialHlsResume } from '@/lib/playback-resume-policy';
import { classifySeekingEvent } from '@/lib/playback-seek-intent';
import {
  type PlaybackSessionEffect,
  type PlaybackSessionState,
  type StartupResumeProgress,
  type VideoSnapshot,
  applySameSourceRecoverAction,
  createInitialPlaybackSessionState,
  DEFAULT_SEEK_SETTLED_AD_SKIP_GUARD_MS,
  executePlaybackSessionEffects,
  executeSaveProgressEffects as executeSessionSaveProgressEffects,
  getPlaybackIntentAuthorityMode,
  getStartupSourceTimeoutMs,
  isPlaybackRecoverySessionAuthorityEnabled,
  isStartupWorkAllowed,
  reducePlaybackSession,
  resolveAdapterAutomaticEffectAllowed,
  resolveAutomaticEffectGate,
  STARTUP_BUDGET_MS,
} from '@/lib/playback-session';
import {
  probeRecoverySourcesDetailed,
  RECOVERY_PROBE_DEFAULT_TIMEOUT_MS,
} from '@/lib/playback-session/recovery-probe';
import {
  clampSourceSwitchResumeTime,
  getSourceSwitchResumePlan,
  resolveSourceSwitchTargetEpisode,
  shouldApplyQueuedResumeTime,
  shouldDeferQueuedResumeUntilDurationReady,
  shouldIgnoreSourceChangeTimeout,
} from '@/lib/playback-source-switch';
import {
  type EmpiricalVideoBitrateState,
  CHRONIC_STUTTER_NETWORK_SLOW_COOLDOWN_MS,
  CHRONIC_STUTTER_NETWORK_SLOW_MESSAGE,
  createEmpiricalVideoBitrateState,
  createPlaybackStarvationState,
  evaluateChronicStutterSwitchCandidate,
  getEmpiricalVideoBitrateBps,
  getForwardBufferSeconds,
  recordEmpiricalVideoBitrateSample,
  resetPlaybackStarvationForR2Seek,
  resetPlaybackStarvationForVisibilityHidden,
  samplePlaybackStarvation,
} from '@/lib/playback-starvation';
import {
  planStallEscapeResume,
  readPersistedPlaybackBadPoints,
  writePersistedPlaybackBadPoints,
} from '@/lib/playback-stuck-escape';
import {
  createProgressiveSourceProbeFailureStatus,
  selectProgressiveSourceProbeCandidates,
  shouldStartProgressiveSourceProbe,
} from '@/lib/progressive-source-probe';
import { classifySearchResult } from '@/lib/search-category';
import {
  dedupeAndAppendSearchResults,
  runTieredColdStartSearch,
} from '@/lib/search-early-return-client';
import { markSeriesUpdateSeen } from '@/lib/series-updates';
import {
  clearSessionDeadDomain,
  getActiveSessionDeadDomains,
  recordSessionDeadDomain,
} from '@/lib/session-domain-health';
import {
  clearAttemptedLedgersOnEpisodeChange,
  clearAttemptedLedgersOnTitleChange,
} from '@/lib/source-availability/attempted-ledgers';
import {
  resolveSourceStatusEvidence,
  selectInitialSourceCandidate,
  selectRecoveryCandidate,
} from '@/lib/source-availability/index';
import { fetchSourcePreferencesInBatches } from '@/lib/source-preference-client';
import {
  buildVideoInfoFromPreferenceResult,
  isBrowserSourceMeasurement,
} from '@/lib/source-preference-video-info';
import { buildSourceSearchUrl, SOURCE_DATA_VERSION } from '@/lib/source-query';
import {
  SOURCE_RANKING_EXPERIMENT_POLICIES,
  sourceRankingExperimentPolicy,
} from '@/lib/source-ranking/experiment';
import { parseBrowserSpeedKbps } from '@/lib/source-ranking/network-region';
import {
  buildSourceSelectionScores,
  SourceSelectionScore,
} from '@/lib/source-selection';
import {
  getTvSeekTime,
  isTvDirectionalKey,
  isTvFocusableElement,
  isTvMode as resolveIsTvMode,
  resolveTvBrowseFocusTarget,
  resolveTvPlayerActivationTarget,
  resolveTvPlayerConfirmTarget,
  resolveTvPlayerHorizontalControlTarget,
  resolveTvPlayPageFocusTarget,
  resolveTvRemoteClickTarget,
  shouldWakeTvPlayerControls,
} from '@/lib/tv-interaction';
import {
  PlaybackFeedbackInput,
  PlayRecord,
  SearchResult,
  SOURCE_CORS_BLOCKED_REASON,
  SourcePlaybackMode,
  SourceStatus,
  SourceVideoInfo,
} from '@/lib/types';
import {
  ALLOWED_PLAYBACK_RATES,
  playbackPreferences,
  readBooleanPreference,
  readPlaybackRatePreference,
  readPlaybackVolumePreference,
  writePlaybackRatePreference,
  writePlaybackVolumePreference,
} from '@/lib/ui/preferences';
import {
  createPlayableSourceStatus,
  createSourceStatus,
  getRememberedSourceStatusForSource,
  getSourceDomainFromEpisodes,
  getSourceIdentityKey,
  getVideoResolutionFromM3u8,
  markBrowserSpeedUnmeasured,
  rememberSourcePlaybackQuality,
  SourceSpeedProbeTimeoutError,
} from '@/lib/utils';
import {
  adaptWatchProgressPlayhead,
  buildWatchProgressContentKey,
  getWatchProgressAuthorityMode,
  isWatchProgressDualWriteEnabled,
  mergeWatchProgressRecords,
  planEpisodeChangeSave,
  planLatestWatchProgressForContent,
  planWatchProgressRead,
  planWatchProgressWrite,
} from '@/lib/watch-progress';

import EpisodeSelector from '@/components/EpisodeSelector';
import IntroOutroSkipPopover from '@/components/IntroOutroSkipPopover';
import PageLayout from '@/components/PageLayout';
import { usePlaybackPreparation } from '@/components/playback-preparation/PlaybackPreparationProvider';
import PlayDetailSection from '@/components/PlayDetailSection';
import InitialLoadingOverlay from '@/components/player/InitialLoadingOverlay';
import PlaybackDebugPlayhead, {
  formatDebugPlaybackTime,
} from '@/components/player/PlaybackDebugPlayhead';
import PlayerHeader from '@/components/player/PlayerHeader';
import PlayerLoadingOverlay from '@/components/player/PlayerLoadingOverlay';
import PlayerSidebar from '@/components/player/PlayerSidebar';
import PlayFavoriteButton from '@/components/player/PlayFavoriteButton';
import { usePlayFavorite } from '@/components/player/usePlayFavorite';
import { usePlayProgressPersistOnUnload } from '@/components/player/usePlayProgressPersistOnUnload';
import PlayRecommendations from '@/components/PlayRecommendations';
import Surface from '@/components/ui/Surface';

export const runtime = 'edge';

const SOURCE_PREFERENCE_FAST_BUDGET_MS = 500;
// Decision 4A: 冷内容等待完整优选结果的上限收紧至 1500ms，兼顾首源命中率与冷启速度。
const SOURCE_PREFERENCE_MAX_BUDGET_MS = 1500;
const PROGRESSIVE_SOURCE_PROBE_SOFT_TIMEOUT_MS = 3500;
const PROGRESSIVE_SOURCE_PROBE_MAX_TIMEOUT_MS = 6500;
const RECOVERY_SOURCE_PROBE_TIMEOUT_MS = RECOVERY_PROBE_DEFAULT_TIMEOUT_MS;
const PROGRESSIVE_SOURCE_PROBE_BUFFER_SECONDS = 5;
const KEY_SEEK_DEBOUNCE_MS = 120;
const HLS_RESUME_GRACE_PREVIEW_MS = Number(
  process.env.NEXT_PUBLIC_HLS_RESUME_GRACE_PREVIEW_MS
);
const SOURCE_CHANGE_TIMEOUT_MS = 10_000;
const PROGRESSIVE_SOURCE_PROBE_STABLE_DELAY_MS = 10000;
const PROGRESSIVE_SOURCE_PROBE_INTERVAL_MS = 20000;
const PROGRESSIVE_SOURCE_PROBE_MIN_RECHECK_MS = 1000;
const HLS_MANUAL_INTERACTION_GRACE_MS = 4000;
const HLS_SEEK_BUFFER_GRACE_MS = 10000;
const PROGRESSIVE_SOURCE_PROBE_LIMIT = 1;

type VideoLoadingStage = 'initing' | 'sourceChanging';

type VideoPlaybackUiState = {
  videoUrl: string;
  isVideoLoading: boolean;
  videoLoadingStage: VideoLoadingStage;
  playbackMode: SourcePlaybackMode;
};

type VideoPlaybackUiAction =
  | { type: 'url.clear' }
  | {
      type: 'url.start';
      videoUrl: string;
      playbackMode: SourcePlaybackMode;
      stage: VideoLoadingStage;
    }
  | { type: 'loading.start'; stage: VideoLoadingStage }
  | { type: 'loading.end' }
  | { type: 'playbackMode.set'; mode: SourcePlaybackMode };

const initialVideoPlaybackUiState: VideoPlaybackUiState = {
  videoUrl: '',
  isVideoLoading: true,
  videoLoadingStage: 'initing',
  playbackMode: 'direct',
};

function reduceVideoPlaybackUi(
  state: VideoPlaybackUiState,
  action: VideoPlaybackUiAction
): VideoPlaybackUiState {
  switch (action.type) {
    case 'url.clear':
      return { ...state, videoUrl: '' };
    case 'url.start':
      return {
        videoUrl: action.videoUrl,
        playbackMode: action.playbackMode,
        isVideoLoading: true,
        videoLoadingStage: action.stage,
      };
    case 'loading.start':
      return {
        ...state,
        isVideoLoading: true,
        videoLoadingStage: action.stage,
      };
    case 'loading.end':
      return { ...state, isVideoLoading: false };
    case 'playbackMode.set':
      return state.playbackMode === action.mode
        ? state
        : { ...state, playbackMode: action.mode };
    default:
      return state;
  }
}

// 扩展 HTMLVideoElement 类型以支持 hls 属性
declare global {
  interface HTMLVideoElement {
    hls?: any;
    cleanupHlsRecoveryListeners?: () => void;
  }
}

const directAdFilterDebugLogKeys = new Set<string>();

interface PlaybackDebugEvent {
  eventType: string;
  message: string;
  createdAt: number;
  currentTime?: number | null;
  details?: Record<string, unknown>;
}

interface PlaybackDebugLogPayload {
  sessionId: string;
  eventType: string;
  sourceKey?: string | null;
  sourceChangeAttemptId?: number | null;
  contentKey?: string | null;
  episodeIndex?: number | null;
  playbackUrl?: string | null;
  title?: string | null;
  runtime?: string | null;
  playlistFilter?: string | null;
  segmentMode?: string | null;
  recoveryProfile?: string | null;
  currentTime?: number | null;
  duration?: number | null;
  readyState?: number | null;
  networkState?: number | null;
  paused?: boolean | null;
  ended?: boolean | null;
  details?: Record<string, unknown>;
  userAgent?: string | null;
}

interface PlaybackDebugEmitOptions {
  playbackUrl?: string | null;
  policy?: HlsPlaybackPolicyResult | null;
}

interface PlaybackDebugCanplaySnapshot {
  playbackUrl: string | null;
  currentTime: number | null;
  readyState: number | null;
  networkState: number | null;
  paused: boolean | null;
  ended: boolean | null;
  emittedAt: number;
}

interface SourceChangeOptions {
  autoRecovery?: boolean;
  autoQualityUpgrade?: boolean;
  autoQualityUpgradeTargetQuality?: string;
  autoQualityUpgradeRollback?: boolean;
  resumeTime?: number | null;
  reason?: string;
  autoPlayAfterReady?: boolean;
  allowFallbackToFirstEpisode?: boolean;
}

interface PendingAutoQualityUpgrade {
  episodeIndex: number;
  playbackAttemptSessionId: string | null;
  attemptId: number;
  previousSource: SearchResult;
  previousSourceKey: string;
  targetSourceKey: string;
  targetQuality: string;
  resumeTime: number;
  rollbackTimer: ReturnType<typeof setTimeout> | null;
}

interface MissingEpisodePromptState {
  requestedEpisodeNumber: number;
  targetSource?: SearchResult | null;
  fallbackAvailable: boolean;
  alternateSourcesWithEpisode: SearchResult[];
}

type PlaybackErrorKind =
  | 'missing-params'
  | 'not-found'
  | 'history-expired'
  | 'missing-episode'
  | 'device-unsupported'
  | 'source-unavailable'
  | 'player'
  | 'generic';

function logDirectAdObserveDebug(
  playlistUrl: string | undefined,
  originalContent: string,
  playlistType: string | undefined
): M3U8AdFilterDebugInfo | null {
  const debugInfo = observeM3U8AdSignals(originalContent, playlistUrl);

  if (!debugInfo.shouldLog) {
    return null;
  }

  const logKey = JSON.stringify({
    playlistUrl: playlistUrl || '',
    playlistType: playlistType || '',
    removedLineCount: debugInfo.removedLineCount,
    candidateAdBlocks: debugInfo.summary.candidateAdBlocks,
    cueOutCount: debugInfo.summary.cueOutCount,
    cueInCount: debugInfo.summary.cueInCount,
    scte35Count: debugInfo.summary.scte35Count,
    daterangeCount: debugInfo.summary.daterangeCount,
    removedBlocks: debugInfo.summary.removedBlocks.length,
  });

  if (directAdFilterDebugLogKeys.has(logKey)) {
    return null;
  }

  directAdFilterDebugLogKeys.add(logKey);

  const message = `[去广告][直连观测] ${formatM3U8AdFilterDebugMessage(
    debugInfo
  )}，仅记录，未移除分片`;

  console.log(message, {
    playlistUrl,
    playlistType,
    wouldRemoveLineCount: debugInfo.removedLineCount,
    removed: false,
    removedBlocks: debugInfo.summary.removedBlocks,
    summary: debugInfo.summary,
  });

  if (debugInfo.summary.removedBlocks.length > 0) {
    console.table(
      debugInfo.summary.removedBlocks.map((block, index) => ({
        序号: index + 1,
        开始秒: block.startTimeSeconds,
        结束秒: block.endTimeSeconds,
        时长秒: block.durationSeconds,
        片段数: block.segmentCount,
        原因: block.reasons.join(', '),
        规则: block.ruleId || '',
        域名: block.hosts.join(', '),
      }))
    );
  }

  return debugInfo;
}

function useLazyRef<T>(initializer: () => T): { current: T } {
  const ref = useRef<T | null>(null);
  if (ref.current === null) {
    ref.current = initializer();
  }
  return ref as { current: T };
}

function StartupBudgetPanel({
  selecting,
  loadingSources,
  hasSources,
  onContinue,
  onManual,
  onReload,
  onSearch,
  onLeave,
}: {
  selecting: boolean;
  loadingSources: boolean;
  hasSources: boolean;
  onContinue: () => void;
  onManual: () => void;
  onReload: () => void;
  onSearch: () => void;
  onLeave: () => void;
}) {
  const primary = useRef<HTMLButtonElement>(null);
  const isSingleAction = selecting && hasSources;
  useEffect(() => {
    primary.current?.focus();
  }, [selecting]);
  return (
    <dialog
      open
      aria-labelledby='startup-budget-title'
      className='ui-startup-budget relative m-0 w-full max-w-lg rounded-ui-md border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] p-4 text-center text-[rgb(var(--ui-text))] shadow-ui-strong sm:p-5'
    >
      <h2 id='startup-budget-title' className='text-lg font-semibold'>
        {selecting ? '选择播放线路' : '暂未开始播放'}
      </h2>
      <p className='mt-2 text-sm leading-6 text-[rgb(var(--ui-text-muted))]'>
        {selecting
          ? loadingSources
            ? '正在重新获取线路，请稍候。'
            : hasSources
            ? '请选择一条线路，选定后开始新的尝试。'
            : '暂未获取到线路，可重新获取线路或返回搜索。'
          : '这次连接已等待 30 秒，暂未开始播放。'}
      </p>
      <div
        className={
          isSingleAction
            ? 'mt-5 flex justify-center'
            : 'mt-5 grid gap-2 sm:grid-cols-3'
        }
      >
        {!selecting && (
          <>
            <button
              ref={primary}
              type='button'
              className='ui-primary-button'
              onClick={onContinue}
            >
              继续尝试
            </button>
            <button
              type='button'
              className='ui-secondary-button'
              onClick={onManual}
            >
              切换线路
            </button>
          </>
        )}
        {selecting && !hasSources && (
          <>
            <button
              ref={primary}
              type='button'
              disabled={loadingSources}
              className='ui-primary-button'
              onClick={onReload}
            >
              重新获取线路
            </button>
            <button
              type='button'
              className='ui-secondary-button'
              onClick={onSearch}
            >
              返回搜索
            </button>
          </>
        )}
        <button
          ref={selecting && hasSources ? primary : undefined}
          type='button'
          className='ui-secondary-button'
          onClick={onLeave}
        >
          返回上一页
        </button>
      </div>
    </dialog>
  );
}

function PlayLoadingView({
  session,
}: {
  session: Extract<ReturnType<typeof usePlayPageSession>, { phase: 'loading' }>;
}) {
  return (
    <PageLayout activePath='/play' tvMode={session.isTvMode}>
      {session.startupPresentation ? (
        <div className='mx-auto flex min-h-[65vh] max-w-4xl flex-col items-center justify-center gap-4 px-3 py-8'>
          <StartupBudgetPanel {...session.startupPanelProps} />
          {session.startupPanelProps.selecting &&
            session.availableSources.length > 0 && (
              <PlayerSidebar className='min-w-0 w-full'>
                <EpisodeSelector
                  activeTab='sources'
                  tvMode={session.isTvMode}
                  totalEpisodes={0}
                  value={session.currentEpisodeIndex + 1}
                  onChange={() => undefined}
                  onSourceChange={session.handleStartupManualSource}
                  currentSource=''
                  currentId=''
                  videoTitle={session.videoTitle}
                  availableSources={session.availableSources}
                  sourceSearchLoading={session.sourceSearchLoading}
                  sourceSearchError={session.sourceSearchError}
                  precomputedVideoInfo={session.precomputedVideoInfo}
                  precomputedSourceStatuses={session.precomputedSourceStatuses}
                  sourceSelectionScores={session.sourceSelectionScores}
                  probeCoordinator={session.probeCoordinator}
                  sessionFailedSourceKeys={session.sessionFailedSourceKeys}
                  onProbeOutcome={session.handleSelectorProbeOutcome}
                />
              </PlayerSidebar>
            )}
        </div>
      ) : (
        <InitialLoadingOverlay title={session.videoTitle || undefined} />
      )}
    </PageLayout>
  );
}

function PlayErrorView({
  session,
}: {
  session: Extract<ReturnType<typeof usePlayPageSession>, { phase: 'error' }>;
}) {
  const errorCopy: Record<
    PlaybackErrorKind,
    { title: string; description: string }
  > = {
    'missing-params': {
      title: '缺少必要播放信息',
      description: '当前链接没有提供可用于定位影片的片名或线路。',
    },
    'not-found': {
      title: '未找到匹配结果',
      description: '当前片名或线路没有匹配到可播放资源，可以重新搜索片名。',
    },
    'missing-episode': {
      title: '暂未找到这一集',
      description:
        '当前线路和其他候选暂未提供所选集数，可以稍后重试，或搜索片名查找其他资源。',
    },
    'history-expired': {
      title: '旧播放记录暂时不可用',
      description:
        '这条历史记录对应的资源站资源可能已经下架或更换编号，当前也没有找到可替代线路。',
    },
    'device-unsupported': {
      title: '当前 Apple 播放环境不可用',
      description:
        '当前系统版本不支持播放，请升级至 iOS / iPadOS 17.1 及以上版本',
    },
    'source-unavailable': {
      title: '当前线路不可用',
      description: '可以重新加载，或返回搜索页选择其他线路。',
    },
    player: {
      title: '播放器初始化失败',
      description: '播放环境没有正常创建，可以刷新后重试。',
    },
    generic: {
      title: '播放遇到问题',
      description: '请检查网络连接，或稍后重新加载。',
    },
  };
  const copy = errorCopy[session.errorKind] || errorCopy.generic;
  const searchTarget = session.searchTitle || session.videoTitle;
  const hasPrimaryAlternateSourceAction = Boolean(
    session.errorKind === 'missing-episode' &&
      session.missingEpisodePrompt?.alternateSourcesWithEpisode[0]
  );

  return (
    <PageLayout activePath='/play' tvMode={session.isTvMode}>
      <div className='ui-play-error flex min-h-[70vh] items-center justify-center'>
        <Surface
          variant='plain'
          className='ui-loading-panel mx-auto w-full max-w-xl px-6 py-8 text-center sm:px-8 sm:py-10'
        >
          <div className='mx-auto flex h-20 w-20 items-center justify-center rounded-ui-md bg-[rgb(var(--ui-critical)/0.12)] text-[rgb(var(--ui-critical))]'>
            <AlertCircle className='h-10 w-10' strokeWidth={1.6} />
          </div>

          <div className='mt-6 space-y-3'>
            <h2 className='text-2xl font-semibold tracking-tight text-[rgb(var(--ui-text))] sm:text-3xl'>
              {copy.title}
            </h2>
            <p className='text-sm leading-6 text-[rgb(var(--ui-text-muted))]'>
              {copy.description}
            </p>
          </div>

          <div className='mt-7 rounded-ui-md border border-[rgb(var(--ui-critical)/0.22)] bg-[rgb(var(--ui-critical)/0.08)] px-4 py-3 text-sm font-medium text-[rgb(var(--ui-text))]'>
            <p>{session.error}</p>
          </div>

          <div className='mt-8 grid gap-3 sm:grid-cols-[repeat(auto-fit,minmax(140px,1fr))]'>
            {session.errorKind === 'missing-episode' &&
              session.missingEpisodePrompt?.alternateSourcesWithEpisode[0] && (
                <button
                  type='button'
                  onClick={session.handleMissingEpisodeSwitchAlternate}
                  className='ui-primary-button'
                >
                  切换其他含第{' '}
                  {session.missingEpisodePrompt.requestedEpisodeNumber} 集的线路
                </button>
              )}

            {session.errorKind === 'missing-episode' &&
              session.missingEpisodePrompt?.fallbackAvailable && (
                <button
                  type='button'
                  onClick={session.handleMissingEpisodePlayFirst}
                  className='ui-secondary-button'
                >
                  从第 1 集播放
                </button>
              )}

            <button
              type='button'
              onClick={() => window.location.reload()}
              className={
                hasPrimaryAlternateSourceAction
                  ? 'ui-secondary-button'
                  : 'ui-primary-button'
              }
            >
              <RefreshCw className='h-4 w-4' />
              重新加载
            </button>

            {searchTarget ? (
              <button
                type='button'
                onClick={() =>
                  session.router.push(
                    `/search?q=${encodeURIComponent(searchTarget)}`
                  )
                }
                className='ui-secondary-button'
              >
                <Search className='h-4 w-4' />
                搜索片名
              </button>
            ) : null}

            {session.altRetryHref ? (
              <button
                type='button'
                onClick={() => session.router.push(session.altRetryHref)}
                className='ui-secondary-button'
              >
                <Languages className='h-4 w-4' />
                用原名再搜一次
              </button>
            ) : null}

            {session.fromDiscover ? (
              <button
                type='button'
                onClick={() =>
                  session.router.push(
                    session.isTvMode ? '/discover?tv=1' : '/discover'
                  )
                }
                className='ui-secondary-button'
              >
                <SlidersHorizontal className='h-4 w-4' />
                回到筛选页
              </button>
            ) : null}

            <button
              type='button'
              onClick={() => session.router.back()}
              className='ui-secondary-button'
            >
              <ArrowLeft className='h-4 w-4' />
              返回上一页
            </button>
          </div>
        </Surface>
      </div>
    </PageLayout>
  );
}

function PlayPageHeading({
  session,
}: {
  session: Extract<ReturnType<typeof usePlayPageSession>, { phase: 'ready' }>;
}) {
  const resolvedYear = session.detail?.year || session.videoYear || null;
  const categoryLabel =
    session.detail?.type_name?.trim() || session.detail?.class?.trim() || null;
  const subtitleItems = [
    session.totalEpisodes > 1
      ? `第 ${session.currentEpisodeIndex + 1} 集`
      : null,
    session.detail?.source_name || null,
    resolvedYear && resolvedYear !== 'unknown' ? resolvedYear : null,
    categoryLabel,
  ].filter((item): item is string => Boolean(item));

  return (
    <PlayerHeader
      title={session.videoTitle || session.detail?.title || ''}
      subtitleItems={subtitleItems}
      actions={
        <>
          {session.totalEpisodes > 1 && !session.isTvMode && (
            <IntroOutroSkipPopover
              config={session.introOutroConfig}
              duration={session.videoDuration}
              getCurrentTime={() =>
                Number(
                  session.artPlayerRef.current?.currentTime ??
                    session.currentPlayTimeRef.current ??
                    0
                )
              }
              onChange={session.handleChangeIntroOutroConfig}
              onClear={session.handleClearIntroOutroConfig}
            />
          )}
          <PlayFavoriteButton
            favorited={session.favorited}
            onToggle={session.handleToggleFavorite}
          />
          {session.isEpisodeSelectorCollapsed && (
            <button
              data-episode-sidebar-expand='true'
              onClick={() => session.setIsEpisodeSelectorCollapsed(false)}
              className='ui-secondary-button'
              title={session.totalEpisodes > 1 ? '展开面板' : '展开线路'}
              type='button'
            >
              {session.totalEpisodes > 1 ? '展开面板' : '展开线路'}
            </button>
          )}
        </>
      }
    />
  );
}

function PlayVideoSurface({
  session,
}: {
  session: Extract<ReturnType<typeof usePlayPageSession>, { phase: 'ready' }>;
}) {
  const currentEpisodeTitles = session.detail?.episode_titles;
  const missingAlternateEpisode =
    session.availableSources.length > 1 &&
    session.availableSources.every(
      (source) =>
        (source.source === session.currentSource &&
          source.id === session.currentId) ||
        resolveSourceSwitchTargetEpisode({
          currentEpisodeIndex: session.currentEpisodeIndex,
          episodeCount: source.episodes?.length || 0,
          episodes: source.episodes,
          currentEpisodeTitles,
          targetEpisodeTitles: source.episode_titles,
          requireCurrentEpisode: true,
        }).targetEpisodeIndex === null
    );
  const showPlayerLoadingOverlay =
    session.isVideoLoading &&
    !session.inPlayerFailure &&
    !session.startupPresentation;
  return (
    <div className='min-w-0 self-start overflow-hidden rounded-ui-md border border-[rgb(var(--ui-border))] bg-black'>
      <div
        className='relative aspect-video w-full overflow-hidden'
        data-player-loading-overlay={showPlayerLoadingOverlay || undefined}
      >
        <div
          data-playback-preparation-target
          ref={session.artRef}
          className='play-page-player h-full w-full overflow-hidden rounded-ui-md bg-black'
        ></div>

        {session.networkSlowNotice && (
          <div className='pointer-events-none absolute inset-x-0 bottom-14 z-40 flex justify-center px-3 md:bottom-16'>
            <div
              role='status'
              aria-live='polite'
              data-network-slow-notice='true'
              className='rounded-full border border-white/25 bg-black/90 px-4 py-2 text-sm font-medium text-white shadow-ui-strong backdrop-blur-md'
            >
              {session.networkSlowNotice}
            </div>
          </div>
        )}

        {session.deadSegmentUndoToast && (
          <div className='pointer-events-none absolute inset-x-0 bottom-14 z-[45] flex justify-center px-3 md:bottom-16'>
            <div
              role='status'
              aria-live='polite'
              data-dead-segment-undo-toast='true'
              className='pointer-events-auto flex items-center gap-3 rounded-full border border-white/25 bg-black/90 px-4 py-2 text-sm font-medium text-white shadow-ui-strong backdrop-blur-md'
            >
              <span>已跳过失效片段</span>
              <button
                type='button'
                onClick={session.handleUndoDeadSegmentSkip}
                className='inline-flex min-h-8 items-center justify-center rounded-full border border-white/30 bg-white/15 px-3 text-xs font-semibold text-white transition hover:bg-white/25'
              >
                撤销
              </button>
            </div>
          </div>
        )}

        {session.adSkipMarkFeedback && (
          <div className='pointer-events-none absolute inset-x-0 bottom-14 z-40 flex justify-center px-3 md:bottom-16'>
            <div
              className='rounded-ui-sm border border-white/25 bg-black/90 px-4 py-2 text-sm font-medium text-white shadow-ui-strong'
              role='status'
            >
              {session.adSkipMarkFeedback}
            </div>
          </div>
        )}

        {session.outroCountdownToast && (
          <div className='pointer-events-none absolute inset-x-0 bottom-14 z-[45] flex justify-center px-3 md:bottom-16'>
            <div
              role='status'
              aria-live='polite'
              data-outro-countdown-toast='true'
              className='pointer-events-auto flex items-center gap-3 rounded-full border border-white/25 bg-black/90 px-4 py-2 text-sm font-medium text-white shadow-ui-strong backdrop-blur-md'
            >
              <span>
                即将跳过片尾进入第{' '}
                {session.outroCountdownToast.nextEpisodeNumber} 集 (
                {session.outroCountdownToast.remainingSeconds}s)
              </span>
              <button
                type='button'
                onClick={session.handleCancelOutroSkip}
                className='inline-flex min-h-8 items-center justify-center rounded-full border border-white/30 bg-white/15 px-3 text-xs font-semibold text-white transition hover:bg-white/25'
              >
                取消
              </button>
            </div>
          </div>
        )}

        {!session.outroCountdownToast && session.introSkipUndoToast && (
          <div className='pointer-events-none absolute inset-x-0 bottom-14 z-[45] flex justify-center px-3 md:bottom-16'>
            <div
              role='status'
              aria-live='polite'
              data-intro-skip-undo-toast='true'
              className='pointer-events-auto flex items-center gap-3 rounded-full border border-white/25 bg-black/90 px-4 py-2 text-sm font-medium text-white shadow-ui-strong backdrop-blur-md'
            >
              <span>已跳过片头</span>
              <button
                type='button'
                onClick={session.handleUndoIntroSkip}
                className='inline-flex min-h-8 items-center justify-center rounded-full border border-white/30 bg-white/15 px-3 text-xs font-semibold text-white transition hover:bg-white/25'
              >
                撤销
              </button>
            </div>
          </div>
        )}

        {/* In-Player Failure State：恢复阶梯耗尽，仍留在播放页 (#48) */}
        {session.inPlayerFailure?.deferred && (
          <div className='pointer-events-none absolute inset-x-0 bottom-14 z-40 flex justify-center px-3'>
            <p
              role='status'
              className='rounded-ui-sm bg-black/80 px-4 py-2 text-sm text-white'
            >
              其他线路暂不可用，将继续播放已加载画面
            </p>
          </div>
        )}
        {session.inPlayerFailure && !session.inPlayerFailure.deferred && (
          <div
            data-tv-player-blocking-overlay='true'
            role='dialog'
            aria-label={
              session.inPlayerFailure.reason === 'source-unavailable-paused'
                ? '暂停期间线路已中断'
                : '当前线路无法继续恢复'
            }
            className='absolute inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-black/85 p-3 sm:items-center sm:p-4'
          >
            <div className='w-full max-w-sm rounded-ui-md border border-white/15 bg-black/90 p-4 text-center text-white shadow-ui-strong sm:p-5'>
              <h3 className='text-lg font-semibold'>
                {session.inPlayerFailure.reason === 'source-unavailable-paused'
                  ? '暂停期间线路已中断'
                  : '当前线路无法继续恢复'}
              </h3>
              <p className='mt-2 text-sm leading-6 text-white/70'>
                {session.inPlayerFailure.reason === 'source-unavailable-paused'
                  ? '已保持暂停。可以重试当前线路、切换其他线路，或返回上一页。'
                  : missingAlternateEpisode
                  ? `其他线路暂未提供第 ${
                      session.currentEpisodeIndex + 1
                    } 集。可重试当前线路，或选择其他集数后切换线路。`
                  : '可以重试当前线路、切换其他线路，或返回上一页。'}
              </p>
              <div className='mt-5 grid gap-2'>
                <button
                  type='button'
                  onClick={session.handleRetryPlayback}
                  className='inline-flex min-h-11 items-center justify-center rounded-ui-sm bg-white px-4 text-sm font-semibold text-black transition hover:bg-white/90'
                >
                  重试当前线路
                </button>
                <button
                  type='button'
                  onClick={() => session.handleOpenRecoveryPanel('sources')}
                  className='inline-flex min-h-11 items-center justify-center rounded-ui-sm border border-white/20 bg-white/10 px-4 text-sm font-semibold text-white transition hover:bg-white/15'
                >
                  切换线路
                </button>
                {session.totalEpisodes > 1 && (
                  <button
                    type='button'
                    onClick={() => session.handleOpenRecoveryPanel('episodes')}
                    className='inline-flex min-h-11 items-center justify-center rounded-ui-sm border border-white/20 bg-white/10 px-4 text-sm font-semibold text-white transition hover:bg-white/15'
                  >
                    选择其他集数
                  </button>
                )}
                <button
                  type='button'
                  onClick={() => session.router.back()}
                  className='inline-flex min-h-11 items-center justify-center rounded-ui-sm px-4 text-sm font-semibold text-white/80 transition hover:text-white'
                >
                  返回上一页
                </button>
              </div>
            </div>
          </div>
        )}

        {session.missingEpisodePrompt && (
          <div
            data-tv-player-blocking-overlay='true'
            role='dialog'
            aria-label='所选线路缺少当前集'
            className='absolute inset-0 z-[85] flex items-start justify-center overflow-y-auto bg-black/85 p-3 sm:items-center sm:p-4'
          >
            <div className='w-full max-w-sm rounded-ui-md border border-white/15 bg-black/90 p-4 text-center text-white shadow-ui-strong sm:p-5'>
              <h3 className='text-lg font-semibold'>
                {session.missingEpisodePrompt.targetSource?.source_name
                  ? `${session.missingEpisodePrompt.targetSource.source_name} 缺第 ${session.missingEpisodePrompt.requestedEpisodeNumber} 集`
                  : `所选线路缺第 ${session.missingEpisodePrompt.requestedEpisodeNumber} 集`}
              </h3>
              <p className='mt-2 text-sm leading-6 text-white/70'>
                未自动跳回第 1 集，请选择下一步操作。
              </p>
              <div className='mt-5 grid gap-2'>
                <button
                  type='button'
                  onClick={session.handleMissingEpisodeSwitchAlternate}
                  className='inline-flex min-h-11 items-center justify-center rounded-ui-sm bg-white px-4 text-sm font-semibold text-black transition hover:bg-white/90'
                >
                  切换其他含第{' '}
                  {session.missingEpisodePrompt.requestedEpisodeNumber} 集的线路
                </button>
                <button
                  type='button'
                  onClick={session.handleMissingEpisodeReselect}
                  className='inline-flex min-h-11 items-center justify-center rounded-ui-sm border border-white/20 bg-white/10 px-4 text-sm font-semibold text-white transition hover:bg-white/15'
                >
                  重选集数
                </button>
                {session.missingEpisodePrompt.fallbackAvailable && (
                  <button
                    type='button'
                    onClick={session.handleMissingEpisodePlayFirst}
                    className='inline-flex min-h-11 items-center justify-center rounded-ui-sm border border-white/20 bg-white/10 px-4 text-sm font-semibold text-white transition hover:bg-white/15'
                  >
                    从第 1 集播放
                  </button>
                )}
                <button
                  type='button'
                  onClick={session.dismissMissingEpisodePrompt}
                  className='inline-flex min-h-11 items-center justify-center rounded-ui-sm px-4 text-sm font-semibold text-white/80 transition hover:text-white'
                >
                  留在当前画面
                </button>
              </div>
            </div>
          </div>
        )}

        {session.startupPresentation && (
          <div
            data-tv-player-blocking-overlay='true'
            className='absolute inset-0 z-[90] flex items-start justify-center overflow-y-auto bg-black/85 p-3 sm:items-center sm:p-4'
          >
            <StartupBudgetPanel {...session.startupPanelProps} />
          </div>
        )}

        {/* 换源加载蒙层 */}
        {showPlayerLoadingOverlay && (
          <PlayerLoadingOverlay
            stage={session.videoLoadingStage}
            sourceSwitchProgress={session.sourceSwitchProgress}
            tvMode={session.isTvMode}
          />
        )}

        {session.playbackDebugEnabled && (
          <div className='absolute right-3 top-3 z-30 text-xs text-white'>
            {session.playbackDebugCollapsed ? (
              <button
                type='button'
                onClick={() => session.setPlaybackDebugCollapsed(false)}
                className='rounded-full border border-[rgb(var(--ui-accent)/0.45)] bg-black/80 px-3 py-1.5 font-medium text-[rgb(var(--ui-accent-warm))] shadow-ui-strong transition hover:bg-black/90'
              >
                调试 · {session.playbackDebugEvents.length}
              </button>
            ) : (
              <div className='w-[min(300px,calc(100vw-2rem))] overflow-hidden rounded-ui-md border border-[rgb(var(--ui-accent)/0.45)] bg-black/85 p-3 text-xs shadow-ui-strong'>
                <div className='mb-2 flex items-center justify-between gap-2'>
                  <span className='font-semibold text-[rgb(var(--ui-accent-warm))]'>
                    播放调试
                  </span>
                  <button
                    type='button'
                    onClick={() => session.setPlaybackDebugCollapsed(true)}
                    className='rounded-ui-xs border border-white/15 bg-white/10 px-2 py-0.5 text-xs text-white/90 transition hover:bg-white/20'
                  >
                    收起
                  </button>
                </div>
                <div className='mb-2 grid grid-cols-2 gap-x-2 gap-y-1 text-xs text-white/85'>
                  <div>
                    <PlaybackDebugPlayhead
                      currentTimeRef={session.currentPlayTimeRef}
                    />
                  </div>
                  <div>模式：{session.playbackMode}</div>
                  <div>
                    运行：
                    {session.playbackPolicyRef.current?.runtime || '-'}
                  </div>
                  <div>
                    分片：
                    {session.playbackPolicyRef.current?.segmentMode || '-'}
                  </div>
                  <div className='col-span-2 truncate'>
                    过滤：
                    {session.playbackPolicyRef.current?.playlistFilter || '-'}
                  </div>
                </div>
                <div className='max-h-24 space-y-1 overflow-hidden'>
                  {session.playbackDebugEvents.length === 0 ? (
                    <div className='text-white/70'>等待播放事件...</div>
                  ) : (
                    session.playbackDebugEvents.slice(0, 3).map((event) => (
                      <div
                        key={`${event.createdAt}-${event.eventType}`}
                        className='rounded-ui-xs bg-white/5 px-2 py-1'
                      >
                        <div className='flex justify-between gap-2'>
                          <span className='truncate font-medium'>
                            {event.eventType}
                          </span>
                          <span className='tabular-nums text-[rgb(var(--ui-accent-warm))]'>
                            {formatDebugPlaybackTime(event.currentTime)}
                          </span>
                        </div>
                        <div className='truncate text-white/75'>
                          {event.message}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function PlayEpisodeColumn({
  session,
}: {
  session: Extract<ReturnType<typeof usePlayPageSession>, { phase: 'ready' }>;
}) {
  return (
    <PlayerSidebar className='min-w-0 w-full'>
      <div className='mb-4 flex items-center justify-between gap-3'>
        <div>
          <h2 className='text-lg font-semibold text-[rgb(var(--ui-text))]'>
            {session.totalEpisodes > 1 ? '选集与线路' : '播放线路'}
          </h2>
        </div>
        <button
          onClick={() => session.setIsEpisodeSelectorCollapsed(true)}
          className='ui-secondary-button'
          title='收起面板'
          type='button'
        >
          收起面板
        </button>
      </div>

      <EpisodeSelector
        activeTab={session.episodeSelectorTab}
        onTabChange={session.setEpisodeSelectorTab}
        tvMode={session.isTvMode}
        totalEpisodes={session.totalEpisodes}
        episodeTitles={session.detail?.episode_titles}
        value={session.currentEpisodeIndex + 1}
        onChange={session.handleEpisodeChange}
        onSourceChange={session.handleStartupManualSource}
        currentSource={session.startupPresentation ? '' : session.currentSource}
        currentId={session.startupPresentation ? '' : session.currentId}
        currentPlaybackVerified={session.currentPlaybackVerified}
        episodeWatchStatusMap={session.episodeWatchStatusMap}
        videoTitle={session.searchTitle || session.videoTitle}
        availableSources={session.availableSources}
        sourceSearchLoading={session.sourceSearchLoading}
        sourceSearchError={session.sourceSearchError}
        precomputedVideoInfo={session.precomputedVideoInfo}
        precomputedSourceStatuses={session.precomputedSourceStatuses}
        sourceSelectionScores={session.sourceSelectionScores}
        probeCoordinator={session.probeCoordinator}
        sessionFailedSourceKeys={session.sessionFailedSourceKeys}
        onProbeOutcome={session.handleSelectorProbeOutcome}
      />
    </PlayerSidebar>
  );
}

function PlayReadyView({
  session,
}: {
  session: Extract<ReturnType<typeof usePlayPageSession>, { phase: 'ready' }>;
}) {
  const showDetailSection =
    !session.isTvMode && Boolean(session.detail?.desc?.trim());
  const isTwoColumn = !session.isTvMode && !session.isEpisodeSelectorCollapsed;

  return (
    <PageLayout activePath='/play' tvMode={session.isTvMode}>
      <div className={session.isTvMode ? 'space-y-4' : 'space-y-6'}>
        <div
          className={`grid gap-6 ${
            isTwoColumn
              ? 'xl:grid-cols-[minmax(0,1fr)_320px] xl:items-start 2xl:grid-cols-[minmax(0,1fr)_360px]'
              : 'grid-cols-1'
          }`}
        >
          <div className='min-w-0 space-y-5 xl:col-start-1 xl:row-start-1'>
            <PlayVideoSurface session={session} />
            <PlayPageHeading session={session} />
          </div>
          <div
            className={
              session.isEpisodeSelectorCollapsed
                ? 'hidden'
                : session.isTvMode
                ? 'min-w-0'
                : 'min-w-0 xl:sticky xl:top-20 xl:col-start-2 xl:row-span-2 xl:row-start-1'
            }
          >
            <PlayEpisodeColumn session={session} />
          </div>
          {showDetailSection && (
            <div className='min-w-0 xl:col-start-1 xl:row-start-2'>
              <PlayDetailSection
                cover={session.videoCover || session.detail?.poster}
                detail={session.detail}
                title={session.videoTitle}
                year={session.videoYear}
                hideHeader
              />
            </div>
          )}
        </div>
        <PlayRecommendations
          doubanId={session.detail?.douban_id}
          excludeTitle={session.videoTitle}
          preferCategory={
            session.detail ? classifySearchResult(session.detail) : 'movie'
          }
          tvMode={session.isTvMode}
          vodClass={session.detail?.class}
        />
      </div>
    </PageLayout>
  );
}

const EMPTY_CONTENT_PLAY_RECORDS: Record<string, PlayRecord> = {};

function mergeContentPlayRecordMaps(
  existing: Record<string, PlayRecord>,
  incoming: Record<string, PlayRecord>
): Record<string, PlayRecord> {
  let next: Record<string, PlayRecord> | null = null;
  for (const [key, record] of Object.entries(incoming)) {
    if (!record) continue;
    const current = (next ?? existing)[key];
    const winner = current
      ? mergeWatchProgressRecords([current, record])
      : record;
    if (winner && winner !== current) {
      if (!next) {
        next = { ...existing };
      }
      next[key] = winner;
    }
  }
  return next ?? existing;
}

function recordSeriesUpdateBaseline(params: {
  source?: string;
  id?: string;
  title?: string;
  searchTitle?: string;
  year?: string;
  contentKey?: string;
  totalEpisodes: number;
}): void {
  if (params.totalEpisodes <= 1) {
    return;
  }
  const title = params.title?.trim() || '';
  const searchTitle = params.searchTitle?.trim() || '';
  const year = params.year?.trim() || '';
  const contentKey =
    buildWatchProgressContentKey({
      title: searchTitle || title,
      year,
    }) ||
    params.contentKey?.trim() ||
    '';
  const source = params.source?.trim() || '';
  const id = params.id?.trim() || '';
  markSeriesUpdateSeen(
    {
      contentKey: contentKey || undefined,
      routeKey: source && id ? `${source}+${id}` : undefined,
      title: title || undefined,
      search_title: searchTitle || undefined,
      year: year || undefined,
    },
    params.totalEpisodes
  );
}

function recordPlayDetailTasteMetadata(
  detail: SearchResult | null | undefined,
  searchTitle?: string,
  fallbackTitle?: string,
  fallbackYear?: string
): void {
  if (!detail) return;
  const primaryTitle = detail.title?.trim() || fallbackTitle?.trim() || '';
  const normalizedSearchTitle = searchTitle?.trim() || '';
  const year = detail.year?.trim() || fallbackYear?.trim() || undefined;
  const doubanId =
    detail.douban_id && detail.douban_id > 0 ? detail.douban_id : undefined;

  if (primaryTitle) {
    recordPlayTasteMetadata({
      title: primaryTitle,
      year,
      typeName: detail.type_name,
      vodClass: detail.class,
      doubanId,
    });
  }
  if (normalizedSearchTitle && normalizedSearchTitle !== primaryTitle) {
    recordPlayTasteMetadata({
      title: normalizedSearchTitle,
      year,
      typeName: detail.type_name,
      vodClass: detail.class,
      doubanId,
    });
  }
}

function PlayPageClient() {
  const session = usePlayPageSession();
  if (session.phase === 'loading') return <PlayLoadingView session={session} />;
  if (session.phase === 'error') return <PlayErrorView session={session} />;
  return <PlayReadyView session={session} />;
}

function usePlayPageSession() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const isTvMode = resolveIsTvMode(searchParams);
  const playbackPreparation = usePlaybackPreparation();
  const playIdentityKey = buildPlayIdentityKey(searchParams);
  // Soft source switches update the URL via replaceState (Next syncs that into
  // useSearchParams). Skip the one identity-init that would otherwise flip
  // `loading` and unmount the ArtPlayer host while artPlayerRef stays stale.
  const skipPlayIdentityInitRef = useRef(false);
  const isTvModeRef = useRef(isTvMode);
  const tvPlayerConfirmInFlightRef = useRef<HTMLElement | null>(null);
  const tvLastPlayerConfirmRef = useRef<{
    target: HTMLElement;
    at: number;
  } | null>(null);

  // -----------------------------------------------------------------------------
  // 状态变量（State）
  // -----------------------------------------------------------------------------
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<PlaybackErrorKind>('generic');
  const [detail, setDetail] = useState<SearchResult | null>(null);

  // 视频基本信息
  const [videoTitle, setVideoTitle] = useState(
    () => searchParams.get('title') || ''
  );
  const [videoYear, setVideoYear] = useState(
    () => searchParams.get('year') || ''
  );
  const [videoCover, setVideoCover] = useState('');
  // 当前源和ID
  const [currentSource, setCurrentSource] = useState(
    () => searchParams.get('source') || ''
  );
  const [currentId, setCurrentId] = useState(
    () => searchParams.get('id') || ''
  );

  // 搜索所需信息
  // 筛选页带过来的原名：本页搜不到时用它再试一次
  const altTitleParam = (searchParams.get('alt') || '').trim();
  const fromDiscoverParam = searchParams.get('from') === 'discover';
  const altRetryHref = (() => {
    if (!altTitleParam) return '';
    const params = new URLSearchParams();
    params.set('title', altTitleParam);
    const yearParam = searchParams.get('year');
    if (yearParam) params.set('year', yearParam);
    const typeParam = searchParams.get('stype');
    if (typeParam) params.set('stype', typeParam);
    if (isTvMode) params.set('tv', '1');
    params.set('from', 'discover');
    if (searchParams.get('playbackTest') === '1')
      params.set('playbackTest', '1');
    return `/play?${params.toString()}`;
  })();

  /** 首次按中文名没搜到、且带原名时，自动用原名再试一次（只会发生一次）。 */
  const retriedWithAltRef = useRef(false);
  const retryWithAltIfPossible = () => {
    if (retriedWithAltRef.current || !altRetryHref) return false;
    if (
      !altTitleParam ||
      altTitleParam === (searchParams.get('title') || '').trim()
    )
      return false;
    retriedWithAltRef.current = true;
    router.replace(altRetryHref);
    return true;
  };

  const [searchTitle, setSearchTitle] = useState(
    () => searchParams.get('stitle') || ''
  );
  const searchTitleRef = useRef(searchTitle);
  useEffect(() => {
    searchTitleRef.current = searchTitle;
  }, [searchTitle]);

  const [contentPlayRecordsState, setContentPlayRecordsState] = useState<{
    contentKey: string;
    records: Record<string, PlayRecord>;
  }>({ contentKey: '', records: EMPTY_CONTENT_PLAY_RECORDS });
  const loadedContentPlayRecordsKeyRef = useRef<string>('');

  const currentContentKey = useMemo(
    () =>
      buildWatchProgressContentKey({
        title: videoTitle || searchTitle || '',
        year: videoYear || '',
      }),
    [videoTitle, searchTitle, videoYear]
  );

  const mergeContentPlayRecords = useCallback(
    (targetContentKey: string, incoming: Record<string, PlayRecord>) => {
      if (!targetContentKey) return;
      setContentPlayRecordsState((prev) => {
        if (prev.contentKey !== targetContentKey) {
          return {
            contentKey: targetContentKey,
            records: { ...incoming },
          };
        }
        const merged = mergeContentPlayRecordMaps(prev.records, incoming);
        return merged === prev.records
          ? prev
          : { contentKey: targetContentKey, records: merged };
      });
    },
    []
  );

  const updateContentPlayRecord = useCallback(
    (targetContentKey: string, storageKey: string, record: PlayRecord) => {
      if (!targetContentKey || !storageKey) return;
      setContentPlayRecordsState((prev) => {
        const base =
          prev.contentKey === targetContentKey
            ? prev.records
            : EMPTY_CONTENT_PLAY_RECORDS;
        const existing = base[storageKey];
        if (existing && existing.save_time > record.save_time) {
          return prev;
        }
        return {
          contentKey: targetContentKey,
          records: {
            ...base,
            [storageKey]: record,
          },
        };
      });
    },
    []
  );

  // Fallback load for entry paths without initial source/id (e.g. Douban/Hero
  // search) or when resolved detail metadata refines the contentKey.
  useEffect(() => {
    if (!detail || !currentSource || !currentId || !currentContentKey) {
      return;
    }
    if (loadedContentPlayRecordsKeyRef.current === currentContentKey) {
      return;
    }
    const controller = new AbortController();
    const targetContentKey = currentContentKey;
    let settled = false;
    loadedContentPlayRecordsKeyRef.current = targetContentKey;
    void getPlayRecordsForContent(
      {
        contentKey: targetContentKey,
        legacyRoute: { source: currentSource, id: currentId },
      },
      controller.signal
    )
      .then((records) => {
        if (controller.signal.aborted) return;
        settled = true;
        const normalized =
          records && typeof records === 'object'
            ? records
            : EMPTY_CONTENT_PLAY_RECORDS;
        mergeContentPlayRecords(targetContentKey, normalized);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          settled = true;
        }
      });

    return () => {
      controller.abort();
      if (
        !settled &&
        loadedContentPlayRecordsKeyRef.current === targetContentKey
      ) {
        loadedContentPlayRecordsKeyRef.current = '';
      }
    };
  }, [
    currentContentKey,
    currentId,
    currentSource,
    detail,
    mergeContentPlayRecords,
  ]);

  const episodeWatchStatusMap = useMemo(() => {
    const records =
      contentPlayRecordsState.contentKey === currentContentKey
        ? contentPlayRecordsState.records
        : EMPTY_CONTENT_PLAY_RECORDS;
    return buildEpisodeWatchStatusMap({
      records,
      contentKey: currentContentKey,
      legacyRoute:
        currentSource && currentId
          ? { source: currentSource, id: currentId }
          : null,
      authorityMode: getWatchProgressAuthorityMode(),
    });
  }, [contentPlayRecordsState, currentContentKey, currentSource, currentId]);

  // Eagerly warm artplayer chunk on /play mount while search/detail/history run.
  const artplayerModulePromiseRef = useRef<Promise<any> | null>(null);
  const loadArtplayerModule = () => {
    if (!artplayerModulePromiseRef.current) {
      artplayerModulePromiseRef.current = import('artplayer');
    }
    return artplayerModulePromiseRef.current;
  };
  useEffect(() => {
    void loadArtplayerModule().catch(() => {
      artplayerModulePromiseRef.current = null;
    });
  }, []);

  // 是否需要优选
  const [needPrefer, setNeedPrefer] = useState(
    () => searchParams.get('prefer') === 'true'
  );
  const needPreferRef = useRef(needPrefer);
  useEffect(() => {
    needPreferRef.current = needPrefer;
  }, [needPrefer]);
  // 集数相关
  const [currentEpisodeIndex, setCurrentEpisodeIndexState] = useState(0);
  const [videoPlaybackUi, dispatchVideoPlaybackUi] = useReducer(
    reduceVideoPlaybackUi,
    initialVideoPlaybackUiState
  );
  const { videoUrl, isVideoLoading, videoLoadingStage, playbackMode } =
    videoPlaybackUi;

  const currentSourceRef = useRef(currentSource);
  const currentIdRef = useRef(currentId);
  const videoTitleRef = useRef(videoTitle);
  const videoYearRef = useRef(videoYear);
  const detailRef = useRef<SearchResult | null>(detail);
  const { favorited, handleToggleFavorite } = usePlayFavorite(
    currentSource,
    currentId,
    searchTitle,
    {
      currentSourceRef,
      currentIdRef,
      videoTitleRef,
      detailRef,
    }
  );
  const currentEpisodeIndexRef = useRef(currentEpisodeIndex);
  const playbackModeRef = useRef<SourcePlaybackMode>('direct');
  const originalVideoUrlRef = useRef('');
  const videoUrlRef = useRef('');
  const playbackAttemptReporterRef = useLazyRef<PlaybackAttemptReporter>(() =>
    createPlaybackAttemptReporter({
      enhancedReportingEnabled: isPlaybackAttemptEnhancedReportingEnabled(),
    })
  );
  const playbackQualityRef = useLazyRef(() => createPlaybackQualityReporter());
  const networkSuspectActiveRef = useRef(false);
  const playbackQoeRef = useLazyRef(() =>
    createPlaybackQoeObserver((record, event) => {
      if (record.attribution === 'network_suspect') {
        networkSuspectActiveRef.current = true;
      } else if (
        event === 'qoe.uninterrupted' ||
        record.attribution === 'source_fault'
      ) {
        networkSuspectActiveRef.current = false;
      }
      playbackQualityRef.current.visit(record);
      if (playbackDebugEnabledRef.current) {
        emitPlaybackDebugLog(
          event,
          `${record.testSession ? '测试会话 · ' : ''}${
            playbackQoeMessages[event]
          }`,
          { ...record }
        );
      }
    })
  );
  type PlaybackQoeObserverWithSource = ReturnType<
    typeof createPlaybackQoeObserver
  > & {
    start: (
      input: {
        sessionId: string;
        testSession: boolean;
        sourceKey?: string | null;
      },
      onWatched?: () => void
    ) => void;
    setSource?: (sourceKey: string | null) => void;
    nextEpisode: (sourceKey?: string | null) => void;
  };
  const startPlaybackQoe = (
    input: {
      sessionId: string;
      testSession: boolean;
      sourceKey?: string | null;
    },
    onWatched?: () => void
  ) => {
    networkSuspectActiveRef.current = false;
    (playbackQoeRef.current as PlaybackQoeObserverWithSource).start(
      input,
      onWatched
    );
  };
  const setPlaybackQoeSource = (sourceKey: string | null): boolean => {
    const qoe = playbackQoeRef.current as PlaybackQoeObserverWithSource;
    if (typeof qoe.setSource === 'function') {
      qoe.setSource(sourceKey);
      return true;
    }
    return false;
  };
  const advancePlaybackQoeEpisode = (sourceKey?: string | null) => {
    networkSuspectActiveRef.current = false;
    (playbackQoeRef.current as PlaybackQoeObserverWithSource).nextEpisode(
      sourceKey
    );
  };
  const [verifiedPlayback, setVerifiedPlayback] = useState<{
    sourceKey: string;
    episodeIndex: number;
  } | null>(null);
  const qualityFrameCleanupRef = useRef<(() => void) | null>(null);
  const [playerSetupGeneration, setPlayerSetupGeneration] = useState(0);
  const [startupPresentation, setStartupPresentation] = useState<
    null | 'waiting-choice' | 'selecting-source' | 'loading-sources'
  >(null);
  const startupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startupDeadlineRef = useRef<number | null>(null);
  const sourceSelectionGenerationRef = useRef(0);
  const startupWorkWaitersRef = useRef(new Set<(allowed: boolean) => void>());
  const startupInitRef = useRef<
    | ((options?: {
        retry?: boolean;
        sourcesOnly?: boolean;
        recover?: boolean;
        selectedSource?: SearchResult;
      }) => void)
    | null
  >(null);
  const sourceTimeoutHandlerRef = useRef<{
    attemptId: number;
    sourceKey: string;
    run: () => void;
  } | null>(null);
  const playbackDebugEnabledRef = useRef(false);
  const playbackAttemptChannelSkipEmittedRef = useRef(false);
  const playbackDebugLastCanplayRef =
    useRef<PlaybackDebugCanplaySnapshot | null>(null);
  const sourceFallbackAttemptedRef = useRef(false);
  const sourceSwitchSavePendingRef = useRef(false);
  const endedAutoAdvanceTimerRef = useRef<number | null>(null);
  /**
   * Set as soon as video.ended starts saving, before the 1s timer exists.
   * A manual pick in that gap must not save the finished playhead again.
   */
  const endedAutoAdvancePendingRef = useRef(false);
  /** This playback session confirmed a backward user seek. */
  const userRewoundRef = useRef(false);
  /** Bumped on each rewind so an older in-flight save cannot clear a newer one. */
  const userRewoundGenerationRef = useRef(0);
  /**
   * Set when the session episode changes before the player element does.
   * Heartbeat and pause must not read that element until the new media is ready.
   */
  const progressMediaEpochRef = useRef<{
    episodeIndex: number;
    ready: boolean;
  }>({ episodeIndex: 0, ready: true });
  const episodeMetadataPendingRef = useRef(false);
  const episodePreviousHlsRef = useRef<Hls | null>(null);
  const episodeHistoryPendingRef = useRef(false);
  const skipNextPlayHistoryRef = useRef(false);
  const historyIntentVersionRef = useRef(0);
  const historyReadSequenceRef = useRef(0);
  const sourceDurationBeforeSwitchRef = useRef<number | null>(null);
  const sourceSwitchAutoPlayPendingRef = useRef(false);
  const playbackPolicyLogKeysRef = useLazyRef(() => new Set<string>());
  const playbackPolicyRef = useRef<HlsPlaybackPolicyResult | null>(null);
  const [playbackDebugEnabled, setPlaybackDebugEnabled] = useState(false);
  const [playbackDebugCollapsed, setPlaybackDebugCollapsed] = useState(true);
  const [playbackDebugEvents, setPlaybackDebugEvents] = useState<
    PlaybackDebugEvent[]
  >([]);

  // 同步最新值到 refs
  useEffect(() => {
    currentSourceRef.current = currentSource;
    currentIdRef.current = currentId;
    detailRef.current = detail;
    currentEpisodeIndexRef.current = currentEpisodeIndex;
    videoTitleRef.current = videoTitle;
    videoYearRef.current = videoYear;
  }, [
    currentSource,
    currentId,
    detail,
    currentEpisodeIndex,
    videoTitle,
    videoYear,
  ]);

  useEffect(() => {
    playbackModeRef.current = playbackMode;
  }, [playbackMode]);

  useEffect(() => {
    isTvModeRef.current = isTvMode;
  }, [isTvMode]);

  useEffect(() => {
    if (!isTvMode || process.env.NODE_ENV !== 'development') return;

    const sessionId = `tv-play-${Date.now().toString(36)}`;
    const record = (event: Event) => {
      const player = artPlayerRef.current?.template?.$player as
        | HTMLElement
        | undefined;
      const active = document.activeElement;
      if (!player) return;
      void fetch('/api/tv-remote-debug', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          eventType: `player-${event.type}`,
          payload: {
            target:
              event.target instanceof Element
                ? event.target.getAttribute('class')
                : null,
            active: active?.getAttribute('class'),
            outline: active ? getComputedStyle(active).outline : null,
            key: event instanceof KeyboardEvent ? event.key : undefined,
            keyCode: event instanceof KeyboardEvent ? event.keyCode : undefined,
            detail: event instanceof MouseEvent ? event.detail : undefined,
            pointerType:
              typeof PointerEvent !== 'undefined' &&
              event instanceof PointerEvent
                ? event.pointerType
                : undefined,
            activating: tvPlayerConfirmInFlightRef.current?.className,
            controlsVisible: artPlayerRef.current?.controls.show,
            fullscreen: Boolean(
              artPlayerRef.current?.fullscreen ||
                artPlayerRef.current?.fullscreenWeb
            ),
            nativeFullscreen: Boolean(artPlayerRef.current?.fullscreen),
            fullscreenWeb: Boolean(artPlayerRef.current?.fullscreenWeb),
          },
        }),
        keepalive: true,
      }).catch(() => undefined);
    };
    const eventTypes = [
      'keydown',
      'keyup',
      'pointerdown',
      'pointerup',
      'touchstart',
      'touchend',
      'click',
      'focusin',
      'focusout',
    ];
    eventTypes.forEach((type) => window.addEventListener(type, record, true));
    return () =>
      eventTypes.forEach((type) =>
        window.removeEventListener(type, record, true)
      );
  }, [isTvMode]);

  const tvPlayInteractedRef = useRef(false);
  const tvPlayInitialFocusClaimedRef = useRef(false);
  const tvPlayInitialFocusTimerRef = useRef<number | null>(null);

  const claimTvPlayInitialFocus = () => {
    if (
      !isTvModeRef.current ||
      tvPlayInteractedRef.current ||
      tvPlayInitialFocusClaimedRef.current
    ) {
      return;
    }
    const active = document.activeElement;
    if (
      active &&
      active !== document.body &&
      active !== document.documentElement
    ) {
      return;
    }
    const primary = document.querySelector<HTMLElement>('[data-tv-primary]');
    if (!primary) return;
    if (primary.dataset.tvPlayerViewport === 'true') {
      const art = artPlayerRef.current;
      const player = art?.template?.$player as HTMLElement | undefined;
      if (!art || !player || primary !== player) return;
      tvPlayInitialFocusClaimedRef.current = true;
      player.focus();
      scrollTvPlayerViewportToCenter(player);
      return;
    }
    if (primary.dataset.tvPlayerControl === 'true') {
      const art = artPlayerRef.current;
      const player = art?.template?.$player as HTMLElement | undefined;
      if (!art || !player || !isVisibleTvPlayerControl(player, primary)) return;
      tvPlayInitialFocusClaimedRef.current = true;
      art.controls.show = true;
      primary.focus();
      scrollTvPlayerViewportToCenter(player);
      return;
    }
    if (isTvFocusableElement(primary, { requireLayoutRect: false })) {
      tvPlayInitialFocusClaimedRef.current = true;
      primary.focus();
      scrollTvElementIntoViewSafely(primary);
    }
  };

  const scheduleTvPlayInitialFocus = (delayMs = 16) => {
    if (
      !isTvModeRef.current ||
      tvPlayInteractedRef.current ||
      tvPlayInitialFocusClaimedRef.current
    ) {
      return;
    }
    if (tvPlayInitialFocusTimerRef.current !== null) {
      window.clearTimeout(tvPlayInitialFocusTimerRef.current);
    }
    tvPlayInitialFocusTimerRef.current = window.setTimeout(() => {
      tvPlayInitialFocusTimerRef.current = null;
      claimTvPlayInitialFocus();
    }, delayMs);
  };

  const scrollTvElementIntoViewSafely = (
    element: HTMLElement | null | undefined,
    block: ScrollLogicalPosition = 'nearest'
  ) => {
    if (!element || typeof element.scrollIntoView !== 'function') return;
    element.scrollIntoView({ block, inline: 'nearest' });
  };

  const scrollTvPlayerViewportToCenter = (
    player: HTMLElement | null | undefined
  ) => {
    scrollTvElementIntoViewSafely(player, 'center');
  };

  const isVisibleTvPlayerControl = (
    player: HTMLElement,
    control: HTMLElement | null | undefined
  ): control is HTMLElement =>
    Boolean(
      control &&
        control.isConnected &&
        player.contains(control) &&
        control.dataset.tvPlayerControl === 'true' &&
        !control.hidden &&
        control.style.display !== 'none' &&
        control.getAttribute('aria-hidden') !== 'true' &&
        control.getAttribute('aria-disabled') !== 'true'
    );

  const focusTvPlayerEntry = (
    direction: 'from-above' | 'from-below' | 'any'
  ) => {
    const art = artPlayerRef.current;
    const player = art?.template?.$player as HTMLElement | undefined;
    if (!art || !player) return false;
    const isFullscreen = Boolean(art.fullscreen || art.fullscreenWeb);
    if (
      !isFullscreen &&
      player.dataset.tvPlayerViewport === 'true' &&
      (direction === 'from-above' || direction === 'any')
    ) {
      player.focus();
      scrollTvPlayerViewportToCenter(player);
      return true;
    }
    const progress = player.querySelector<HTMLElement>(
      '.art-control-progress[data-tv-player-control="true"]'
    );
    const play = player.querySelector<HTMLElement>(
      '.art-control-playAndPause[data-tv-player-control="true"]'
    );
    const lastButton = isVisibleTvPlayerControl(
      player,
      tvLastPlayerButtonRef.current
    )
      ? tvLastPlayerButtonRef.current
      : null;
    const lastControl = isVisibleTvPlayerControl(
      player,
      tvLastPlayerControlRef.current
    )
      ? tvLastPlayerControlRef.current
      : null;
    const target =
      direction === 'from-above'
        ? (isVisibleTvPlayerControl(player, progress) ? progress : null) ||
          lastButton ||
          play
        : direction === 'from-below'
        ? lastButton ||
          (isVisibleTvPlayerControl(player, play) ? play : null) ||
          progress
        : lastControl ||
          (isVisibleTvPlayerControl(player, play) ? play : null) ||
          progress;
    if (!target) return false;
    art.controls.show = true;
    target.focus();
    if (!isFullscreen) {
      scrollTvPlayerViewportToCenter(player);
    } else {
      scrollTvElementIntoViewSafely(target);
    }
    return true;
  };

  const resolveTvPlayerVerticalExitTarget = (
    current: HTMLElement,
    key: 'ArrowUp' | 'ArrowDown',
    player: HTMLElement
  ): HTMLElement | null => {
    const spatial = resolveTvPlayPageFocusTarget({
      current,
      key,
      scope: document.body,
      player,
      playerBlocked: false,
    });
    if (spatial?.kind === 'control') {
      return spatial.element;
    }
    if (key === 'ArrowUp') {
      return document.querySelector<HTMLElement>(
        '.ui-tv-nav [data-tv-focus-key]'
      );
    }
    return (
      Array.from(
        document.querySelectorAll<HTMLElement>(
          '.ui-player-selector [role="tab"][aria-selected="true"], .ui-player-selector .ui-player-source-grid button, button[data-episode-sidebar-expand="true"]'
        )
      ).find(
        (candidate) =>
          !candidate.closest('.hidden') && !candidate.hasAttribute('disabled')
      ) || null
    );
  };

  useEffect(() => {
    if (!isTvMode) return;

    document.documentElement.classList.add('tv-browse-navigation');
    tvPlayInteractedRef.current = false;
    tvPlayInitialFocusClaimedRef.current = false;

    let pendingRemoteClickTarget: HTMLElement | null = null;
    const onPointerDown = (event: PointerEvent) => {
      tvPlayInteractedRef.current = true;
      pendingRemoteClickTarget = resolveTvRemoteClickTarget({
        pointerType: event.pointerType,
        activeElement: document.activeElement,
        eventTarget: event.target,
      });
    };
    const onClick = (event: MouseEvent) => {
      if (!pendingRemoteClickTarget) {
        return;
      }
      const confirmInFlight = tvPlayerConfirmInFlightRef.current;
      if (
        confirmInFlight &&
        event.target instanceof Node &&
        confirmInFlight.contains(event.target)
      ) {
        return;
      }
      const recentConfirm = tvLastPlayerConfirmRef.current;
      if (
        event.detail === 0 &&
        recentConfirm?.target === pendingRemoteClickTarget &&
        Date.now() - recentConfirm.at < 500
      ) {
        pendingRemoteClickTarget = null;
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (pendingRemoteClickTarget.dataset.tvPlayerViewport === 'true') {
        const target = pendingRemoteClickTarget;
        pendingRemoteClickTarget = null;
        event.preventDefault();
        event.stopImmediatePropagation();
        target.focus();
        const art = artPlayerRef.current;
        if (art) {
          art.controls.show = true;
          art.toggle?.();
          tvLastPlayerConfirmRef.current = { target, at: Date.now() };
        }
        return;
      }
      if (pendingRemoteClickTarget.dataset.tvPlayerControl === 'true') {
        const target = pendingRemoteClickTarget;
        pendingRemoteClickTarget = null;
        event.preventDefault();
        event.stopImmediatePropagation();
        target.focus();
        if (target.getAttribute('role') === 'button') {
          activateTvPlayerControl(target);
        }
        return;
      }
      if (event.target === pendingRemoteClickTarget) {
        const target = pendingRemoteClickTarget;
        pendingRemoteClickTarget = null;
        if (target.getAttribute('role') === 'slider') {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }

      const target = pendingRemoteClickTarget;
      pendingRemoteClickTarget = null;
      event.preventDefault();
      event.stopImmediatePropagation();
      target.focus();
      target.click();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      tvPlayInteractedRef.current = true;
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        !isTvDirectionalKey(event.key)
      ) {
        return;
      }

      const active = document.activeElement as HTMLElement | null;
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement
      ) {
        return;
      }

      const modal =
        document.querySelector<HTMLElement>('.swal2-popup[role="dialog"]') ||
        document.querySelector<HTMLElement>(
          '[role="dialog"][aria-modal="true"]'
        );
      if (modal) {
        const modalControls = Array.from(
          modal.querySelectorAll<HTMLElement>(
            'button:not(:disabled):not([tabindex="-1"]), a[href]:not([tabindex="-1"]), [role="button"]:not([aria-disabled="true"]):not([tabindex="-1"]), input:not([type="hidden"]):not(:disabled), textarea:not(:disabled), select:not(:disabled)'
          )
        ).filter((el) => isTvFocusableElement(el, { requireLayoutRect: true }));
        const current =
          active && modalControls.includes(active) ? active : null;
        const target = current
          ? resolveTvBrowseFocusTarget({
              current,
              candidates: modalControls,
              key: event.key,
            })
          : modalControls[0] || null;
        if (target || current) {
          event.preventDefault();
          event.stopImmediatePropagation();
          target?.focus();
          scrollTvElementIntoViewSafely(target || current);
        }
        return;
      }

      const art = artPlayerRef.current;
      const player = art?.template?.$player as HTMLElement | undefined;
      if (art?.setting?.show || art?.fullscreen || art?.fullscreenWeb) {
        return;
      }
      if (
        active &&
        player &&
        ((active === player && player.dataset.tvPlayerViewport === 'true') ||
          (player.contains(active) &&
            active.closest(
              '[data-tv-player-control="true"], [data-tv-player-setting="true"]'
            )))
      ) {
        return;
      }

      if (active?.closest('.player-undo-bar[data-open="true"]') && player) {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          event.stopImmediatePropagation();
          focusTvPlayerEntry('from-above');
          return;
        }
        if (event.key === 'ArrowUp') {
          const exitTarget = resolveTvPlayerVerticalExitTarget(
            active,
            'ArrowUp',
            player
          );
          if (exitTarget) {
            event.preventDefault();
            event.stopImmediatePropagation();
            exitTarget.focus();
            scrollTvElementIntoViewSafely(exitTarget);
            return;
          }
        }
      }

      const playerBlocked = Boolean(
        document.querySelector('[data-tv-player-blocking-overlay="true"]')
      );
      const next = resolveTvPlayPageFocusTarget({
        current: active,
        key: event.key,
        scope: document.body,
        player: player || null,
        playerBlocked,
      });
      if (!next) {
        if (active && active !== document.body) {
          event.preventDefault();
          event.stopImmediatePropagation();
          scrollTvElementIntoViewSafely(active);
        }
        return;
      }

      event.preventDefault();
      event.stopImmediatePropagation();
      if (next.kind === 'player') {
        const direction =
          event.key === 'ArrowDown'
            ? 'from-above'
            : event.key === 'ArrowUp'
            ? 'from-below'
            : 'any';
        focusTvPlayerEntry(direction);
      } else {
        next.element.focus();
        scrollTvElementIntoViewSafely(next.element);
      }
    };
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement) {
        if (event.target !== document.body) {
          tvPlayInteractedRef.current = true;
        }
        const art = artPlayerRef.current;
        const player = art?.template?.$player as HTMLElement | undefined;
        const isFullscreen = Boolean(art?.fullscreen || art?.fullscreenWeb);
        if (
          !isFullscreen &&
          player &&
          (event.target === player ||
            (player.contains(event.target) &&
              Boolean(event.target.closest('[data-tv-player-control="true"]'))))
        ) {
          scrollTvPlayerViewportToCenter(player);
          return;
        }
        scrollTvElementIntoViewSafely(event.target);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('click', onClick, true);
    window.addEventListener('focusin', onFocusIn, true);
    return () => {
      document.documentElement.classList.remove('tv-browse-navigation');
      if (tvPlayInitialFocusTimerRef.current !== null) {
        window.clearTimeout(tvPlayInitialFocusTimerRef.current);
        tvPlayInitialFocusTimerRef.current = null;
      }
      tvLastPlayerConfirmRef.current = null;
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('focusin', onFocusIn, true);
    };
  }, [isTvMode]);

  useEffect(() => {
    if (!isTvMode || loading) return;

    const frame = window.requestAnimationFrame(claimTvPlayInitialFocus);
    const timers = [120, 320, 700].map((delay) =>
      window.setTimeout(claimTvPlayInitialFocus, delay)
    );
    const claimOnShow = () => {
      if (document.visibilityState === 'visible') claimTvPlayInitialFocus();
    };
    document.addEventListener('visibilitychange', claimOnShow);
    window.addEventListener('pageshow', claimOnShow);
    window.addEventListener('focus', claimOnShow);

    return () => {
      window.cancelAnimationFrame(frame);
      timers.forEach((timer) => window.clearTimeout(timer));
      document.removeEventListener('visibilitychange', claimOnShow);
      window.removeEventListener('pageshow', claimOnShow);
      window.removeEventListener('focus', claimOnShow);
    };
  }, [isTvMode, loading]);

  const isVideoLoadingRef = useRef(true);

  const setPlaybackError = (
    message: string,
    kind: PlaybackErrorKind = 'generic'
  ) => {
    if (
      ['waiting-choice', 'selecting-source'].includes(
        playbackSessionStateRef.current.startup?.status || ''
      )
    )
      return;
    dispatchPlaybackSessionEvent({
      type: 'startup.cancel',
      nowMs: performance.now(),
    });
    playbackQoeRef.current.finish();
    playbackQualityRef.current.finish('failed');
    setErrorKind(kind);
    setError(message);
    playbackPreparation.markTerminalFailure();
  };

  useEffect(() => {
    playbackDebugEnabledRef.current = playbackDebugEnabled;
  }, [playbackDebugEnabled]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/playback-debug', {
      cache: 'no-store',
    })
      .then((response) => response.json())
      .then((payload) => {
        if (!cancelled) {
          setPlaybackDebugEnabled(Boolean(payload?.enabled));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPlaybackDebugEnabled(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const applyPlaybackMode = (mode: SourcePlaybackMode) => {
    playbackModeRef.current = mode;
    dispatchVideoPlaybackUi({ type: 'playbackMode.set', mode });
  };

  useEffect(() => {
    videoUrlRef.current = videoUrl;
  }, [videoUrl]);

  // 总集数
  const totalEpisodes = detail?.episodes?.length || 0;

  // 用于记录是否需要在播放器 ready 后跳转到指定进度
  const resumeTimeRef = useRef<number | null>(null);
  const initialHlsResumeRef = useRef<{
    url: string;
    sourceKey: string;
    episodeIndex: number;
    position: number;
  } | null>(null);
  const resumeStartupProgressRef = useRef<{
    progress: StartupResumeProgress;
    isCurrent: () => boolean;
  } | null>(null);
  /** Invalidates in-flight preferences when their title or episode changes. */
  const sourcePreferenceGenerationRef = useRef(0);
  /**
   * Owns the batched preference request. Separate from the init effect's
   * controller so a skipped identity init (URL rewrite) does not abort batches
   * that are still filling in statuses for the current title.
   */
  const sourcePreferenceAbortRef = useRef<AbortController | null>(null);
  const playbackInitCleanupRef = useRef<(() => void) | null>(null);
  const recoveryProbeAbortRef = useRef<AbortController | null>(null);
  const sourceDiscoveryIdRef = useRef(0);
  const resumeEpisodeIndexRef = useRef<number | null>(null);
  const sourceChangeMediaAttemptRef = useRef<{
    attemptId: number;
    episodeIndex: number;
    sourceKey: string;
    expectedPlaybackUrl: string | null;
    manifestReady: boolean;
    mediaReady: boolean;
    mediaReadyHls: Hls | null;
    hls: Hls | null;
    automatic: boolean;
    mediaFinalized?: boolean;
  } | null>(null);
  const sourceSwitchAutomaticRef = useRef(false);
  const userManualSourcePinRef = useRef(false);
  const autoUpgradeUsedEpisodeRef = useRef<number | null>(null);
  const autoUpgradeFailedKeysRef = useRef<Set<string>>(new Set());
  const playbackStableStartAtRef = useRef(0);
  const currentPlaybackQualityRef = useRef<string | null>(null);
  const autoUpgradeRollbackAttemptIdRef = useRef<number | null>(null);
  const pendingAutoQualityUpgradeRef = useRef<PendingAutoQualityUpgrade | null>(
    null
  );
  const maybeTriggerAutoQualityUpgradeRef = useRef<(trigger: string) => void>(
    () => undefined
  );
  const rollbackPendingAutoQualityUpgradeRef = useRef<
    (reason: string) => boolean
  >(() => false);
  const clearPendingAutoQualityUpgrade = () => {
    const pending = pendingAutoQualityUpgradeRef.current;
    if (pending?.rollbackTimer != null) {
      clearTimeout(pending.rollbackTimer);
    }
    pendingAutoQualityUpgradeRef.current = null;
  };
  const resetAutoQualityUpgradeStateForScope = (clearManualPin: boolean) => {
    clearPendingAutoQualityUpgrade();
    autoUpgradeRollbackAttemptIdRef.current = null;
    autoUpgradeUsedEpisodeRef.current = null;
    autoUpgradeFailedKeysRef.current = new Set();
    playbackStableStartAtRef.current = 0;
    currentPlaybackQualityRef.current = null;
    if (clearManualPin) {
      userManualSourcePinRef.current = false;
    }
  };
  // 上次使用的音量与倍速（跨集、换源、刷新持久化，不保存静音状态）
  const lastVolumeRef = useRef<number>(readPlaybackVolumePreference());
  const lastPlaybackRateRef = useRef<number>(readPlaybackRatePreference());
  const applyingPersistedPlaybackRateRef = useRef<boolean>(false);

  // 按剧片头/片尾跳过配置与当前集运行态（仅多集剧集生效）
  const [introOutroConfig, setIntroOutroConfig] =
    useState<SeriesIntroOutroConfig | null>(null);
  const introOutroConfigRef = useRef<SeriesIntroOutroConfig | null>(null);
  const introSkipHandledEpisodeRef = useRef<number | null>(null);
  const introSkipSuppressedEpisodeRef = useRef<number | null>(null);
  const introSkipInitialResumeTimeRef = useRef<number | null>(null);
  const outroSkipCancelledEpisodeRef = useRef<number | null>(null);
  const outroCountdownStartedAtRef = useRef<number | null>(null);
  const introSkipUndoDismissTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const [introSkipUndoToast, setIntroSkipUndoToast] = useState<{
    fromTime: number;
    toTime: number;
    episodeIndex: number;
  } | null>(null);
  const [outroCountdownToast, setOutroCountdownToast] = useState<{
    remainingSeconds: number;
    nextEpisodeNumber: number;
    episodeIndex: number;
  } | null>(null);

  // 换源相关状态
  const [availableSources, setAvailableSources] = useState<SearchResult[]>([]);
  const [sourceSearchLoading, setSourceSearchLoading] = useState(false);
  const [sourceSearchError, setSourceSearchError] = useState<string | null>(
    null
  );

  // 优选和测速开关
  const [optimizationEnabled] = useState<boolean>(() =>
    readBooleanPreference(playbackPreferences[1])
  );

  // 保存优选时的测速结果，避免EpisodeSelector重复测速
  const [precomputedVideoInfo, setPrecomputedVideoInfoState] = useState<
    Map<string, SourceVideoInfo>
  >(new Map());
  const [precomputedSourceStatuses, setPrecomputedSourceStatusesState] =
    useState<Map<string, SourceStatus>>(new Map());
  const [sourceSelectionScores, setSourceSelectionScores] = useState<
    Map<string, SourceSelectionScore>
  >(new Map());
  const availableSourcesRef = useRef<SearchResult[]>([]);
  const precomputedVideoInfoRef = useLazyRef(
    () => new Map<string, SourceVideoInfo>()
  );
  const precomputedSourceStatusesRef = useLazyRef(
    () => new Map<string, SourceStatus>()
  );
  const sourceSelectionScoresRef = useLazyRef(
    () => new Map<string, SourceSelectionScore>()
  );
  const playbackStartupStartedAtRef = useRef<number | null>(null);
  const wasPlayingBeforeBackgroundRef = useRef(false);
  const startupFeedbackSentRef = useRef(false);
  const waitingRecoveryTimerRef = useRef<number | null>(null);
  const bufferedProgressRef = useRef<ReturnType<
    typeof createPlaybackBufferProgress
  > | null>(null);
  const playbackStarvationRef = useRef(createPlaybackStarvationState());
  const chronicStutterCooldownUntilRef = useRef(0);
  const chronicStutterPendingProbeRef = useRef<{
    currentThroughputBps: number | null;
    videoBitrateBps: number | null;
  } | null>(null);
  const preserveRecoveryScopeOnAlignedIndexShiftRef = useRef(false);
  const sourceChangeTimeoutTimerRef = useRef<number | null>(null);
  const sourceChangeAttemptIdRef = useRef(0);
  const lastPlaybackFailureFeedbackRef = useRef<{
    sourceKey: string;
    sessionError: string;
    reportedAt: number;
  } | null>(null);
  const progressiveSourceProbeTimerRef = useRef<number | null>(null);
  const progressiveSourceProbeAbortRef = useRef<AbortController | null>(null);
  const progressiveSourceProbeStableStartedAtRef = useRef(0);
  const progressiveSourceProbeAttemptedKeysRef = useLazyRef(
    () => new Set<string>()
  );
  const autoRecoveredSourceKeysRef = useLazyRef(() => new Set<string>());
  const authFailedSourceKeysRef = useLazyRef(() => new Set<string>());
  const probeCoordinatorRef = useLazyRef<PlaybackProbeCoordinator>(() =>
    createPlaybackProbeCoordinator({ maxBackgroundConcurrency: 1 })
  );
  const nextEpisodePrewarmRef = useLazyRef<NextEpisodePrewarmController>(() =>
    createNextEpisodePrewarmController()
  );
  const prewarmScheduledIdentityKeyRef = useRef<string | null>(null);
  const lastActiveHlsSourceKeyRef = useRef<string>('');
  const lastSameSourceHlsBwRef = useRef<{
    sourceKey: string;
    bandwidthEstimate: number;
  } | null>(null);
  const abortNextEpisodePrewarm = (reason: string) => {
    prewarmScheduledIdentityKeyRef.current = null;
    nextEpisodePrewarmRef.current.abortAndClear(reason);
  };
  const invalidatePrewarmUnlessTarget = (
    targetIdentity: NextEpisodePrewarmIdentity | null,
    reason: string
  ) => {
    const state = nextEpisodePrewarmRef.current.getState();
    if (state.status === 'idle') return;
    if (
      !targetIdentity ||
      !isSamePrewarmIdentity(state.identity, targetIdentity)
    ) {
      abortNextEpisodePrewarm(reason);
      return;
    }
    if (state.status === 'prewarming') {
      // Switching into the exact target episode while a slow seg0 download is
      // still in-flight: cancel the in-flight segment cleanly while preserving
      // already-downloaded manifests/ad-skip before startup critical window fires.
      nextEpisodePrewarmRef.current.freezeManifestsForTargetSwitch(
        targetIdentity
      );
    }
  };
  const isVideoNearBufferedEnd = (video?: HTMLVideoElement | null): boolean => {
    if (!video) return false;
    if (video.ended) return true;
    const duration = video.duration;
    const currentTime = video.currentTime;
    if (
      !Number.isFinite(duration) ||
      duration <= 0 ||
      !Number.isFinite(currentTime) ||
      currentTime < 0
    ) {
      return false;
    }
    const remaining = duration - currentTime;
    if (remaining <= 0.75) {
      return true;
    }
    const forwardBuffer = getForwardBufferSecondsFromVideo(video);
    return remaining <= 3 && currentTime + forwardBuffer >= duration - 0.75;
  };
  const setBufferingCriticalWindow = (active: boolean, reason?: string) => {
    const coordinator = probeCoordinatorRef.current;
    if (active) {
      // Only treat buffering/starvation as an active-playback preemption once
      // the current media epoch is ready; during episode/source startup transitions,
      // 'startup'/'switching' already gates background probes and must not wipe
      // the target episode's prewarm slot before CustomHlsJsLoader consumes it.
      if (
        !progressMediaEpochRef.current.ready ||
        sourceChangeMediaAttemptRef.current !== null
      ) {
        return;
      }
      if (!coordinator.isCriticalWindowActive('buffering')) {
        coordinator.enterCriticalWindow('buffering');
      }
      abortNextEpisodePrewarm(reason ?? 'buffering');
    } else if (coordinator.isCriticalWindowActive('buffering')) {
      coordinator.clearCriticalWindow('buffering');
    }
  };
  const waitForProbeCoordinatorBackgroundWindow = async (
    signal?: AbortSignal,
    shouldStopWaiting?: () => boolean
  ) => {
    const coordinator = probeCoordinatorRef.current;
    if (
      signal?.aborted ||
      shouldStopWaiting?.() ||
      !coordinator.isCriticalWindowActive()
    ) {
      return;
    }
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        unsubscribe();
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      const unsubscribe = coordinator.subscribe(() => {
        if (shouldStopWaiting?.() || !coordinator.isCriticalWindowActive()) {
          finish();
        }
      });
      if (signal) {
        if (signal.aborted) {
          finish();
          return;
        }
        signal.addEventListener('abort', finish, { once: true });
      }
      if (shouldStopWaiting?.() || !coordinator.isCriticalWindowActive()) {
        finish();
      }
    });
  };
  const [sessionFailedSourceKeys, setSessionFailedSourceKeys] = useState<
    Set<string>
  >(() => new Set());
  const syncSessionFailedSourceKeysFromState = (
    sessionState: PlaybackSessionState
  ) => {
    const merged = new Set<string>();
    sessionState.recoveredSourceKeys.forEach((key) => merged.add(key));
    sessionState.startup?.failedSourceKeys.forEach((key) => merged.add(key));
    setSessionFailedSourceKeys((prev) => {
      if (
        prev.size === merged.size &&
        Array.from(prev).every((key) => merged.has(key))
      ) {
        return prev;
      }
      return merged;
    });
  };
  const startupSelectionPendingFirstFrameRef = useRef(false);
  const startupMediaReadyRef = useRef(false);
  const syncProbeCoordinatorCriticalWindows = (
    sessionState: PlaybackSessionState
  ) => {
    const coordinator = probeCoordinatorRef.current;
    const startupSettled =
      startupMediaReadyRef.current ||
      sessionState.startup?.status === 'succeeded' ||
      sessionState.startup?.status === 'cancelled' ||
      sessionState.startup?.status === 'waiting-choice';
    const startupActive =
      !startupSettled &&
      ((sessionState.startup?.status === 'active' &&
        sessionState.startup.mode === 'play') ||
        startupSelectionPendingFirstFrameRef.current);
    if (!startupActive) {
      startupSelectionPendingFirstFrameRef.current = false;
    }
    if (startupActive) {
      if (!coordinator.isCriticalWindowActive('startup')) {
        coordinator.enterCriticalWindow('startup');
      }
    } else if (coordinator.isCriticalWindowActive('startup')) {
      coordinator.clearCriticalWindow('startup');
    }

    const switchingActive = Boolean(sessionState.sourceChangeInFlight);
    if (switchingActive) {
      if (!coordinator.isCriticalWindowActive('switching')) {
        coordinator.enterCriticalWindow('switching');
      }
    } else if (coordinator.isCriticalWindowActive('switching')) {
      coordinator.clearCriticalWindow('switching');
    }

    const seekingActive = sessionState.playbackIntent === 'seeking';
    if (seekingActive) {
      if (!coordinator.isCriticalWindowActive('seeking')) {
        coordinator.enterCriticalWindow('seeking');
      }
      abortNextEpisodePrewarm('seeking');
    } else if (coordinator.isCriticalWindowActive('seeking')) {
      coordinator.clearCriticalWindow('seeking');
    }

    const recoveryActive = Boolean(
      sessionState.stallEpisodeActive ||
        sessionState.recoveryInFlight !== null ||
        sessionState.deferredSourceRecovery?.probe
    );
    if (recoveryActive) {
      if (!coordinator.isCriticalWindowActive('recovery')) {
        coordinator.enterCriticalWindow('recovery');
      }
      abortNextEpisodePrewarm('recovery');
    } else if (coordinator.isCriticalWindowActive('recovery')) {
      coordinator.clearCriticalWindow('recovery');
    }
  };
  const playbackSessionStateRef = useLazyRef<PlaybackSessionState>(() =>
    createInitialPlaybackSessionState({
      badPoints:
        typeof window !== 'undefined'
          ? readPersistedPlaybackBadPoints(window.sessionStorage)
          : [],
      seekSettledAdSkipGuardMs: DEFAULT_SEEK_SETTLED_AD_SKIP_GUARD_MS,
    })
  );
  const systemSeekInFlightRef = useRef(false);
  /**
   * Stays true even after `RECOVERY_SEEK_SETTLE_*` clears `systemSeekInFlightRef`
   * until `video.seeked` arrives or a confirmed user seek takes ownership (D2).
   */
  const systemSeekResidualRef = useRef(false);
  const systemSeekTimeoutTimerRef = useRef<number | null>(null);
  const adSkipSeekInFlightWindowKeyRef = useRef<string | null>(null);
  const pendingUserSeekGestureUntilRef = useRef(0);
  const scrubberDragActiveRef = useRef(false);
  const scrubberPreviewTimeRef = useRef<number | null>(null);
  const scrubberControlCleanupRef = useRef<(() => void) | null>(null);
  const keySeekDebounceTimerRef = useRef<number | null>(null);
  const pendingKeySeekTargetRef = useRef<number | null>(null);
  const hlsThroughputRef = useRef<{
    recentFragmentBitrateBps: number | null;
    activeFragZeroBytes: boolean;
    activeFragSn: number | string | null;
    activeFrag: { stats?: { loaded?: number } } | null;
    empiricalBitrate: EmpiricalVideoBitrateState;
  }>({
    recentFragmentBitrateBps: null,
    activeFragZeroBytes: false,
    activeFragSn: null,
    activeFrag: null,
    empiricalBitrate: createEmpiricalVideoBitrateState(),
  });
  const activeMediaAttemptHandlersRef = useRef<{
    onTimeupdate: (video: HTMLVideoElement) => boolean;
    onPlaying: (video: HTMLVideoElement) => void;
    onUserSeek: () => void;
  } | null>(null);
  const mountHlsOnPlayerRef = useRef<
    ((player: any, url: string) => void) | null
  >(null);
  const inFlightPlayRecordsReadRef = useRef<{
    contentKey: string;
    episodeIndex: number;
    sessionId: number;
    promise: Promise<Record<string, any>>;
  } | null>(null);
  /** Set right before a programmatic pause so it is not treated as user pause. */
  const systemPausePendingRef = useRef(false);
  const hlsAutoSourceSwitchSessionRef = useRef<number | null>(null);
  const hlsRecoveryStateRef = useRef({
    stallCount: 0,
    stallWindowStartedAt: 0,
    stallWindowCount: 0,
    networkRecoveryAttempts: 0,
    mediaRecoveryAttempts: 0,
    lastErrorAt: 0,
    lastPlaybackTime: 0,
    lastProgressAt: 0,
    healthyWindowStartedAt: 0,
    healthyWindowStartedTime: 0,
    lastHealthyProgressAt: 0,
    lastRecoveryAction: 'ignore' as HlsRecoveryAction,
    lastRecoveryActionAt: 0,
    playbackSessionId: 0,
    userPausedAt: 0,
    userSeekingAt: 0,
    seekBufferGraceUntil: 0,
    manualInteractionUntil: 0,
    isSeeking: false,
  });
  // 折叠状态（仅在 lg 及以上屏幕有效）
  const [isEpisodeSelectorCollapsed, setIsEpisodeSelectorCollapsed] =
    useState(false);
  const syncPlayUrlParam = useCallback((key: string, value: string | null) => {
    if (typeof window === 'undefined') return;
    const nextUrl = new URL(window.location.href);
    if (value === null) {
      nextUrl.searchParams.delete(key);
    } else {
      nextUrl.searchParams.set(key, value);
    }
    if (nextUrl.toString() !== window.location.href) {
      window.history.replaceState({}, '', nextUrl.toString());
    }
  }, []);
  const [episodeSelectorTab, setEpisodeSelectorTabState] = useState<
    'episodes' | 'sources' | undefined
  >(() => {
    const tab = searchParams.get('tab');
    return tab === 'sources' || tab === 'episodes' ? tab : undefined;
  });
  const setEpisodeSelectorTab = useCallback(
    (tab: 'episodes' | 'sources' | undefined) => {
      setEpisodeSelectorTabState(tab);
      syncPlayUrlParam('tab', tab === 'sources' ? 'sources' : null);
    },
    [syncPlayUrlParam]
  );

  // 播放进度保存相关
  const saveIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const lastSaveTimeRef = useRef<number>(0);
  const lastSavedSnapshotRef = useRef<PlayRecordSaveSnapshot | null>(null);

  const progressSaveRequestIdRef = useRef(0);
  const appliedProgressSaveRequestIdRef = useRef(0);

  // 播放器时间：高频进度走 ref；调试 UI 由 PlaybackDebugPlayhead 秒级采样
  const currentPlayTimeRef = useRef(0);
  const [videoDuration, setVideoDuration] = useState<number>(0);
  const videoDurationRef = useRef(0);
  useEffect(() => {
    videoDurationRef.current = videoDuration;
  }, [videoDuration]);

  const publishPlayTimeForUi = (currentTime: number) => {
    const epoch = progressMediaEpochRef.current;
    // The element still belongs to the episode being left until the new one
    // reaches canplay. Do not republish that playhead onto the new episode.
    if (!epoch.ready) {
      return;
    }
    currentPlayTimeRef.current = resolveRememberedPlayhead({
      liveCurrentTime: currentTime,
      rememberedPlayhead: currentPlayTimeRef.current,
    });
  };

  const resetPublishedPlayTime = () => {
    currentPlayTimeRef.current = 0;
  };

  const castStatusRef = useRef<CastStatus>('idle');
  // 可撤销自动跳过提示（#36）：短时展示，一键恢复到窗口起点
  const [adSkipUndoToast, setAdSkipUndoToast] = useState<{
    windowKey: string;
    restoreTimeSeconds: number;
    dismissAfterMs: number;
  } | null>(null);
  /** R3 Recovery Disclosure bar — longer-lived than Ad Skip undo (#48). */
  const [autoSourceSwitchUndoToast, setAutoSourceSwitchUndoToast] = useState<{
    previousSourceKey: string;
    currentSourceKey: string;
    dismissAfterMs: number;
  } | null>(null);
  /** In-Player Failure State when the recovery ladder is exhausted (#48). */
  const [inPlayerFailure, setInPlayerFailure] = useState<{
    reason: 'recovery-exhausted' | 'source-unavailable-paused';
    deferred?: boolean;
  } | null>(null);
  const inPlayerFailureRef = useRef(inPlayerFailure);
  useEffect(() => {
    inPlayerFailureRef.current = inPlayerFailure;
  }, [inPlayerFailure]);
  const [missingEpisodePrompt, setMissingEpisodePrompt] =
    useState<MissingEpisodePromptState | null>(null);
  const [sourceSwitchProgress, setSourceSwitchProgress] = useState<{
    attempt: number;
    sourceName: string;
  } | null>(null);
  const [adSkipMarkFeedback, setAdSkipMarkFeedback] = useState<string | null>(
    null
  );
  const [networkSlowNotice, setNetworkSlowNotice] = useState<string | null>(
    null
  );
  const networkSlowNoticeTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const [deadSegmentUndoToast, setDeadSegmentUndoToast] = useState<{
    restoreTimeSeconds: number;
  } | null>(null);
  const deadSegmentUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const adSkipUndoDismissTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const autoSourceSwitchUndoDismissTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const adSkipMarkFeedbackTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const adSkipLoadGenerationRef = useRef(0);
  const lastLoadedAnalyzerAdSkipSignatureRef = useRef<string | null>(null);
  // 最近一次媒体播放列表原文：手动标记广告时吸附到结构块边界（#37）
  const latestMediaPlaylistRef = useRef<{
    content: string;
    url: string;
  } | null>(null);
  const adSkipUndoToastRef = useRef(adSkipUndoToast);
  const autoSourceSwitchUndoToastRef = useRef(autoSourceSwitchUndoToast);
  const adSkipMarkFeedbackRef = useRef(adSkipMarkFeedback);
  const handleMarkAdSkipRef = useRef<(() => void) | null>(null);
  const handleUndoAdSkipRef = useRef<(() => void) | null>(null);
  const handleUndoAutoSourceSwitchRef = useRef<(() => void) | null>(null);
  const syncingAdSkipPlayerChromeRef = useRef(false);

  const clearAdSkipUndoDismissTimer = () => {
    if (adSkipUndoDismissTimerRef.current) {
      clearTimeout(adSkipUndoDismissTimerRef.current);
      adSkipUndoDismissTimerRef.current = null;
    }
  };

  const clearAutoSourceSwitchUndoDismissTimer = () => {
    if (autoSourceSwitchUndoDismissTimerRef.current) {
      clearTimeout(autoSourceSwitchUndoDismissTimerRef.current);
      autoSourceSwitchUndoDismissTimerRef.current = null;
    }
  };

  function setPlayerUndoBarOpen(
    el: HTMLElement | undefined,
    open: boolean,
    options?: { restoreFocus?: boolean }
  ): boolean {
    if (!el) return false;
    el.classList.add('player-undo-bar');
    el.dataset.open = open ? 'true' : 'false';
    el.setAttribute('aria-hidden', open ? 'false' : 'true');
    if ('inert' in el) {
      (el as HTMLElement & { inert: boolean }).inert = !open;
    }
    const active = document.activeElement;
    const hadFocus = !open && active instanceof Node && el.contains(active);
    el.querySelectorAll<HTMLButtonElement>('button').forEach((button) => {
      button.tabIndex = open ? 0 : -1;
      button.disabled = !open;
    });
    if (hadFocus && active instanceof HTMLElement) {
      active.blur();
    }
    if (
      options?.restoreFocus !== false &&
      hadFocus &&
      isTvModeRef.current &&
      !syncingAdSkipPlayerChromeRef.current
    ) {
      focusTvPlayerEntry('any');
    }
    return hadFocus;
  }

  /** Sync mark control + undo/feedback layers inside ArtPlayer (fullscreen-safe). */
  const syncAdSkipPlayerChrome = () => {
    if (syncingAdSkipPlayerChromeRef.current) {
      return;
    }
    const art = artPlayerRef.current;
    if (!art) {
      return;
    }
    syncingAdSkipPlayerChromeRef.current = true;
    try {
      const undoToastVisible = Boolean(adSkipUndoToastRef.current);
      const autoSwitchUndoVisible = Boolean(
        autoSourceSwitchUndoToastRef.current
      );
      const showMark = shouldShowMarkAdControl({ undoToastVisible });
      const markEl = art.controls?.markAdSkip as HTMLElement | undefined;
      let restoreTvFocusDirection: 'from-below' | 'any' | null = null;
      if (markEl) {
        const active = document.activeElement;
        const hadFocus =
          !showMark && active instanceof Node && markEl.contains(active);
        markEl.style.display = showMark ? '' : 'none';
        if (hadFocus) {
          if (active instanceof HTMLElement) {
            active.blur();
          }
          restoreTvFocusDirection = 'from-below';
        }
      }
      const undoEl = art.layers?.adSkipUndo as HTMLElement | undefined;
      if (
        setPlayerUndoBarOpen(undoEl, undoToastVisible, { restoreFocus: false })
      ) {
        restoreTvFocusDirection = restoreTvFocusDirection || 'any';
      }
      const autoSwitchUndoEl = art.layers?.autoSourceSwitchUndo as
        | HTMLElement
        | undefined;
      if (
        setPlayerUndoBarOpen(autoSwitchUndoEl, autoSwitchUndoVisible, {
          restoreFocus: false,
        })
      ) {
        restoreTvFocusDirection = restoreTvFocusDirection || 'any';
      }
      const feedbackEl = art.layers?.adSkipMarkFeedback as
        | HTMLElement
        | undefined;
      if (feedbackEl) {
        const message = adSkipMarkFeedbackRef.current;
        const label = feedbackEl.querySelector('[data-ad-skip-feedback]');
        if (label) {
          label.textContent = message || '';
        }
        feedbackEl.style.display = message ? 'flex' : 'none';
      }
      if (restoreTvFocusDirection && isTvModeRef.current) {
        focusTvPlayerEntry(restoreTvFocusDirection);
      }
    } finally {
      syncingAdSkipPlayerChromeRef.current = false;
    }
  };

  const activateTvPlayerControl = (control: HTMLElement) => {
    tvPlayerConfirmInFlightRef.current = control;
    try {
      resolveTvPlayerActivationTarget(control).click();
    } finally {
      tvPlayerConfirmInFlightRef.current = null;
    }
    tvLastPlayerConfirmRef.current = { target: control, at: Date.now() };
  };

  const returnFromTvPlayer = () => {
    const art = artPlayerRef.current;
    if (!art) return false;
    if (art.setting?.show) {
      const back = (
        art.template.$player as HTMLElement
      ).querySelector<HTMLElement>(
        '.art-setting-panel.art-current .art-setting-item-back'
      );
      if (back) activateTvPlayerControl(back);
      else art.setting.show = false;
    } else if (art.fullscreenWeb) art.fullscreenWeb = false;
    else if (art.fullscreen) art.fullscreen = false;
    else return false;
    return true;
  };

  const syncTvPlayerControls = () => {
    const art = artPlayerRef.current;
    const player = art?.template?.$player as HTMLElement | undefined;
    if (!art || !player) return;

    const tvEnabled = isTvModeRef.current;
    // ArtPlayer moves the player to body for fullscreenWeb.
    if (tvEnabled) {
      player.dataset.tvMode = 'true';
      player.dataset.tvPlayerViewport = 'true';
      player.dataset.tvPrimary = 'true';
      player.tabIndex = 0;
      player.setAttribute('aria-label', '播放视口');
      art.controls.isHover = false;
    } else {
      delete player.dataset.tvMode;
      delete player.dataset.tvPlayerViewport;
      delete player.dataset.tvPrimary;
      player.removeAttribute('tabindex');
      player.removeAttribute('aria-label');
      player
        .querySelectorAll<HTMLElement>('[data-tv-player-setting]')
        .forEach((item) => {
          item.removeAttribute('tabindex');
          item.removeAttribute('role');
          delete item.dataset.tvPlayerSetting;
        });
    }
    const controls = player.querySelectorAll<HTMLElement>(
      '.art-controls .art-control:not(.art-control-time), .art-progress .art-control-progress'
    );

    controls.forEach((control) => {
      // Keep remote confirmation in the TV WebView using webpage fullscreen.
      if (control.classList.contains('art-control-fullscreen')) {
        control.style.display = tvEnabled ? 'none' : '';
        if (tvEnabled) {
          control.tabIndex = -1;
          control.removeAttribute('role');
          delete control.dataset.tvPlayerControl;
          return;
        }
      }
      if (!tvEnabled) {
        control.removeAttribute('tabindex');
        control.removeAttribute('role');
        delete control.dataset.tvPlayerControl;
        delete control.dataset.tvPrimary;
        return;
      }

      const isProgress = control.classList.contains('art-control-progress');
      control.tabIndex = 0;
      control.dataset.tvPlayerControl = 'true';
      control.setAttribute('role', isProgress ? 'slider' : 'button');

      if (isProgress) {
        const currentTime = Number(art.currentTime || 0);
        const duration = Number(art.duration || 0);
        control.setAttribute('aria-label', '播放进度');
        control.setAttribute('aria-valuemin', '0');
        control.setAttribute('aria-valuemax', String(Math.max(0, duration)));
        control.setAttribute(
          'aria-valuenow',
          String(Math.min(currentTime, Math.max(0, duration)))
        );
        control.setAttribute(
          'aria-valuetext',
          `${formatDebugPlaybackTime(currentTime)} / ${formatDebugPlaybackTime(
            duration
          )}`
        );
      } else if (control.classList.contains('art-control-playAndPause')) {
        control.setAttribute('aria-label', art.playing ? '暂停' : '播放');
        delete control.dataset.tvPrimary;
      }
    });

    if (player.dataset.tvPlayerFocusBound !== 'true') {
      player.dataset.tvPlayerFocusBound = 'true';
      const syncSettingsFocus = () => {
        if (!isTvModeRef.current || !art.setting.show) return;
        const panel = player.querySelector<HTMLElement>(
          '.art-setting-panel.art-current'
        );
        if (!panel) return;
        const items = panel.querySelectorAll<HTMLElement>('.art-setting-item');
        items.forEach((item) => {
          item.tabIndex = 0;
          item.dataset.tvPlayerSetting = 'true';
          item.setAttribute('role', 'button');
        });
        if (!panel.contains(document.activeElement)) {
          (
            panel.querySelector<HTMLElement>('.art-setting-item.art-current') ||
            panel.querySelector<HTMLElement>(
              '.art-setting-item:not(.art-setting-item-back)'
            )
          )?.focus();
        }
      };
      const onSetting = (show: boolean) => {
        if (!isTvModeRef.current) return;
        if (show) syncSettingsFocus();
        else if (document.activeElement?.closest('.art-settings')) {
          player.querySelector<HTMLElement>('.art-control-setting')?.focus();
        }
      };
      // ArtPlayer renders/caches its own submenu panels; only adapt their focus.
      const settingsObserver = new MutationObserver(syncSettingsFocus);
      const settings = player.querySelector('.art-settings');
      if (settings)
        settingsObserver.observe(settings, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class'],
        });
      art.on('setting', onSetting);
      const actionSelector =
        '[data-tv-player-control="true"], [data-tv-player-setting="true"]';
      const onClick = (event: MouseEvent) => {
        if (!isTvModeRef.current || event.detail !== 0) return;

        const eventControl = (event.target as HTMLElement).closest<HTMLElement>(
          actionSelector
        );
        if (tvPlayerConfirmInFlightRef.current === eventControl) return;

        const activeControl = (
          document.activeElement as HTMLElement | null
        )?.closest<HTMLElement>(actionSelector);
        const focusedControl =
          activeControl && player.contains(activeControl)
            ? activeControl
            : null;
        const recentConfirm = tvLastPlayerConfirmRef.current;

        if (
          focusedControl &&
          recentConfirm &&
          (recentConfirm.target === focusedControl ||
            (focusedControl.dataset.tvPlayerSetting === 'true' &&
              (recentConfirm.target.dataset.tvPlayerSetting === 'true' ||
                recentConfirm.target.classList.contains(
                  'art-control-setting'
                )))) &&
          Date.now() - recentConfirm.at < 500
        ) {
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }

        if (
          focusedControl?.getAttribute('role') === 'button' &&
          (eventControl !== focusedControl || event.target === focusedControl)
        ) {
          event.preventDefault();
          event.stopImmediatePropagation();
          focusedControl.focus();
          activateTvPlayerControl(focusedControl);
          return;
        }

        if (eventControl?.classList.contains('art-control-progress')) {
          event.preventDefault();
          event.stopPropagation();
        }
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if (!isTvModeRef.current) return;
        if (
          art.setting?.show &&
          (event.key === 'Enter' || isTvDirectionalKey(event.key))
        ) {
          event.preventDefault();
          event.stopPropagation();
          syncSettingsFocus();
          const items = Array.from(
            player.querySelectorAll<HTMLElement>(
              '.art-setting-panel.art-current .art-setting-item'
            )
          );
          const current = document.activeElement as HTMLElement;
          if (event.key === 'Enter' && items.includes(current)) {
            activateTvPlayerControl(current);
            syncSettingsFocus();
          } else {
            const direction =
              event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1;
            items[
              Math.max(
                0,
                Math.min(items.length - 1, items.indexOf(current) + direction)
              )
            ]?.focus();
          }
          return;
        }

        const focusedViewport =
          document.activeElement === player &&
          player.dataset.tvPlayerViewport === 'true';
        if (focusedViewport) {
          if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            art.controls.show = true;
            art.toggle?.();
            tvLastPlayerConfirmRef.current = { target: player, at: Date.now() };
            return;
          }
          if (!isTvDirectionalKey(event.key)) return;
          if (event.key === 'ArrowUp') {
            if (!art.fullscreen && !art.fullscreenWeb) {
              const exitTarget = resolveTvPlayerVerticalExitTarget(
                player,
                'ArrowUp',
                player
              );
              if (exitTarget) {
                event.preventDefault();
                event.stopPropagation();
                exitTarget.focus();
                scrollTvElementIntoViewSafely(exitTarget);
                return;
              }
            }
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          art.controls.show = true;
          const progressControl = player.querySelector<HTMLElement>(
            '.art-control-progress[data-tv-player-control="true"]'
          );
          const playControl = player.querySelector<HTMLElement>(
            '.art-control-playAndPause[data-tv-player-control="true"]'
          );
          const lastButton = isVisibleTvPlayerControl(
            player,
            tvLastPlayerButtonRef.current
          )
            ? tvLastPlayerButtonRef.current
            : null;
          const nextControl =
            event.key === 'ArrowDown'
              ? (isVisibleTvPlayerControl(player, progressControl)
                  ? progressControl
                  : null) ||
                lastButton ||
                playControl
              : lastButton ||
                (isVisibleTvPlayerControl(player, playControl)
                  ? playControl
                  : null) ||
                progressControl;
          nextControl?.focus();
          if (!art.fullscreen && !art.fullscreenWeb) {
            scrollTvPlayerViewportToCenter(player);
          }
          return;
        }

        const confirmTarget = resolveTvPlayerConfirmTarget({
          key: event.key,
          eventTarget: event.target,
          activeElement: document.activeElement,
        });
        if (confirmTarget) {
          event.preventDefault();
          event.stopPropagation();
          art.controls.show = true;
          activateTvPlayerControl(confirmTarget);
          return;
        }

        if (!isTvDirectionalKey(event.key)) return;

        const focusedElement = document.activeElement as HTMLElement | null;
        const currentElement =
          focusedElement && player.contains(focusedElement)
            ? focusedElement
            : (event.target as HTMLElement);
        const progress = currentElement.closest<HTMLElement>(
          '.art-control-progress[data-tv-player-control="true"]'
        );
        const current = currentElement.closest<HTMLElement>(
          '.art-controls [data-tv-player-control="true"]'
        );
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          if (!progress && !current) return;
          if (!art.fullscreen && !art.fullscreenWeb) {
            const shouldFocusViewport =
              event.key === 'ArrowUp' &&
              player.dataset.tvPlayerViewport === 'true' &&
              Boolean(progress || (!art.controls.show && current));
            if (shouldFocusViewport) {
              event.preventDefault();
              event.stopPropagation();
              player.focus();
              scrollTvPlayerViewportToCenter(player);
              return;
            }
            const shouldExitUp =
              event.key === 'ArrowUp' &&
              Boolean(progress || (!art.controls.show && current));
            const shouldExitDown =
              event.key === 'ArrowDown' &&
              Boolean(current || (!art.controls.show && progress));
            const exitOrigin = progress || current;
            const boundaryTarget =
              exitOrigin && (shouldExitUp || shouldExitDown)
                ? resolveTvPlayerVerticalExitTarget(
                    exitOrigin,
                    event.key,
                    player
                  )
                : null;
            if (boundaryTarget) {
              event.preventDefault();
              event.stopPropagation();
              boundaryTarget.focus();
              scrollTvElementIntoViewSafely(boundaryTarget);
              return;
            }
          }
          if (!art.controls.show) return;
          if (
            current &&
            event.key === 'ArrowDown' &&
            !art.fullscreen &&
            !art.fullscreenWeb
          )
            return;

          event.preventDefault();
          event.stopPropagation();
          const lastButton = tvLastPlayerButtonRef.current;
          const target =
            event.key === 'ArrowUp'
              ? player.querySelector<HTMLElement>('.art-control-progress')
              : lastButton &&
                player.contains(lastButton) &&
                lastButton.dataset.tvPlayerControl === 'true' &&
                !lastButton.hidden &&
                lastButton.style.display !== 'none'
              ? lastButton
              : player.querySelector<HTMLElement>('.art-control-playAndPause');
          target?.focus();
          return;
        }
        if (!art.controls.show) {
          if (!art.fullscreen && !art.fullscreenWeb && (progress || current)) {
            event.preventDefault();
            event.stopPropagation();
            art.controls.show = true;
            const wakeTarget = progress || current;
            wakeTarget?.focus();
            scrollTvElementIntoViewSafely(wakeTarget);
          }
          return;
        }
        if (progress) {
          event.preventDefault();
          event.stopPropagation();
          applyDebouncedKeyboardSeek(
            art,
            event.key === 'ArrowLeft' ? -10 : 10,
            true
          );
          art.controls.show = true;
          syncTvPlayerControls();
          return;
        }

        if (!current) return;

        const target = resolveTvPlayerHorizontalControlTarget({
          player,
          current,
          key: event.key,
        });
        if (!target) return;

        event.preventDefault();
        event.stopPropagation();
        art.controls.show = true;
        target.focus();
      };
      const onFocusIn = (event: FocusEvent) => {
        if (!isTvModeRef.current) return;

        const control = (event.target as HTMLElement).closest<HTMLElement>(
          '[data-tv-player-control="true"]'
        );
        if (!control) return;

        tvLastPlayerControlRef.current = control;
        if (control.getAttribute('role') === 'button') {
          tvLastPlayerButtonRef.current = control;
        }
        // Spatial navigation can focus an icon instead of its highlighted wrapper.
        if (event.target !== control) control.focus();
        art.controls.show = true;
      };
      const onFocusEscape = (event: FocusEvent) => {
        if (!isTvModeRef.current || !(event.target instanceof HTMLElement))
          return;
        if (document.querySelector('[aria-modal="true"]')) return;
        const target = event.target;
        const escapedMenu =
          art.setting?.show &&
          !target.closest('.art-settings, .art-control-setting');
        const escapedFullscreen =
          (art.fullscreenWeb || art.fullscreen) && !player.contains(target);
        if (!escapedMenu && !escapedFullscreen) return;
        event.stopPropagation();
        // Some TV browsers report Back only by moving focus out of the layer.
        if (art.setting?.show) {
          art.setting.show = false;
          player.querySelector<HTMLElement>('.art-control-setting')?.focus();
        } else returnFromTvPlayer();
      };

      player.addEventListener('click', onClick, true);
      player.addEventListener('keydown', onKeyDown);
      player.addEventListener('focusin', onFocusIn);
      document.addEventListener('focusin', onFocusEscape, true);
      tvPlayerControlCleanupRef.current = () => {
        settingsObserver.disconnect();
        art.off('setting', onSetting);
        player.removeEventListener('click', onClick, true);
        player.removeEventListener('keydown', onKeyDown);
        player.removeEventListener('focusin', onFocusIn);
        document.removeEventListener('focusin', onFocusEscape, true);
        delete player.dataset.tvPlayerFocusBound;
      };
    }
  };

  const clearTvPlayerControlBindings = () => {
    tvPlayerControlCleanupRef.current?.();
    tvPlayerControlCleanupRef.current = null;
  };

  const syncTvPlayerFullscreenFocus = () => {
    const art = artPlayerRef.current;
    const player = art?.template?.$player as HTMLElement | undefined;
    if (!art || !player) return;

    syncTvPlayerControls();
    const fullscreen = Boolean(art.fullscreen || art.fullscreenWeb);
    const wasFullscreen = tvPlayerWasFullscreenRef.current;
    tvPlayerWasFullscreenRef.current = fullscreen;
    if (!isTvModeRef.current || fullscreen === wasFullscreen) return;

    if (fullscreen) {
      const activeElement = document.activeElement as HTMLElement | null;
      if (
        activeElement &&
        activeElement !== document.body &&
        activeElement !== document.documentElement &&
        !player.contains(activeElement)
      ) {
        tvFullscreenOriginRef.current = activeElement;
      }
      const activeControl = activeElement?.closest<HTMLElement>(
        '[data-tv-player-control="true"]'
      );
      const target =
        (activeControl && player.contains(activeControl)
          ? activeControl
          : null) ||
        (tvLastPlayerControlRef.current?.isConnected
          ? tvLastPlayerControlRef.current
          : null) ||
        player.querySelector<HTMLElement>('.art-control-playAndPause');

      window.requestAnimationFrame(() => {
        art.controls.show = true;
        target?.focus();
      });
      return;
    }

    const origin =
      tvFullscreenOriginRef.current ||
      player.querySelector<HTMLElement>('.art-control-fullscreenWeb');
    tvFullscreenOriginRef.current = null;
    window.requestAnimationFrame(() => {
      if (origin?.isConnected) origin.focus();
    });
  };

  useEffect(() => {
    syncTvPlayerControls();
  }, [isTvMode]);

  /** Keep a DOM fallback because ArtPlayer notice can be unreliable on iOS. */
  const showNetworkSlowNotice = (
    message = CHRONIC_STUTTER_NETWORK_SLOW_MESSAGE
  ) => {
    if (networkSlowNoticeTimerRef.current) {
      clearTimeout(networkSlowNoticeTimerRef.current);
      networkSlowNoticeTimerRef.current = null;
    }
    setNetworkSlowNotice(message);
    networkSlowNoticeTimerRef.current = setTimeout(() => {
      setNetworkSlowNotice(null);
      networkSlowNoticeTimerRef.current = null;
    }, 6000);
  };

  const clearDeadSegmentUndoToast = () => {
    if (deadSegmentUndoTimerRef.current) {
      clearTimeout(deadSegmentUndoTimerRef.current);
      deadSegmentUndoTimerRef.current = null;
    }
    setDeadSegmentUndoToast(null);
  };

  const showDeadSegmentUndoToast = (restoreTimeSeconds: number) => {
    clearDeadSegmentUndoToast();
    setDeadSegmentUndoToast({ restoreTimeSeconds });
    deadSegmentUndoTimerRef.current = setTimeout(() => {
      setDeadSegmentUndoToast(null);
      deadSegmentUndoTimerRef.current = null;
    }, 6000);
  };

  const handleUndoDeadSegmentSkip = () => {
    const toast = deadSegmentUndoToast;
    clearDeadSegmentUndoToast();
    const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
    if (!toast || !video) return;
    armSystemSeekInFlight();
    video.currentTime = Math.max(0, toast.restoreTimeSeconds);
    hlsRecoveryStateRef.current.lastPlaybackTime = video.currentTime;
    const hls = video.hls as
      | { startLoad?: (startPosition?: number) => void }
      | undefined;
    hls?.startLoad?.(video.currentTime);
    if (playbackSessionStateRef.current.playbackIntent !== 'user-paused') {
      void video.play().catch(() => undefined);
    }
  };

  const showAdSkipMarkFeedback = (message: string) => {
    const art = artPlayerRef.current;
    if (art?.notice) {
      art.notice.show = message;
    }
    setAdSkipMarkFeedback(message);
    if (adSkipMarkFeedbackTimerRef.current) {
      clearTimeout(adSkipMarkFeedbackTimerRef.current);
    }
    adSkipMarkFeedbackTimerRef.current = setTimeout(() => {
      setAdSkipMarkFeedback((current) =>
        current === message ? null : current
      );
      adSkipMarkFeedbackTimerRef.current = null;
    }, 2800);
  };

  useEffect(() => {
    return () => {
      clearAdSkipUndoDismissTimer();
      clearAutoSourceSwitchUndoDismissTimer();
      if (adSkipMarkFeedbackTimerRef.current) {
        clearTimeout(adSkipMarkFeedbackTimerRef.current);
        adSkipMarkFeedbackTimerRef.current = null;
      }
      if (networkSlowNoticeTimerRef.current) {
        clearTimeout(networkSlowNoticeTimerRef.current);
        networkSlowNoticeTimerRef.current = null;
      }
      if (deadSegmentUndoTimerRef.current) {
        clearTimeout(deadSegmentUndoTimerRef.current);
        deadSegmentUndoTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    adSkipUndoToastRef.current = adSkipUndoToast;
    syncAdSkipPlayerChrome();
  }, [adSkipUndoToast]);

  useEffect(() => {
    autoSourceSwitchUndoToastRef.current = autoSourceSwitchUndoToast;
    syncAdSkipPlayerChrome();
  }, [autoSourceSwitchUndoToast]);

  useEffect(() => {
    adSkipMarkFeedbackRef.current = adSkipMarkFeedback;
    syncAdSkipPlayerChrome();
  }, [adSkipMarkFeedback]);

  const artPlayerRef = useRef<any>(null);
  const artRef = useRef<HTMLDivElement | null>(null);
  const tvLastPlayerControlRef = useRef<HTMLElement | null>(null);
  const tvLastPlayerButtonRef = useRef<HTMLElement | null>(null);
  const tvFullscreenOriginRef = useRef<HTMLElement | null>(null);
  const tvPlayerWasFullscreenRef = useRef(false);
  const tvPlayerControlCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    isVideoLoadingRef.current = isVideoLoading;
  }, [isVideoLoading]);

  useEffect(() => {
    availableSourcesRef.current = availableSources;
  }, [availableSources]);

  const setPrecomputedVideoInfo = (info: Map<string, SourceVideoInfo>) => {
    precomputedVideoInfoRef.current = info;
    setPrecomputedVideoInfoState(info);
  };

  const setPrecomputedSourceStatuses = (
    statuses: Map<string, SourceStatus>
  ) => {
    precomputedSourceStatusesRef.current = statuses;
    setPrecomputedSourceStatusesState(statuses);
  };

  const setCurrentEpisodeIndex = (index: number) => {
    if (index !== currentEpisodeIndexRef.current) {
      resetAutoQualityUpgradeStateForScope(true);
      sourcePreferenceGenerationRef.current += 1;
      sourcePreferenceAbortRef.current?.abort();
      const ranks = new Map<string, SourceStatus>();
      precomputedSourceStatusesRef.current.forEach((status, key) => {
        if (status.rankScore != null) {
          ranks.set(
            key,
            createSourceStatus('idle', {
              rankScore: status.rankScore,
              rankingSource: status.rankingSource,
            })
          );
        }
      });
      setPrecomputedSourceStatuses(ranks);
      setPrecomputedVideoInfo(new Map());
      updateSourceSelectionScores(
        availableSourcesRef.current,
        ranks,
        new Map(),
        index
      );
    }
    setCurrentEpisodeIndexState(index);
  };

  useEffect(() => {
    sourceSelectionScoresRef.current = sourceSelectionScores;
  }, [sourceSelectionScores]);

  useEffect(() => {
    const preserveRecoveryScope =
      preserveRecoveryScopeOnAlignedIndexShiftRef.current;
    preserveRecoveryScopeOnAlignedIndexShiftRef.current = false;
    if (!preserveRecoveryScope) {
      const nextLedgers = clearAttemptedLedgersOnEpisodeChange({
        autoRecoveryAttempted: autoRecoveredSourceKeysRef.current,
        probeSchedulingAttempted:
          progressiveSourceProbeAttemptedKeysRef.current,
      });
      autoRecoveredSourceKeysRef.current = nextLedgers.autoRecoveryAttempted;
      progressiveSourceProbeAttemptedKeysRef.current =
        nextLedgers.probeSchedulingAttempted;
      authFailedSourceKeysRef.current = new Set();
    }
    dispatchPlaybackSessionEvent({
      type: 'episode.syncScope',
      episodeIndex: currentEpisodeIndex,
      resetRecoveredSources: !preserveRecoveryScope,
    });
    resetProgressiveSourceProbeStability();
  }, [currentEpisodeIndex]);

  useEffect(() => {
    const reporter = playbackAttemptReporterRef.current;
    const quality = playbackQualityRef.current;
    const qoe = playbackQoeRef.current;
    const onVisibility = () => {
      const hidden = document.visibilityState === 'hidden';
      if (hidden) {
        qoe.suspend();
        playbackStarvationRef.current =
          resetPlaybackStarvationForVisibilityHidden(
            playbackStarvationRef.current,
            Date.now()
          );
        setBufferingCriticalWindow(false);
        abortNextEpisodePrewarm('page-hidden');
      }
      quality.setHidden(hidden);
      dispatchPlaybackSessionEvent({
        type: 'startup.activity',
        nowMs: performance.now(),
        hidden,
      });
    };
    const onPageHide = (event: PageTransitionEvent) => {
      setBufferingCriticalWindow(false);
      abortNextEpisodePrewarm('pagehide');
      if (event.persisted) quality.setHidden(true);
      else {
        qoe.finish();
        quality.finish('abandoned');
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      dispatchPlaybackSessionEvent({
        type: 'startup.cancel',
        nowMs: performance.now(),
      });
      if (startupTimerRef.current != null)
        clearTimeout(startupTimerRef.current);
      qoe.finish();
      quality.finish('abandoned');
      qualityFrameCleanupRef.current?.();
      const ended = reporter.endAttempt('leave');
      if (!ended || !playbackDebugEnabledRef.current) {
        return;
      }
      void fetch('/api/playback-debug', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: ended.sessionId,
          eventType: ended.eventType,
          sourceKey: ended.sourceKey ?? null,
          sourceChangeAttemptId: ended.sourceChangeAttemptId,
          contentKey: ended.contentKey ?? null,
          episodeIndex: ended.episodeIndex ?? null,
          runtime: ended.runtime ?? null,
          details: {
            message: 'Playback attempt ended on leave',
            ...ended.details,
          },
          userAgent: summarizeUserAgent(
            typeof navigator !== 'undefined' ? navigator.userAgent : null
          ),
        }),
        keepalive: true,
      }).catch(() => undefined);
    };
  }, []);

  // -----------------------------------------------------------------------------
  // 工具函数（Utils）
  // -----------------------------------------------------------------------------

  const getCurrentSourceKey = () =>
    getSourceIdentityKey(currentSourceRef.current, currentIdRef.current);

  const stampUserSeekGesture = (durationMs = 1500) => {
    pendingUserSeekGestureUntilRef.current = Math.max(
      pendingUserSeekGestureUntilRef.current,
      Date.now() + durationMs
    );
  };

  const clearKeySeekDebounce = () => {
    if (
      typeof window !== 'undefined' &&
      keySeekDebounceTimerRef.current !== null
    ) {
      window.clearTimeout(keySeekDebounceTimerRef.current);
      keySeekDebounceTimerRef.current = null;
    }
    pendingKeySeekTargetRef.current = null;
  };

  const applyDebouncedKeyboardSeek = (
    art: any,
    deltaSeconds: number,
    useTvClamp = false
  ) => {
    if (!art) return;
    stampUserSeekGesture(1500);
    const duration = Number(art.duration || 0);
    const baseTime =
      pendingKeySeekTargetRef.current != null
        ? pendingKeySeekTargetRef.current
        : Number(art.currentTime || 0);
    const nextTime = useTvClamp
      ? getTvSeekTime(baseTime, duration, deltaSeconds)
      : Math.max(
          0,
          duration > 0
            ? Math.min(duration, baseTime + deltaSeconds)
            : baseTime + deltaSeconds
        );
    const hasPendingWindow = keySeekDebounceTimerRef.current !== null;
    if (!hasPendingWindow) {
      pendingKeySeekTargetRef.current = nextTime;
      art.currentTime = nextTime;
      if (typeof window !== 'undefined') {
        keySeekDebounceTimerRef.current = window.setTimeout(() => {
          keySeekDebounceTimerRef.current = null;
          const pendingTarget = pendingKeySeekTargetRef.current;
          pendingKeySeekTargetRef.current = null;
          if (
            pendingTarget != null &&
            artPlayerRef.current === art &&
            Math.abs((art.currentTime || 0) - pendingTarget) > 0.05
          ) {
            stampUserSeekGesture(1500);
            art.currentTime = pendingTarget;
          }
        }, KEY_SEEK_DEBOUNCE_MS);
      }
      return;
    }
    pendingKeySeekTargetRef.current = nextTime;
    if (
      typeof window !== 'undefined' &&
      keySeekDebounceTimerRef.current !== null
    ) {
      window.clearTimeout(keySeekDebounceTimerRef.current);
      keySeekDebounceTimerRef.current = window.setTimeout(() => {
        keySeekDebounceTimerRef.current = null;
        const pendingTarget = pendingKeySeekTargetRef.current;
        pendingKeySeekTargetRef.current = null;
        if (pendingTarget != null && artPlayerRef.current === art) {
          stampUserSeekGesture(1500);
          art.currentTime = pendingTarget;
        }
      }, KEY_SEEK_DEBOUNCE_MS);
    }
  };

  const clearSystemSeekInFlight = (options?: { keepResidual?: boolean }) => {
    systemSeekInFlightRef.current = false;
    if (!options?.keepResidual) {
      systemSeekResidualRef.current = false;
    }
    adSkipSeekInFlightWindowKeyRef.current = null;
    if (
      typeof window !== 'undefined' &&
      systemSeekTimeoutTimerRef.current !== null
    ) {
      window.clearTimeout(systemSeekTimeoutTimerRef.current);
      systemSeekTimeoutTimerRef.current = null;
    }
  };

  const armSystemSeekInFlight = (options?: {
    trackRecoveryTimeout?: boolean;
    kind?: 'R1' | 'R2' | 'resume';
  }) => {
    systemSeekInFlightRef.current = true;
    systemSeekResidualRef.current = true;
    if (
      typeof window !== 'undefined' &&
      systemSeekTimeoutTimerRef.current !== null
    ) {
      window.clearTimeout(systemSeekTimeoutTimerRef.current);
      systemSeekTimeoutTimerRef.current = null;
    }
    if (!options?.trackRecoveryTimeout || typeof window === 'undefined') {
      return;
    }
    const timeoutSessionId = hlsRecoveryStateRef.current.playbackSessionId;
    const timeoutKind = options.kind;
    const seekStartedAtMs = Date.now();
    const scheduleSeekSettleCheck = (delayMs: number) => {
      systemSeekTimeoutTimerRef.current = window.setTimeout(() => {
        systemSeekTimeoutTimerRef.current = null;
        if (
          hlsRecoveryStateRef.current.playbackSessionId !== timeoutSessionId
        ) {
          return;
        }
        const inFlight = playbackSessionStateRef.current.recoveryInFlight;
        if (inFlight !== 'R1' && inFlight !== 'R2' && inFlight !== 'resume') {
          systemSeekInFlightRef.current = false;
          return;
        }
        const throughput = hlsThroughputRef.current;
        const activeFragLoaded = throughput.activeFrag?.stats?.loaded ?? 0;
        const hasActiveFragProgress = Boolean(
          throughput.activeFrag
            ? activeFragLoaded > 0
            : !throughput.activeFragZeroBytes && throughput.activeFragSn != null
        );
        const deadline = resolveRecoverySeekSettleDeadlineMs({
          startedAtMs: seekStartedAtMs,
          nowMs: Date.now(),
          hasActiveFragProgress,
        });
        if (!deadline.expired && deadline.remainingMs > 0) {
          scheduleSeekSettleCheck(deadline.remainingMs);
          return;
        }
        // Keep `systemSeekResidualRef` true until `video.seeked` arrives or
        // a confirmed user seek takes ownership (D2).
        systemSeekInFlightRef.current = false;
        const timeoutResult = dispatchPlaybackSessionEvent({
          type: 'recovery.seekTimeout',
          kind: timeoutKind,
          snapshot: getCurrentVideoSnapshot(),
          nowMs: Date.now(),
        });
        const switchEffect = timeoutResult.effects.find(
          (
            effect
          ): effect is Extract<
            PlaybackSessionEffect,
            { type: 'switchSource' }
          > => effect.type === 'switchSource'
        );
        if (switchEffect) {
          void runAutoRecoverySourceSwitch(
            switchEffect,
            '恢复定位超时，自动切换播放源'
          );
        }
      }, delayMs);
    };
    scheduleSeekSettleCheck(RECOVERY_SEEK_SETTLE_TTFB_TIMEOUT_MS);
  };

  const rememberCurrentPlaybackBadPoint = (
    timeSeconds: number,
    sourceKey: string | null = getCurrentSourceKey()
  ) => {
    const result = dispatchPlaybackSessionEvent({
      type: 'badPoints.remember',
      sourceKey,
      timeSeconds,
      nowMs: Date.now(),
    });
    return result.state.badPoints;
  };

  const getRememberedPlayheadSeconds = () =>
    episodeMetadataPendingRef.current
      ? 0
      : Math.max(
          currentPlayTimeRef.current || 0,
          hlsRecoveryStateRef.current.lastPlaybackTime || 0
        );

  const getCurrentVideoSnapshot = (): VideoSnapshot => {
    const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
    const liveTime = episodeMetadataPendingRef.current
      ? 0
      : typeof video?.currentTime === 'number'
      ? video.currentTime
      : artPlayerRef.current?.currentTime || 0;
    // Same-source reload/remount can briefly report 0; keep the last known
    // mid-playback playhead so R3 auto-switch / restart-load do not seed from 0.
    const currentTime = resolveRememberedPlayhead({
      liveCurrentTime: liveTime,
      rememberedPlayhead: getRememberedPlayheadSeconds(),
    });
    const hlsController =
      (artPlayerRef.current?.video as { hls?: unknown } | undefined)?.hls ||
      artPlayerRef.current?.hls ||
      null;
    return {
      currentTime,
      duration:
        typeof video?.duration === 'number' && Number.isFinite(video.duration)
          ? video.duration
          : null,
      readyState:
        typeof video?.readyState === 'number' ? video.readyState : null,
      networkState:
        typeof video?.networkState === 'number' ? video.networkState : null,
      paused: typeof video?.paused === 'boolean' ? video.paused : null,
      ended: typeof video?.ended === 'boolean' ? video.ended : null,
      playbackUrl: preferLogicalPlaybackUrl(
        videoUrlRef.current,
        video?.src,
        video?.currentSrc
      ),
      nearbySegmentDurationSeconds: getNearbyHlsSegmentDurationSeconds(
        hlsController as Parameters<
          typeof getNearbyHlsSegmentDurationSeconds
        >[0],
        currentTime
      ),
    };
  };

  const getForwardBufferSecondsFromVideo = (video: HTMLVideoElement) => {
    const buffered = video.buffered;
    if (!buffered || typeof buffered.length !== 'number') {
      return 0;
    }
    const ranges = Array.from({ length: buffered.length }, (_, index) => ({
      start: buffered.start(index),
      end: buffered.end(index),
    }));
    return getForwardBufferSeconds(video.currentTime || 0, ranges);
  };

  /**
   * Samples whether the current source is feeding too slowly to keep realtime
   * playback. Returns the evidence once per threshold crossing. Hard stalls
   * continue through the existing waiting / HLS error path.
   */
  const consumePlaybackStarvation = (video: HTMLVideoElement) => {
    if (
      document.visibilityState === 'hidden' ||
      !isPlaybackRecoverySessionAuthorityEnabled()
    ) {
      return null;
    }
    const hls = video.hls as
      | {
          currentLevel?: number;
          levels?: Array<{ bitrate?: number; averageBitrate?: number }>;
        }
      | undefined;
    const currentLevelIndex =
      typeof hls?.currentLevel === 'number' && hls.currentLevel >= 0
        ? hls.currentLevel
        : -1;
    const activeLevel =
      currentLevelIndex >= 0 ? hls?.levels?.[currentLevelIndex] : undefined;
    const manifestBitrateBps =
      activeLevel?.averageBitrate || activeLevel?.bitrate || null;
    const throughput = hlsThroughputRef.current;
    const videoBitrateBps =
      manifestBitrateBps ??
      getEmpiricalVideoBitrateBps(throughput.empiricalBitrate);
    const activeFragZeroBytes = throughput.activeFrag
      ? (throughput.activeFrag.stats?.loaded ?? 0) === 0
      : throughput.activeFragZeroBytes;
    const activeFragInFlight = Boolean(
      throughput.activeFrag || throughput.activeFragZeroBytes
    );
    const effectiveSeeking = resolveHlsRecoveryIsSeeking({
      authorityMode: getPlaybackIntentAuthorityMode(),
      sessionPlaybackIntent: playbackSessionStateRef.current.playbackIntent,
      legacyIsSeeking: hlsRecoveryStateRef.current.isSeeking,
      videoSeeking: video.seeking,
    });
    const forwardBufferSeconds = getForwardBufferSecondsFromVideo(video);
    const sample = samplePlaybackStarvation(playbackStarvationRef.current, {
      nowMs: Date.now(),
      currentTime: video.currentTime || 0,
      forwardBufferSeconds,
      playbackRate: video.playbackRate,
      paused: video.paused,
      seeking: effectiveSeeking,
      ended: video.ended,
      isWaiting:
        video.readyState < 3 &&
        !video.paused &&
        !effectiveSeeking &&
        !video.ended,
      throughputGate: {
        recentFragmentBitrateBps: throughput.recentFragmentBitrateBps,
        videoBitrateBps,
        activeFragZeroBytes,
        activeFragInFlight,
        r2AttemptedInEpisode:
          playbackSessionStateRef.current.r2AttemptCount > 0,
      },
    });
    playbackStarvationRef.current = sample.state;
    if (
      !isVideoNearBufferedEnd(video) &&
      (sample.state.runwayStarvingSinceMs !== null || sample.starved)
    ) {
      setBufferingCriticalWindow(true, 'runway-starving');
    } else {
      setBufferingCriticalWindow(false);
    }
    if (!sample.starved) {
      return null;
    }
    playbackStarvationRef.current = createPlaybackStarvationState();
    return {
      reason: sample.reason,
      isChronicStutter: Boolean(sample.isChronicStutter),
      ewmaFragmentBitrateBps: sample.ewmaFragmentBitrateBps ?? null,
      videoBitrateBps,
      rebufferCount20s: sample.state.rebufferTimesMs.length,
      longWaitCount60s: sample.state.longWaitTimesMs.length,
      forwardBufferSeconds,
    };
  };

  const buildPlaybackSessionSourceStatuses = (
    sources: SearchResult[],
    episodeIndex = currentEpisodeIndexRef.current
  ) => {
    const statuses = new Map(
      episodeIndex === currentEpisodeIndexRef.current
        ? precomputedSourceStatusesRef.current
        : []
    );
    sources.forEach((source) => {
      const sourceKey = getSourceIdentityKey(source.source, source.id);
      const rememberedStatus = getRememberedSourceStatusForSource(
        sourceKey,
        source.episodes || [],
        episodeIndex
      );
      const cached = statuses.get(sourceKey);
      const status = resolveSourceStatusEvidence(
        cached?.kind === 'idle' && rememberedStatus
          ? {
              ...rememberedStatus,
              rankScore: cached.rankScore,
              rankingSource: cached.rankingSource,
            }
          : cached,
        rememberedStatus
      );
      if (status) {
        statuses.set(sourceKey, status);
      }
    });
    return statuses;
  };

  const getPlaybackContentKey = () =>
    buildWatchProgressContentKey({
      title: videoTitleRef.current || searchTitleRef.current || '',
      year: videoYearRef.current || '',
    });

  const settleSystemRecoverySeekIfNeeded = () => {
    if (!isPlaybackRecoverySessionAuthorityEnabled()) {
      return;
    }
    const inFlight = playbackSessionStateRef.current.recoveryInFlight;
    if (inFlight === 'R1' || inFlight === 'R2') {
      dispatchPlaybackSessionEvent({
        type: 'recovery.effectSettled',
        kind: inFlight,
        nowMs: Date.now(),
      });
      // Defense in depth: if anything still parks on resume after R2, clear it
      // in the same seeked tick (a second seeked will not fire).
      if (playbackSessionStateRef.current.recoveryInFlight === 'resume') {
        dispatchPlaybackSessionEvent({
          type: 'recovery.effectSettled',
          kind: 'resume',
          nowMs: Date.now(),
        });
      }
      return;
    }
    if (
      inFlight === 'resume' ||
      playbackSessionStateRef.current.recoveryResumeTime != null
    ) {
      dispatchPlaybackSessionEvent({
        type: 'recovery.effectSettled',
        kind: 'resume',
        nowMs: Date.now(),
      });
    }
  };

  const applySessionRecoveryResumeTime = (
    resumeTime: number,
    kind: 'R1' | 'R2' | 'resume' = 'resume'
  ) => {
    resumeTimeRef.current = resumeTime;
    resumeEpisodeIndexRef.current = currentEpisodeIndexRef.current;
    sourceSwitchSavePendingRef.current = true;
    const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
    if (video && Number.isFinite(resumeTime) && resumeTime > 0) {
      armSystemSeekInFlight({ trackRecoveryTimeout: true, kind });
      video.currentTime = resumeTime;
    }
  };

  const applySessionSameSourceRecover = (
    effect: Extract<PlaybackSessionEffect, { type: 'sameSourceRecover' }>
  ) => {
    const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
    const hls = video?.hls as
      | {
          startLoad?: (startPosition?: number) => void;
          recoverMediaError?: () => void;
        }
      | undefined;

    let seeksPlayhead = false;
    applySameSourceRecoverAction(effect.action, effect.targetTime, {
      nudgePlayback: (targetTime) => {
        if (!video) {
          return;
        }
        if (targetTime != null) {
          armSystemSeekInFlight({
            trackRecoveryTimeout: true,
            kind: effect.stage,
          });
          seeksPlayhead = true;
          video.currentTime = targetTime;
        } else {
          seeksPlayhead = tryNudgePlayback(video, effect.stage);
        }
        void video.play().catch(() => undefined);
      },
      restartLoad: () => {
        hlsRecoveryStateRef.current.networkRecoveryAttempts += 1;
        const startPosition = resolveHlsRestartLoadPosition({
          liveCurrentTime: video?.currentTime,
          rememberedPlayhead:
            effect.targetTime ?? getRememberedPlayheadSeconds(),
        });
        hls?.startLoad?.(startPosition);
        void video?.play().catch(() => undefined);
      },
      recoverMedia: () => {
        hlsRecoveryStateRef.current.mediaRecoveryAttempts += 1;
        hls?.recoverMediaError?.();
        void video?.play().catch(() => undefined);
      },
      resumePlayback: (targetTime) => {
        if (video && targetTime != null) {
          armSystemSeekInFlight({
            trackRecoveryTimeout: true,
            kind: effect.stage,
          });
          seeksPlayhead = true;
          video.currentTime = targetTime;
        } else if (video) {
          seeksPlayhead = tryNudgePlayback(video, effect.stage);
        }
        void video?.play().catch(() => undefined);
      },
      escapeBadPoint: (targetTime) => {
        // Exp 1A/1B: Reset starvation clock, seek playhead FIRST, then call
        // hls.startLoad(target) on a microtask so hls.js loads from target.
        playbackStarvationRef.current = resetPlaybackStarvationForR2Seek();
        seeksPlayhead = true;
        applySessionRecoveryResumeTime(targetTime, 'R2');
        const capturedVideo = video;
        const capturedHls = hls;
        void Promise.resolve().then(() => {
          if (
            capturedVideo &&
            capturedHls &&
            artPlayerRef.current?.video === capturedVideo &&
            capturedVideo.hls === capturedHls
          ) {
            capturedHls.startLoad?.(targetTime);
          }
        });
      },
    });

    // Seek-based R1/R2 stays in-flight until system seek settles (Ad Skip mutex).
    // Non-seek actions settle immediately so the ladder can continue.
    if (!seeksPlayhead) {
      dispatchPlaybackSessionEvent({
        type: 'recovery.effectSettled',
        kind: effect.stage,
        nowMs: Date.now(),
      });
    }
  };

  const resolveAdSkipWindowByKey = (
    windowKey: string
  ): HlsAdSkipWindow | undefined =>
    playbackSessionStateRef.current.adSkipWindows.find(
      (window) => getHlsAdSkipWindowKey(window) === windowKey
    );

  /** Apply the shared seek-based Ad Skip Window on every hls.js platform. */
  const applyAdSkipSystemSeek = (input: {
    targetTime: number;
    windowKey: string;
    platform: string;
    reason: 'skip' | 'restore';
  }) => {
    const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
    if (!video) {
      return;
    }
    const fromTime = video.currentTime || 0;
    const skippedWindow = resolveAdSkipWindowByKey(input.windowKey);
    let purgedBadPointCount = 0;

    // iOS-only symptom, but purging ad-window Bad Points is safe on all runtimes.
    if (input.reason === 'skip' && skippedWindow) {
      const beforeCount = playbackSessionStateRef.current.badPoints.length;
      const purgeResult = dispatchPlaybackSessionEvent({
        type: 'badPoints.purgeOverlap',
        startTimeSeconds: skippedWindow.startTimeSeconds,
        endTimeSeconds: skippedWindow.endTimeSeconds,
        sourceKey: getCurrentSourceKey(),
      });
      purgedBadPointCount = beforeCount - purgeResult.state.badPoints.length;
    }

    armSystemSeekInFlight();
    adSkipSeekInFlightWindowKeyRef.current =
      input.reason === 'skip' ? input.windowKey : null;
    video.currentTime = input.targetTime;
    hlsRecoveryStateRef.current.lastPlaybackTime = input.targetTime;
    clearWaitingRecoveryTimer();

    if (playbackSessionStateRef.current.playbackIntent !== 'user-paused') {
      void video.play().catch(() => undefined);
    }

    emitPlaybackDebugLog(
      input.reason === 'restore' ? 'adSkip.restored' : 'adSkip.completed',
      input.reason === 'restore'
        ? '已恢复广告跳过前的播放位置'
        : '已通过 seek 跳过广告时间窗',
      {
        windowKey: input.windowKey,
        fromTime: Number(fromTime.toFixed(2)),
        targetTime: Number(input.targetTime.toFixed(2)),
        platform: input.platform,
        resumedPlay:
          playbackSessionStateRef.current.playbackIntent !== 'user-paused',
        purgedBadPointCount,
      },
      {
        playbackUrl: videoUrlRef.current,
      }
    );
  };

  const persistAdSkipWindowConfirmation = (
    window: Pick<
      HlsAdSkipWindow,
      | 'startTimeSeconds'
      | 'endTimeSeconds'
      | 'ruleId'
      | 'scopeSource'
      | 'scopeId'
      | 'scopeEpisodeIndex'
    >,
    kind: 'confirm' | 'undo'
  ) => {
    const source = currentSourceRef.current;
    const id = currentIdRef.current;
    const episodeIndex =
      window.scopeEpisodeIndex ?? currentEpisodeIndexRef.current;
    if (!source || !id) {
      return;
    }
    // A window carried from another line or episode must not be confirmed onto
    // the source that is on screen now.
    if (
      (window.scopeSource != null && window.scopeSource !== source) ||
      (window.scopeId != null && window.scopeId !== id) ||
      episodeIndex !== currentEpisodeIndexRef.current
    ) {
      return;
    }
    void recordAdSkipWindowConfirmation({
      source,
      id,
      episodeIndex,
      window: {
        startTimeSeconds: window.startTimeSeconds,
        endTimeSeconds: window.endTimeSeconds,
        ruleId: window.ruleId,
      },
      kind,
    }).then((saved) => {
      // D1 missing table / API failure previously failed silently — surface it.
      if (!saved && kind === 'confirm') {
        showAdSkipMarkFeedback('已跳过，但未能同步到全站（请稍后重试标记）');
      }
    });
  };

  const getResumeStartupProgress = () => {
    const current = resumeStartupProgressRef.current;
    return current?.isCurrent() ? current.progress : undefined;
  };

  const dispatchPlaybackSessionEvent = (
    event: Parameters<typeof reducePlaybackSession>[1]
  ) => {
    if (!event.type.startsWith('startup.')) {
      dispatchPlaybackSessionEvent({
        type: 'startup.tick',
        nowMs: performance.now(),
        snapshot: getCurrentVideoSnapshot(),
      });
    }
    if (
      event.type === 'user.pause' ||
      event.type === 'user.switchEpisode' ||
      event.type === 'user.switchSource' ||
      (event.type === 'user.seekStarted' && event.confirmedUserGesture === true)
    ) {
      historyIntentVersionRef.current += 1;
      episodeHistoryPendingRef.current = false;
    }
    if (
      event.type === 'user.switchSource' ||
      event.type === 'user.switchEpisode'
    ) {
      networkSuspectActiveRef.current = false;
    }
    const previousProbe =
      playbackSessionStateRef.current.deferredSourceRecovery?.probe;
    const previousStartup = playbackSessionStateRef.current.startup;
    const previousBadPoints = playbackSessionStateRef.current.badPoints;
    const previousRecoveryInFlight =
      playbackSessionStateRef.current.recoveryInFlight;
    const result = reducePlaybackSession(
      playbackSessionStateRef.current,
      event,
      getResumeStartupProgress()
    );
    playbackSessionStateRef.current = result.state;
    if (
      (previousRecoveryInFlight === 'R1' ||
        previousRecoveryInFlight === 'R2' ||
        previousRecoveryInFlight === 'resume') &&
      result.state.recoveryInFlight === null &&
      !adSkipSeekInFlightWindowKeyRef.current
    ) {
      clearSystemSeekInFlight({ keepResidual: true });
    }
    if (
      previousProbe &&
      previousProbe !== result.state.deferredSourceRecovery?.probe
    ) {
      recoveryProbeAbortRef.current?.abort();
      recoveryProbeAbortRef.current = null;
    }
    if (
      event.type === 'startup.started' ||
      event.type === 'startup.retry' ||
      event.type === 'startup.cancel' ||
      event.type === 'startup.chooseSource' ||
      result.effects.some((effect) => effect.type === 'startupBudgetExhausted')
    )
      sourceSelectionGenerationRef.current += 1;
    autoRecoveredSourceKeysRef.current = new Set(
      result.state.recoveredSourceKeys
    );
    syncSessionFailedSourceKeysFromState(result.state);
    syncProbeCoordinatorCriticalWindows(result.state);
    if (
      event.type === 'recovery.progressHealthy' &&
      result.state.recoveryStage === 'idle' &&
      !result.state.stallEpisodeActive
    ) {
      setInPlayerFailure((current) => (current ? null : current));
    }
    if (result.state.badPoints !== previousBadPoints) {
      if (typeof window !== 'undefined') {
        writePersistedPlaybackBadPoints(
          result.state.badPoints,
          window.sessionStorage
        );
      }
    }

    executePlaybackSessionEffects(result.effects, {
      onProbeRecoverySources: ({ probe }) => {
        void runRecoveryProbe(probe);
      },
      onStartupBudgetExhausted: () => stopStartupForChoice(),
      onStartupSourceTimeout: (effect) => {
        const pending = sourceTimeoutHandlerRef.current;
        if (
          pending?.attemptId === effect.attemptId &&
          pending.sourceKey === effect.sourceKey
        )
          pending.run();
      },
      onSwitchSource: () => {
        const errorType =
          event.type === 'recovery.runtimeEvidence'
            ? event.evidence.hls?.errorType
            : null;
        playbackQualityRef.current.sourceFailed(
          errorType === 'mediaError'
            ? 'media-error'
            : errorType === 'networkError'
            ? 'network-error'
            : 'failed'
        );
        // Callers that need auto-switch consume switchSource from the result.
      },
      onSameSourceRecover: (effect) => {
        applySessionSameSourceRecover(effect);
      },
      onApplyRecoveryResume: (effect) => {
        applySessionRecoveryResumeTime(effect.resumeTime);
      },
      onCancelAdSkip: () => {
        // Session already emits adSkip.cancelled via emitDebugEvent.
      },
      onEmitDebugEvent: (effect) => {
        emitPlaybackDebugLog(effect.eventType, effect.message, effect.details);
        if (effect.eventType === 'recovery.network-suspect-hold') {
          const nowMs = Date.now();
          if (nowMs >= chronicStutterCooldownUntilRef.current) {
            chronicStutterCooldownUntilRef.current =
              nowMs + CHRONIC_STUTTER_NETWORK_SLOW_COOLDOWN_MS;
            showNetworkSlowNotice(CHRONIC_STUTTER_NETWORK_SLOW_MESSAGE);
          }
        }
      },
      onSkipAdWindow: (effect) => {
        // 全平台统一：Ad Skip Window 一律通过 seek 跳过（退役物理删分片）。
        applyAdSkipSystemSeek({
          targetTime: effect.targetTime,
          windowKey: effect.windowKey,
          platform: effect.platform,
          reason: 'skip',
        });
      },
      onShowAdSkipUndo: (effect) => {
        clearAdSkipUndoDismissTimer();
        setAdSkipUndoToast({
          windowKey: effect.windowKey,
          restoreTimeSeconds: effect.restoreTimeSeconds,
          dismissAfterMs: effect.dismissAfterMs,
        });
        adSkipUndoDismissTimerRef.current = setTimeout(() => {
          setAdSkipUndoToast((current) =>
            current?.windowKey === effect.windowKey ? null : current
          );
          adSkipUndoDismissTimerRef.current = null;
          // Keep Session recoverableAdSkip aligned with toast lifetime.
          dispatchPlaybackSessionEvent({
            type: 'adSkipUndo.dismissed',
            windowKey: effect.windowKey,
          });
          // Un-undone auto-skip / confirm: persist for crowd reuse (#38).
          // user-mark already persisted on mark — skip double-count.
          const window = resolveAdSkipWindowByKey(effect.windowKey);
          if (window && window.origin !== 'user-mark') {
            persistAdSkipWindowConfirmation(window, 'confirm');
          }
        }, effect.dismissAfterMs);
      },
      onRestoreAdSkipWindow: (effect) => {
        applyAdSkipSystemSeek({
          targetTime: effect.targetTime,
          windowKey: effect.windowKey,
          platform: getPlaybackRuntimePlatform(),
          reason: 'restore',
        });
        clearAdSkipUndoDismissTimer();
        setAdSkipUndoToast(null);
      },
      onShowAutoSourceSwitchUndo: (effect) => {
        clearAutoSourceSwitchUndoDismissTimer();
        setInPlayerFailure(null);
        setAutoSourceSwitchUndoToast({
          previousSourceKey: effect.previousSourceKey,
          currentSourceKey: effect.currentSourceKey,
          dismissAfterMs: effect.dismissAfterMs,
        });
        autoSourceSwitchUndoDismissTimerRef.current = setTimeout(() => {
          setAutoSourceSwitchUndoToast((current) =>
            current?.previousSourceKey === effect.previousSourceKey
              ? null
              : current
          );
          autoSourceSwitchUndoDismissTimerRef.current = null;
          dispatchPlaybackSessionEvent({
            type: 'autoSourceSwitchUndo.dismissed',
            previousSourceKey: effect.previousSourceKey,
          });
        }, effect.dismissAfterMs);
      },
      onRestoreAutoSourceSwitch: (effect) => {
        clearAutoSourceSwitchUndoDismissTimer();
        setAutoSourceSwitchUndoToast(null);
        const previous = availableSourcesRef.current.find(
          (source) => `${source.source}-${source.id}` === effect.sourceKey
        );
        if (!previous) {
          return;
        }
        if (effect.resumeTime != null) {
          resumeTimeRef.current = effect.resumeTime;
          resumeEpisodeIndexRef.current = currentEpisodeIndexRef.current;
        }
        void handleSourceChange(previous.source, previous.id, previous.title, {
          autoRecovery: false,
          resumeTime: effect.resumeTime,
          reason: '撤销自动切源',
          autoPlayAfterReady: true,
        });
      },
      onShowInPlayerFailure: (effect) => {
        playbackQualityRef.current.finish('failed');
        clearAutoSourceSwitchUndoDismissTimer();
        setAutoSourceSwitchUndoToast(null);
        playbackPreparation.markTerminalFailure();
        const video = artPlayerRef.current?.video as
          | HTMLVideoElement
          | undefined;
        const deferred = Boolean(
          effect.reason === 'recovery-exhausted' &&
            progressMediaEpochRef.current.ready &&
            video &&
            !video.paused &&
            !video.ended &&
            !video.seeking &&
            video.readyState >= 3 &&
            getForwardBufferSecondsFromVideo(video) > 0.25
        );
        setInPlayerFailure({ reason: effect.reason, deferred });
      },
    });

    // Windows reload / undo / toast dismiss clear Session recoverable — drop UI.
    if (!result.state.recoverableAdSkip) {
      clearAdSkipUndoDismissTimer();
      setAdSkipUndoToast((current) => (current ? null : current));
    }
    if (!result.state.recoverableAutoSourceSwitch) {
      clearAutoSourceSwitchUndoDismissTimer();
      setAutoSourceSwitchUndoToast((current) => (current ? null : current));
    }

    const startup = playbackSessionStateRef.current.startup;
    if (
      previousStartup?.status !== startup?.status ||
      previousStartup?.mode !== startup?.mode
    ) {
      setStartupPresentation(
        startup?.status === 'waiting-choice'
          ? 'waiting-choice'
          : startup?.status === 'selecting-source'
          ? 'selecting-source'
          : startup?.status === 'active' && startup.mode === 'sources-only'
          ? 'loading-sources'
          : null
      );
    }
    armStartupTimer();
    if (isStartupWorkAllowed(playbackSessionStateRef.current)) {
      startupWorkWaitersRef.current.forEach((resolve) => resolve(true));
      startupWorkWaitersRef.current.clear();
    }
    return result;
  };

  const armStartupTimer = () => {
    const startup = playbackSessionStateRef.current.startup;
    const running =
      startup?.status === 'active' &&
      !startup.hidden &&
      !startup.paused &&
      !startup.autoplayBlocked;
    const deadline = running
      ? startup.lastTickMs +
        Math.max(
          0,
          Math.min(
            STARTUP_BUDGET_MS - startup.activeWaitMs,
            startup.sourceClockRunning
              ? getStartupSourceTimeoutMs(startup, getResumeStartupProgress()) -
                  startup.sourceWaitMs
              : Infinity
          )
        )
      : null;
    if (deadline === startupDeadlineRef.current) return;
    if (startupTimerRef.current != null) clearTimeout(startupTimerRef.current);
    startupTimerRef.current = null;
    startupDeadlineRef.current = deadline;
    if (deadline != null)
      startupTimerRef.current = setTimeout(() => {
        startupDeadlineRef.current = null;
        startupTimerRef.current = null;
        dispatchPlaybackSessionEvent({
          type: 'startup.tick',
          nowMs: performance.now(),
          snapshot: getCurrentVideoSnapshot(),
        });
      }, Math.max(0, deadline - performance.now()));
  };

  const canStartStartupWork = () => {
    dispatchPlaybackSessionEvent({
      type: 'startup.tick',
      nowMs: performance.now(),
      snapshot: getCurrentVideoSnapshot(),
    });
    return isStartupWorkAllowed(playbackSessionStateRef.current);
  };

  const waitForStartupWork = () => {
    if (canStartStartupWork()) return Promise.resolve(true);
    if (playbackSessionStateRef.current.startup?.status !== 'active')
      return Promise.resolve(false);
    return new Promise<boolean>((resolve) =>
      startupWorkWaitersRef.current.add(resolve)
    );
  };

  const canApplyStartupResult = () => {
    dispatchPlaybackSessionEvent({
      type: 'startup.tick',
      nowMs: performance.now(),
      snapshot: getCurrentVideoSnapshot(),
    });
    const startup = playbackSessionStateRef.current.startup;
    return (
      !startup ||
      startup.status === 'succeeded' ||
      (startup.status === 'active' && startup.mode === 'play')
    );
  };

  const stopStartupForChoice = () => {
    startupWorkWaitersRef.current.forEach((resolve) => resolve(false));
    startupWorkWaitersRef.current.clear();
    playbackQualityRef.current.budgetExhausted();
    playbackInitCleanupRef.current?.();
    sourcePreferenceAbortRef.current?.abort();
    sourcePreferenceGenerationRef.current += 1;
    qualityFrameCleanupRef.current?.();
    clearSystemSeekInFlight();
    clearKeySeekDebounce();
    clearWaitingRecoveryTimer();
    clearSourceChangeTimeoutTimer();
    sourceTimeoutHandlerRef.current = null;
    resetProgressiveSourceProbeStability();
    clearEndedAutoAdvanceTimer();
    const resume =
      resumeTimeRef.current ?? getCurrentVideoSnapshot().currentTime;
    if (resume > 0) {
      resumeTimeRef.current = resume;
      resumeEpisodeIndexRef.current = currentEpisodeIndexRef.current;
    }
    progressMediaEpochRef.current.ready = false;
    sourceSwitchSavePendingRef.current = false;
    sourceSwitchAutoPlayPendingRef.current = false;
    sourceChangeMediaAttemptRef.current = null;
    startHlsPlaybackSession();
    const player = artPlayerRef.current;
    if (player?.fullscreenWeb) player.fullscreenWeb = false;
    if (player?.fullscreen) player.fullscreen = false;
    const video = player?.video as HTMLVideoElement | undefined;
    if (video) {
      systemPausePendingRef.current = video.paused === false;
      stopVideoElementLoading(video);
    }
    setSourceSearchLoading(false);
    dispatchVideoPlaybackUi({ type: 'loading.end' });
    setInPlayerFailure(null);
    setSourceSwitchProgress(null);
    playbackPreparation.markTerminalFailure();
  };

  /** Load shared persisted windows and merge with analyzer seeds (#38). */
  const loadMergedAdSkipWindows = async (
    analyzerWindows: HlsAdSkipWindow[]
  ) => {
    const generation = ++adSkipLoadGenerationRef.current;
    const source = currentSourceRef.current;
    const id = currentIdRef.current;
    const episodeIndex = currentEpisodeIndexRef.current;

    let persisted: PersistedAdSkipWindow[] = [];
    if (source && id) {
      try {
        const config = await getAdSkipConfig(source, id, episodeIndex);
        persisted = config?.windows ?? [];
      } catch {
        persisted = [];
      }
    }

    if (
      generation !== adSkipLoadGenerationRef.current ||
      currentSourceRef.current !== source ||
      currentIdRef.current !== id ||
      currentEpisodeIndexRef.current !== episodeIndex
    ) {
      return;
    }

    dispatchPlaybackSessionEvent({
      type: 'adSkipWindows.loaded',
      windows: mergeAdSkipWindowsForLoad({
        persisted,
        analyzer: analyzerWindows,
      }).map((window) => ({
        ...window,
        scopeSource: source,
        scopeId: id,
        scopeEpisodeIndex: episodeIndex,
      })),
    });
  };

  const handleUndoAdSkip = () => {
    if (!adSkipUndoToast) {
      return;
    }
    const toast = adSkipUndoToast;
    const window = resolveAdSkipWindowByKey(toast.windowKey);
    const result = dispatchPlaybackSessionEvent({
      type: 'user.undoAdSkip',
      windowKey: toast.windowKey,
      nowMs: Date.now(),
    });
    const handledBySession = result.effects.some(
      (effect) => effect.type === 'restoreAdSkipWindow'
    );
    if (!handledBySession) {
      applyAdSkipSystemSeek({
        targetTime: toast.restoreTimeSeconds,
        windowKey: toast.windowKey,
        platform: getPlaybackRuntimePlatform(),
        reason: 'restore',
      });
      clearAdSkipUndoDismissTimer();
      setAdSkipUndoToast(null);
    }
    if (window) {
      persistAdSkipWindowConfirmation(window, 'undo');
    }
  };

  const handleUndoAutoSourceSwitch = () => {
    if (!autoSourceSwitchUndoToast) {
      return;
    }
    dispatchPlaybackSessionEvent({
      type: 'user.undoAutoSourceSwitch',
      previousSourceKey: autoSourceSwitchUndoToast.previousSourceKey,
      nowMs: Date.now(),
    });
  };

  const handleMarkAdSkip = () => {
    const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
    const playlist = latestMediaPlaylistRef.current;
    const clickTimeSeconds = video?.currentTime ?? currentPlayTimeRef.current;
    if (!playlist?.content || !Number.isFinite(clickTimeSeconds)) {
      showAdSkipMarkFeedback('视频加载中，请稍后再试');
      emitPlaybackDebugLog('adSkip.mark-miss', '手动标记广告缺少播放列表', {
        clickTimeSeconds,
        hasPlaylist: Boolean(playlist?.content),
      });
      return;
    }

    const snapped = snapClickToAdStructureBlock(
      playlist.content,
      clickTimeSeconds,
      playlist.url
    );
    if (!snapped) {
      showAdSkipMarkFeedback('当前位置未检测到可跳过的广告片段');
      emitPlaybackDebugLog(
        'adSkip.mark-miss',
        '手动标记广告未命中结构块（弱信号）',
        {
          clickTimeSeconds,
          playlistUrl: playlist.url,
        }
      );
      return;
    }

    const platform = getPlaybackRuntimePlatform();
    const markedWindow = {
      ...toUserMarkAdSkipWindow(snapped),
      scopeSource: currentSourceRef.current,
      scopeId: currentIdRef.current,
      scopeEpisodeIndex: currentEpisodeIndexRef.current,
    };
    dispatchPlaybackSessionEvent({
      type: 'user.markAdSkip',
      nowMs: Date.now(),
      platform,
      window: markedWindow,
    });
    persistAdSkipWindowConfirmation(markedWindow, 'confirm');
    showAdSkipMarkFeedback('已标记并跳过广告');
  };

  useEffect(() => {
    handleMarkAdSkipRef.current = handleMarkAdSkip;
    handleUndoAdSkipRef.current = handleUndoAdSkip;
    handleUndoAutoSourceSwitchRef.current = handleUndoAutoSourceSwitch;
  });

  const syncPlaybackSessionSources = () => {
    const sources = availableSourcesRef.current;
    dispatchPlaybackSessionEvent({
      type: 'sources.loaded',
      sources,
      currentSourceKey: getCurrentSourceKey(),
      currentEpisodeIndex: currentEpisodeIndexRef.current,
      contentKey: getPlaybackContentKey(),
      sourceStatuses: buildPlaybackSessionSourceStatuses(sources),
      sourceScores: sourceSelectionScoresRef.current,
      measuredVideoInfo: precomputedVideoInfoRef.current,
      recoveredSourceKeys: autoRecoveredSourceKeysRef.current,
      demotedDomains: getActiveSessionDeadDomains(),
    });
  };

  const updateSourceSelectionScores = (
    sources: SearchResult[],
    statuses: Map<string, SourceStatus>,
    measured: Map<string, SourceVideoInfo>,
    episodeIndex = currentEpisodeIndexRef.current
  ) => {
    const nextScores = buildSourceSelectionScores({
      sources,
      statuses,
      measured,
      currentEpisodeIndex: episodeIndex,
      getSourceKey: (source) => getSourceIdentityKey(source.source, source.id),
    });
    sourceSelectionScoresRef.current = nextScores;
    setSourceSelectionScores(new Map(nextScores));
    return nextScores;
  };

  function scheduleSourceChangeTimeout({
    source,
    targetIndex,
    resumeTime,
    reason,
    playbackUrl,
    reusePendingAttempt = false,
  }: {
    source: SearchResult;
    targetIndex: number;
    resumeTime: number | null;
    reason?: string;
    playbackUrl?: string;
    reusePendingAttempt?: boolean;
  }) {
    clearSourceChangeTimeoutTimer();
    if (typeof window === 'undefined') {
      return;
    }

    const timeoutSourceKey = getSourceIdentityKey(source.source, source.id);
    const pendingAttempt = sourceChangeMediaAttemptRef.current;
    const reuse =
      reusePendingAttempt &&
      pendingAttempt &&
      !pendingAttempt.mediaFinalized &&
      pendingAttempt.sourceKey === timeoutSourceKey &&
      pendingAttempt.episodeIndex === targetIndex;
    let timeoutAttemptId: number;
    if (reuse) {
      timeoutAttemptId = pendingAttempt.attemptId;
      pendingAttempt.expectedPlaybackUrl =
        playbackUrl || pendingAttempt.expectedPlaybackUrl;
    } else {
      qualityFrameCleanupRef.current?.();
      const sourceAttempt =
        playbackAttemptReporterRef.current.beginSourceAttempt({
          sourceKey: timeoutSourceKey,
          reason: sourceSwitchAutomaticRef.current ? 'auto' : 'manual',
          episodeIndex: targetIndex,
          runtime: playbackPolicyRef.current?.runtime || null,
          contentKey: getPlaybackContentKey(),
        });
      publishPlaybackAttemptEvent(sourceAttempt, 'Source change started');
      timeoutAttemptId = sourceAttempt.sourceChangeAttemptId || 1;
      sourceChangeMediaAttemptRef.current = {
        attemptId: timeoutAttemptId,
        episodeIndex: targetIndex,
        sourceKey: timeoutSourceKey,
        expectedPlaybackUrl: playbackUrl || null,
        manifestReady: false,
        mediaReady: false,
        mediaReadyHls: null,
        hls: null,
        automatic: sourceSwitchAutomaticRef.current,
      };
      playbackQualityRef.current.beginSource({
        attemptId: timeoutAttemptId,
        sourceKey: timeoutSourceKey,
        episodeIndex: targetIndex,
        contentKey: getPlaybackContentKey(),
        reason: sourceSwitchAutomaticRef.current
          ? 'auto'
          : timeoutAttemptId === 1
          ? 'initial'
          : 'manual',
      });
    }
    sourceChangeAttemptIdRef.current = timeoutAttemptId;
    dispatchPlaybackSessionEvent({
      type: 'sourceChange.started',
      attemptId: timeoutAttemptId,
      sourceKey: timeoutSourceKey,
    });

    const onSourceTimeout = () => {
      sourceChangeTimeoutTimerRef.current = null;
      if (!canStartStartupWork()) return;
      if (
        !shouldIgnoreSourceChangeTimeout({
          attemptId: timeoutAttemptId,
          currentAttemptId: sourceChangeAttemptIdRef.current,
          isVideoLoading: isVideoLoadingRef.current,
          timeoutSourceKey,
          currentSourceKey: getCurrentSourceKey(),
        })
      )
        playbackQualityRef.current.sourceFailed('source-timeout');
      syncPlaybackSessionSources();
      const timeoutResult = dispatchPlaybackSessionEvent({
        type: 'timer.sourceChangeTimeout',
        attemptId: timeoutAttemptId,
        sourceKey: timeoutSourceKey,
        nowMs: Date.now(),
        snapshot: getCurrentVideoSnapshot(),
      });

      if (
        shouldIgnoreSourceChangeTimeout({
          attemptId: timeoutAttemptId,
          currentAttemptId: sourceChangeAttemptIdRef.current,
          isVideoLoading: isVideoLoadingRef.current,
          timeoutSourceKey,
          currentSourceKey: getCurrentSourceKey(),
        })
      ) {
        return;
      }

      reportCurrentPlaybackFailureFeedback('source-change-timeout', {
        force: true,
      });
      dispatchVideoPlaybackUi({ type: 'loading.end' });
      emitPlaybackDebugLog(
        'switch-source-timeout',
        '播放源换源后长时间未进入可播放状态',
        {
          reason,
          sourceKey: timeoutSourceKey,
          source: source.source,
          id: source.id,
          currentEpisodeIndex: targetIndex,
          resumeTime,
          runtime: playbackPolicyRef.current?.runtime,
          recoveryProfile: playbackPolicyRef.current?.recoveryProfile,
        }
      );

      const switchEffect = timeoutResult.effects.find(
        (
          effect
        ): effect is Extract<PlaybackSessionEffect, { type: 'switchSource' }> =>
          effect.type === 'switchSource'
      );
      if (switchEffect) {
        void runAutoRecoverySourceSwitch(
          switchEffect,
          '播放源加载超时，自动切换到其他播放源'
        );
        return;
      }
      if (
        timeoutResult.effects.some(
          (effect) => effect.type === 'showInPlayerFailure'
        )
      ) {
        return;
      }

      if (timeoutResult.state.deferredSourceRecovery) return;
      void trySwitchToNextAvailableSource(
        '播放源加载超时，自动切换到其他播放源'
      );
    };
    sourceTimeoutHandlerRef.current = {
      attemptId: timeoutAttemptId,
      sourceKey: timeoutSourceKey,
      run: onSourceTimeout,
    };
    if (playbackSessionStateRef.current.startup?.status === 'active')
      armStartupTimer();
    else
      sourceChangeTimeoutTimerRef.current = window.setTimeout(
        onSourceTimeout,
        SOURCE_CHANGE_TIMEOUT_MS
      );
  }

  const getCurrentPlaybackDomain = () => {
    const directUrl = originalVideoUrlRef.current;
    if (!directUrl) {
      return null;
    }

    try {
      return new URL(directUrl).hostname.toLowerCase();
    } catch {
      return null;
    }
  };

  const clearWaitingRecoveryTimer = () => {
    if (
      typeof window !== 'undefined' &&
      waitingRecoveryTimerRef.current !== null
    ) {
      window.clearTimeout(waitingRecoveryTimerRef.current);
      waitingRecoveryTimerRef.current = null;
    }
  };

  const clearSourceChangeTimeoutTimer = () => {
    if (
      typeof window !== 'undefined' &&
      sourceChangeTimeoutTimerRef.current !== null
    ) {
      window.clearTimeout(sourceChangeTimeoutTimerRef.current);
      sourceChangeTimeoutTimerRef.current = null;
    }
  };

  const clearProgressiveSourceProbeTimer = () => {
    if (
      typeof window !== 'undefined' &&
      progressiveSourceProbeTimerRef.current !== null
    ) {
      window.clearTimeout(progressiveSourceProbeTimerRef.current);
      progressiveSourceProbeTimerRef.current = null;
    }
  };

  const resetProgressiveSourceProbeStability = () => {
    clearProgressiveSourceProbeTimer();
    progressiveSourceProbeAbortRef.current?.abort();
    progressiveSourceProbeStableStartedAtRef.current = 0;
  };

  const resetHlsRecoveryCounters = () => {
    clearSystemSeekInFlight();
    clearKeySeekDebounce();
    clearWaitingRecoveryTimer();
    clearSourceChangeTimeoutTimer();
    resetProgressiveSourceProbeStability();
    hlsThroughputRef.current = {
      recentFragmentBitrateBps: null,
      activeFragZeroBytes: false,
      activeFragSn: null,
      activeFrag: null,
      empiricalBitrate: createEmpiricalVideoBitrateState(),
    };
    hlsRecoveryStateRef.current.stallCount = 0;
    hlsRecoveryStateRef.current.stallWindowStartedAt = 0;
    hlsRecoveryStateRef.current.stallWindowCount = 0;
    hlsRecoveryStateRef.current.networkRecoveryAttempts = 0;
    hlsRecoveryStateRef.current.mediaRecoveryAttempts = 0;
    hlsRecoveryStateRef.current.lastErrorAt = 0;
    hlsRecoveryStateRef.current.lastPlaybackTime = 0;
    hlsRecoveryStateRef.current.lastProgressAt = 0;
    hlsRecoveryStateRef.current.healthyWindowStartedAt = 0;
    hlsRecoveryStateRef.current.healthyWindowStartedTime = 0;
    hlsRecoveryStateRef.current.lastHealthyProgressAt = 0;
    hlsRecoveryStateRef.current.lastRecoveryAction = 'ignore';
    hlsRecoveryStateRef.current.lastRecoveryActionAt = 0;
    hlsRecoveryStateRef.current.userPausedAt = 0;
    hlsRecoveryStateRef.current.userSeekingAt = 0;
    hlsRecoveryStateRef.current.seekBufferGraceUntil = 0;
    hlsRecoveryStateRef.current.manualInteractionUntil = 0;
    hlsRecoveryStateRef.current.isSeeking = false;
    playbackStarvationRef.current = createPlaybackStarvationState();
  };

  const startHlsPlaybackSession = () => {
    clearSystemSeekInFlight();
    clearKeySeekDebounce();
    clearWaitingRecoveryTimer();
    bufferedProgressRef.current?.clear();
    resetProgressiveSourceProbeStability();
    hlsThroughputRef.current = {
      recentFragmentBitrateBps: null,
      activeFragZeroBytes: false,
      activeFragSn: null,
      activeFrag: null,
      empiricalBitrate: createEmpiricalVideoBitrateState(),
    };
    const state = hlsRecoveryStateRef.current;
    state.playbackSessionId += 1;
    playbackQoeRef.current.resetProgress();
    setVerifiedPlayback(null);
    state.userPausedAt = 0;
    state.userSeekingAt = 0;
    state.seekBufferGraceUntil = 0;
    state.manualInteractionUntil = 0;
    state.isSeeking = false;
    playbackStarvationRef.current = createPlaybackStarvationState();
    setBufferingCriticalWindow(false);
  };

  const markHlsUserPause = (currentTime?: number) => {
    playbackStarvationRef.current = createPlaybackStarvationState();
    setBufferingCriticalWindow(false);
    // iOS pauses MMS media while locking/backgrounding. That browser pause is
    // not user intent; preserving `playing` lets the foreground wake-up run.
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden' &&
      playbackPolicyRef.current?.disableRemotePlayback === true &&
      playbackSessionStateRef.current.playbackIntent === 'playing'
    ) {
      wasPlayingBeforeBackgroundRef.current = true;
      clearWaitingRecoveryTimer();
      resetProgressiveSourceProbeStability();
      abortNextEpisodePrewarm('page-hidden');
      return;
    }

    if (
      !isStartupWorkAllowed(playbackSessionStateRef.current) &&
      playbackSessionStateRef.current.startup?.status !== 'active'
    )
      return;
    abortNextEpisodePrewarm('user-pause');
    playbackQoeRef.current.suspend();
    playbackQualityRef.current.setPaused(true);
    dispatchPlaybackSessionEvent({
      type: 'startup.activity',
      nowMs: performance.now(),
      paused: true,
    });
    const now = Date.now();
    dispatchPlaybackSessionEvent({ type: 'user.pause' });
    const state = hlsRecoveryStateRef.current;
    clearWaitingRecoveryTimer();
    state.userPausedAt = now;
    state.manualInteractionUntil = now + HLS_MANUAL_INTERACTION_GRACE_MS;
    state.isSeeking = false;
    state.seekBufferGraceUntil = 0;
    resetHlsStallWindow('user-pause', currentTime);
  };

  const markHlsUserPlay = () => {
    if (
      ['waiting-choice', 'selecting-source'].includes(
        playbackSessionStateRef.current.startup?.status || ''
      )
    )
      return;
    playbackQualityRef.current.setPaused(false);
    dispatchPlaybackSessionEvent({
      type: 'startup.activity',
      nowMs: performance.now(),
      paused: false,
      autoplayBlocked: false,
    });
    const now = Date.now();
    setInPlayerFailure((failure) =>
      failure?.reason === 'source-unavailable-paused' ? null : failure
    );
    dispatchPlaybackSessionEvent({ type: 'user.play' });
    const state = hlsRecoveryStateRef.current;
    clearWaitingRecoveryTimer();
    state.userPausedAt = 0;
    state.manualInteractionUntil = now + HLS_MANUAL_INTERACTION_GRACE_MS;
    // A source switch already chose its same-episode resume position.
    if (skipNextPlayHistoryRef.current) {
      if (sourceChangeMediaAttemptRef.current) return;
      skipNextPlayHistoryRef.current = false;
      return;
    }
    void adoptFurtherServerPlayhead();
  };

  const adoptFurtherServerPlayhead = async () => {
    if (userRewoundRef.current || !progressMediaEpochRef.current.ready) {
      return;
    }
    const player = artPlayerRef.current;
    const source = currentSourceRef.current;
    const id = currentIdRef.current;
    if (!player || !source || !id) {
      return;
    }
    const episodeIndex = currentEpisodeIndexRef.current;
    const mediaEpoch = progressMediaEpochRef.current;
    const sessionId = hlsRecoveryStateRef.current.playbackSessionId;
    const intentVersion = historyIntentVersionRef.current;
    const contentKey = getPlaybackContentKey();
    const episodeResume = episodeHistoryPendingRef.current;
    // Coalesce duplicate concurrent GETs for the same episode/session (e.g.
    // finalizeSourceChangeMediaReady + video:play firing back-to-back).
    const existingInFlight = inFlightPlayRecordsReadRef.current;
    if (
      existingInFlight &&
      existingInFlight.contentKey === contentKey &&
      existingInFlight.episodeIndex === episodeIndex &&
      existingInFlight.sessionId === sessionId
    ) {
      return;
    }
    const requestId = ++historyReadSequenceRef.current;
    const readPromise = requestPlayRecordsForContent({
      contentKey,
      legacyRoute: { source, id },
    });
    inFlightPlayRecordsReadRef.current = {
      contentKey,
      episodeIndex,
      sessionId,
      promise: readPromise,
    };
    try {
      const records = await readPromise;
      if (inFlightPlayRecordsReadRef.current?.promise === readPromise) {
        inFlightPlayRecordsReadRef.current = null;
      }
      if (
        records &&
        typeof records === 'object' &&
        getPlaybackContentKey() === contentKey
      ) {
        loadedContentPlayRecordsKeyRef.current = contentKey;
        mergeContentPlayRecords(contentKey, records);
      }
      if (
        userRewoundRef.current ||
        artPlayerRef.current !== player ||
        progressMediaEpochRef.current !== mediaEpoch ||
        !progressMediaEpochRef.current.ready ||
        hlsRecoveryStateRef.current.playbackSessionId !== sessionId ||
        historyIntentVersionRef.current !== intentVersion ||
        historyReadSequenceRef.current !== requestId ||
        getPlaybackContentKey() !== contentKey ||
        currentEpisodeIndexRef.current !== episodeIndex ||
        currentSourceRef.current !== source ||
        currentIdRef.current !== id
      ) {
        if (historyReadSequenceRef.current !== requestId) {
          episodeHistoryPendingRef.current = false;
        }
        return;
      }
      const record = planWatchProgressRead({
        contentKey,
        episodeIndex,
        records,
        legacyRoute: { source, id },
        authorityMode: getWatchProgressAuthorityMode(),
      }).record;
      episodeHistoryPendingRef.current = false;
      if (
        !record ||
        record.index !== episodeIndex + 1 ||
        !Number.isFinite(record.play_time) ||
        record.play_time <= 0 ||
        !Number.isFinite(record.total_time) ||
        record.total_time <= 0 ||
        record.play_time > record.total_time
      ) {
        return;
      }
      // Read live playhead AFTER await (never stale pre-await value).
      const livePlayTime = Math.max(
        player.currentTime || 0,
        currentPlayTimeRef.current || 0
      );
      if (!episodeResume && record.play_time < livePlayTime + 30) {
        return;
      }
      const video = player.video as HTMLVideoElement | undefined;
      if (!video) {
        return;
      }
      armSystemSeekInFlight();
      video.currentTime = clampSourceSwitchResumeTime({
        resumeTime: record.play_time,
        duration: player.duration,
      });
    } catch (err) {
      if (inFlightPlayRecordsReadRef.current?.promise === readPromise) {
        inFlightPlayRecordsReadRef.current = null;
      }
      episodeHistoryPendingRef.current = false;
      console.warn('对齐服务端播放进度失败:', err);
    }
  };

  useEffect(() => {
    const resumeAfterBackground = () => {
      if (
        document.visibilityState !== 'visible' ||
        !wasPlayingBeforeBackgroundRef.current
      ) {
        return;
      }

      wasPlayingBeforeBackgroundRef.current = false;
      const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
      if (!video) return;

      const hls = video.hls as
        | { startLoad?: (startPosition?: number) => void }
        | undefined;
      // Only restart HLS load when forward buffer no longer covers currentTime;
      // avoids overriding WebKit MMS endstreaming or aborting active loads.
      if (getForwardBufferSecondsFromVideo(video) <= 0.5) {
        hls?.startLoad?.(
          resolveHlsRestartLoadPosition({
            liveCurrentTime: video.currentTime,
            rememberedPlayhead: getRememberedPlayheadSeconds(),
          })
        );
      }
      void video.play().catch(() => undefined);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        resetProgressiveSourceProbeStability();
        const video = artPlayerRef.current?.video as
          | HTMLVideoElement
          | undefined;
        wasPlayingBeforeBackgroundRef.current = Boolean(
          video &&
            !video.ended &&
            playbackPolicyRef.current?.disableRemotePlayback === true &&
            playbackSessionStateRef.current.playbackIntent === 'playing'
        );
        return;
      }
      resumeAfterBackground();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pageshow', resumeAfterBackground);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pageshow', resumeAfterBackground);
    };
    // The handlers read current playback state exclusively through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const resolveSeekIntentClassification = (seekTimeSeconds?: number) => {
    const session = playbackSessionStateRef.current;
    const now = Date.now();
    const lastObserved =
      hlsRecoveryStateRef.current.lastPlaybackTime ||
      currentPlayTimeRef.current ||
      0;
    const seekDeltaSeconds =
      typeof seekTimeSeconds === 'number' && Number.isFinite(seekTimeSeconds)
        ? seekTimeSeconds - lastObserved
        : null;
    const confirmedUserGesture =
      scrubberDragActiveRef.current ||
      now <= pendingUserSeekGestureUntilRef.current;
    return classifySeekingEvent({
      systemSeekInFlight: systemSeekInFlightRef.current,
      recoveryInFlight: session.recoveryInFlight,
      automaticRecoveryGraceActive:
        session.sourceSwitchSettledUntilMs != null &&
        now < session.sourceSwitchSettledUntilMs,
      stallEpisodeActive: session.stallEpisodeActive,
      escapeBudgetCharged:
        session.escapeCount > 0 || session.escapeForwardSpanSeconds > 0,
      seekDeltaSeconds,
      confirmedUserGesture,
    });
  };

  const markHlsUserSeeking = (currentTime?: number) => {
    const now = Date.now();
    const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
    const collapsed = isCollapsedMediaTimeline({
      readyState: video?.readyState ?? null,
      duration:
        typeof video?.duration === 'number' && Number.isFinite(video.duration)
          ? video.duration
          : video
          ? null
          : undefined,
    });
    // Dead timeline scrub always paints 0:00 and must not cancel recovery or
    // wipe the remembered mid-episode playhead (鬼谜东宫 iPad export).
    if (collapsed && (currentTime == null || currentTime <= 1)) {
      emitPlaybackDebugLog(
        'intent.seek.ignored',
        '已忽略塌缩时间轴上的无效拖动',
        {
          currentTime:
            typeof currentTime === 'number'
              ? Number(currentTime.toFixed(2))
              : null,
          readyState: video?.readyState ?? null,
          duration:
            typeof video?.duration === 'number' &&
            Number.isFinite(video.duration)
              ? video.duration
              : null,
          rememberedPlayhead: Number(getRememberedPlayheadSeconds().toFixed(2)),
        }
      );
      return;
    }
    const classification = resolveSeekIntentClassification(currentTime);
    const lastObserved =
      hlsRecoveryStateRef.current.lastPlaybackTime ||
      currentPlayTimeRef.current ||
      0;
    if (
      classification === 'user' &&
      typeof currentTime === 'number' &&
      Number.isFinite(currentTime) &&
      currentTime + 1.5 < lastObserved
    ) {
      userRewoundGenerationRef.current += 1;
      userRewoundRef.current = true;
    }
    if (classification !== 'user') {
      emitPlaybackDebugLog(
        'intent.seek.ignored',
        '已忽略非用户拖动的 seeking（避免清掉逃逸预算）',
        {
          classification,
          currentTime:
            typeof currentTime === 'number'
              ? Number(currentTime.toFixed(2))
              : null,
        }
      );
      dispatchPlaybackSessionEvent({
        type: 'user.seekStarted',
        nowMs: now,
        confirmedUserGesture: false,
      });
      return;
    }
    playbackQoeRef.current.suspend();
    setBufferingCriticalWindow(false);
    abortNextEpisodePrewarm('user-seek');
    if (typeof currentTime === 'number' && Number.isFinite(currentTime)) {
      const seekDuration = Number(
        video?.duration ||
          artPlayerRef.current?.duration ||
          videoDurationRef.current ||
          0
      );
      const activeConfig = introOutroConfigRef.current;
      const effectiveOutroStart = computeEffectiveOutroStartSec(
        seekDuration,
        activeConfig
      );
      const suppression = isSeekBackIntoSuppressedZone({
        targetTime: currentTime,
        previousTime: lastObserved,
        introSec: activeConfig?.enabled ? activeConfig.introSec : 0,
        outroStartSec: effectiveOutroStart,
        wasOutroCountdownActive: outroCountdownStartedAtRef.current !== null,
      });
      if (suppression.suppressIntro) {
        introSkipSuppressedEpisodeRef.current = currentEpisodeIndexRef.current;
        if (introSkipUndoDismissTimerRef.current) {
          clearTimeout(introSkipUndoDismissTimerRef.current);
          introSkipUndoDismissTimerRef.current = null;
        }
        setIntroSkipUndoToast(null);
      }
      if (suppression.suppressOutro) {
        outroSkipCancelledEpisodeRef.current = currentEpisodeIndexRef.current;
        outroCountdownStartedAtRef.current = null;
        setOutroCountdownToast(null);
      }
    }
    activeMediaAttemptHandlersRef.current?.onUserSeek();
    clearSystemSeekInFlight();
    dispatchPlaybackSessionEvent({
      type: 'user.seekStarted',
      nowMs: now,
      confirmedUserGesture: true,
    });
    playbackStarvationRef.current = createPlaybackStarvationState();
    const state = hlsRecoveryStateRef.current;
    clearWaitingRecoveryTimer();
    state.userSeekingAt = now;
    state.isSeeking = true;
    state.manualInteractionUntil = now + HLS_MANUAL_INTERACTION_GRACE_MS;
    state.seekBufferGraceUntil = now + HLS_SEEK_BUFFER_GRACE_MS;
    resetHlsStallWindow(
      'user-seeking',
      resolveRememberedPlayhead({
        liveCurrentTime: currentTime,
        rememberedPlayhead: getRememberedPlayheadSeconds(),
      })
    );
  };

  const markHlsUserSeeked = (currentTime?: number) => {
    const now = Date.now();
    const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
    const collapsed = isCollapsedMediaTimeline({
      readyState: video?.readyState ?? null,
      duration:
        typeof video?.duration === 'number' && Number.isFinite(video.duration)
          ? video.duration
          : video
          ? null
          : undefined,
    });
    if (collapsed && (currentTime == null || currentTime <= 1)) {
      return;
    }
    const wasUserSeeking =
      playbackSessionStateRef.current.playbackIntent === 'seeking';
    dispatchPlaybackSessionEvent({ type: 'user.seekSettled', nowMs: now });
    if (!scrubberDragActiveRef.current) {
      pendingUserSeekGestureUntilRef.current = 0;
    }
    // If Session rejected an ambiguous seeking/seeked pair, do NOT clear
    // waiting recovery timers or wipe the stall window.
    if (!wasUserSeeking) {
      return;
    }
    const state = hlsRecoveryStateRef.current;
    clearWaitingRecoveryTimer();
    state.isSeeking = false;
    state.manualInteractionUntil = now + HLS_MANUAL_INTERACTION_GRACE_MS;
    state.seekBufferGraceUntil = now + HLS_SEEK_BUFFER_GRACE_MS;
    resetHlsStallWindow(
      'user-seeked',
      resolveRememberedPlayhead({
        liveCurrentTime: currentTime,
        rememberedPlayhead: getRememberedPlayheadSeconds(),
      })
    );
    if (video && inPlayerFailureRef.current?.deferred) {
      revealDrainedPlaybackFailure(video);
    }
  };

  const isSessionAutomaticEffectAllowed = (
    kind: 'ad-skip' | 'same-source-recovery' | 'auto-source-switch',
    nowMs: number,
    legacyIsUserPaused: boolean
  ) =>
    resolveAdapterAutomaticEffectAllowed({
      kind,
      nowMs,
      sessionState: playbackSessionStateRef.current,
      legacyIsUserPaused,
    });

  const resetHlsStallWindow = (reason: string, currentTime?: number) => {
    const state = hlsRecoveryStateRef.current;
    const hadActiveWindow = state.stallWindowCount > 0 || state.stallCount > 0;
    state.stallCount = 0;
    state.stallWindowStartedAt = 0;
    state.stallWindowCount = 0;
    state.networkRecoveryAttempts = 0;
    state.mediaRecoveryAttempts = 0;
    state.lastErrorAt = 0;
    state.lastRecoveryAction = 'ignore';
    state.lastRecoveryActionAt = 0;
    if (typeof currentTime === 'number') {
      const playhead = resolveRememberedPlayhead({
        liveCurrentTime: currentTime,
        rememberedPlayhead: state.lastPlaybackTime,
      });
      state.lastPlaybackTime = playhead;
      state.lastProgressAt = Date.now();
      state.healthyWindowStartedAt = state.lastProgressAt;
      state.healthyWindowStartedTime = playhead;
      state.lastHealthyProgressAt = state.lastProgressAt;
    }

    if (hadActiveWindow) {
      emitPlaybackDebugLog('hls-stall-window-reset', 'HLS.js 卡顿窗口已重置', {
        reason,
        currentTime: Number((currentTime || 0).toFixed(2)),
      });
    }
  };

  const markHlsPlaybackProgress = (currentTime: number) => {
    if (!progressMediaEpochRef.current.ready) {
      return;
    }
    const state = hlsRecoveryStateRef.current;
    const now = Date.now();
    const sessionBefore = playbackSessionStateRef.current;
    const hasActiveSessionRecoveryBefore = Boolean(
      sessionBefore.stallEpisodeActive ||
        sessionBefore.recoveryStage !== 'idle' ||
        sessionBefore.escapeCount > 0 ||
        sessionBefore.escapeForwardSpanSeconds > 0
    );
    const update = getHlsRecoveryProgressUpdate({
      currentTime,
      now,
      lastProgressTime: state.lastPlaybackTime,
      lastProgressAt: state.lastProgressAt,
      healthyWindowStartedAt: state.healthyWindowStartedAt,
      healthyWindowStartedTime: state.healthyWindowStartedTime,
      hasActiveStallWindow: state.stallWindowCount > 0 || state.stallCount > 0,
      hasActiveSessionRecovery: hasActiveSessionRecoveryBefore,
    });

    state.lastPlaybackTime = update.lastProgressTime;
    state.lastProgressAt = update.lastProgressAt;
    state.healthyWindowStartedAt = update.healthyWindowStartedAt;
    state.healthyWindowStartedTime = update.healthyWindowStartedTime;

    if (update.healthy) {
      state.lastHealthyProgressAt = now;
      const progressResult = dispatchPlaybackSessionEvent({
        type: 'recovery.progressHealthy',
        snapshot: getCurrentVideoSnapshot(),
        nowMs: now,
      });
      const sessionAfter = progressResult.state;
      const sessionStallEpisodeEnded = Boolean(
        (sessionBefore.stallEpisodeActive ||
          sessionBefore.recoveryStage !== 'idle') &&
          !sessionAfter.stallEpisodeActive &&
          sessionAfter.recoveryStage === 'idle'
      );
      const stillHasActiveSessionRecovery = Boolean(
        sessionAfter.stallEpisodeActive ||
          sessionAfter.recoveryStage !== 'idle' ||
          sessionAfter.escapeCount > 0 ||
          sessionAfter.escapeForwardSpanSeconds > 0
      );
      if (
        shouldResetHlsStallWindowAfterProgress({
          healthy: update.healthy,
          sessionStallEpisodeEnded,
          hasActiveSessionRecovery: stillHasActiveSessionRecovery,
        })
      ) {
        resetHlsStallWindow('playback-progress-healthy', currentTime);
        if (playbackStarvationRef.current.runwayStarvingSinceMs === null) {
          setBufferingCriticalWindow(false);
        }
      }
    }
  };

  const reportPlaybackStarvation = (video: HTMLVideoElement) => {
    const evidence = consumePlaybackStarvation(video);
    if (!evidence) {
      return false;
    }
    if (evidence.isChronicStutter) {
      // ADR 0009: never auto-switch away from a user-pinned source on chronic micro-stutter.
      if (userManualSourcePinRef.current) {
        emitPlaybackDebugLog(
          'chronic-stutter-ignored-manual-pin',
          '用户已手动锁定当前线路，跳过慢性卡顿自动切源',
          {
            ...evidence,
            currentTime: Number((video.currentTime || 0).toFixed(2)),
            sourceKey: getCurrentSourceKey(),
          }
        );
        return false;
      }
      const nowMs = Date.now();
      if (nowMs < chronicStutterCooldownUntilRef.current) {
        return false;
      }
    }
    syncPlaybackSessionSources();
    const sessionResult = dispatchPlaybackSessionEvent({
      type: 'recovery.runtimeEvidence',
      nowMs: Date.now(),
      snapshot: getCurrentVideoSnapshot(),
      evidence: {
        platform: getPlaybackRuntimePlatform(),
        stallCandidate: true,
        starved: true,
        networkSuspect: networkSuspectActiveRef.current,
      },
    });
    const switchEffect = sessionResult.effects.find(
      (
        effect
      ): effect is Extract<PlaybackSessionEffect, { type: 'switchSource' }> =>
        effect.type === 'switchSource'
    );
    if (!switchEffect) {
      if (sessionResult.state.deferredSourceRecovery?.probe) {
        if (evidence.isChronicStutter) {
          chronicStutterPendingProbeRef.current = {
            currentThroughputBps: evidence.ewmaFragmentBitrateBps,
            videoBitrateBps: evidence.videoBitrateBps,
          };
        }
        return true;
      }
      if (evidence.isChronicStutter) {
        chronicStutterCooldownUntilRef.current =
          Date.now() + CHRONIC_STUTTER_NETWORK_SLOW_COOLDOWN_MS;
        showNetworkSlowNotice(CHRONIC_STUTTER_NETWORK_SLOW_MESSAGE);
      }
      emitPlaybackDebugLog(
        'starvation-switch-unavailable',
        '当前线路持续或反复卡顿，但没有可切换的播放源',
        {
          ...evidence,
          currentTime: Number((video.currentTime || 0).toFixed(2)),
          sourceKey: getCurrentSourceKey(),
        }
      );
      return false;
    }
    if (evidence.isChronicStutter) {
      const candidateKey = getSourceIdentityKey(
        switchEffect.source.source,
        switchEffect.source.id
      );
      const candidateInfo = precomputedVideoInfoRef.current.get(candidateKey);
      const candidateBps =
        candidateInfo?.browserBandwidthSample?.bandwidthBps ?? null;
      if (candidateBps != null && candidateBps > 0) {
        const gate = evaluateChronicStutterSwitchCandidate({
          candidateThroughputBps: candidateBps,
          currentThroughputBps: evidence.ewmaFragmentBitrateBps,
          videoBitrateBps: evidence.videoBitrateBps,
        });
        if (!gate.accepted && gate.reason === 'all-sources-slow') {
          chronicStutterCooldownUntilRef.current =
            Date.now() + CHRONIC_STUTTER_NETWORK_SLOW_COOLDOWN_MS;
          showNetworkSlowNotice(CHRONIC_STUTTER_NETWORK_SLOW_MESSAGE);
          emitPlaybackDebugLog(
            'chronic-stutter-all-sources-slow',
            '候选线路实测速率同样偏慢，保持当前线路避免乒乓切换',
            {
              ...evidence,
              candidateKey,
              candidateThroughputBps: candidateBps,
            }
          );
          return false;
        }
      }
    }
    emitPlaybackDebugLog(
      'starvation-switch',
      '当前线路持续或反复卡顿，立即切换播放源',
      {
        ...evidence,
        currentTime: Number((video.currentTime || 0).toFixed(2)),
        nextSource: switchEffect.source.source,
        nextId: switchEffect.source.id,
        resumeTime: switchEffect.resumeTime,
      }
    );
    void runAutoRecoverySourceSwitch(
      switchEffect,
      '当前线路持续卡顿，自动切换播放源'
    );
    return true;
  };

  const getNextRecoverySource = () => {
    const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
    const currentPlayTime =
      typeof video?.currentTime === 'number'
        ? video.currentTime
        : artPlayerRef.current?.currentTime || 0;
    const selected = selectRecoveryCandidate({
      sources: availableSourcesRef.current,
      currentSourceKey: getCurrentSourceKey(),
      currentEpisodeIndex: currentEpisodeIndexRef.current,
      statuses: buildPlaybackSessionSourceStatuses(availableSourcesRef.current),
      measured: precomputedVideoInfoRef.current,
      sourceSelectionScores: sourceSelectionScoresRef.current,
      attemptedSourceKeys: autoRecoveredSourceKeysRef.current,
      authFailedSourceKeys: authFailedSourceKeysRef.current,
      sessionFailedSourceKeys,
      allowUnverifiedFallback: isVideoLoadingRef.current || currentPlayTime < 1,
    });
    return selected?.source;
  };

  const tryNudgePlayback = (
    video: HTMLVideoElement | null,
    recoveryKind?: 'R1' | 'R2'
  ) => {
    if (!video) {
      return false;
    }

    const buffered = video.buffered;
    const currentTime = video.currentTime || 0;
    const escape = planStallEscapeResume({
      currentPlayTime: currentTime,
      badPoints: playbackSessionStateRef.current.badPoints,
      sourceKey: getCurrentSourceKey(),
      mode: 'same-source',
      preferExistingWithoutRewind: true,
    });
    if (escape.action === 'skip-forward' && escape.resumeTime != null) {
      if (escape.recordBadPointAt != null) {
        rememberCurrentPlaybackBadPoint(escape.recordBadPointAt);
      }
      armSystemSeekInFlight({
        trackRecoveryTimeout: Boolean(recoveryKind),
        kind: recoveryKind,
      });
      video.currentTime = escape.resumeTime;
      return true;
    }
    if (escape.recordBadPointAt != null) {
      rememberCurrentPlaybackBadPoint(escape.recordBadPointAt);
    }

    const bufferedRanges = Array.from(
      { length: buffered.length },
      (_, index) => ({
        start: buffered.start(index),
        end: buffered.end(index),
      })
    );

    const nudgedTime = getHlsPlaybackNudgeTime({
      currentTime,
      bufferedRanges,
    });
    if (nudgedTime !== null) {
      armSystemSeekInFlight({
        trackRecoveryTimeout: Boolean(recoveryKind),
        kind: recoveryKind,
      });
      video.currentTime = nudgedTime;
      return true;
    }

    void video.play().catch(() => undefined);
    return false;
  };

  const extractHttpStatusFromFeedbackError = (
    message?: string | null
  ): number | null => {
    if (!message) return null;
    const match = message.match(/\b(403|404|410|444|451|5\d{2})\b/);
    return match ? Number(match[1]) : null;
  };

  const reportPlaybackFeedback = async (input: PlaybackFeedbackInput) => {
    const previousInferredRegion = inferLocalMediaNetworkRegion();
    recordLocalDomainOutcome({
      domain: input.playbackDomain,
      sourceKey: input.sourceKey,
      ok: input.startupSuccess,
      startupTimeMs: input.startupTimeMs ?? null,
      speedKbps: parseBrowserSpeedKbps(input.browserSpeedLabel),
      httpStatus: input.startupSuccess
        ? 200
        : extractHttpStatusFromFeedbackError(input.sessionError),
    });
    const resolvedNetworkRegion =
      input.networkRegion ??
      inferLocalMediaNetworkRegion() ??
      previousInferredRegion ??
      undefined;
    try {
      await fetch('/api/source-feedback', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ...input,
          ...(resolvedNetworkRegion
            ? { networkRegion: resolvedNetworkRegion }
            : {}),
          testSession:
            new URLSearchParams(window.location.search).get('playbackTest') ===
            '1',
        }),
      });
    } catch (error) {
      console.warn('播放反馈上报失败', error);
    }
  };

  const reportCurrentPlaybackFailureFeedback = (
    sessionError: string,
    options: { force?: boolean } = {}
  ) => {
    playbackQualityRef.current.sourceFailed(
      sessionError === 'source-change-timeout'
        ? 'source-timeout'
        : 'network-error'
    );
    const sourceKey = getCurrentSourceKey();
    if (!sourceKey) {
      return;
    }

    const now = Date.now();
    const last = lastPlaybackFailureFeedbackRef.current;
    if (
      !options.force &&
      last &&
      last.sourceKey === sourceKey &&
      last.sessionError === sessionError &&
      now - last.reportedAt < 60000
    ) {
      return;
    }

    lastPlaybackFailureFeedbackRef.current = {
      sourceKey,
      sessionError,
      reportedAt: now,
    };

    const startupTimeMs =
      playbackStartupStartedAtRef.current &&
      playbackStartupStartedAtRef.current > 0
        ? now - playbackStartupStartedAtRef.current
        : undefined;

    rememberCurrentSourcePlaybackQuality({
      mode: 'unavailable',
      startupTimeMs,
      lastError: sessionError,
      confidence: 'medium',
    });
    void reportPlaybackFeedback({
      sourceKey,
      platform: getPlaybackProbePlatform(),
      playbackDomain: getCurrentPlaybackDomain(),
      title: videoTitleRef.current,
      playbackMode: playbackModeRef.current,
      startupSuccess: false,
      startupTimeMs,
      sessionError,
    });
  };

  const getPlaybackDebugVideoSnapshot = () => {
    const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
    return {
      currentTime:
        typeof video?.currentTime === 'number'
          ? Number(video.currentTime.toFixed(2))
          : null,
      duration:
        typeof video?.duration === 'number' && Number.isFinite(video.duration)
          ? Number(video.duration.toFixed(2))
          : null,
      readyState: video?.readyState ?? null,
      networkState: video?.networkState ?? null,
      paused: video?.paused ?? null,
      ended: video?.ended ?? null,
    };
  };

  const sendPlaybackDebugLog = async (payload: PlaybackDebugLogPayload) => {
    try {
      const response = await fetch('/api/playback-debug', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        keepalive: true,
      });
      let transport: {
        saved?: boolean;
        skipped?: boolean;
        reason?: string;
      } = {};
      try {
        transport = (await response.json()) as typeof transport;
      } catch {
        transport = {
          saved: false,
          skipped: true,
          reason: 'network-error',
        };
      }

      if (transport.skipped) {
        const skipped =
          playbackAttemptReporterRef.current.resolveTransportResult({
            eventType: payload.eventType,
            transport,
          });
        if (skipped) {
          setPlaybackDebugEvents((prev) =>
            [
              {
                eventType: skipped.eventType,
                message: `channel.skipped:${String(
                  skipped.details?.reason || 'unknown'
                )}`,
                createdAt: Date.now(),
                details: skipped.details,
              },
              ...prev,
            ].slice(0, 20)
          );
        }
      }
    } catch {
      const skipped = playbackAttemptReporterRef.current.resolveTransportResult(
        {
          eventType: payload.eventType,
          transport: {
            saved: false,
            skipped: true,
            reason: 'network-error',
          },
        }
      );
      if (skipped) {
        setPlaybackDebugEvents((prev) =>
          [
            {
              eventType: skipped.eventType,
              message: 'channel.skipped:network-error',
              createdAt: Date.now(),
              details: skipped.details,
            },
            ...prev,
          ].slice(0, 20)
        );
      }
    }
  };

  const shouldSkipCanplayDebugLog = (
    playbackUrl: string | null,
    videoSnapshot: ReturnType<typeof getPlaybackDebugVideoSnapshot>
  ) => {
    const last = playbackDebugLastCanplayRef.current;
    const now = Date.now();

    if (!last) {
      playbackDebugLastCanplayRef.current = {
        playbackUrl,
        currentTime: videoSnapshot.currentTime,
        readyState: videoSnapshot.readyState,
        networkState: videoSnapshot.networkState,
        paused: videoSnapshot.paused,
        ended: videoSnapshot.ended,
        emittedAt: now,
      };
      return false;
    }

    const sameUrl = last.playbackUrl === playbackUrl;
    const timeDelta =
      typeof last.currentTime === 'number' &&
      typeof videoSnapshot.currentTime === 'number'
        ? Math.abs(last.currentTime - videoSnapshot.currentTime)
        : 0;
    const samePlaybackWindow = timeDelta < 1;
    const sameState =
      last.readyState === videoSnapshot.readyState &&
      last.networkState === videoSnapshot.networkState &&
      last.paused === videoSnapshot.paused &&
      last.ended === videoSnapshot.ended;
    const withinDebounceWindow = now - last.emittedAt < 2000;
    const shouldSkip =
      sameUrl && samePlaybackWindow && sameState && withinDebounceWindow;

    if (!shouldSkip) {
      playbackDebugLastCanplayRef.current = {
        playbackUrl,
        currentTime: videoSnapshot.currentTime,
        readyState: videoSnapshot.readyState,
        networkState: videoSnapshot.networkState,
        paused: videoSnapshot.paused,
        ended: videoSnapshot.ended,
        emittedAt: now,
      };
    }

    return shouldSkip;
  };

  const publishPlaybackAttemptEvent = (
    reported: PlaybackAttemptEvent,
    message = reported.eventType
  ) => {
    const videoSnapshot = getPlaybackDebugVideoSnapshot();
    const policy = playbackPolicyRef.current;
    const sanitizedPlayback = sanitizePlaybackEvidenceUrl(
      preferLogicalPlaybackUrl(
        typeof reported.playbackUrl === 'string' ? reported.playbackUrl : null,
        videoUrlRef.current
      )
    );

    if (!playbackDebugEnabledRef.current) {
      if (!playbackAttemptChannelSkipEmittedRef.current) {
        playbackAttemptChannelSkipEmittedRef.current = true;
        const skipped =
          playbackAttemptReporterRef.current.resolveTransportResult({
            eventType: reported.eventType,
            transport: { saved: false, skipped: true, reason: 'admin-off' },
          });
        if (skipped) {
          setPlaybackDebugEvents((prev) =>
            [
              {
                eventType: skipped.eventType,
                message: 'channel.skipped:admin-off',
                createdAt: Date.now(),
                details: skipped.details,
              },
              ...prev,
            ].slice(0, 20)
          );
        }
      }
      return;
    }

    setPlaybackDebugEvents((prev) =>
      [
        {
          eventType: reported.eventType,
          message,
          createdAt: Date.now(),
          currentTime: videoSnapshot.currentTime,
          details: reported.details,
        },
        ...prev,
      ].slice(0, 20)
    );

    void sendPlaybackDebugLog({
      sessionId: reported.sessionId,
      eventType: reported.eventType,
      sourceKey: reported.sourceKey ?? null,
      sourceChangeAttemptId: reported.sourceChangeAttemptId,
      contentKey: reported.contentKey ?? null,
      episodeIndex: reported.episodeIndex ?? null,
      playbackUrl: sanitizedPlayback.playbackUrl,
      title: videoTitleRef.current || null,
      runtime: reported.runtime ?? policy?.runtime ?? null,
      playlistFilter: policy?.playlistFilter || null,
      segmentMode: policy?.segmentMode || null,
      recoveryProfile: policy?.recoveryProfile || null,
      ...videoSnapshot,
      details: {
        message,
        platform: getPlaybackProbePlatform(),
        ...reported.details,
      },
      userAgent: summarizeUserAgent(
        typeof navigator !== 'undefined' ? navigator.userAgent : null
      ),
    });
  };

  const emitPlaybackDebugLog = (
    eventType: string,
    message: string,
    details: Record<string, unknown> = {},
    options: PlaybackDebugEmitOptions = {}
  ) => {
    const policy = options.policy ?? playbackPolicyRef.current;
    const detailPlaybackUrl =
      typeof details.playbackUrl === 'string' ? details.playbackUrl : null;
    const effectivePlaybackUrl = preferLogicalPlaybackUrl(
      options.playbackUrl,
      detailPlaybackUrl,
      videoUrlRef.current
    );

    if (
      eventType === 'video-canplay' &&
      shouldSkipCanplayDebugLog(
        effectivePlaybackUrl,
        getPlaybackDebugVideoSnapshot()
      )
    ) {
      return;
    }

    const isProbeEvent = eventType.startsWith('progressive-source-probe');
    const reported = isProbeEvent
      ? playbackAttemptReporterRef.current.reportProbeEvent({
          eventType,
          sourceKey: getCurrentSourceKey() || null,
          details: {
            message,
            platform: getPlaybackProbePlatform(),
            ...details,
          },
        })
      : playbackAttemptReporterRef.current.report({
          eventType,
          details: {
            message,
            platform: getPlaybackProbePlatform(),
            ...details,
          },
          contentKey: getPlaybackContentKey(),
          episodeIndex: currentEpisodeIndexRef.current,
          sourceKey: getCurrentSourceKey() || null,
          runtime: policy?.runtime || null,
          playbackUrl: effectivePlaybackUrl,
        });

    publishPlaybackAttemptEvent(reported, message);
  };

  const beginPlaybackAttemptForEntry = (title: string, year: string) => {
    qualityFrameCleanupRef.current?.();
    playbackQoeRef.current.finish();
    const reporter = playbackAttemptReporterRef.current;
    const dimensions = {
      contentKey: buildWatchProgressContentKey({ title, year }),
      episodeIndex: currentEpisodeIndexRef.current,
      sourceKey: getCurrentSourceKey(),
      runtime: playbackPolicyRef.current?.runtime || null,
    };
    playbackAttemptChannelSkipEmittedRef.current = false;
    startupMediaReadyRef.current = false;
    startupSelectionPendingFirstFrameRef.current = false;
    if (reporter.getSessionId()) {
      const { ended, started } = reporter.changeTitle(dimensions);
      publishPlaybackAttemptEvent(
        ended,
        'Playback attempt ended on entry change'
      );
      publishPlaybackAttemptEvent(started, 'Playback attempt started');
    } else {
      publishPlaybackAttemptEvent(
        reporter.beginAttempt(dimensions),
        'Playback attempt started'
      );
    }
    const nextLedgers = clearAttemptedLedgersOnTitleChange();
    autoRecoveredSourceKeysRef.current = nextLedgers.autoRecoveryAttempted;
    progressiveSourceProbeAttemptedKeysRef.current =
      nextLedgers.probeSchedulingAttempted;
    authFailedSourceKeysRef.current = new Set();
    resetAutoQualityUpgradeStateForScope(true);
    dispatchPlaybackSessionEvent({ type: 'recoveredSources.reset' });
    resetProgressiveSourceProbeStability();
    const entryAt = performance.now();
    const navigation = performance.getEntriesByType?.('navigation')[0];
    const clickedAt =
      playbackPreparation.consumeLaunchTiming?.(window.location.href) ?? null;
    const pageStartedAt = consumePlaybackPageEntryTime(
      navigation,
      entryAt,
      window.location.href,
      clickedAt
    );
    const sessionId = reporter.getSessionId();
    if (!sessionId) return;
    const testSession =
      new URLSearchParams(window.location.search).get('playbackTest') === '1';
    const bannerClick = takeBannerClick(new URL(window.location.href));
    startPlaybackQoe(
      { sessionId, testSession, sourceKey: getCurrentSourceKey() || null },
      bannerClick
        ? () => playbackQualityRef.current.visit({ ...bannerClick, seq: 3 })
        : undefined
    );
    playbackQualityRef.current.start({
      sessionId,
      testSession,
      contentKey: dimensions.contentKey,
      episodeIndex: dimensions.episodeIndex,
      platform: getPlaybackProbePlatform(),
      pageStartedAt,
      clickedAt,
    });
    playbackQualityRef.current.setHidden(document.visibilityState === 'hidden');
    dispatchPlaybackSessionEvent({
      type: 'startup.started',
      nowMs: entryAt,
      startedAtMs: clickedAt ?? pageStartedAt,
      hidden: document.visibilityState === 'hidden',
    });
  };

  const rememberCurrentSourcePlaybackQuality = (input: {
    mode: SourcePlaybackMode | 'unavailable';
    startupTimeMs?: number;
    browserQuality?: string;
    browserSpeedLabel?: string;
    confidence?: 'low' | 'medium' | 'high';
    lastError?: string;
  }) => {
    rememberSourcePlaybackQuality(
      getCurrentSourceKey(),
      getCurrentPlaybackDomain(),
      {
        ...input,
        episodeUrl: detailRef.current?.episodes[currentEpisodeIndexRef.current],
      }
    );
  };

  const runProgressiveSourceProbe = async () => {
    const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
    const now = Date.now();
    const hlsState = hlsRecoveryStateRef.current;
    const sessionId = hlsState.playbackSessionId;
    const foregroundSourceKey = getCurrentSourceKey();
    const episodeIndex = currentEpisodeIndexRef.current;
    const isSameProbeEpisode = () =>
      currentEpisodeIndexRef.current === episodeIndex &&
      progressMediaEpochRef.current.episodeIndex === episodeIndex;
    const foregroundReady = () =>
      Boolean(
        video &&
          !document.hidden &&
          video.readyState >= 3 &&
          getForwardBufferSecondsFromVideo(video) >=
            PROGRESSIVE_SOURCE_PROBE_BUFFER_SECONDS *
              Math.max(1, video.playbackRate)
      );
    const shouldStart = shouldStartProgressiveSourceProbe({
      now,
      stablePlaybackStartedAt: progressiveSourceProbeStableStartedAtRef.current,
      stablePlaybackDelayMs: PROGRESSIVE_SOURCE_PROBE_STABLE_DELAY_MS,
      isPaused: Boolean(video?.paused),
      isEnded: Boolean(video?.ended),
      isSeeking: Boolean(video?.seeking) || hlsState.isSeeking,
      isVideoLoading: isVideoLoadingRef.current,
      isRecoveryActive:
        waitingRecoveryTimerRef.current !== null ||
        hlsState.stallCount > 0 ||
        hlsState.stallWindowCount > 0,
      inFlight: progressiveSourceProbeAbortRef.current !== null,
      foregroundReady: foregroundReady(),
    });

    if (!shouldStart) {
      return;
    }

    const candidates = selectProgressiveSourceProbeCandidates({
      sources: availableSourcesRef.current,
      currentSourceKey: foregroundSourceKey,
      attemptedSourceKeys: new Set([
        ...Array.from(progressiveSourceProbeAttemptedKeysRef.current),
        ...Array.from(autoRecoveredSourceKeysRef.current),
      ]),
      statuses: precomputedSourceStatusesRef.current,
      scores: sourceSelectionScoresRef.current,
      currentEpisodeIndex: episodeIndex,
      limit: PROGRESSIVE_SOURCE_PROBE_LIMIT,
      getSourceKey: (source) => getSourceIdentityKey(source.source, source.id),
      hasObservedCnRoute: inferLocalMediaNetworkRegion() !== null,
    });
    const candidate = candidates[0];

    if (!candidate) {
      progressiveSourceProbeStableStartedAtRef.current = Date.now();
      return;
    }

    const sourceKey = getSourceIdentityKey(candidate.source, candidate.id);
    const episodeUrl = candidate.episodes[episodeIndex];
    const domain = getSourceDomainFromEpisodes([episodeUrl]);
    const previousStatus =
      precomputedSourceStatusesRef.current.get(sourceKey) ?? null;
    const attempted = progressiveSourceProbeAttemptedKeysRef.current;
    attempted.add(sourceKey);
    const controller = new AbortController();
    progressiveSourceProbeAbortRef.current = controller;
    const sameCandidateUrl = () =>
      availableSourcesRef.current.some(
        (source) =>
          getSourceIdentityKey(source.source, source.id) === sourceKey &&
          source.episodes?.[episodeIndex] === episodeUrl
      );
    const isCurrentProbe = () =>
      !controller.signal.aborted &&
      artPlayerRef.current?.video === video &&
      hlsRecoveryStateRef.current.playbackSessionId === sessionId &&
      getCurrentSourceKey() === foregroundSourceKey &&
      isSameProbeEpisode() &&
      sameCandidateUrl();

    const probingStatus =
      previousStatus?.kind === 'direct' || previousStatus?.kind === 'playable'
        ? null
        : createSourceStatus('probing', {
            ...previousStatus,
            domain,
            reason: '后台测速中',
          });
    const restoreProbeStatus = (latestStatus: SourceStatus | undefined) => {
      // 排名回包会复制状态对象，仍保留本次探测的原因和时间戳。
      if (
        !probingStatus ||
        latestStatus?.kind !== 'probing' ||
        latestStatus.reason !== probingStatus.reason ||
        latestStatus.updatedAt !== probingStatus.updatedAt
      ) {
        return null;
      }
      return {
        ...(previousStatus ||
          getRememberedSourceStatusForSource(
            sourceKey,
            candidate.episodes,
            episodeIndex
          ) ||
          createSourceStatus('idle', { domain })),
        rankScore: latestStatus.rankScore,
        rankScoreWithoutCron: latestStatus.rankScoreWithoutCron,
        rankingSource: latestStatus.rankingSource,
      };
    };
    const retainProbeEvidence = (
      reason: string,
      metadata?: SourceVideoInfo,
      extra?: Record<string, unknown>
    ) => {
      const statuses = new Map(precomputedSourceStatusesRef.current);
      const latest = statuses.get(sourceKey);
      const status =
        restoreProbeStatus(latest) ||
        latest ||
        previousStatus ||
        createSourceStatus('idle', { domain });
      statuses.set(sourceKey, status);
      const measured = new Map(precomputedVideoInfoRef.current);
      const existing = measured.get(sourceKey);
      measured.set(sourceKey, markBrowserSpeedUnmeasured(existing ?? metadata));
      setPrecomputedSourceStatuses(statuses);
      setPrecomputedVideoInfo(measured);
      updateSourceSelectionScores(
        availableSourcesRef.current,
        statuses,
        measured
      );
      emitPlaybackDebugLog(
        'progressive-source-probe-unmeasured',
        '候选线路本机速度未测得',
        {
          sourceKey,
          reason,
          quality: metadata?.quality,
          pingTime: metadata?.pingTime,
          ...extra,
        }
      );
    };
    if (probingStatus) {
      const statuses = new Map(precomputedSourceStatusesRef.current);
      statuses.set(sourceKey, probingStatus);
      setPrecomputedSourceStatuses(statuses);
    }

    emitPlaybackDebugLog(
      'progressive-source-probe-start',
      '开始后台测速候选源',
      {
        sourceKey,
        source: candidate.source,
        sourceId: candidate.id,
        domain,
      }
    );

    const probeStartedAt = performance.now();
    try {
      const testResult = await probeCoordinatorRef.current.scheduleBackground(
        ({ signal }) =>
          getVideoResolutionFromM3u8(episodeUrl, {
            timeoutMs: PROGRESSIVE_SOURCE_PROBE_SOFT_TIMEOUT_MS,
            background: true,
            signal,
            extension: {
              maxTimeoutMs: PROGRESSIVE_SOURCE_PROBE_MAX_TIMEOUT_MS,
              canContinue: () => {
                const currentState = hlsRecoveryStateRef.current;
                return Boolean(
                  video &&
                    !signal.aborted &&
                    isCurrentProbe() &&
                    foregroundReady() &&
                    !video.paused &&
                    !video.ended &&
                    !video.seeking &&
                    !currentState.isSeeking &&
                    !isVideoLoadingRef.current &&
                    waitingRecoveryTimerRef.current === null &&
                    currentState.stallCount === 0 &&
                    currentState.stallWindowCount === 0
                );
              },
            },
          }),
        {
          id: `progressive-probe-${sourceKey}-${episodeIndex}`,
          signal: controller.signal,
          requeueOnPreempt: false,
        }
      );

      if (
        isCurrentProbe() &&
        precomputedSourceStatusesRef.current.get(sourceKey)?.reason !==
          SOURCE_CORS_BLOCKED_REASON
      ) {
        if (!isBrowserSourceMeasurement(testResult)) {
          retainProbeEvidence('metadata-only', testResult, {
            elapsedMs: Math.round(performance.now() - probeStartedAt),
          });
          return;
        }
        const nextVideoInfo = new Map(precomputedVideoInfoRef.current);
        nextVideoInfo.set(sourceKey, testResult);
        setPrecomputedVideoInfo(nextVideoInfo);

        const nextStatuses = new Map(precomputedSourceStatusesRef.current);
        nextStatuses.set(
          sourceKey,
          createSourceStatus('direct', {
            reason: '本机后台测速通过',
            playbackMode: 'direct',
            domain,
            measured: testResult,
            rankScoreWithoutCron:
              nextStatuses.get(sourceKey)?.rankScoreWithoutCron ??
              previousStatus?.rankScoreWithoutCron,
            rankScore:
              nextStatuses.get(sourceKey)?.rankScore ??
              previousStatus?.rankScore,
            rankingSource:
              nextStatuses.get(sourceKey)?.rankingSource ??
              previousStatus?.rankingSource,
            stabilityScore:
              nextStatuses.get(sourceKey)?.stabilityScore ??
              previousStatus?.stabilityScore,
            fromMemory: true,
            localConfidence: 'medium',
          })
        );
        setPrecomputedSourceStatuses(nextStatuses);
        updateSourceSelectionScores(
          availableSourcesRef.current,
          nextStatuses,
          nextVideoInfo
        );
        rememberSourcePlaybackQuality(sourceKey, domain, {
          mode: 'direct',
          episodeUrl,
          browserQuality:
            testResult.quality &&
            testResult.quality !== '未知' &&
            testResult.quality !== '错误'
              ? testResult.quality
              : undefined,
          browserSpeedLabel: testResult.loadSpeed,
          confidence: 'medium',
        });
        recordLocalDomainOutcome({
          domain,
          sourceKey,
          ok: true,
          startupTimeMs: testResult.pingTime > 0 ? testResult.pingTime : null,
          speedKbps: parseBrowserSpeedKbps(testResult.loadSpeed),
          httpStatus: 200,
        });
        emitPlaybackDebugLog(
          'progressive-source-probe-success',
          '候选源后台测速通过',
          {
            sourceKey,
            quality: testResult.quality,
            loadSpeed: testResult.loadSpeed,
            pingTime: testResult.pingTime,
          }
        );
        maybeTriggerAutoQualityUpgradeRef.current('progressive-source-probe');
      }
    } catch (error) {
      if (isCurrentProbe()) {
        const reason = error instanceof Error ? error.message : '后台测速失败';
        const nextStatuses = new Map(precomputedSourceStatusesRef.current);
        const latestStatus = nextStatuses.get(sourceKey);
        if (latestStatus?.reason === SOURCE_CORS_BLOCKED_REASON) return;
        if (
          error instanceof SourceSpeedProbeTimeoutError ||
          latestStatus?.kind === 'direct' ||
          latestStatus?.kind === 'playable'
        ) {
          retainProbeEvidence(
            error instanceof SourceSpeedProbeTimeoutError
              ? 'timeout'
              : 'probe-error',
            undefined,
            error instanceof SourceSpeedProbeTimeoutError && error.diagnostics
              ? {
                  elapsedMs: error.diagnostics.elapsedMs,
                  pingTime: error.diagnostics.pingTime || undefined,
                  sampleCount: error.diagnostics.sampleCount,
                  sampleBytes: error.diagnostics.sampleBytes,
                }
              : { elapsedMs: Math.round(performance.now() - probeStartedAt) }
          );
          return;
        }
        nextStatuses.set(
          sourceKey,
          createProgressiveSourceProbeFailureStatus({
            domain,
            reason,
          })
        );
        const nextVideoInfo = new Map(precomputedVideoInfoRef.current);
        nextVideoInfo.set(sourceKey, {
          quality: '错误',
          loadSpeed: '未知',
          pingTime: 0,
          hasError: true,
          errorReason: reason,
        });
        setPrecomputedSourceStatuses(nextStatuses);
        setPrecomputedVideoInfo(nextVideoInfo);
        updateSourceSelectionScores(
          availableSourcesRef.current,
          nextStatuses,
          nextVideoInfo
        );
        rememberSourcePlaybackQuality(sourceKey, domain, {
          mode: 'unavailable',
          episodeUrl,
          lastError: reason,
          confidence: 'low',
        });
        recordLocalDomainOutcome({
          domain,
          sourceKey,
          ok: false,
          httpStatus: extractHttpStatusFromFeedbackError(reason),
        });
        // Expected misses are common (CORS/timeout); keep them as soft probe
        // observations so admin monitors do not treat them as playback errors.
        emitPlaybackDebugLog(
          'progressive-source-probe-miss',
          '候选源后台测速未通过，仅保留手动尝试',
          {
            sourceKey,
            reason,
          }
        );
      }
    } finally {
      progressiveSourceProbeAbortRef.current = null;
      if (!isCurrentProbe()) {
        attempted.delete(sourceKey);
        const restoredStatus = restoreProbeStatus(
          precomputedSourceStatusesRef.current.get(sourceKey)
        );
        if (restoredStatus) {
          const restoredStatuses = new Map(
            precomputedSourceStatusesRef.current
          );
          if (isSameProbeEpisode() && sameCandidateUrl()) {
            restoredStatuses.set(sourceKey, restoredStatus);
          } else restoredStatuses.delete(sourceKey);
          setPrecomputedSourceStatuses(restoredStatuses);
        }
      } else {
        clearProgressiveSourceProbeTimer();
        progressiveSourceProbeTimerRef.current = window.setTimeout(() => {
          progressiveSourceProbeTimerRef.current = null;
          void runProgressiveSourceProbe();
        }, PROGRESSIVE_SOURCE_PROBE_INTERVAL_MS);
      }
    }
  };

  const scheduleProgressiveSourceProbe = () => {
    if (typeof window === 'undefined') {
      return;
    }

    if (progressiveSourceProbeStableStartedAtRef.current <= 0) {
      progressiveSourceProbeStableStartedAtRef.current = Date.now();
    }

    if (
      progressiveSourceProbeTimerRef.current !== null ||
      progressiveSourceProbeAbortRef.current !== null
    ) {
      return;
    }

    const delay = Math.max(
      PROGRESSIVE_SOURCE_PROBE_MIN_RECHECK_MS,
      PROGRESSIVE_SOURCE_PROBE_STABLE_DELAY_MS -
        (Date.now() - progressiveSourceProbeStableStartedAtRef.current)
    );
    progressiveSourceProbeTimerRef.current = window.setTimeout(() => {
      progressiveSourceProbeTimerRef.current = null;
      void runProgressiveSourceProbe();
    }, delay);
  };

  // 播放源优选函数
  const preferBestSource = async (
    sources: SearchResult[],
    options: {
      signal?: AbortSignal;
      background?: boolean;
      initial?: boolean;
    } = {}
  ): Promise<SearchResult | null> => {
    const preferenceGeneration = ++sourcePreferenceGenerationRef.current;
    const episodeIndex = currentEpisodeIndexRef.current;
    const preferenceStillCurrent = () =>
      preferenceGeneration === sourcePreferenceGenerationRef.current &&
      episodeIndex === currentEpisodeIndexRef.current &&
      !options.signal?.aborted;
    const startedAt = Date.now();
    const sourceEntries = sources
      .filter((source) => source.episodes?.[episodeIndex])
      .map((source) => ({
        source,
        sourceKey: getSourceIdentityKey(source.source, source.id),
        rememberedStatus: getRememberedSourceStatusForSource(
          getSourceIdentityKey(source.source, source.id),
          source.episodes,
          episodeIndex
        ),
      }));
    const initialStatuses = new Map(precomputedSourceStatusesRef.current);
    sourceEntries.forEach(({ sourceKey, rememberedStatus }) => {
      if (rememberedStatus && !initialStatuses.has(sourceKey)) {
        initialStatuses.set(sourceKey, rememberedStatus);
      }
    });

    setPrecomputedSourceStatuses(initialStatuses);

    const username = getRuntimeCurrentUser()?.username;
    const experiment =
      options.initial &&
      sourceEntries.length > 1 &&
      window.RUNTIME_CONFIG?.SOURCE_RANKING_EXPERIMENT_ENABLED &&
      window.RUNTIME_CONFIG?.SOURCE_RANKING_ENABLED &&
      username
        ? sourceRankingExperimentPolicy(username)
        : null;

    const scoreCurrentSelection = () =>
      updateSourceSelectionScores(
        sources,
        precomputedSourceStatusesRef.current,
        precomputedVideoInfoRef.current
      );

    const pickBestSource = (onlyConfirmed = false) =>
      selectInitialSourceCandidate({
        sources: onlyConfirmed
          ? sources.filter((source) => {
              const status = precomputedSourceStatusesRef.current.get(
                getSourceIdentityKey(source.source, source.id)
              );
              return status?.kind === 'direct' || status?.kind === 'playable';
            })
          : sources,
        currentEpisodeIndex: episodeIndex,
        statuses: precomputedSourceStatusesRef.current,
        measured: precomputedVideoInfoRef.current,
        sourceSelectionScores:
          experiment === SOURCE_RANKING_EXPERIMENT_POLICIES.control
            ? buildSourceSelectionScores({
                sources,
                statuses: precomputedSourceStatusesRef.current,
                measured: precomputedVideoInfoRef.current,
                currentEpisodeIndex: episodeIndex,
                includeHistoricalRank: false,
                getSourceKey: (source) =>
                  getSourceIdentityKey(source.source, source.id),
              })
            : scoreCurrentSelection(),
      })?.source || null;

    if (sourceEntries.length <= 1) return pickBestSource();

    const requestSources = sourceEntries.map(({ source, sourceKey }) => ({
      sourceKey,
      episodeUrl: source.episodes[episodeIndex],
    }));
    const requestedUrls = new Map(
      requestSources.map(({ sourceKey, episodeUrl }) => [sourceKey, episodeUrl])
    );
    let confirmStartupBatch: () => void = () => undefined;
    const confirmedStartupBatch = new Promise<void>((resolve) => {
      confirmStartupBatch = resolve;
    });
    const appliedResults = new Set<string>();

    let startupSelectionCompleted = Boolean(options.background);
    const ensureStartupCriticalWindowForBgBatches = () => {
      startupSelectionCompleted = true;
      startupSelectionPendingFirstFrameRef.current = true;
      syncProbeCoordinatorCriticalWindows(playbackSessionStateRef.current);
    };

    const applyPreferenceResults = (
      preferenceData: Awaited<
        ReturnType<typeof fetchSourcePreferencesInBatches>
      >
    ) => {
      if (!preferenceStillCurrent()) {
        return;
      }
      const statusMap = new Map(precomputedSourceStatusesRef.current);
      const videoInfoMap = new Map(precomputedVideoInfoRef.current);
      const latestUrls = new Map(
        availableSourcesRef.current.map((source) => [
          getSourceIdentityKey(source.source, source.id),
          source.episodes?.[episodeIndex],
        ])
      );
      preferenceData.results.forEach((result) => {
        if (
          appliedResults.has(result.sourceKey) ||
          !requestedUrls.has(result.sourceKey) ||
          (latestUrls.has(result.sourceKey) &&
            latestUrls.get(result.sourceKey) !==
              requestedUrls.get(result.sourceKey))
        ) {
          return;
        }
        appliedResults.add(result.sourceKey);
        const existingStatus = statusMap.get(result.sourceKey);
        if (result.kind === 'unknown') {
          statusMap.set(result.sourceKey, {
            ...(existingStatus || createSourceStatus('idle')),
            rankScore: result.rankScore,
            rankScoreWithoutCron: result.rankScoreWithoutCron,
            rankingSource: result.rankingSource,
            stabilityScore:
              result.stabilityScore ?? existingStatus?.stabilityScore,
          });
          return;
        }
        const rawMeasured = buildVideoInfoFromPreferenceResult(result);
        const measured =
          rawMeasured && result.headroomRatio != null
            ? { ...rawMeasured, headroomRatio: result.headroomRatio }
            : rawMeasured;
        const canRescueFromMemory =
          existingStatus?.kind === 'unavailable' &&
          existingStatus.fromMemory &&
          result.kind === 'direct';

        if (
          existingStatus &&
          (isBrowserSourceMeasurement(videoInfoMap.get(result.sourceKey)) ||
            (existingStatus.fromMemory &&
              existingStatus.kind !== 'idle' &&
              !canRescueFromMemory &&
              result.reason !== SOURCE_CORS_BLOCKED_REASON))
        ) {
          statusMap.set(result.sourceKey, {
            ...existingStatus,
            rankScore: result.rankScore,
            rankScoreWithoutCron: result.rankScoreWithoutCron,
            rankingSource: result.rankingSource,
            stabilityScore:
              result.stabilityScore ?? existingStatus.stabilityScore,
            updatedAt: Math.max(
              existingStatus.updatedAt || 0,
              result.updatedAt || 0
            ),
          });
          if (result.headroomRatio != null) {
            const existingInfo = videoInfoMap.get(result.sourceKey);
            if (existingInfo && existingInfo.headroomRatio == null) {
              videoInfoMap.set(result.sourceKey, {
                ...existingInfo,
                headroomRatio: result.headroomRatio,
              });
            }
          }
          return;
        }

        const statusOptions = {
          reason: result.reason,
          playbackMode: result.kind === 'unavailable' ? undefined : result.kind,
          domain: result.domain || existingStatus?.domain || null,
          measured: measured || undefined,
          updatedAt: result.updatedAt,
          rankingSource: result.rankingSource,
          rankScore: result.rankScore,
          rankScoreWithoutCron: result.rankScoreWithoutCron,
          stabilityScore:
            result.stabilityScore ?? existingStatus?.stabilityScore,
        };
        const nextStatus =
          canRescueFromMemory && (!measured || measured.speedPending)
            ? createPlayableSourceStatus({
                ...statusOptions,
                reason: result.reason || '后端检测通过，可尝试播放',
              })
            : createSourceStatus(result.kind, statusOptions);

        statusMap.set(result.sourceKey, nextStatus);
        if (measured) {
          const previousInfo = videoInfoMap.get(result.sourceKey);
          videoInfoMap.set(
            result.sourceKey,
            previousInfo?.browserSpeedUnmeasured
              ? markBrowserSpeedUnmeasured(measured)
              : measured
          );
        } else if (result.kind === 'unavailable') {
          videoInfoMap.delete(result.sourceKey);
        }
      });

      setPrecomputedSourceStatuses(statusMap);
      setPrecomputedVideoInfo(videoInfoMap);
      scoreCurrentSelection();
      if (
        startupMediaReadyRef.current &&
        progressMediaEpochRef.current.ready &&
        progressMediaEpochRef.current.episodeIndex === episodeIndex
      ) {
        maybeTriggerAutoQualityUpgradeRef.current('source-preference-batch');
      }
      if (
        !options.background &&
        preferenceData.results.some((result) => {
          const kind = statusMap.get(result.sourceKey)?.kind;
          return (
            result.kind === 'direct' &&
            appliedResults.has(result.sourceKey) &&
            (kind === 'direct' || kind === 'playable')
          );
        })
      ) {
        // Mark startup selection completed and activate the startup critical
        // window synchronously before fetchSourcePreferencesInBatches advances
        // to the next batch on the same microtask turn, closing the handoff gap.
        ensureStartupCriticalWindowForBgBatches();
        confirmStartupBatch();
      }
    };

    // Each batch updates evidence once. After selecting a line, remaining
    // background batches wait for ProbeCoordinator critical windows (startup,
    // seek, switching, recovery) to clear before firing.
    const preferencePromise = fetchSourcePreferencesInBatches(requestSources, {
      signal: options.signal,
      background: options.background,
      startupProbe: !options.background,
      onBatch: applyPreferenceResults,
      waitBeforeBatch: async (_batchIndex, signal) => {
        if (!startupSelectionCompleted) return;
        await waitForProbeCoordinatorBackgroundWindow(signal);
      },
    });
    let preferenceSettled = false;
    const settledPromise = preferencePromise
      .then((data) => {
        preferenceSettled = true;
        return data;
      })
      .catch((error) => {
        preferenceSettled = true;
        if (preferenceStillCurrent()) {
          console.warn('线路优选读取失败，继续使用本地状态', error);
        }
        return null;
      });

    if (options.background) return null;

    await Promise.race([
      settledPromise,
      confirmedStartupBatch,
      new Promise<null>((resolve) =>
        window.setTimeout(resolve, SOURCE_PREFERENCE_FAST_BUDGET_MS, null)
      ),
    ]);
    if (!preferenceStillCurrent()) {
      startupSelectionPendingFirstFrameRef.current = false;
      syncProbeCoordinatorCriticalWindows(playbackSessionStateRef.current);
      return null;
    }
    let confirmed = pickBestSource(true);
    if (!preferenceSettled && !confirmed) {
      await Promise.race([
        settledPromise,
        confirmedStartupBatch,
        new Promise<null>((resolve) =>
          window.setTimeout(
            resolve,
            Math.max(
              0,
              SOURCE_PREFERENCE_MAX_BUDGET_MS - (Date.now() - startedAt)
            ),
            null
          )
        ),
      ]);
      if (!preferenceStillCurrent()) {
        startupSelectionPendingFirstFrameRef.current = false;
        syncProbeCoordinatorCriticalWindows(playbackSessionStateRef.current);
        return null;
      }
      confirmed = pickBestSource(true);
    }

    const bestSource = confirmed || pickBestSource();
    if (bestSource && experiment) {
      playbackQualityRef.current.markInitialSourceRanking(
        getSourceIdentityKey(bestSource.source, bestSource.id),
        experiment
      );
    }

    console.log('播放源优选结果:', {
      selected: bestSource?.source_name,
      trustworthy: Boolean(confirmed),
      waitedMs: Date.now() - startedAt,
      preferenceSettled,
      progressiveProbe: true,
    });

    if (bestSource) {
      ensureStartupCriticalWindowForBgBatches();
    } else {
      startupSelectionCompleted = true;
      startupSelectionPendingFirstFrameRef.current = false;
      syncProbeCoordinatorCriticalWindows(playbackSessionStateRef.current);
    }
    return bestSource;
  };

  const getNetworkConnectionInfo = (): NetworkInformationLike | null => {
    if (typeof navigator === 'undefined') return null;
    const nav = navigator as Navigator & {
      connection?: NetworkInformationLike;
      mozConnection?: NetworkInformationLike;
      webkitConnection?: NetworkInformationLike;
    };
    return nav.connection ?? nav.mozConnection ?? nav.webkitConnection ?? null;
  };

  const buildPrewarmIdentityForEpisode = (
    detailData: SearchResult | null | undefined,
    episodeIndex: number
  ): NextEpisodePrewarmIdentity | null => {
    if (!detailData || !detailData.episodes) return null;
    const directUrl = detailData.episodes[episodeIndex]?.trim() || '';
    if (!directUrl) return null;
    const sourceKey = getSourceIdentityKey(detailData.source, detailData.id);
    if (!sourceKey) return null;
    return {
      contentKey: getPlaybackContentKey(),
      sourceKey,
      episodeIndex,
      directUrl,
    };
  };

  const maybeTriggerNextEpisodePrewarm = (
    video: HTMLVideoElement | null | undefined
  ) => {
    if (
      !video ||
      typeof document === 'undefined' ||
      document.visibilityState === 'hidden'
    ) {
      return;
    }
    const d = detailRef.current;
    const idx = currentEpisodeIndexRef.current;
    const hasNextEpisode = Boolean(
      d && d.episodes && idx >= 0 && idx + 1 < d.episodes.length
    );
    if (!hasNextEpisode || !d) return;
    if (
      !progressMediaEpochRef.current.ready ||
      progressMediaEpochRef.current.episodeIndex !== idx ||
      sourceChangeMediaAttemptRef.current !== null ||
      resumeTimeRef.current != null
    ) {
      return;
    }
    if (playbackModeRef.current !== 'direct') {
      return;
    }

    const currentTime = Number(video.currentTime || 0);
    const duration = Number(
      video.duration || artPlayerRef.current?.duration || 0
    );
    const forwardBufferSeconds = getForwardBufferSecondsFromVideo(video);
    const isPaused =
      Boolean(video.paused) ||
      playbackSessionStateRef.current.playbackIntent === 'user-paused';
    const isCriticalWindowActive =
      probeCoordinatorRef.current.isCriticalWindowActive() ||
      Boolean(video.seeking) ||
      hlsRecoveryStateRef.current.isSeeking ||
      playbackStarvationRef.current.runwayStarvingSinceMs !== null;

    const effectiveOutroStartSec =
      d.episodes.length > 1
        ? computeEffectiveOutroStartSec(duration, introOutroConfigRef.current)
        : undefined;

    if (
      !shouldStartNextEpisodePrewarm({
        currentTime,
        duration,
        forwardBufferSeconds,
        adSkipWindows: playbackSessionStateRef.current.adSkipWindows,
        outroStartSec: effectiveOutroStartSec,
        isPaused,
        isCriticalWindowActive,
        hasNextEpisode,
      })
    ) {
      return;
    }

    const nextEpisodeIndex = idx + 1;
    const identity = buildPrewarmIdentityForEpisode(d, nextEpisodeIndex);
    if (!identity) return;

    const nextPlaybackPolicy = resolveHlsPlaybackPolicy({
      directUrl: identity.directUrl,
      appleCapabilities: getApplePlaybackCapabilities(),
    });
    if (
      nextPlaybackPolicy.deviceUnsupported ||
      nextPlaybackPolicy.mode !== 'direct'
    ) {
      return;
    }

    const prewarmPolicy = resolveNextEpisodePrewarmPolicy({
      runtime: getPlaybackProbePlatform(),
      connection: getNetworkConnectionInfo(),
    });
    if (prewarmPolicy.mode === 'off') {
      return;
    }

    const currentState = nextEpisodePrewarmRef.current.getState();
    if (
      (currentState.status === 'prewarming' ||
        currentState.status === 'ready' ||
        currentState.status === 'degraded-manifest-only') &&
      isSamePrewarmIdentity(currentState.identity, identity)
    ) {
      return;
    }

    const activeHls = video.hls as { bandwidthEstimate?: number } | undefined;
    const activeHlsBandwidthEstimate =
      typeof activeHls?.bandwidthEstimate === 'number' &&
      Number.isFinite(activeHls.bandwidthEstimate) &&
      activeHls.bandwidthEstimate > 0
        ? activeHls.bandwidthEstimate
        : getInitialHlsBandwidthEstimate(
            videoUrlRef.current,
            precomputedVideoInfoRef.current.get(identity.sourceKey)
          );

    const capturedSource = d.source;
    const capturedId = d.id;
    const taskId = `next-episode-prewarm:${identity.sourceKey}:${identity.episodeIndex}`;
    const scheduledKey = `${taskId}:${identity.directUrl}`;
    if (prewarmScheduledIdentityKeyRef.current === scheduledKey) {
      return;
    }
    prewarmScheduledIdentityKeyRef.current = scheduledKey;

    void probeCoordinatorRef.current
      .scheduleBackground(
        async ({ signal }) => {
          if (signal.aborted) return;
          await nextEpisodePrewarmRef.current.startPrewarm({
            identity,
            mode: prewarmPolicy.mode,
            maxSegmentBytes: prewarmPolicy.maxSegmentBytes,
            bandwidthEstimateBps: activeHlsBandwidthEstimate,
            signal,
            fetchAdSkipConfig: async ({ signal: adSignal }) => {
              if (adSignal.aborted) return null;
              return getAdSkipConfig(
                capturedSource,
                capturedId,
                nextEpisodeIndex
              );
            },
          });
        },
        {
          id: taskId,
          requeueOnPreempt: false,
        }
      )
      .catch(() => undefined)
      .finally(() => {
        if (prewarmScheduledIdentityKeyRef.current === scheduledKey) {
          prewarmScheduledIdentityKeyRef.current = null;
        }
      });
  };

  // 更新视频地址
  const updateVideoUrl = (
    detailData: SearchResult | null,
    episodeIndex: number
  ) => {
    if (
      !detailData ||
      !detailData.episodes ||
      episodeIndex >= detailData.episodes.length
    ) {
      dispatchVideoPlaybackUi({ type: 'url.clear' });
      return;
    }
    if (!canStartStartupWork()) {
      void waitForStartupWork().then((allowed) => {
        if (
          allowed &&
          detailData?.source === detailRef.current?.source &&
          detailData?.id === detailRef.current?.id &&
          episodeIndex === currentEpisodeIndexRef.current
        )
          updateVideoUrlRef.current(detailData, episodeIndex);
      });
      return;
    }
    const directUrl = detailData?.episodes[episodeIndex] || '';
    originalVideoUrlRef.current = directUrl;
    sourceFallbackAttemptedRef.current = false;
    const targetIdentity = buildPrewarmIdentityForEpisode(
      detailData,
      episodeIndex
    );
    invalidatePrewarmUnlessTarget(targetIdentity, 'update-video-url-mismatch');
    const prewarmedAd = targetIdentity
      ? nextEpisodePrewarmRef.current.consumeAdSkipResult(targetIdentity)
      : null;
    if (prewarmedAd) {
      adSkipLoadGenerationRef.current += 1;
      lastLoadedAnalyzerAdSkipSignatureRef.current = prewarmedAd.signature;
      dispatchPlaybackSessionEvent({
        type: 'adSkipWindows.loaded',
        windows: mergeAdSkipWindowsForLoad({
          persisted: prewarmedAd.mergedConfig?.windows ?? [],
          analyzer: prewarmedAd.skipWindows,
        }).map((window) => ({
          ...window,
          scopeSource: detailData.source,
          scopeId: detailData.id,
          scopeEpisodeIndex: episodeIndex,
        })),
      });
    } else {
      // Empty string matches the 0-window signature from CustomHlsJsLoader so
      // an empty analyzer result never triggers a duplicate /api/ad-skip fetch.
      lastLoadedAnalyzerAdSkipSignatureRef.current = '';
      void loadMergedAdSkipWindows([]);
    }

    const playbackPolicy = resolveHlsPlaybackPolicy({
      directUrl,
      appleCapabilities: getApplePlaybackCapabilities(),
    });

    playbackPolicyRef.current = playbackPolicy;
    logHlsPlaybackPolicy(directUrl, playbackPolicy.url, playbackPolicy);
    if (playbackPolicy.deviceUnsupported) {
      clearSourceChangeTimeoutTimer();
      dispatchVideoPlaybackUi({ type: 'url.clear' });
      dispatchVideoPlaybackUi({ type: 'loading.end' });
      setPlaybackError(
        '当前系统版本不支持播放，请升级至 iOS / iPadOS 17.1 及以上版本',
        'device-unsupported'
      );
      return;
    }

    const nextUrl = playbackPolicy.url;

    const pendingSourceAttempt = sourceChangeMediaAttemptRef.current;
    const reloadSameUrlForSourceSwitch =
      nextUrl === videoUrlRef.current &&
      Boolean(
        pendingSourceAttempt &&
          !pendingSourceAttempt.mediaFinalized &&
          pendingSourceAttempt.sourceKey ===
            getSourceIdentityKey(detailData.source, detailData.id)
      );
    const reloadEpisodeAtSameUrl =
      nextUrl === videoUrlRef.current && episodeMetadataPendingRef.current;
    if (
      nextUrl !== videoUrlRef.current ||
      reloadEpisodeAtSameUrl ||
      reloadSameUrlForSourceSwitch
    ) {
      startupFeedbackSentRef.current = false;
      playbackStartupStartedAtRef.current = Date.now();
      startHlsPlaybackSession();
      resetHlsRecoveryCounters();
      scheduleSourceChangeTimeout({
        source: detailData,
        targetIndex: episodeIndex,
        resumeTime: resumeTimeRef.current,
        reason: '播放源起播超时',
        playbackUrl: nextUrl,
        reusePendingAttempt: true,
      });
      videoUrlRef.current = nextUrl;
      playbackModeRef.current = playbackPolicy.mode;
      // 换集/换址时一次写入 URL、加载态与播放模式，避免同 effect 内多次 setState
      dispatchVideoPlaybackUi({
        type: 'url.start',
        videoUrl: nextUrl,
        playbackMode: playbackPolicy.mode,
        stage: reloadSameUrlForSourceSwitch ? 'sourceChanging' : 'initing',
      });
      // Different episode slots or source aliases may share a URL. Reload via
      // our controlled direct HLS switch so neither hangs for 10s.
      if (
        (reloadEpisodeAtSameUrl || reloadSameUrlForSourceSwitch) &&
        artPlayerRef.current
      ) {
        if (mountHlsOnPlayerRef.current) {
          mountHlsOnPlayerRef.current(artPlayerRef.current, nextUrl);
        } else {
          artPlayerRef.current.url = nextUrl;
        }
      }
    } else {
      applyPlaybackMode(playbackPolicy.mode);
    }
  };

  const updateVideoUrlRef = useRef(updateVideoUrl);
  useEffect(() => {
    updateVideoUrlRef.current = updateVideoUrl;
  });

  const runRecoveryProbe = async (
    probe: Extract<
      PlaybackSessionEffect,
      { type: 'probeRecoverySources' }
    >['probe']
  ) => {
    const controller = new AbortController();
    recoveryProbeAbortRef.current = controller;
    const started = performance.now();
    emitPlaybackDebugLog('recovery-probe-start', '验证剩余线路的续播分片', {
      candidates: probe.candidates.map((item) => item.sourceKey),
      position: probe.position,
      timeoutMs: RECOVERY_SOURCE_PROBE_TIMEOUT_MS,
    });
    const probeResult = await probeCoordinatorRef.current
      .scheduleUrgent(
        ({ signal }) =>
          probeRecoverySourcesDetailed(
            probe,
            signal,
            RECOVERY_SOURCE_PROBE_TIMEOUT_MS
          ),
        {
          id: `recovery-probe-${started}`,
          signal: controller.signal,
        }
      )
      .catch(() => ({
        winner: null,
        deadSourceKeys: [] as string[],
        timedOutSourceKeys: [] as string[],
        outcomes: [],
      }));
    if (controller.signal.aborted) return;
    if (probeResult.deadSourceKeys.length > 0) {
      const candidateUrlByKey = new Map(
        probe.candidates.map((item) => [item.sourceKey, item.url])
      );
      const outcomeByKey = new Map(
        probeResult.outcomes.map((item) => [item.sourceKey, item])
      );
      for (const deadKey of probeResult.deadSourceKeys) {
        const deadUrl = candidateUrlByKey.get(deadKey);
        if (!deadUrl) continue;
        const outcome = outcomeByKey.get(deadKey);
        recordSessionDeadDomain(deadUrl, {
          status: outcome?.httpStatus ?? null,
          reason: outcome?.reason || 'recovery-probe-dead',
        });
      }
    }
    syncPlaybackSessionSources();
    if (
      controller.signal.aborted ||
      playbackSessionStateRef.current.deferredSourceRecovery?.probe !== probe
    )
      return;
    emitPlaybackDebugLog('recovery-probe-finish', '续播分片验证结束', {
      winner: probeResult.winner,
      winnerThroughputBps:
        'winnerThroughputBps' in probeResult
          ? probeResult.winnerThroughputBps ?? null
          : null,
      deadCount: probeResult.deadSourceKeys.length,
      timedOutCount: probeResult.timedOutSourceKeys.length,
      elapsedMs: Math.round(performance.now() - started),
    });
    const chronicCtx = chronicStutterPendingProbeRef.current;
    chronicStutterPendingProbeRef.current = null;
    if (chronicCtx && probeResult.winner) {
      const winnerBps =
        'winnerThroughputBps' in probeResult
          ? probeResult.winnerThroughputBps ?? null
          : null;
      const gate = evaluateChronicStutterSwitchCandidate({
        candidateThroughputBps: winnerBps,
        currentThroughputBps: chronicCtx.currentThroughputBps,
        videoBitrateBps: chronicCtx.videoBitrateBps,
      });
      if (!gate.accepted && gate.reason === 'all-sources-slow') {
        chronicStutterCooldownUntilRef.current =
          Date.now() + CHRONIC_STUTTER_NETWORK_SLOW_COOLDOWN_MS;
        setSourceSwitchProgress(null);
        showNetworkSlowNotice(CHRONIC_STUTTER_NETWORK_SLOW_MESSAGE);
        emitPlaybackDebugLog(
          'chronic-stutter-all-sources-slow',
          '探测到的备用线路速率同样偏慢，保持当前线路避免乒乓切换',
          {
            winner: probeResult.winner,
            winnerThroughputBps: winnerBps,
            currentThroughputBps: chronicCtx.currentThroughputBps,
            videoBitrateBps: chronicCtx.videoBitrateBps,
          }
        );
        return;
      }
    }
    const result = dispatchPlaybackSessionEvent({
      type: 'recovery.probeFinished',
      probe,
      winner: probeResult.winner,
      deadSourceKeys: probeResult.deadSourceKeys,
      timedOutSourceKeys: probeResult.timedOutSourceKeys,
      nowMs: Date.now(),
    });
    const next = result.effects.find(
      (
        effect
      ): effect is Extract<PlaybackSessionEffect, { type: 'switchSource' }> =>
        effect.type === 'switchSource'
    );
    if (next)
      void runAutoRecoverySourceSwitch(next, '备用线路验证通过，自动恢复播放');
  };

  /**
   * Carry out an R3 switchSource effect. A target this device recorded as
   * unavailable is skipped and the session picks the next candidate, so one
   * stale record cannot turn auto-recovery into a terminal error page.
   */
  const runAutoRecoverySourceSwitch = async (
    effect: Extract<PlaybackSessionEffect, { type: 'switchSource' }>,
    reason: string
  ): Promise<boolean> => {
    if (!canStartStartupWork()) return false;
    let target = effect;
    for (
      let remaining = availableSourcesRef.current.length;
      remaining >= 0;
      remaining -= 1
    ) {
      const remembered = getRememberedSourceStatusForSource(
        target.sourceKey,
        target.source.episodes || [],
        currentEpisodeIndexRef.current
      );
      if (remembered?.kind !== 'unavailable') {
        if (target.resumeTime != null) {
          resumeTimeRef.current = target.resumeTime;
          resumeEpisodeIndexRef.current = currentEpisodeIndexRef.current;
          sourceSwitchSavePendingRef.current = true;
        }
        const switched = await handleSourceChange(
          target.source.source,
          target.source.id,
          target.source.title,
          {
            autoRecovery: true,
            resumeTime: target.resumeTime,
            reason,
            autoPlayAfterReady: true,
          }
        );
        if (!switched) {
          dispatchPlaybackSessionEvent({
            type: 'recovery.switchFailed',
            sourceKey: target.sourceKey,
          });
        }
        return switched;
      }

      emitPlaybackDebugLog(
        'switch-source-skip-remembered-unavailable',
        '候选线路本机近期不可用，跳过并尝试下一条',
        {
          reason,
          sourceKey: target.sourceKey,
          rememberedReason: remembered.reason,
        }
      );
      const skipped = dispatchPlaybackSessionEvent({
        type: 'recovery.switchSkipped',
        sourceKey: target.sourceKey,
        reason: target.reason,
        nowMs: Date.now(),
        snapshot: getCurrentVideoSnapshot(),
      });
      const next = skipped.effects.find(
        (
          candidate
        ): candidate is Extract<
          PlaybackSessionEffect,
          { type: 'switchSource' }
        > => candidate.type === 'switchSource'
      );
      if (!next) {
        return false;
      }
      target = next;
    }
    return false;
  };

  const trySwitchToNextAvailableSource = async (reason: string) => {
    if (
      !canStartStartupWork() ||
      playbackPolicyRef.current?.deviceUnsupported
    ) {
      return false;
    }

    const currentSessionId = hlsRecoveryStateRef.current.playbackSessionId;
    if (hlsAutoSourceSwitchSessionRef.current === currentSessionId) {
      emitPlaybackDebugLog(
        'switch-source-ignored',
        '当前 HLS.js 播放会话已触发过自动切源',
        {
          reason,
          playbackSessionId: currentSessionId,
          sourceKey: getCurrentSourceKey(),
          currentEpisodeIndex: currentEpisodeIndexRef.current,
        }
      );
      return false;
    }

    syncPlaybackSessionSources();
    const sessionResult = dispatchPlaybackSessionEvent({
      type: 'recovery.runtimeEvidence',
      nowMs: Date.now(),
      snapshot: getCurrentVideoSnapshot(),
      evidence: {
        platform: getPlaybackRuntimePlatform(),
        hardFailure: true,
        stallCandidate: true,
      },
    });
    const switchEffect = sessionResult.effects.find(
      (
        effect
      ): effect is Extract<PlaybackSessionEffect, { type: 'switchSource' }> =>
        effect.type === 'switchSource'
    );

    if (!switchEffect) {
      if (sessionResult.state.deferredSourceRecovery) return true;
      emitPlaybackDebugLog('switch-source-unavailable', '无可用候选播放源', {
        reason,
        sourceKey: getCurrentSourceKey(),
        currentEpisodeIndex: currentEpisodeIndexRef.current,
      });
      return false;
    }

    const nextSource = switchEffect.source;
    const recoveryResumeTime = switchEffect.resumeTime;

    console.warn(`${reason}，自动切换到播放源: ${nextSource.source_name}`);
    emitPlaybackDebugLog('switch-source', '已自动切换到其他播放源', {
      reason,
      nextSource: nextSource.source,
      nextId: nextSource.id,
      nextTitle: nextSource.title,
      currentEpisodeIndex: currentEpisodeIndexRef.current,
      resumeTime: recoveryResumeTime,
    });
    hlsAutoSourceSwitchSessionRef.current = currentSessionId;

    const switched = await runAutoRecoverySourceSwitch(switchEffect, reason);

    if (!switched) {
      hlsAutoSourceSwitchSessionRef.current = null;
      return false;
    }

    return true;
  };

  const applyVideoElementPolicy = (video: HTMLVideoElement | null) => {
    if (!video) return;
    const disableRemotePlayback = Boolean(
      playbackPolicyRef.current?.disableRemotePlayback
    );
    video.disableRemotePlayback = disableRemotePlayback;
    if (disableRemotePlayback) {
      video.setAttribute('disableRemotePlayback', '');
    } else if (video.hasAttribute('disableRemotePlayback')) {
      video.removeAttribute('disableRemotePlayback');
    }
  };

  const getAppleDeviceDetectionInput = () => ({
    userAgent:
      typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
    platform: typeof navigator !== 'undefined' ? navigator.platform : undefined,
    userAgentDataPlatform:
      typeof navigator !== 'undefined'
        ? (
            navigator as Navigator & {
              userAgentData?: { platform?: string };
            }
          ).userAgentData?.platform
        : undefined,
    maxTouchPoints:
      typeof navigator !== 'undefined' ? navigator.maxTouchPoints : undefined,
  });

  const getApplePlaybackCapabilities = () => {
    const isAppleDevice = detectAppleDevice(getAppleDeviceDetectionInput());
    return {
      isAppleDevice,
      hasManagedMediaSource:
        typeof window !== 'undefined' && 'ManagedMediaSource' in window,
      hlsJsSupported: Hls.isSupported(),
    };
  };

  const getPlaybackProbePlatform = () =>
    detectPlaybackProbePlatform(getAppleDeviceDetectionInput());

  const getPlaybackRuntimePlatform = (): 'apple-hlsjs' | 'hlsjs' =>
    getPlaybackProbePlatform() === 'apple-hlsjs' ? 'apple-hlsjs' : 'hlsjs';

  const logHlsPlaybackPolicy = (
    directUrl: string,
    playbackUrl: string | null,
    policy: HlsPlaybackPolicyResult
  ) => {
    const logKey = JSON.stringify({
      directUrl,
      playbackUrl,
      mode: policy.mode,
      runtime: policy.runtime,
      playlistFilter: policy.playlistFilter,
      segmentMode: policy.segmentMode,
      recoveryProfile: policy.recoveryProfile,
      reason: policy.reason,
    });

    if (playbackPolicyLogKeysRef.current.has(logKey)) {
      return;
    }

    playbackPolicyLogKeysRef.current.add(logKey);

    console.info('[播放策略] 当前播放链路', {
      directUrl,
      playbackUrl,
      playbackMode: policy.mode,
      runtime: policy.runtime,
      playlistFilter: policy.playlistFilter,
      segmentMode: policy.segmentMode,
      recoveryProfile: policy.recoveryProfile,
      reason: policy.reason,
    });

    emitPlaybackDebugLog(
      'playback-policy',
      '已选择播放策略',
      {
        directUrl,
        playbackUrl: policy.url,
        playbackMode: policy.mode,
        runtime: policy.runtime,
        playlistFilter: policy.playlistFilter,
        segmentMode: policy.segmentMode,
        recoveryProfile: policy.recoveryProfile,
        reason: policy.reason,
      },
      {
        playbackUrl: policy.url,
        policy,
      }
    );

    if (policy.disableRemotePlayback) {
      console.info(
        '[播放策略][Apple MMS] 当前终端使用 hls.js 直连播放并禁用远程播放',
        {
          directUrl,
          playbackMode: policy.mode,
          runtime: policy.runtime,
          segmentMode: policy.segmentMode,
        }
      );
      return;
    }
  };

  // 统一入口：把一次 timeupdate 喂进 playback-session reducer，
  // 命中 Ad Skip Window 时由 onSkipAdWindow sink 经 seek 跳过。
  // 返回本次是否触发了广告跳过（用于短路后续进度记录）。
  const dispatchTimeupdateForAdSkip = (
    video: HTMLVideoElement,
    platform: 'apple-hlsjs' | 'hlsjs'
  ) => {
    if (!progressMediaEpochRef.current.ready) return false;
    const sessionResult = dispatchPlaybackSessionEvent({
      type: 'video.timeupdate',
      nowMs: Date.now(),
      platform,
      snapshot: { currentTime: video.currentTime || 0 },
    });
    return sessionResult.effects.some(
      (effect) => effect.type === 'skipAdWindow'
    );
  };

  const showPlayerNotice = (art: any, message: string) => {
    if (art?.notice) {
      art.notice.show = message;
    }
  };

  const updateCastControlElement = (
    element: HTMLElement | undefined,
    status: CastStatus,
    label: string
  ) => {
    if (!element) return;
    element.dataset.castStatus = status;
    element.setAttribute('aria-label', label);
  };

  const removeHlsVideoRecoveryListeners = (video: HTMLVideoElement) => {
    video.cleanupHlsRecoveryListeners?.();
    video.cleanupHlsRecoveryListeners = undefined;
  };

  const disposeCurrentPlayer = () => {
    startHlsPlaybackSession();
    bufferedProgressRef.current = null;
    systemPausePendingRef.current = false;
    activeMediaAttemptHandlersRef.current = null;
    mountHlsOnPlayerRef.current = null;
    scrubberControlCleanupRef.current?.();
    scrubberControlCleanupRef.current = null;
    scrubberDragActiveRef.current = false;
    scrubberPreviewTimeRef.current = null;
    clearTvPlayerControlBindings();
    const player = artPlayerRef.current;
    const video = player?.video as HTMLVideoElement | undefined;

    if (video) {
      removeHlsVideoRecoveryListeners(video);
      stopVideoElementLoading(video);
    }

    if (player) {
      try {
        // The native destroy only clears its host, not a body-mounted player.
        if (player.fullscreenWeb) player.fullscreenWeb = false;
        player.destroy();
      } catch (error) {
        console.warn('销毁播放器失败:', error);
      }
      artPlayerRef.current = null;
    }

    resetPublishedPlayTime();
  };

  // Full identity init flips `loading` and unmounts the ArtPlayer host. Drop the
  // stale instance so the next mount recreates instead of calling `.switch`.
  useEffect(() => {
    if (loading && artPlayerRef.current) {
      disposeCurrentPlayer();
    }
    // Intentionally only react to the loading gate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  const createCustomHlsJsLoader = (
    HlsModule: any,
    guard?: {
      isCurrentAttempt: () => boolean;
      capturedSourceKey: string;
      capturedEpisodeIndex: number;
    }
  ) => {
    const PrewarmAwareBaseLoader = createPrewarmAwareLoaderClass(
      HlsModule.DefaultConfig.loader,
      () => nextEpisodePrewarmRef.current,
      {
        shouldIntercept: () =>
          playbackModeRef.current === 'direct' &&
          (!guard ||
            (guard.isCurrentAttempt() &&
              getCurrentSourceKey() === guard.capturedSourceKey &&
              currentEpisodeIndexRef.current === guard.capturedEpisodeIndex)),
      }
    );

    return class CustomHlsJsLoader extends PrewarmAwareBaseLoader {
      constructor(config: any) {
        super(config);
        if (!this.stats) {
          this.stats = {
            aborted: false,
            loaded: 0,
            retry: 0,
            total: 0,
            chunkCount: 0,
            bwEstimate: 0,
            loading: { start: 0, first: 0, end: 0 },
            parsing: { start: 0, end: 0 },
            buffering: { start: 0, first: 0, end: 0 },
          };
        }
        const load = this.load.bind(this);
        this.load = function (context: any, config: any, callbacks: any) {
          // 拦截manifest和level请求
          if (
            (context as any).type === 'manifest' ||
            (context as any).type === 'level'
          ) {
            const onSuccess = callbacks.onSuccess;
            callbacks.onSuccess = function (
              response: any,
              stats: any,
              context: any,
              networkDetails?: any
            ) {
              const belongsToCurrentAttempt = guard
                ? guard.isCurrentAttempt() &&
                  getCurrentSourceKey() === guard.capturedSourceKey &&
                  currentEpisodeIndexRef.current === guard.capturedEpisodeIndex
                : true;
              // 统一到 seek 式 Ad Skip Window（ADR 0004）：
              // 仅在仍属于当前 HLS 尝试与线路/集数时写入 playlist 与广告窗，
              // 防止旧源/旧集延迟回包污染当前线路的 D1 广告窗口。
              if (
                belongsToCurrentAttempt &&
                response.data &&
                typeof response.data === 'string'
              ) {
                const originalContent = response.data;
                const playlistUrl = response.url || context?.url;
                const isHlsjsMediaPlaylist =
                  originalContent.includes('#EXTINF');
                if (isHlsjsMediaPlaylist && playlistUrl) {
                  latestMediaPlaylistRef.current = {
                    content: originalContent,
                    url: playlistUrl,
                  };
                }
                const analysis = isHlsjsMediaPlaylist
                  ? analyzeM3U8AdCandidates(originalContent, playlistUrl)
                  : null;
                if (analysis) {
                  const skipWindows = toHlsAdSkipWindows(analysis.candidates);
                  // 媒体播放列表在换清晰度 / 恢复加载时会被重复拉取。仅在分析器
                  // 种子真正变化时才重新载入并与持久窗口合并，避免重置
                  // already-skipped 守卫。
                  const nextSignature = skipWindows
                    .map(getHlsAdSkipWindowKey)
                    .join('|');
                  const windowsChanged =
                    nextSignature !==
                    lastLoadedAnalyzerAdSkipSignatureRef.current;
                  if (windowsChanged) {
                    lastLoadedAnalyzerAdSkipSignatureRef.current =
                      nextSignature;
                    void loadMergedAdSkipWindows(skipWindows);
                    emitPlaybackDebugLog(
                      'hlsjs-ad-skip-window',
                      'HLS.js 直连播放已载入广告跳过时间窗',
                      {
                        playlistUrl,
                        playlistType: context?.type || null,
                        removed: false,
                        skipWindowCount: skipWindows.length,
                        skipWindows,
                        candidates: analysis.candidates,
                        summary: analysis.summary,
                        sourceKey: getCurrentSourceKey() || null,
                        episodeIndex: currentEpisodeIndexRef.current,
                      },
                      {
                        playbackUrl: playlistUrl || videoUrlRef.current,
                      }
                    );
                  }
                }
                const debugInfo = analysis
                  ? null
                  : logDirectAdObserveDebug(
                      playlistUrl,
                      originalContent,
                      context?.type
                    );
                if (debugInfo) {
                  emitPlaybackDebugLog(
                    'hlsjs-ad-observe',
                    'HLS.js 直连播放广告信号观测完成',
                    {
                      playlistUrl,
                      playlistType: context?.type || null,
                      removed: false,
                      removedLineCount: debugInfo.removedLineCount,
                      wouldRemoveLineCount: debugInfo.removedLineCount,
                      candidates: [],
                      summary: debugInfo.summary,
                      sourceKey: getCurrentSourceKey() || null,
                      episodeIndex: currentEpisodeIndexRef.current,
                    },
                    {
                      playbackUrl: playlistUrl || videoUrlRef.current,
                    }
                  );
                }
              }
              return onSuccess(
                response,
                stats,
                context,
                networkDetails ?? null
              );
            };
          }
          // 执行原始load方法
          load(context, config, callbacks);
        };
      }
    };
  };

  // 当集数索引变化时自动更新视频地址
  useEffect(() => {
    updateVideoUrlRef.current(detail, currentEpisodeIndex);
  }, [detail, currentEpisodeIndex]);

  // 指定线路先提交起播，同剧候选在后台补齐。
  useEffect(() => {
    const identityInit = consumePlayIdentityInitSkip(
      skipPlayIdentityInitRef.current
    );
    if (identityInit.clearSkip) {
      skipPlayIdentityInitRef.current = false;
    }
    if (!identityInit.runInit) {
      return;
    }

    const initialize = (
      options: {
        retry?: boolean;
        sourcesOnly?: boolean;
        recover?: boolean;
        selectedSource?: SearchResult;
      } = {}
    ) => {
      playbackInitCleanupRef.current?.();
      if (!options.sourcesOnly) initialHlsResumeRef.current = null;
      let cancelled = false;
      const controller = new AbortController();
      playbackInitCleanupRef.current = () => {
        cancelled = true;
        controller.abort();
      };
      const discoveryId = ++sourceDiscoveryIdRef.current;
      sourcePreferenceAbortRef.current?.abort();
      const preferenceController = new AbortController();
      sourcePreferenceAbortRef.current = preferenceController;

      const urlSource =
        options.selectedSource?.source || searchParams.get('source') || '';
      const urlId = options.selectedSource?.id || searchParams.get('id') || '';
      const urlTitle = searchParams.get('title') || '';
      const urlYear = searchParams.get('year') || '';
      const urlSearchTitle = searchParams.get('stitle') || '';
      const urlSearchType = searchParams.get('stype') || '';
      const urlNeedPrefer =
        !options.selectedSource && searchParams.get('prefer') === 'true';
      const urlFromPlayRecord =
        !options.selectedSource && searchParams.get('from') === 'playrecord';
      const directEntry = Boolean(urlSource && urlId && !urlNeedPrefer);
      const episodeParam = searchParams.get('episode');
      const parsedEpisode = episodeParam
        ? Number.parseInt(episodeParam, 10)
        : NaN;
      const urlEpisodeIndex = Number.isFinite(parsedEpisode)
        ? Math.max(0, parsedEpisode - 1)
        : null;

      if (!options.sourcesOnly) {
        setCurrentSource(urlSource);
        setCurrentId(urlId);
        setVideoTitle(urlTitle);
        setVideoYear(urlYear);
        setSearchTitle(urlSearchTitle);
        setNeedPrefer(urlNeedPrefer);
        currentSourceRef.current = urlSource;
        currentIdRef.current = urlId;
        videoTitleRef.current = urlTitle;
        videoYearRef.current = urlYear;
        needPreferRef.current = urlNeedPrefer;
        if (!options.retry) {
          const entryContentKey = buildWatchProgressContentKey({
            title: urlTitle || urlSearchTitle,
            year: urlYear,
          });
          if (loadedContentPlayRecordsKeyRef.current !== entryContentKey) {
            loadedContentPlayRecordsKeyRef.current = '';
            setContentPlayRecordsState({
              contentKey: '',
              records: EMPTY_CONTENT_PLAY_RECORDS,
            });
          }
          abortNextEpisodePrewarm('title-change');
          lastActiveHlsSourceKeyRef.current = '';
          lastSameSourceHlsBwRef.current = null;
          availableSourcesRef.current = [];
          setAvailableSources([]);
          beginPlaybackAttemptForEntry(urlTitle || urlSearchTitle, urlYear);
        }
      }

      const publishCandidates = (results: SearchResult[]) => {
        const merged = [...availableSourcesRef.current];
        const known = new Set(
          merged.map((source) => getSourceIdentityKey(source.source, source.id))
        );
        for (const source of results) {
          const key = getSourceIdentityKey(source.source, source.id);
          if (!known.has(key)) {
            known.add(key);
            merged.push(source);
          }
        }
        availableSourcesRef.current = merged;
        setAvailableSources(merged);
        return merged;
      };

      const fetchSourceDetail = async (
        source: string,
        id: string
      ): Promise<SearchResult[]> => {
        try {
          const detailUrl = `/api/detail?source=${source}&id=${id}&v=${SOURCE_DATA_VERSION}`;
          const detailResponse = await (consumePrefetchedLaunchResponse(
            detailUrl,
            controller.signal
          ) ?? fetch(detailUrl, { signal: controller.signal }));
          if (!detailResponse.ok) {
            throw new Error('获取视频详情失败');
          }
          const detailData = (await detailResponse.json()) as SearchResult;
          return detailData.source === source &&
            detailData.id === id &&
            detailData.episodes?.some(Boolean)
            ? [detailData]
            : [];
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') {
            return [];
          }
          console.error('获取视频详情失败:', err);
          return [];
        }
      };
      const filterMatchingSearchResults = (
        rawResults: SearchResult[]
      ): SearchResult[] =>
        rawResults.filter(
          (result: SearchResult) =>
            result.title.replace(/\s/g, '').toLowerCase() ===
              urlTitle.replace(/\s/g, '').toLowerCase() &&
            (urlYear
              ? result.year.toLowerCase() === urlYear.toLowerCase()
              : true) &&
            (urlSearchType
              ? (urlSearchType === 'tv' && result.episodes.length > 1) ||
                (urlSearchType === 'movie' && result.episodes.length === 1)
              : true)
        );

      const fetchLegacySourcesData = async (
        query: string
      ): Promise<SearchResult[]> => {
        const response = await fetch(buildSourceSearchUrl(query), {
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error('搜索失败');
        }
        const data = await response.json();
        return filterMatchingSearchResults(
          Array.isArray(data?.results) ? data.results : []
        );
      };

      const fetchPlaybackHistory =
        async (): Promise<PlaybackHistoryRecord | null> => {
          if (urlSource && urlId) {
            try {
              const contentKey = buildWatchProgressContentKey({
                title: urlSearchTitle || urlTitle,
                year: urlYear,
              });
              const scope = {
                contentKey,
                legacyRoute: { source: urlSource, id: urlId },
              };
              const records = await getPlayRecordsForContent(
                scope,
                controller.signal
              );
              if (cancelled) return null;
              const normalizedRecords =
                records && typeof records === 'object'
                  ? records
                  : EMPTY_CONTENT_PLAY_RECORDS;
              loadedContentPlayRecordsKeyRef.current = contentKey;
              mergeContentPlayRecords(contentKey, normalizedRecords);
              const input = {
                ...scope,
                records,
                authorityMode: getWatchProgressAuthorityMode(),
              };
              return directEntry && urlEpisodeIndex != null
                ? planWatchProgressRead({
                    ...input,
                    episodeIndex: urlEpisodeIndex,
                  }).record
                : planLatestWatchProgressForContent(input).record;
            } catch (err) {
              console.error('读取播放记录失败:', err);
            }
          }

          return null;
        };

      const initAll = async () => {
        if (!urlSource && !urlId && !urlTitle && !urlSearchTitle) {
          setPlaybackError('缺少必要参数', 'missing-params');
          setLoading(false);
          return;
        }
        setSourceSearchLoading(true);
        if (!options.sourcesOnly) setLoading(true);
        setError(null);
        if (!options.retry) {
          setPrecomputedVideoInfo(new Map());
          setPrecomputedSourceStatuses(new Map());
          setSourceSelectionScores(new Map());
        }

        try {
          setSourceSearchError(null);
          dispatchPlaybackSessionEvent({
            type: 'sources.discoveryStarted',
            discoveryId,
          });

          let committed = false;
          let urgentTier2 = Boolean(options.sourcesOnly);
          let wakeTier2Waiter: (() => void) | null = null;
          let detailTargetFound = Boolean(options.selectedSource);
          let requiredEpisodeIndex: number | null = urlEpisodeIndex;
          let searchAllDone = false;
          let searchResults: SearchResult[] = [];
          const seenFilteredKeys = new Set<string>();
          const batchListeners = new Set<() => void>();

          const markTier2Urgent = () => {
            if (urgentTier2) return;
            urgentTier2 = true;
            wakeTier2Waiter?.();
          };

          const hasMatchingPlayableCandidate = (
            candidates: ReadonlyArray<SearchResult>
          ) => {
            const filtered = filterMatchingSearchResults([...candidates]);
            if (filtered.length === 0) return false;
            return filtered.some((item) => {
              if (!item.episodes?.some(Boolean)) return false;
              if (requiredEpisodeIndex != null) {
                return Boolean(item.episodes[requiredEpisodeIndex]?.trim());
              }
              return true;
            });
          };

          const waitForTier2Window = async (signal?: AbortSignal) => {
            const coordinator = probeCoordinatorRef.current;
            if (
              signal?.aborted ||
              urgentTier2 ||
              !coordinator.isCriticalWindowActive()
            ) {
              return;
            }
            await new Promise<void>((resolve) => {
              let done = false;
              const finish = () => {
                if (done) return;
                done = true;
                if (wakeTier2Waiter === finish) {
                  wakeTier2Waiter = null;
                }
                unsubscribe();
                signal?.removeEventListener('abort', finish);
                resolve();
              };
              wakeTier2Waiter = finish;
              const unsubscribe = coordinator.subscribe(() => {
                if (urgentTier2 || !coordinator.isCriticalWindowActive()) {
                  finish();
                }
              });
              if (signal) {
                if (signal.aborted) {
                  finish();
                  return;
                }
                signal.addEventListener('abort', finish, { once: true });
              }
              if (urgentTier2 || !coordinator.isCriticalWindowActive()) {
                finish();
              }
            });
          };

          const mergeIncomingSearchBatch = (
            incomingRaw: ReadonlyArray<SearchResult>
          ) => {
            const filteredIncoming = filterMatchingSearchResults([
              ...incomingRaw,
            ]);
            const newlyMerged = dedupeAndAppendSearchResults(
              searchResults,
              filteredIncoming,
              seenFilteredKeys
            );
            if (!cancelled && newlyMerged.length > 0) {
              if (committed) {
                const merged = publishCandidates(newlyMerged);
                updateSourceSelectionScores(
                  merged,
                  precomputedSourceStatusesRef.current,
                  precomputedVideoInfoRef.current
                );
                syncPlaybackSessionSources();
              } else {
                publishCandidates(newlyMerged);
              }
              batchListeners.forEach((listener) => listener());
            }
          };

          const startTieredSourcesSearch = (query: string) => {
            let resolveAllDone!: (results: SearchResult[]) => void;
            const allDonePromise = new Promise<SearchResult[]>((resolve) => {
              resolveAllDone = resolve;
            });

            const firstBatchPromise = (async (): Promise<SearchResult[]> => {
              let tier1UnsupportedStatus: number | null = null;
              const trackedFetch: typeof fetch = async (input, init) => {
                const urlStr =
                  typeof input === 'string' ? input : input.toString();
                const prefetched =
                  urlStr.includes('/api/search/tiered') &&
                  urlStr.includes('tier=1')
                    ? consumePrefetchedLaunchResponse(
                        urlStr,
                        init?.signal ?? controller.signal
                      )
                    : null;
                const response = await (prefetched ?? fetch(input, init));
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

              try {
                const handle = await runTieredColdStartSearch({
                  query,
                  sourceDataVersion: SOURCE_DATA_VERSION,
                  signal: controller.signal,
                  fetchImpl: trackedFetch,
                  waitForBackgroundWindow: waitForTier2Window,
                  hasSufficientCandidate: (mergedRaw) => {
                    if (urgentTier2) return false;
                    if (directEntry && detailTargetFound) return true;
                    return hasMatchingPlayableCandidate(mergedRaw);
                  },
                  onResultsBatch: (addedRaw) => {
                    if (addedRaw.length > 0) {
                      mergeIncomingSearchBatch(addedRaw);
                    }
                  },
                });

                void handle.backgroundCompletion
                  .then(() => {
                    searchAllDone = true;
                    if (!cancelled) {
                      setSourceSearchLoading(false);
                    }
                    batchListeners.forEach((listener) => listener());
                    resolveAllDone([...searchResults]);
                  })
                  .catch(() => {
                    searchAllDone = true;
                    if (!cancelled) {
                      setSourceSearchLoading(false);
                    }
                    batchListeners.forEach((listener) => listener());
                    resolveAllDone([...searchResults]);
                  });

                return [...searchResults];
              } catch (err) {
                if (
                  tier1UnsupportedStatus !== null &&
                  !controller.signal.aborted
                ) {
                  try {
                    const legacyResults = await fetchLegacySourcesData(query);
                    if (legacyResults.length > 0) {
                      mergeIncomingSearchBatch(legacyResults);
                    }
                    searchAllDone = true;
                    if (!cancelled) {
                      setSourceSearchLoading(false);
                    }
                    batchListeners.forEach((listener) => listener());
                    resolveAllDone([...searchResults]);
                    return [...searchResults];
                  } catch (legacyErr) {
                    if (
                      !(
                        legacyErr instanceof Error &&
                        legacyErr.name === 'AbortError'
                      ) &&
                      !cancelled
                    ) {
                      setSourceSearchError(
                        legacyErr instanceof Error
                          ? legacyErr.message
                          : '搜索失败'
                      );
                    }
                    searchAllDone = true;
                    if (!cancelled) {
                      setSourceSearchLoading(false);
                    }
                    batchListeners.forEach((listener) => listener());
                    resolveAllDone([...searchResults]);
                    return [...searchResults];
                  }
                }

                if (
                  !(err instanceof Error && err.name === 'AbortError') &&
                  !cancelled
                ) {
                  setSourceSearchError(
                    err instanceof Error ? err.message : '搜索失败'
                  );
                }
                searchAllDone = true;
                if (!cancelled) {
                  setSourceSearchLoading(false);
                }
                batchListeners.forEach((listener) => listener());
                resolveAllDone([...searchResults]);
                return [...searchResults];
              }
            })();

            return { firstBatchPromise, allDonePromise };
          };

          const searchQuery = urlSearchTitle || urlTitle;

          if (options.sourcesOnly) {
            const { allDonePromise } = startTieredSourcesSearch(searchQuery);
            const results = await allDonePromise;
            if (cancelled) return;
            publishCandidates(results);
            syncPlaybackSessionSources();
            dispatchPlaybackSessionEvent({
              type: 'sources.discoveryFinished',
              discoveryId,
              nowMs: Date.now(),
              snapshot: getCurrentVideoSnapshot(),
            });
            if (options.recover)
              await trySwitchToNextAvailableSource('继续尝试剩余播放线路');
            else
              dispatchPlaybackSessionEvent({
                type: 'startup.sourcesReady',
                nowMs: performance.now(),
              });
            return;
          }

          let detailResults: SearchResult[] = [];
          // Parallelize tiered search, detail, and playback history reads on startup.
          const historyPromise = fetchPlaybackHistory();
          const {
            firstBatchPromise: tier1SearchPromise,
            allDonePromise: searchPromise,
          } = startTieredSourcesSearch(searchQuery);

          const waitForSearchMatch = (
            predicate: (current: SearchResult[]) => boolean
          ): Promise<SearchResult[]> => {
            if (predicate(searchResults) || searchAllDone) {
              return Promise.resolve([...searchResults]);
            }
            return new Promise<SearchResult[]>((resolve) => {
              let done = false;
              const check = () => {
                if (done) return;
                if (predicate(searchResults) || searchAllDone) {
                  done = true;
                  batchListeners.delete(check);
                  resolve([...searchResults]);
                }
              };
              batchListeners.add(check);
              void searchPromise.then(check);
            });
          };

          let historyRecord: PlaybackHistoryRecord | null = null;

          if (directEntry) {
            const detailPromise = (
              options.selectedSource
                ? Promise.resolve([options.selectedSource])
                : fetchSourceDetail(urlSource, urlId)
            ).then((results) => {
              detailResults = results;
              if (results.length > 0) {
                detailTargetFound = true;
              }
              return results;
            });
            historyRecord = await historyPromise;
            if (cancelled) return;
            const requestedEpisode =
              urlEpisodeIndex ?? Math.max(0, (historyRecord?.index ?? 1) - 1);
            requiredEpisodeIndex = requestedEpisode;
            const findRequestedTarget = (results: SearchResult[]) =>
              results.find(
                (source) =>
                  source.source === urlSource &&
                  source.id === urlId &&
                  source.episodes?.some(Boolean) &&
                  (!(urlFromPlayRecord || historyRecord || episodeParam) ||
                    source.episodes[requestedEpisode])
              );
            const firstRequested = (results: SearchResult[]) => {
              const target = findRequestedTarget(results);
              if (!target) throw new Error('指定线路尚未获取到有效详情');
              return target;
            };
            const targetFromSearchPromise = waitForSearchMatch((current) =>
              Boolean(findRequestedTarget(current))
            ).then(firstRequested);
            const target = await Promise.any([
              detailPromise.then(firstRequested),
              targetFromSearchPromise,
            ]).catch(() => null);
            if (cancelled) return;
            if (options.selectedSource && !target) {
              const fallbackAvailable = Boolean(
                options.selectedSource.episodes?.[0]?.trim()
              );
              const alternateSourcesWithEpisode =
                availableSourcesRef.current.filter(
                  (item) =>
                    (item.source !== options.selectedSource?.source ||
                      item.id !== options.selectedSource?.id) &&
                    Boolean(item.episodes?.[requestedEpisode]?.trim())
                );
              setMissingEpisodePrompt({
                requestedEpisodeNumber: requestedEpisode + 1,
                targetSource: options.selectedSource,
                fallbackAvailable,
                alternateSourcesWithEpisode,
              });
              setPlaybackError(
                `当前线路暂未提供第 ${requestedEpisode + 1} 集`,
                'missing-episode'
              );
              return;
            }
            if (target) {
              detailTargetFound = true;
              detailResults = [target];
            }
            if (
              !target ||
              (urlFromPlayRecord &&
                (!target.episodes[requestedEpisode] ||
                  buildPlaybackSessionSourceStatuses(
                    [target],
                    requestedEpisode
                  ).get(getSourceIdentityKey(target.source, target.id))
                    ?.kind === 'unavailable'))
            ) {
              markTier2Urgent();
              await searchPromise;
            }
            if (target) {
              searchResults = searchResults.map((source) =>
                source.source === target.source && source.id === target.id
                  ? target
                  : source
              );
            }
          } else {
            // Tier-1 fast sites commit immediately when sufficient playable
            // candidates exist; Tier-2 slow sites run in background after
            // startup settles (or immediately if Tier-1 missed / lacked episode).
            const [, resolvedHistory] = await Promise.all([
              tier1SearchPromise,
              historyPromise,
            ]);
            historyRecord = resolvedHistory;
            if (cancelled) return;
            if (requiredEpisodeIndex == null && historyRecord) {
              requiredEpisodeIndex = Math.max(0, historyRecord.index - 1);
            }

            if (
              !searchAllDone &&
              !hasMatchingPlayableCandidate(searchResults)
            ) {
              markTier2Urgent();
              await waitForSearchMatch((current) =>
                hasMatchingPlayableCandidate(current)
              );
            }
            if (cancelled) return;

            if (
              urlSource &&
              urlId &&
              !searchResults.some(
                (source) => source.source === urlSource && source.id === urlId
              )
            ) {
              detailResults = await fetchSourceDetail(urlSource, urlId);
            }
          }
          if (cancelled) return;

          let sourcesInfo = [...searchResults];
          const targetEpisodeIndex = requiredEpisodeIndex;
          const preferredInitialDetail =
            targetEpisodeIndex != null
              ? searchResults.find((source) =>
                  Boolean(source.episodes?.[targetEpisodeIndex]?.trim())
                ) || null
              : null;
          let detailData: SearchResult | null =
            preferredInitialDetail || searchResults[0] || null;
          let fellBackFromHistory = false;
          let restoredEpisodeIndex: number | null =
            !urlSource && !urlId && urlEpisodeIndex != null
              ? urlEpisodeIndex
              : null;
          let restoredResumeTime: number | null = null;

          if (urlSource && urlId) {
            let recovery = resolvePlaybackHistoryRecovery({
              currentSource: urlSource,
              currentId: urlId,
              searchResults,
              detailResults,
              isFromPlayRecord: urlFromPlayRecord,
              historyRecord,
              urlEpisodeIndex,
              contentKey: buildWatchProgressContentKey({
                title: urlSearchTitle || urlTitle,
                year: urlYear,
              }),
              sourceStatuses: buildPlaybackSessionSourceStatuses(
                [...searchResults, ...detailResults],
                urlEpisodeIndex ?? (historyRecord?.index ?? 1) - 1
              ),
            });

            if (!recovery.detail && !searchAllDone) {
              markTier2Urgent();
              await searchPromise;
              if (cancelled) return;
              recovery = resolvePlaybackHistoryRecovery({
                currentSource: urlSource,
                currentId: urlId,
                searchResults,
                detailResults,
                isFromPlayRecord: urlFromPlayRecord,
                historyRecord,
                urlEpisodeIndex,
                contentKey: buildWatchProgressContentKey({
                  title: urlSearchTitle || urlTitle,
                  year: urlYear,
                }),
                sourceStatuses: buildPlaybackSessionSourceStatuses(
                  [...searchResults, ...detailResults],
                  urlEpisodeIndex ?? (historyRecord?.index ?? 1) - 1
                ),
              });
            }

            if (!recovery.detail) {
              if (cancelled) return;
              if (!urlFromPlayRecord && retryWithAltIfPossible()) return;
              if (recovery.errorKind === 'missing-episode') {
                const requestedIdx =
                  recovery.requestedEpisodeIndex ??
                  urlEpisodeIndex ??
                  Math.max(0, (historyRecord?.index ?? 1) - 1);
                const mergedSources = recovery.sources;
                if (mergedSources.length > 0) {
                  availableSourcesRef.current = mergedSources;
                  setAvailableSources(mergedSources);
                }
                const requestedTarget =
                  mergedSources.find(
                    (item) => item.source === urlSource && item.id === urlId
                  ) || null;
                const alternateSourcesWithEpisode = mergedSources.filter(
                  (item) =>
                    (item.source !== urlSource || item.id !== urlId) &&
                    Boolean(item.episodes?.[requestedIdx]?.trim())
                );
                setMissingEpisodePrompt({
                  requestedEpisodeNumber: requestedIdx + 1,
                  targetSource: requestedTarget,
                  fallbackAvailable: Boolean(
                    requestedTarget?.episodes?.[0]?.trim() ||
                      mergedSources.some((item) => item.episodes?.[0]?.trim())
                  ),
                  alternateSourcesWithEpisode,
                });
              }
              setPlaybackError(
                recovery.error || '未找到匹配结果',
                recovery.errorKind === 'missing-episode'
                  ? 'missing-episode'
                  : urlFromPlayRecord
                  ? 'history-expired'
                  : 'not-found'
              );
              setLoading(false);
              return;
            }

            sourcesInfo = recovery.sources;
            detailData = recovery.detail;
            fellBackFromHistory = recovery.fellBackFromHistory;
            restoredEpisodeIndex = recovery.resumeEpisodeIndex;
            restoredResumeTime = recovery.resumeTime;
            if (restoredEpisodeIndex != null) {
              currentEpisodeIndexRef.current = restoredEpisodeIndex;
            }
          }

          if (!detailData || sourcesInfo.length === 0) {
            if (cancelled) return;
            if (!urlFromPlayRecord && retryWithAltIfPossible()) return;
            setPlaybackError(
              '未找到匹配结果',
              urlFromPlayRecord ? 'history-expired' : 'not-found'
            );
            setLoading(false);
            return;
          }

          // 指定源和id且无需优选
          if (
            urlSource &&
            urlId &&
            !needPreferRef.current &&
            !fellBackFromHistory
          ) {
            const target = sourcesInfo.find(
              (source) => source.source === urlSource && source.id === urlId
            );
            if (target) {
              detailData = target;
            } else {
              if (cancelled) return;
              if (retryWithAltIfPossible()) return;
              setPlaybackError('未找到匹配结果', 'not-found');
              setLoading(false);
              return;
            }
          }

          // 未指定源和 id 或需要优选，且开启优选开关
          if (
            (!urlSource ||
              !urlId ||
              needPreferRef.current ||
              fellBackFromHistory) &&
            optimizationEnabled
          ) {
            let preferredSource = await preferBestSource(
              sourcesInfo.filter(
                (source) =>
                  restoredEpisodeIndex == null ||
                  Boolean(source.episodes[restoredEpisodeIndex])
              ),
              {
                signal: preferenceController.signal,
                initial: !options.retry && !urlFromPlayRecord,
              }
            );
            if (cancelled) return;
            if (!preferredSource && !searchAllDone) {
              markTier2Urgent();
              await searchPromise;
              if (cancelled) return;
              sourcesInfo = publishCandidates(searchResults);
              preferredSource = await preferBestSource(
                sourcesInfo.filter(
                  (source) =>
                    restoredEpisodeIndex == null ||
                    Boolean(source.episodes[restoredEpisodeIndex])
                ),
                {
                  signal: preferenceController.signal,
                  initial: !options.retry && !urlFromPlayRecord,
                }
              );
              if (cancelled) return;
            }
            if (!preferredSource) {
              setPlaybackError(
                '当前没有可直连的线路，请稍后重试',
                'source-unavailable'
              );
              setLoading(false);
              return;
            }
            detailData = preferredSource;
          } else {
            updateSourceSelectionScores(
              sourcesInfo,
              precomputedSourceStatusesRef.current,
              precomputedVideoInfoRef.current
            );
          }

          if (!(await waitForStartupWork()) || cancelled) return;
          committed = true;

          const committedSources = publishCandidates(sourcesInfo);
          sourcesInfo = committedSources;
          console.log(detailData.source, detailData.id);

          setNeedPrefer(false);
          setCurrentSource(detailData.source);
          setCurrentId(detailData.id);
          setVideoYear(detailData.year);
          setVideoTitle(detailData.title || videoTitleRef.current);
          setVideoCover(detailData.poster);
          setDetail(detailData);
          currentSourceRef.current = detailData.source;
          currentIdRef.current = detailData.id;
          detailRef.current = detailData;
          setPlaybackQoeSource(
            getSourceIdentityKey(detailData.source, detailData.id)
          );
          videoTitleRef.current = detailData.title || urlTitle;
          videoYearRef.current = detailData.year;
          recordSeriesUpdateBaseline({
            source: detailData.source,
            id: detailData.id,
            title: detailData.title || urlTitle || videoTitleRef.current,
            searchTitle: urlSearchTitle || searchTitleRef.current,
            year: detailData.year || urlYear || videoYearRef.current,
            totalEpisodes: detailData.episodes.length,
          });
          recordPlayDetailTasteMetadata(
            detailData,
            urlSearchTitle || searchTitleRef.current,
            urlTitle || videoTitleRef.current,
            urlYear || videoYearRef.current
          );

          if (restoredEpisodeIndex != null) {
            setCurrentEpisodeIndex(restoredEpisodeIndex);
            if (options.selectedSource) {
              userManualSourcePinRef.current = true;
            }
            const historySourceKey = getSourceIdentityKey(
              detailData.source,
              detailData.id
            );
            const seedPlayTime =
              historyRecord && historyRecord.index - 1 === restoredEpisodeIndex
                ? historyRecord.play_time
                : restoredResumeTime ?? 0;
            const escape = planStallEscapeResume({
              currentPlayTime: seedPlayTime,
              badPoints: playbackSessionStateRef.current.badPoints,
              sourceKey: historySourceKey,
              mode: 'same-source',
            });
            // Only reinforce an already-known stuck point on refresh; never mark
            // ordinary continue-watching resumes as bad points.
            if (
              escape.action === 'skip-forward' &&
              escape.recordBadPointAt != null
            ) {
              rememberCurrentPlaybackBadPoint(
                escape.recordBadPointAt,
                historySourceKey
              );
            }
            resumeTimeRef.current =
              restoredResumeTime ?? escape.resumeTime ?? 0;
            introSkipInitialResumeTimeRef.current =
              resumeTimeRef.current > 0 ? resumeTimeRef.current : null;
            resumeEpisodeIndexRef.current = restoredEpisodeIndex;
            const duration = historyRecord?.total_time ?? 0;
            const url = detailData.episodes[restoredEpisodeIndex];
            if (
              shouldUseDirectInitialHlsResume({
                platform: getPlaybackProbePlatform(),
                retry: Boolean(options.retry),
                selectedSource: Boolean(options.selectedSource),
                fellBackFromHistory,
                historyEpisodeNumber: historyRecord?.index ?? null,
                restoredEpisodeIndex,
                restoredResumeTime,
                duration,
                url,
              })
            ) {
              initialHlsResumeRef.current = {
                url,
                sourceKey: historySourceKey,
                episodeIndex: restoredEpisodeIndex,
                position: restoredResumeTime as number,
              };
            }
          } else if (currentEpisodeIndex >= detailData.episodes.length) {
            setCurrentEpisodeIndex(0);
          }

          // 规范URL参数
          const newUrl = new URL(window.location.href);
          newUrl.searchParams.set('source', detailData.source);
          newUrl.searchParams.set('id', detailData.id);
          newUrl.searchParams.set('year', detailData.year);
          // Some detail APIs return an empty title; never wipe a good URL title
          // (that would churn playIdentityKey and re-enter init mid-flight).
          const resolvedTitle = resolvePlayUrlTitle({
            detailTitle: detailData.title,
            urlTitle,
            fallbackTitle: videoTitleRef.current,
          });
          if (resolvedTitle) {
            newUrl.searchParams.set('title', resolvedTitle);
          }
          newUrl.searchParams.delete('prefer');
          // This rewrite only records what init already resolved. Letting it
          // re-enter init would wipe the preference results just gathered and,
          // with prefer gone, never rank sources again for this title.
          if (
            shouldSkipPlayIdentityInitForUrlRewrite(
              new URLSearchParams(window.location.search),
              newUrl.searchParams
            )
          ) {
            skipPlayIdentityInitRef.current = true;
          }
          window.history.replaceState({}, '', newUrl.toString());

          void searchPromise.then((results) => {
            if (cancelled) return;
            const merged = publishCandidates(results);
            updateSourceSelectionScores(
              merged,
              precomputedSourceStatusesRef.current,
              precomputedVideoInfoRef.current
            );
            syncPlaybackSessionSources();
            const finished = dispatchPlaybackSessionEvent({
              type: 'sources.discoveryFinished',
              discoveryId,
              nowMs: Date.now(),
              snapshot: getCurrentVideoSnapshot(),
            });
            const switchEffect = finished.effects.find(
              (
                effect
              ): effect is Extract<
                PlaybackSessionEffect,
                { type: 'switchSource' }
              > => effect.type === 'switchSource'
            );
            if (switchEffect) {
              void runAutoRecoverySourceSwitch(
                switchEffect,
                '候选线路已获取，自动恢复播放'
              );
            }
            if (
              directEntry &&
              !fellBackFromHistory &&
              optimizationEnabled &&
              merged.length > 1
            ) {
              void preferBestSource(merged, {
                signal: preferenceController.signal,
                background: true,
              }).catch((error) => {
                console.warn('后台线路优选失败', error);
              });
            }
          });
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') return;
          if (!cancelled) {
            setPlaybackError(
              err instanceof Error ? err.message : '初始化播放失败',
              'generic'
            );
          }
        } finally {
          if (!cancelled && !options.sourcesOnly) {
            setLoading(false);
          }
        }
      };

      void initAll();
    };
    startupInitRef.current = initialize;
    initialize();

    // Internal URL rewrites keep this discovery alive; only a real entry or
    // unmount cancels it, otherwise early startup would abort its own search.
  }, [playIdentityKey]);

  useEffect(
    () => () => {
      playbackInitCleanupRef.current?.();
      sourcePreferenceAbortRef.current?.abort();
    },
    []
  );

  // 处理换源
  const handleSourceChange = async (
    newSource: string,
    newId: string,
    newTitle: string,
    options: SourceChangeOptions = {}
  ): Promise<boolean> => {
    if (options.autoRecovery && !canStartStartupWork()) return false;
    try {
      // 显示换源加载状态
      dispatchVideoPlaybackUi({
        type: 'loading.start',
        stage: 'sourceChanging',
      });
      // 旧源清单不能用于新源的结构块吸附
      latestMediaPlaylistRef.current = null;
      abortNextEpisodePrewarm('source-switch');
      lastSameSourceHlsBwRef.current = null;
      clearSystemSeekInFlight();
      clearKeySeekDebounce();
      clearEndedAutoAdvanceTimer();
      setMissingEpisodePrompt(null);
      sourceSwitchSavePendingRef.current = false;
      sourceSwitchAutoPlayPendingRef.current = false;
      sourceDurationBeforeSwitchRef.current =
        artPlayerRef.current?.duration || null;

      // 记录当前播放进度（仅在同一集数切换时恢复）。Prefer the snapshot so a
      // briefly collapsed media currentTime does not wipe Recovery Resume Time.
      const currentPlayTime = getCurrentVideoSnapshot().currentTime;
      console.log('换源前当前播放时间:', currentPlayTime);

      const sourceList =
        availableSourcesRef.current.length > 0
          ? availableSourcesRef.current
          : availableSources;
      const newDetail = sourceList.find(
        (source) => source.source === newSource && source.id === newId
      );
      if (!newDetail) {
        dispatchVideoPlaybackUi({ type: 'loading.end' });
        setPlaybackError('未找到匹配结果', 'not-found');
        return false;
      }

      const activeEpisodeIndex = currentEpisodeIndexRef.current;
      const activeEpisodeTitles = detailRef.current?.episode_titles;
      const targetResolution = resolveSourceSwitchTargetEpisode({
        currentEpisodeIndex: activeEpisodeIndex,
        episodeCount: newDetail.episodes?.length || 0,
        episodes: newDetail.episodes,
        currentEpisodeTitles: activeEpisodeTitles,
        targetEpisodeTitles: newDetail.episode_titles,
        requireCurrentEpisode: Boolean(options.autoRecovery),
        allowFallbackToFirstEpisode: Boolean(
          options.allowFallbackToFirstEpisode
        ),
      });
      const targetIndex = targetResolution.targetEpisodeIndex;
      const isSameLogicalEpisode =
        targetIndex !== null && !targetResolution.missingCurrentEpisode;
      const rememberedStatus =
        targetIndex == null
          ? null
          : getRememberedSourceStatusForSource(
              getSourceIdentityKey(newDetail.source, newDetail.id),
              newDetail.episodes,
              targetIndex
            );
      if (rememberedStatus?.kind === 'unavailable') {
        dispatchVideoPlaybackUi({ type: 'loading.end' });
        const message = rememberedStatus.reason || '该线路当前不可用';
        // Stay on the line that is still playing; only a page with no live
        // player falls back to the error view.
        if (artPlayerRef.current) {
          if (!options.autoRecovery) {
            showPlayerNotice(
              artPlayerRef.current,
              `该线路近期不可用：${message}`
            );
          }
        } else {
          setPlaybackError(message, 'source-unavailable');
        }
        return false;
      }

      if (targetIndex === null) {
        dispatchVideoPlaybackUi({ type: 'loading.end' });
        if (!options.autoRecovery && targetResolution.missingCurrentEpisode) {
          const alternateSourcesWithEpisode = sourceList.filter(
            (item) =>
              (item.source !== newSource || item.id !== newId) &&
              (item.source !== currentSourceRef.current ||
                item.id !== currentIdRef.current) &&
              resolveSourceSwitchTargetEpisode({
                currentEpisodeIndex: activeEpisodeIndex,
                episodeCount: item.episodes?.length || 0,
                episodes: item.episodes,
                currentEpisodeTitles: activeEpisodeTitles,
                targetEpisodeTitles: item.episode_titles,
                requireCurrentEpisode: true,
              }).targetEpisodeIndex !== null
          );
          setMissingEpisodePrompt({
            requestedEpisodeNumber: activeEpisodeIndex + 1,
            targetSource: newDetail,
            fallbackAvailable: targetResolution.fallbackAvailable,
            alternateSourcesWithEpisode,
          });
        }
        emitPlaybackDebugLog(
          'switch-source-skip-episode-mismatch',
          '候选播放源不包含当前集，已跳过切源',
          {
            reason: options.reason,
            nextSource: newSource,
            nextId: newId,
            currentEpisodeIndex: activeEpisodeIndex,
            nextEpisodeCount: newDetail.episodes?.length || 0,
            autoRecovery: Boolean(options.autoRecovery),
          }
        );
        return false;
      }

      const isAutomaticSwitch = Boolean(
        options.autoRecovery ||
          options.autoQualityUpgrade ||
          options.autoQualityUpgradeRollback
      );
      if (!isAutomaticSwitch) {
        userManualSourcePinRef.current = true;
      }
      if (!options.autoQualityUpgrade && !options.autoQualityUpgradeRollback) {
        clearPendingAutoQualityUpgrade();
      }
      currentPlaybackQualityRef.current = null;
      if (!isAutomaticSwitch && playbackQualityRef.current.canRetry()) {
        playbackQualityRef.current.startRound('manual-source', targetIndex);
        dispatchPlaybackSessionEvent({
          type: 'startup.retry',
          nowMs: performance.now(),
        });
      }
      if (!canStartStartupWork()) return false;
      setInPlayerFailure(null);
      setSourceSwitchProgress((progress) =>
        options.autoRecovery
          ? {
              attempt: (progress?.attempt ?? 0) + 1,
              sourceName: newDetail.source_name || newDetail.source,
            }
          : null
      );
      const nextSourceKey = getSourceIdentityKey(newSource, newId);
      if (options.autoRecovery && isSameLogicalEpisode) {
        playbackQoeRef.current.interrupt();
        setPlaybackQoeSource(nextSourceKey);
      } else if (!isSameLogicalEpisode) {
        advancePlaybackQoeEpisode(nextSourceKey);
      } else if (!setPlaybackQoeSource(nextSourceKey)) {
        playbackQoeRef.current.boundary();
      }
      startHlsPlaybackSession();
      resetHlsRecoveryCounters();
      sourceFallbackAttemptedRef.current = false;

      const plannedResumeTime =
        typeof options.resumeTime === 'number' && options.resumeTime > 0
          ? options.resumeTime
          : resumeTimeRef.current;
      const resumePlan =
        isAutomaticSwitch && typeof options.resumeTime === 'number'
          ? {
              resumeTime: options.resumeTime,
              saveAfterCanPlay: options.resumeTime > 0,
              action: 'none' as const,
              recordBadPointAt: null,
            }
          : getSourceSwitchResumePlan({
              currentEpisodeIndex: activeEpisodeIndex,
              targetEpisodeIndex: targetIndex,
              sameLogicalEpisode: isSameLogicalEpisode,
              currentPlayTime,
              existingResumeTime: plannedResumeTime,
              badPoints: playbackSessionStateRef.current.badPoints,
              currentSourceKey: getCurrentSourceKey(),
              targetSourceKey: nextSourceKey,
            });
      if (
        resumePlan.recordBadPointAt != null &&
        (options.autoRecovery || resumePlan.action === 'skip-forward')
      ) {
        rememberCurrentPlaybackBadPoint(
          resumePlan.recordBadPointAt,
          getCurrentSourceKey()
        );
      }
      resumeTimeRef.current = resumePlan.resumeTime;
      resumeEpisodeIndexRef.current = targetIndex;
      sourceSwitchSavePendingRef.current = resumePlan.saveAfterCanPlay;
      // Decision 3A: Manual source switch (including from user-paused) stamps
      // Intent='playing' and explicitly drives playback once the new line is ready.
      sourceSwitchAutoPlayPendingRef.current =
        options.autoPlayAfterReady ?? true;
      sourceSwitchAutomaticRef.current = isAutomaticSwitch;
      skipNextPlayHistoryRef.current = true;
      const previousSourceBeforeSwitch = detailRef.current;
      const previousSourceKeyBeforeSwitch = getCurrentSourceKey();
      const playbackAttemptSessionIdBeforeSwitch =
        playbackAttemptReporterRef.current.getSessionId();
      scheduleSourceChangeTimeout({
        source: newDetail,
        targetIndex,
        resumeTime: resumePlan.resumeTime,
        reason: options.reason,
        // Prefer the direct episode URL as a hint; updateVideoUrl overwrites
        // with the resolved playback-policy URL when the player reloads.
        playbackUrl: newDetail.episodes?.[targetIndex] || undefined,
      });
      autoUpgradeRollbackAttemptIdRef.current =
        options.autoQualityUpgradeRollback
          ? sourceChangeAttemptIdRef.current
          : null;
      if (
        options.autoQualityUpgrade &&
        previousSourceBeforeSwitch &&
        typeof window !== 'undefined'
      ) {
        clearPendingAutoQualityUpgrade();
        const attemptId = sourceChangeAttemptIdRef.current;
        const rollbackTimer = setTimeout(() => {
          rollbackPendingAutoQualityUpgradeRef.current('rollback-timeout');
        }, AUTO_QUALITY_UPGRADE_ROLLBACK_TIMEOUT_MS);
        pendingAutoQualityUpgradeRef.current = {
          episodeIndex: targetIndex,
          playbackAttemptSessionId: playbackAttemptSessionIdBeforeSwitch,
          attemptId,
          previousSource: previousSourceBeforeSwitch,
          previousSourceKey: previousSourceKeyBeforeSwitch,
          targetSourceKey: nextSourceKey,
          targetQuality: options.autoQualityUpgradeTargetQuality || '1080p',
          resumeTime: resumePlan.resumeTime ?? 0,
          rollbackTimer,
        };
      }

      if (options.autoRecovery) {
        emitPlaybackDebugLog(
          'switch-source-resume-planned',
          '已规划自动切源恢复点',
          {
            reason: options.reason,
            nextSource: newSource,
            nextId: newId,
            currentEpisodeIndex: activeEpisodeIndex,
            targetEpisodeIndex: targetIndex,
            currentPlayTime,
            resumeTime: resumePlan.resumeTime,
            autoPlayAfterReady: sourceSwitchAutoPlayPendingRef.current,
          }
        );
      }

      // 更新URL参数（不刷新页面）。Next 会把 replaceState 同步进 useSearchParams，
      // 从而改变 playIdentityKey；跳过随之而来的那一次全量 init，避免 loading 门闸
      // 卸掉 ArtPlayer 宿主却留下 stale artPlayerRef。
      const newUrl = new URL(window.location.href);
      newUrl.searchParams.set('source', newSource);
      newUrl.searchParams.set('id', newId);
      newUrl.searchParams.set('year', newDetail.year);
      if (targetIndex !== activeEpisodeIndex) {
        newUrl.searchParams.set('episode', String(targetIndex + 1));
      }
      const switchedTitle = resolvePlayUrlTitle({
        detailTitle: newDetail.title,
        urlTitle: newUrl.searchParams.get('title'),
        fallbackTitle: newTitle,
      });
      if (switchedTitle) {
        newUrl.searchParams.set('title', switchedTitle);
      }
      skipPlayIdentityInitRef.current = true;
      window.history.replaceState({}, '', newUrl.toString());

      setVideoTitle(switchedTitle || newDetail.title || newTitle);
      setVideoYear(newDetail.year);
      setVideoCover(newDetail.poster);
      // Keep identity refs in lockstep with the in-flight source change so
      // MANIFEST_PARSED / canplay gates do not compare against the old source.
      currentSourceRef.current = newSource;
      currentIdRef.current = newId;
      setCurrentSource(newSource);
      setCurrentId(newId);
      setDetail(newDetail);
      recordSeriesUpdateBaseline({
        source: newSource,
        id: newId,
        title: switchedTitle || newDetail.title || newTitle,
        searchTitle: searchTitleRef.current,
        year: newDetail.year || videoYearRef.current,
        totalEpisodes: newDetail.episodes.length,
      });
      recordPlayDetailTasteMetadata(
        newDetail,
        searchTitleRef.current,
        switchedTitle || newTitle,
        videoYearRef.current
      );
      if (isSameLogicalEpisode && targetIndex !== activeEpisodeIndex) {
        preserveRecoveryScopeOnAlignedIndexShiftRef.current = true;
      }
      setCurrentEpisodeIndex(targetIndex);
      // A rewind on the line being left must not block the new line from
      // adopting a further server playhead.
      userRewoundRef.current = false;
      if (!isAutomaticSwitch) {
        dispatchPlaybackSessionEvent({
          type: 'user.switchSource',
          sourceKey: nextSourceKey,
          nowMs: Date.now(),
          resumeTime: resumePlan.resumeTime,
        });
      }
      return true;
    } catch (err) {
      // 隐藏换源加载状态
      dispatchVideoPlaybackUi({ type: 'loading.end' });
      setPlaybackError(err instanceof Error ? err.message : '切换线路失败');
      return false;
    }
  };

  const rollbackPendingAutoQualityUpgrade = (reason: string): boolean => {
    const pending = pendingAutoQualityUpgradeRef.current;
    if (!pending) return false;
    const isStillCurrent =
      pending.attemptId === sourceChangeAttemptIdRef.current &&
      pending.targetSourceKey === getCurrentSourceKey() &&
      pending.episodeIndex === currentEpisodeIndexRef.current &&
      pending.playbackAttemptSessionId ===
        playbackAttemptReporterRef.current.getSessionId();
    clearPendingAutoQualityUpgrade();
    if (!isStillCurrent) {
      return false;
    }
    autoUpgradeFailedKeysRef.current.add(pending.targetSourceKey);
    const snapshotTime = getCurrentVideoSnapshot().currentTime;
    const rollbackResumeTime =
      snapshotTime > 0
        ? Math.max(pending.resumeTime, snapshotTime)
        : pending.resumeTime;
    emitPlaybackDebugLog(
      'auto-quality-upgrade-rollback',
      '清晰度自动升级失败，回退至原播放线路',
      {
        reason,
        targetSourceKey: pending.targetSourceKey,
        targetQuality: pending.targetQuality,
        previousSourceKey: pending.previousSourceKey,
        episodeIndex: pending.episodeIndex,
        rollbackResumeTime,
      }
    );
    void handleSourceChange(
      pending.previousSource.source,
      pending.previousSource.id,
      pending.previousSource.title,
      {
        autoQualityUpgradeRollback: true,
        resumeTime: rollbackResumeTime,
        reason: '清晰度自动升级失败，已回退原线路',
        autoPlayAfterReady: true,
      }
    );
    return true;
  };
  rollbackPendingAutoQualityUpgradeRef.current =
    rollbackPendingAutoQualityUpgrade;

  const maybeTriggerAutoQualityUpgrade = (trigger: string) => {
    if (
      typeof window === 'undefined' ||
      !canStartStartupWork() ||
      !artPlayerRef.current ||
      !detailRef.current ||
      !startupMediaReadyRef.current ||
      !progressMediaEpochRef.current.ready ||
      playbackSessionStateRef.current.sourceChangeInFlight
    ) {
      return;
    }

    const episodeIndex = currentEpisodeIndexRef.current;
    if (progressMediaEpochRef.current.episodeIndex !== episodeIndex) {
      return;
    }
    const currentSourceKey = getCurrentSourceKey();
    const video = artPlayerRef.current.video as HTMLVideoElement | undefined;
    const hlsState = hlsRecoveryStateRef.current;
    const sessionState = playbackSessionStateRef.current;
    const currentInfo =
      precomputedVideoInfoRef.current.get(currentSourceKey) ??
      precomputedSourceStatusesRef.current.get(currentSourceKey)?.measured;
    const currentQuality =
      currentPlaybackQualityRef.current ??
      resolveVideoQualityLabel(
        video?.videoHeight ?? 0,
        video?.videoWidth ?? 0
      ) ??
      currentInfo?.quality ??
      null;
    const elapsedPlaybackMs =
      playbackStableStartAtRef.current > 0
        ? Math.max(0, Date.now() - playbackStableStartAtRef.current)
        : 0;

    const candidates = availableSourcesRef.current.map((source) => {
      const sourceKey = getSourceIdentityKey(source.source, source.id);
      const status = precomputedSourceStatusesRef.current.get(sourceKey);
      const info =
        precomputedVideoInfoRef.current.get(sourceKey) ?? status?.measured;
      const speedBps =
        info?.browserBandwidthSample?.bandwidthBps ??
        parseSpeedLabelToBps(info?.loadSpeed);
      return {
        sourceKey,
        kind: status?.kind ?? null,
        hasCurrentEpisode: Boolean(source.episodes?.[episodeIndex]?.trim()),
        quality: info?.quality ?? null,
        stabilityScore: status?.stabilityScore ?? null,
        headroomRatio: info?.headroomRatio ?? null,
        speedBps,
        playbackBitrateBps: info?.playbackBitrateBps ?? null,
        loadSpeed: info?.loadSpeed ?? null,
        speedPending: info?.speedPending,
        hasError: info?.hasError,
        rankScore: status?.rankScore ?? null,
        pingTimeMs: info?.pingTime ?? null,
      };
    });

    const decision = evaluateAutoQualityUpgrade({
      currentSourceKey,
      currentQuality,
      currentEpisodeIndex: episodeIndex,
      userManuallyPinnedSource: userManualSourcePinRef.current,
      alreadyUpgradedThisEpisode:
        autoUpgradeUsedEpisodeRef.current === episodeIndex,
      upgradeInFlight: pendingAutoQualityUpgradeRef.current !== null,
      elapsedPlaybackMs,
      isPaused:
        Boolean(video?.paused) || sessionState.playbackIntent === 'user-paused',
      isSeeking:
        Boolean(video?.seeking) ||
        hlsState.isSeeking ||
        scrubberDragActiveRef.current,
      isEnded: Boolean(video?.ended),
      isDocumentHidden:
        typeof document !== 'undefined' && Boolean(document.hidden),
      isRecoveryActive:
        waitingRecoveryTimerRef.current !== null ||
        hlsState.stallCount > 0 ||
        hlsState.stallWindowCount > 0 ||
        sessionState.recoveryStage !== 'idle' ||
        sessionState.recoveryInFlight !== null,
      isVideoLoading: isVideoLoadingRef.current,
      failedUpgradeKeys: autoUpgradeFailedKeysRef.current,
      candidates,
    });

    if (
      !decision.shouldUpgrade ||
      !decision.targetSourceKey ||
      !decision.targetQuality
    ) {
      return;
    }

    const targetSource = availableSourcesRef.current.find(
      (source) =>
        getSourceIdentityKey(source.source, source.id) ===
        decision.targetSourceKey
    );
    const previousSource = detailRef.current;
    if (!targetSource || !previousSource) {
      return;
    }

    const resumeTime = getCurrentVideoSnapshot().currentTime;
    emitPlaybackDebugLog(
      'auto-quality-upgrade-start',
      '后台发现更清晰稳定的直连源，开始无感升级',
      {
        trigger,
        fromSourceKey: currentSourceKey,
        fromQuality: currentQuality,
        targetSourceKey: decision.targetSourceKey,
        targetQuality: decision.targetQuality,
        episodeIndex,
        resumeTime,
      }
    );

    void handleSourceChange(
      targetSource.source,
      targetSource.id,
      targetSource.title,
      {
        autoQualityUpgrade: true,
        autoQualityUpgradeTargetQuality: decision.targetQuality,
        resumeTime,
        reason: `自动升级清晰度 (${decision.targetQuality})`,
        autoPlayAfterReady: true,
      }
    );
  };
  maybeTriggerAutoQualityUpgradeRef.current = maybeTriggerAutoQualityUpgrade;

  const handleOpenRecoveryPanel = (tab: 'episodes' | 'sources') => {
    clearWaitingRecoveryTimer();
    clearSourceChangeTimeoutTimer();
    artPlayerRef.current?.video?.hls?.stopLoad();
    dispatchPlaybackSessionEvent({ type: 'recovery.cancel' });
    dispatchVideoPlaybackUi({ type: 'loading.end' });
    setInPlayerFailure(null);
    setEpisodeSelectorTab(tab);
    setIsEpisodeSelectorCollapsed(false);
  };

  const revealDrainedPlaybackFailure = (video: HTMLVideoElement) => {
    if (
      artPlayerRef.current?.video !== video ||
      video.seeking ||
      (!video.ended &&
        video.readyState >= 3 &&
        getForwardBufferSecondsFromVideo(video) > 0.25)
    )
      return;
    setInPlayerFailure((failure) =>
      failure?.deferred ? { ...failure, deferred: false } : failure
    );
  };

  const reloadCurrentMedia = (preserveFailed: boolean) => {
    const player = artPlayerRef.current;
    const source = detailRef.current;
    if (!source || !videoUrlRef.current || !canStartStartupWork()) return;
    const resumeTime =
      resumeTimeRef.current ?? getCurrentVideoSnapshot().currentTime;
    dispatchPlaybackSessionEvent({
      type: 'user.switchSource',
      sourceKey: getCurrentSourceKey(),
      nowMs: Date.now(),
      resumeTime,
    });
    if (!preserveFailed) {
      autoRecoveredSourceKeysRef.current = new Set();
      dispatchPlaybackSessionEvent({ type: 'recoveredSources.reset' });
    }
    playbackQoeRef.current.boundary();
    syncPlaybackSessionSources();
    startHlsPlaybackSession();
    resetHlsRecoveryCounters();
    clearEndedAutoAdvanceTimer();
    resumeTimeRef.current = resumeTime;
    resumeEpisodeIndexRef.current = currentEpisodeIndexRef.current;
    skipNextPlayHistoryRef.current = true;
    hlsRecoveryStateRef.current.lastPlaybackTime = resumeTime;
    sourceSwitchSavePendingRef.current = resumeTime > 0;
    sourceSwitchAutoPlayPendingRef.current = true;
    sourceSwitchAutomaticRef.current = false;
    setInPlayerFailure(null);
    setSourceSwitchProgress(null);
    dispatchVideoPlaybackUi({ type: 'loading.start', stage: 'initing' });
    scheduleSourceChangeTimeout({
      source,
      targetIndex: currentEpisodeIndexRef.current,
      resumeTime,
      playbackUrl: videoUrlRef.current,
      reason: '用户重试当前线路',
    });
    // Reload via controlled direct HLS switch when bound to the container.
    if (player && isArtPlayerBoundToContainer(player, artRef.current)) {
      if (mountHlsOnPlayerRef.current) {
        mountHlsOnPlayerRef.current(player, videoUrlRef.current);
      } else {
        player.url = videoUrlRef.current;
      }
    } else setPlayerSetupGeneration((generation) => generation + 1);
  };

  const handleRetryPlayback = () => {
    if (playbackQualityRef.current.canRetry()) {
      playbackQualityRef.current.startRound(
        'continue',
        currentEpisodeIndexRef.current
      );
      dispatchPlaybackSessionEvent({
        type: 'startup.retry',
        nowMs: performance.now(),
      });
    }
    reloadCurrentMedia(false);
  };

  const handleStartupContinue = () => {
    const interrupted =
      playbackSessionStateRef.current.startup?.interruptedSourceKey;
    const failed = playbackSessionStateRef.current.startup?.failedSourceKeys;
    playbackQualityRef.current.choose('continue');
    playbackQualityRef.current.startRound(
      'continue',
      currentEpisodeIndexRef.current
    );
    dispatchPlaybackSessionEvent({
      type: 'startup.retry',
      nowMs: performance.now(),
    });
    setError(null);
    if (!detailRef.current || !videoUrlRef.current) {
      startupInitRef.current?.({ retry: true });
    } else if (
      interrupted === getCurrentSourceKey() &&
      !failed?.has(interrupted)
    ) {
      reloadCurrentMedia(true);
    } else {
      dispatchVideoPlaybackUi({ type: 'loading.start', stage: 'initing' });
      startupInitRef.current?.({
        retry: true,
        sourcesOnly: true,
        recover: true,
      });
    }
  };

  const handleStartupManual = () => {
    playbackQualityRef.current.choose('manual');
    dispatchPlaybackSessionEvent({
      type: 'startup.chooseSource',
      nowMs: performance.now(),
    });
    setEpisodeSelectorTab('sources');
    setIsEpisodeSelectorCollapsed(false);
  };

  const sourceSelectionGeneration = sourceSelectionGenerationRef.current;
  const handleStartupManualSource = async (
    source: string,
    id: string,
    title: string,
    options: SourceChangeOptions = {}
  ) => {
    // The selector may await a probe before calling this captured handler.
    dispatchPlaybackSessionEvent({
      type: 'startup.tick',
      nowMs: performance.now(),
      snapshot: getCurrentVideoSnapshot(),
    });
    if (sourceSelectionGeneration !== sourceSelectionGenerationRef.current)
      return false;
    if (detailRef.current && !loading) {
      if (
        startupPresentation &&
        source === currentSourceRef.current &&
        id === currentIdRef.current
      ) {
        userManualSourcePinRef.current = true;
        clearPendingAutoQualityUpgrade();
        playbackQualityRef.current.startRound(
          'manual-source',
          currentEpisodeIndexRef.current
        );
        dispatchPlaybackSessionEvent({
          type: 'startup.retry',
          nowMs: performance.now(),
        });
        reloadCurrentMedia(true);
        return true;
      }
      return handleSourceChange(source, id, title, options);
    }
    const selectedSource = availableSourcesRef.current.find(
      (item) => item.source === source && item.id === id
    );
    if (!selectedSource) return false;
    userManualSourcePinRef.current = true;
    clearPendingAutoQualityUpgrade();
    playbackQualityRef.current.startRound(
      'manual-source',
      currentEpisodeIndexRef.current
    );
    dispatchPlaybackSessionEvent({
      type: 'startup.retry',
      nowMs: performance.now(),
    });
    startupInitRef.current?.({ retry: true, selectedSource });
    return true;
  };

  const handleStartupReloadSources = () => {
    playbackQualityRef.current.startRound(
      'continue',
      currentEpisodeIndexRef.current
    );
    dispatchPlaybackSessionEvent({
      type: 'startup.retry',
      nowMs: performance.now(),
      mode: 'sources-only',
    });
    startupInitRef.current?.({ retry: true, sourcesOnly: true });
  };

  const handleStartupLeave = () => {
    playbackQualityRef.current.choose('leave');
    dispatchPlaybackSessionEvent({
      type: 'startup.cancel',
      nowMs: performance.now(),
    });
    router.back();
  };

  const handleKeyboardShortcutsRef = useRef<
    ((e: KeyboardEvent) => void) | null
  >(null);
  useEffect(() => {
    const onDocumentKeyDown = (e: KeyboardEvent) => {
      handleKeyboardShortcutsRef.current?.(e);
    };
    document.addEventListener('keydown', onDocumentKeyDown);
    return () => {
      document.removeEventListener('keydown', onDocumentKeyDown);
    };
  }, []);

  // ---------------------------------------------------------------------------
  // 集数切换
  // ---------------------------------------------------------------------------
  // 处理集数切换
  const clearEndedAutoAdvanceTimer = () => {
    endedAutoAdvancePendingRef.current = false;
    if (endedAutoAdvanceTimerRef.current != null) {
      window.clearTimeout(endedAutoAdvanceTimerRef.current);
      endedAutoAdvanceTimerRef.current = null;
    }
  };

  const beginEpisodeProgressEpoch = (
    episodeIndex: number,
    resumeHistory = false
  ) => {
    setBufferingCriticalWindow(false);
    invalidatePrewarmUnlessTarget(
      buildPrewarmIdentityForEpisode(detailRef.current, episodeIndex),
      'episode-switch-other'
    );
    qualityFrameCleanupRef.current?.();
    clearSystemSeekInFlight();
    clearKeySeekDebounce();
    resetAutoQualityUpgradeStateForScope(true);
    advancePlaybackQoeEpisode(getCurrentSourceKey() || null);
    setVerifiedPlayback(null);
    playbackQualityRef.current.startRound('episode', episodeIndex, true);
    dispatchPlaybackSessionEvent({
      type: 'startup.started',
      nowMs: performance.now(),
      hidden: document.visibilityState === 'hidden',
    });
    setInPlayerFailure(null);
    setMissingEpisodePrompt(null);
    progressMediaEpochRef.current = { episodeIndex, ready: false };
    episodeMetadataPendingRef.current = true;
    episodePreviousHlsRef.current =
      (artPlayerRef.current?.video as HTMLVideoElement | undefined)?.hls ??
      null;
    episodeHistoryPendingRef.current = resumeHistory;
    skipNextPlayHistoryRef.current = false;
    // ADR 0009: Pause -> Episode Switch stamps Intent='playing' and drives play().
    sourceSwitchAutoPlayPendingRef.current = true;
    // A rewind, playhead, last save, or queued resume from the episode being
    // left must not travel with the page onto the next episode.
    userRewoundRef.current = false;
    currentPlayTimeRef.current = 0;
    hlsRecoveryStateRef.current.lastPlaybackTime = 0;
    lastSavedSnapshotRef.current = null;
    resumeTimeRef.current = null;
    resumeEpisodeIndexRef.current = null;
    sourceSwitchSavePendingRef.current = false;
    sourceDurationBeforeSwitchRef.current = null;
    introSkipHandledEpisodeRef.current = null;
    introSkipSuppressedEpisodeRef.current = null;
    introSkipInitialResumeTimeRef.current = null;
    outroSkipCancelledEpisodeRef.current = null;
    outroCountdownStartedAtRef.current = null;
    if (introSkipUndoDismissTimerRef.current) {
      clearTimeout(introSkipUndoDismissTimerRef.current);
      introSkipUndoDismissTimerRef.current = null;
    }
    setIntroSkipUndoToast(null);
    setOutroCountdownToast(null);
  };

  const switchToEpisodeIndex = (episodeIndex: number) => {
    const d = detailRef.current;
    const idx = currentEpisodeIndexRef.current;
    if (!d?.episodes || episodeIndex < 0 || episodeIndex >= d.episodes.length) {
      return;
    }
    if (episodeIndex === idx) {
      return;
    }
    invalidatePrewarmUnlessTarget(
      buildPrewarmIdentityForEpisode(d, episodeIndex),
      'episode-switch-other'
    );
    const skipLeavingSave = shouldSkipLeavingProgressSave({
      pendingEndedAutoAdvance:
        endedAutoAdvancePendingRef.current ||
        endedAutoAdvanceTimerRef.current != null,
    });
    clearEndedAutoAdvanceTimer();
    const leaving = resolveEpisodeProgressSnapshot({
      episodeIndex: idx,
      playTime: artPlayerRef.current?.currentTime ?? 0,
      totalTime: artPlayerRef.current?.duration ?? 0,
    });
    const result = dispatchPlaybackSessionEvent({
      type: 'user.switchEpisode',
      episodeIndex,
      nowMs: Date.now(),
    });
    beginEpisodeProgressEpoch(episodeIndex, true);
    if (!skipLeavingSave) {
      void executeSaveProgressEffects(result.effects, {
        playTime: leaving.playTime,
        totalTime: leaving.totalTime,
      });
    }
    setCurrentEpisodeIndex(episodeIndex);
    syncPlayUrlParam('episode', String(episodeIndex + 1));
  };

  const handleEpisodeChange = (episodeNumber: number) => {
    // episodeNumber是显示的集数（从1开始），需要转换为索引（从0开始）
    switchToEpisodeIndex(episodeNumber - 1);
  };

  const handlePreviousEpisode = () => {
    switchToEpisodeIndex(currentEpisodeIndexRef.current - 1);
  };

  const handleNextEpisode = () => {
    switchToEpisodeIndex(currentEpisodeIndexRef.current + 1);
  };

  // ---------------------------------------------------------------------------
  // 键盘快捷键
  // ---------------------------------------------------------------------------
  // 处理全局快捷键
  const handleKeyboardShortcuts = (e: KeyboardEvent) => {
    if (
      isTvModeRef.current &&
      (e.key === 'Escape' || e.key === 'BrowserBack' || e.keyCode === 4) &&
      !document.querySelector('[aria-modal="true"]')
    ) {
      const art = artPlayerRef.current;
      if (!art) return;
      e.preventDefault();
      e.stopPropagation();
      if (!returnFromTvPlayer()) router.back();
      return;
    }
    // 忽略输入框中的按键事件
    if (
      (e.target as HTMLElement).tagName === 'INPUT' ||
      (e.target as HTMLElement).tagName === 'TEXTAREA'
    )
      return;

    if (isTvModeRef.current && isTvDirectionalKey(e.key)) {
      const art = artPlayerRef.current;
      const player = art?.template?.$player as HTMLElement | undefined;
      const activeElement = document.activeElement as HTMLElement | null;
      const activeControl = activeElement?.closest<HTMLElement>(
        '[data-tv-player-control="true"]'
      );
      const hasFocusedControl = Boolean(
        player && activeControl && player.contains(activeControl)
      );

      if (
        art &&
        player &&
        shouldWakeTvPlayerControls({
          key: e.key,
          isTvMode: true,
          isFullscreen: Boolean(art.fullscreen || art.fullscreenWeb),
          controlsVisible: Boolean(art.controls.show),
          hasFocusedControl,
        })
      ) {
        e.preventDefault();
        e.stopPropagation();
        const target =
          (tvLastPlayerControlRef.current?.isConnected &&
          player.contains(tvLastPlayerControlRef.current)
            ? tvLastPlayerControlRef.current
            : null) ||
          player.querySelector<HTMLElement>('.art-control-playAndPause');

        art.controls.show = true;
        window.requestAnimationFrame(() => target?.focus());
      }
      return;
    }

    // Alt + 左箭头 = 上一集
    if (e.altKey && e.key === 'ArrowLeft') {
      if (detailRef.current && currentEpisodeIndexRef.current > 0) {
        handlePreviousEpisode();
        e.preventDefault();
      }
    }

    // Alt + 右箭头 = 下一集
    if (e.altKey && e.key === 'ArrowRight') {
      const d = detailRef.current;
      const idx = currentEpisodeIndexRef.current;
      if (d && idx < d.episodes.length - 1) {
        handleNextEpisode();
        e.preventDefault();
      }
    }

    // 左箭头 = 快退
    if (!e.altKey && e.key === 'ArrowLeft') {
      if (artPlayerRef.current && artPlayerRef.current.currentTime > 5) {
        applyDebouncedKeyboardSeek(artPlayerRef.current, -10);
        e.preventDefault();
      }
    }

    // 右箭头 = 快进
    if (!e.altKey && e.key === 'ArrowRight') {
      if (
        artPlayerRef.current &&
        artPlayerRef.current.currentTime < artPlayerRef.current.duration - 5
      ) {
        applyDebouncedKeyboardSeek(artPlayerRef.current, 10);
        e.preventDefault();
      }
    }

    // 上箭头 = 音量+
    if (e.key === 'ArrowUp') {
      if (artPlayerRef.current && artPlayerRef.current.volume < 1) {
        artPlayerRef.current.volume =
          Math.round((artPlayerRef.current.volume + 0.1) * 10) / 10;
        artPlayerRef.current.notice.show = `音量: ${Math.round(
          artPlayerRef.current.volume * 100
        )}`;
        e.preventDefault();
      }
    }

    // 下箭头 = 音量-
    if (e.key === 'ArrowDown') {
      if (artPlayerRef.current && artPlayerRef.current.volume > 0) {
        artPlayerRef.current.volume =
          Math.round((artPlayerRef.current.volume - 0.1) * 10) / 10;
        artPlayerRef.current.notice.show = `音量: ${Math.round(
          artPlayerRef.current.volume * 100
        )}`;
        e.preventDefault();
      }
    }

    // 空格 = 播放/暂停
    if (e.key === ' ') {
      if (artPlayerRef.current) {
        artPlayerRef.current.toggle();
        e.preventDefault();
      }
    }

    // f 键 = 切换全屏
    if (e.key === 'f' || e.key === 'F') {
      if (artPlayerRef.current) {
        if (isTvModeRef.current) {
          artPlayerRef.current.fullscreenWeb =
            !artPlayerRef.current.fullscreenWeb;
        } else {
          artPlayerRef.current.fullscreen = !artPlayerRef.current.fullscreen;
        }
        e.preventDefault();
      }
    }
  };
  useEffect(() => {
    handleKeyboardShortcutsRef.current = handleKeyboardShortcuts;
  });

  // ---------------------------------------------------------------------------
  // 播放记录相关
  // ---------------------------------------------------------------------------
  const getRuntimeStorageType = () => {
    if (typeof window !== 'undefined') {
      return (window as any).RUNTIME_CONFIG?.STORAGE_TYPE || null;
    }

    return process.env.NEXT_PUBLIC_STORAGE_TYPE || null;
  };

  // 保存播放进度
  const saveCurrentPlayProgress = async (
    reason: PlayRecordSaveReason = 'heartbeat',
    options?: {
      keepalive?: boolean;
      episodeIndex?: number;
      completed?: boolean;
      playTime?: number;
      totalTime?: number;
    }
  ) => {
    if (
      !artPlayerRef.current ||
      !currentSourceRef.current ||
      !currentIdRef.current ||
      !videoTitleRef.current ||
      !detailRef.current?.source_name
    ) {
      return;
    }

    const player = artPlayerRef.current;
    const episodeIndex =
      options?.episodeIndex ?? currentEpisodeIndexRef.current;
    const mediaEpoch = progressMediaEpochRef.current;
    const mediaMatchesEpisode =
      mediaEpoch.ready && mediaEpoch.episodeIndex === episodeIndex;
    const hasSnappedProgress =
      options?.playTime != null && options?.totalTime != null;
    // Episode change snaps the leaving episode before the element switches.
    // Until the new episode reaches canplay, heartbeat and pause must not read
    // the element — its currentTime still belongs to the previous episode.
    if (!mediaMatchesEpisode && !hasSnappedProgress) {
      return;
    }
    const duration = Math.floor(
      hasSnappedProgress ? options.totalTime ?? 0 : player.duration ?? 0
    );
    const livePlayTime = hasSnappedProgress
      ? options.playTime ?? 0
      : player.currentTime ?? 0;
    const rememberedSnapshot = lastSavedSnapshotRef.current;
    const rawPlayTime = resolvePlayTimeForWatchProgressSave({
      livePlayTime,
      rememberedPlayhead: Math.max(
        getRememberedPlayheadSeconds(),
        rememberedSnapshot?.episodeIndex === episodeIndex
          ? rememberedSnapshot.playTime
          : 0
      ),
      rememberedEpisodeIndex: rememberedSnapshot?.episodeIndex,
      episodeIndex,
      userRewound: userRewoundRef.current,
    });
    const sealed =
      reason === 'episode-ended' || options?.completed
        ? planEpisodeChangeSave({
            previousEpisodeIndex: episodeIndex,
            nextEpisodeIndex: episodeIndex + 1,
            playTime: rawPlayTime,
            totalTime: duration,
            reason: 'episode-ended',
          })
        : null;
    const currentTime = sealed?.completed
      ? Math.floor(sealed.playTime)
      : rawPlayTime;

    // 如果播放时间太短或者视频时长无效，不保存（完成态除外）
    if (!sealed?.completed && (currentTime < 1 || !duration)) {
      return;
    }

    const contentKey = getPlaybackContentKey();
    const writePlan = planWatchProgressWrite({
      contentKey,
      episodeIndex,
      route: {
        source: currentSourceRef.current,
        id: currentIdRef.current,
      },
      authorityMode: getWatchProgressAuthorityMode(),
      dualWrite: isWatchProgressDualWriteEnabled(),
    });

    const saveTime = Date.now();
    const snapshot = {
      key: writePlan.primaryKey,
      episodeIndex,
      playTime: currentTime,
      totalTime: duration,
      savedAt: saveTime,
    } satisfies PlayRecordSaveSnapshot;

    if (
      !shouldSavePlayRecord(
        lastSavedSnapshotRef.current,
        snapshot,
        reason,
        userRewoundRef.current
      )
    ) {
      return;
    }

    const record = {
      title: videoTitleRef.current,
      source_name: detailRef.current?.source_name || '',
      year: detailRef.current?.year || videoYearRef.current || '',
      cover: detailRef.current?.poster || '',
      index: episodeIndex + 1, // 转换为1基索引
      total_episodes: detailRef.current?.episodes.length || 1,
      play_time: currentTime,
      total_time: duration || currentTime,
      save_time: saveTime,
      search_title: searchTitleRef.current,
      route_source: currentSourceRef.current,
      route_id: currentIdRef.current,
    };

    const requestId = ++progressSaveRequestIdRef.current;
    const playbackSessionId = hlsRecoveryStateRef.current.playbackSessionId;
    const source = currentSourceRef.current;
    const id = currentIdRef.current;
    const currentDetail = detailRef.current;
    const playbackUrl = videoUrlRef.current;
    const rewindGeneration = userRewoundRef.current
      ? userRewoundGenerationRef.current
      : 0;
    try {
      await savePlayRecordKeys(
        [writePlan.primaryKey, ...writePlan.dualWriteKeys],
        record,
        {
          ...options,
          userRewound: rewindGeneration > 0,
        }
      );

      recordSeriesUpdateBaseline({
        source,
        id,
        title: record.title,
        searchTitle: record.search_title,
        year: record.year,
        contentKey,
        totalEpisodes: record.total_episodes,
      });
      recordPlayDetailTasteMetadata(
        currentDetail,
        record.search_title,
        record.title,
        record.year
      );

      if (getPlaybackContentKey() === contentKey) {
        updateContentPlayRecord(contentKey, writePlan.primaryKey, record);
      }

      // Leaving-episode records still persist, but their completion must not
      // publish into another media epoch/session. Request order, not progress
      // or completion time, selects the newest successfully applied snapshot.
      if (
        artPlayerRef.current !== player ||
        progressMediaEpochRef.current !== mediaEpoch ||
        !mediaMatchesEpisode ||
        currentEpisodeIndexRef.current !== episodeIndex ||
        hlsRecoveryStateRef.current.playbackSessionId !== playbackSessionId ||
        currentSourceRef.current !== source ||
        currentIdRef.current !== id ||
        videoUrlRef.current !== playbackUrl ||
        getPlaybackContentKey() !== contentKey ||
        requestId < appliedProgressSaveRequestIdRef.current
      ) {
        return;
      }
      appliedProgressSaveRequestIdRef.current = requestId;
      lastSaveTimeRef.current = saveTime;
      lastSavedSnapshotRef.current = snapshot;
      // A rewind only authorizes the save that records it. A save that started
      // before this rewind must not clear the flag when it returns.
      if (
        rewindGeneration > 0 &&
        userRewoundGenerationRef.current === rewindGeneration
      ) {
        userRewoundRef.current = false;
      }
    } catch (err) {
      console.error('保存播放进度失败:', err);
    }
  };

  const executeSaveProgressEffects = async (
    effects: PlaybackSessionEffect[],
    options?: {
      keepalive?: boolean;
      playTime?: number;
      totalTime?: number;
    }
  ) => {
    await executeSessionSaveProgressEffects(effects, async (effect) => {
      await saveCurrentPlayProgress(effect.reason, {
        keepalive: options?.keepalive,
        episodeIndex: effect.episodeIndex,
        completed: effect.completed,
        playTime: options?.playTime,
        totalTime: options?.totalTime,
      });
    });
  };

  const requestSaveCurrentPlayProgress = async (
    reason: PlayRecordSaveReason = 'heartbeat',
    options?: {
      keepalive?: boolean;
    }
  ) => {
    const result = dispatchPlaybackSessionEvent({
      type: 'progressSave.requested',
      reason,
    });
    await executeSaveProgressEffects(result.effects, options);
  };

  const requestSaveCurrentPlayProgressRef = useRef(
    requestSaveCurrentPlayProgress
  );
  useEffect(() => {
    requestSaveCurrentPlayProgressRef.current = requestSaveCurrentPlayProgress;
  });

  usePlayProgressPersistOnUnload(requestSaveCurrentPlayProgressRef);

  // 清理定时器
  useEffect(() => {
    return () => {
      if (saveIntervalRef.current) {
        clearInterval(saveIntervalRef.current);
      }
      clearSourceChangeTimeoutTimer();
      clearEndedAutoAdvanceTimer();
      clearPendingAutoQualityUpgrade();
    };
  }, []);

  useEffect(() => {
    if (
      !videoUrl ||
      loading ||
      currentEpisodeIndex === null ||
      !artRef.current
    ) {
      return;
    }

    // 确保选集索引有效
    if (
      !detail ||
      !detail.episodes ||
      currentEpisodeIndex >= detail.episodes.length ||
      currentEpisodeIndex < 0
    ) {
      setPlaybackError(`选集索引无效，当前共 ${totalEpisodes} 集`);
      return;
    }

    if (!videoUrl) {
      setPlaybackError('视频地址无效');
      return;
    }
    console.log(videoUrl);

    let cancelled = false;
    const setupSessionId = hlsRecoveryStateRef.current.playbackSessionId;
    const setupVideoUrl = videoUrl;

    const setupPlayer = async () => {
      try {
        const artplayerModule = await loadArtplayerModule();
        const Artplayer = artplayerModule.default as any;

        const startupAllowed = await waitForStartupWork();
        if (
          cancelled ||
          !startupAllowed ||
          hlsRecoveryStateRef.current.playbackSessionId !== setupSessionId ||
          videoUrlRef.current !== setupVideoUrl
        ) {
          return;
        }

        const playbackPolicy = playbackPolicyRef.current;

        // 播放器统一使用 hls.js，实例存在且仍挂在当前宿主上时走受控直切路径，
        // 避免 ArtPlayer `.switch` 带来的暂停保存、0:00 闪烁与 once 监听泄漏（Exp 3A）。
        if (
          artPlayerRef.current &&
          isArtPlayerBoundToContainer(artPlayerRef.current, artRef.current)
        ) {
          artPlayerRef.current.title = `${videoTitle} - 第${
            currentEpisodeIndex + 1
          }集`;
          artPlayerRef.current.poster = videoCover;
          if (artPlayerRef.current?.video) {
            applyVideoElementPolicy(
              artPlayerRef.current.video as HTMLVideoElement
            );
          }
          if (mountHlsOnPlayerRef.current) {
            mountHlsOnPlayerRef.current(artPlayerRef.current, videoUrl);
          } else {
            artPlayerRef.current.url = videoUrl;
          }
          return;
        }

        // 宿主已卸或首次创建：先彻底销毁旧实例（含 detached player）再重建。
        disposeCurrentPlayer();

        // 创建新的播放器实例
        Artplayer.PLAYBACK_RATE = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
        Artplayer.USE_RAF = true;

        const finalizeSourceChangeMediaReady = (
          trigger: 'canplay' | 'playing' | 'manifest'
        ): boolean => {
          if (episodeMetadataPendingRef.current || !canApplyStartupResult())
            return false;
          const player = artPlayerRef.current;
          if (!player) {
            return false;
          }

          const sourceChangeAttempt = sourceChangeMediaAttemptRef.current;
          if (sourceChangeAttempt) {
            if (sourceChangeAttempt.mediaFinalized) {
              return false;
            }
            const belongsToCurrentAttempt =
              sourceChangeAttempt.attemptId ===
                sourceChangeAttemptIdRef.current &&
              sourceChangeAttempt.sourceKey === getCurrentSourceKey();
            if (trigger !== 'manifest' && belongsToCurrentAttempt) {
              sourceChangeAttempt.mediaReady = true;
              sourceChangeAttempt.mediaReadyHls =
                ((player.video as HTMLVideoElement | undefined)?.hls as
                  | Hls
                  | undefined) || null;
            }
            const requiresHlsManifest = Boolean(
              sourceChangeAttempt.hls || sourceChangeAttempt.mediaReadyHls
            );
            const hlsMediaReady =
              !requiresHlsManifest ||
              (sourceChangeAttempt.manifestReady &&
                sourceChangeAttempt.hls != null &&
                sourceChangeAttempt.mediaReadyHls === sourceChangeAttempt.hls &&
                sourceChangeAttempt.hls ===
                  (player.video as HTMLVideoElement | undefined)?.hls);
            if (
              !belongsToCurrentAttempt ||
              !sourceChangeAttempt.mediaReady ||
              !hlsMediaReady
            ) {
              if (trigger !== 'manifest') {
                emitPlaybackDebugLog(
                  'switch-source-canplay-ignored-stale',
                  '已忽略不属于当前换源尝试的 canplay',
                  {
                    attemptId: sourceChangeAttempt.attemptId,
                    currentAttemptId: sourceChangeAttemptIdRef.current,
                    sourceKey: sourceChangeAttempt.sourceKey,
                    currentSourceKey: getCurrentSourceKey(),
                    expectedPlaybackUrl:
                      sourceChangeAttempt.expectedPlaybackUrl,
                    manifestReady: sourceChangeAttempt.manifestReady,
                    mediaReady: sourceChangeAttempt.mediaReady,
                    trigger,
                  }
                );
              }
              return false;
            }
            sourceChangeAttempt.mediaFinalized = true;
          }

          const finalizedSessionId =
            hlsRecoveryStateRef.current.playbackSessionId;
          const finalizedAttemptId = sourceChangeAttemptIdRef.current;

          clearWaitingRecoveryTimer();
          clearSourceChangeTimeoutTimer();
          dispatchPlaybackSessionEvent({
            type: 'sourceChange.completed',
            attemptId:
              sourceChangeAttempt?.attemptId ??
              sourceChangeAttemptIdRef.current,
            sourceKey: sourceChangeAttempt?.sourceKey ?? getCurrentSourceKey(),
            nowMs: Date.now(),
            automatic: sourceChangeAttempt?.automatic ?? false,
          });
          sourceChangeMediaAttemptRef.current = null;
          sourceSwitchAutomaticRef.current = false;
          scheduleProgressiveSourceProbe();
          emitPlaybackDebugLog(
            'video-canplay',
            trigger === 'manifest'
              ? '目标源清单就绪，进入可播放恢复'
              : '视频进入可播放状态',
            {
              duration: player.duration || 0,
              trigger,
            },
            {
              playbackUrl: player.video?.currentSrc || videoUrlRef.current,
            }
          );

          let clearQueuedResume = true;
          if (
            resumeTimeRef.current &&
            resumeTimeRef.current > 0 &&
            shouldApplyQueuedResumeForEpisode({
              queuedEpisodeIndex: resumeEpisodeIndexRef.current,
              currentEpisodeIndex: currentEpisodeIndexRef.current,
            })
          ) {
            try {
              const duration = player.duration || 0;
              const resumeVideo = player.video as HTMLVideoElement | undefined;
              const videoReadyState = resumeVideo?.readyState;
              if (
                shouldDeferQueuedResumeUntilDurationReady({
                  resumeTime: resumeTimeRef.current,
                  duration,
                  readyState: videoReadyState,
                })
              ) {
                clearQueuedResume = false;
                emitPlaybackDebugLog(
                  'switch-source-resume-deferred-duration',
                  '目标源尚未可 seek，推迟应用恢复进度',
                  {
                    resumeTime: resumeTimeRef.current,
                    duration,
                    readyState:
                      typeof videoReadyState === 'number'
                        ? videoReadyState
                        : null,
                    sourceKey: getCurrentSourceKey(),
                    trigger,
                  },
                  {
                    playbackUrl:
                      player.video?.currentSrc || videoUrlRef.current,
                  }
                );
              } else {
                const livePlayhead = Number(
                  (
                    player.currentTime ||
                    currentPlayTimeRef.current ||
                    0
                  ).toFixed(2)
                );
                const adapted = adaptWatchProgressPlayhead({
                  playTime: resumeTimeRef.current,
                  sourceTotalTime: sourceDurationBeforeSwitchRef.current,
                  targetTotalTime: duration,
                });
                const target = clampSourceSwitchResumeTime({
                  resumeTime: adapted,
                  duration,
                });
                if (
                  !shouldApplyQueuedResumeTime({
                    queuedResumeTime: target,
                    currentPlayTime: livePlayhead,
                  })
                ) {
                  emitPlaybackDebugLog(
                    'switch-source-resume-skipped-stale',
                    '已跳过会回拉进度的过期恢复点',
                    {
                      queuedResumeTime: target,
                      originalResumeTime: resumeTimeRef.current,
                      livePlayhead,
                      duration,
                      sourceKey: getCurrentSourceKey(),
                      trigger,
                    },
                    {
                      playbackUrl:
                        player.video?.currentSrc || videoUrlRef.current,
                    }
                  );
                } else if (
                  resumeVideo?.hls?.config?.startPosition !== target ||
                  Math.abs(resumeVideo.currentTime - target) > 0.05
                ) {
                  armSystemSeekInFlight({
                    trackRecoveryTimeout: true,
                    kind: 'resume',
                  });
                  player.currentTime = target;
                  console.log('成功恢复播放进度到:', resumeTimeRef.current);
                  emitPlaybackDebugLog(
                    'switch-source-resume-applied',
                    '已在新播放源应用恢复进度',
                    {
                      resumeTime: target,
                      originalResumeTime: resumeTimeRef.current,
                      duration,
                      sourceKey: getCurrentSourceKey(),
                      trigger,
                    },
                    {
                      playbackUrl:
                        player.video?.currentSrc || videoUrlRef.current,
                    }
                  );
                }
              }
            } catch (err) {
              console.warn('恢复播放进度失败:', err);
            }
          }
          if (clearQueuedResume) {
            if (resumeTimeRef.current != null && resumeTimeRef.current > 0) {
              introSkipInitialResumeTimeRef.current = resumeTimeRef.current;
            }
            resumeTimeRef.current = null;
            resumeEpisodeIndexRef.current = null;
            sourceDurationBeforeSwitchRef.current = null;
            if (
              isPlaybackRecoverySessionAuthorityEnabled() &&
              (playbackSessionStateRef.current.recoveryInFlight === 'resume' ||
                playbackSessionStateRef.current.recoveryResumeTime != null)
            ) {
              dispatchPlaybackSessionEvent({
                type: 'recovery.effectSettled',
                kind: 'resume',
                nowMs: Date.now(),
              });
            }
          }

          const pendingUpgrade = pendingAutoQualityUpgradeRef.current;
          const completedAutoUpgrade =
            pendingUpgrade &&
            pendingUpgrade.attemptId === finalizedAttemptId &&
            pendingUpgrade.targetSourceKey === getCurrentSourceKey() &&
            pendingUpgrade.episodeIndex === currentEpisodeIndexRef.current &&
            pendingUpgrade.playbackAttemptSessionId ===
              playbackAttemptReporterRef.current.getSessionId()
              ? pendingUpgrade
              : null;
          if (completedAutoUpgrade) {
            clearPendingAutoQualityUpgrade();
            autoUpgradeUsedEpisodeRef.current = currentEpisodeIndexRef.current;
          }
          const completedAutoUpgradeRollback =
            autoUpgradeRollbackAttemptIdRef.current === finalizedAttemptId;
          if (completedAutoUpgradeRollback) {
            autoUpgradeRollbackAttemptIdRef.current = null;
          }

          setTimeout(() => {
            if (
              artPlayerRef.current !== player ||
              hlsRecoveryStateRef.current.playbackSessionId !==
                finalizedSessionId ||
              sourceChangeAttemptIdRef.current !== finalizedAttemptId
            ) {
              return;
            }
            if (Math.abs(player.volume - lastVolumeRef.current) > 0.01) {
              player.volume = lastVolumeRef.current;
            }
            applyPersistedPlaybackRate(player);
            if (player.notice && !completedAutoUpgrade) {
              player.notice.show = '';
            }
          }, 0);

          dispatchVideoPlaybackUi({ type: 'loading.end' });
          setSourceSwitchProgress(null);
          setInPlayerFailure((failure) => (failure?.deferred ? failure : null));

          const shouldAutoPlayAfterSourceSwitch =
            sourceSwitchAutoPlayPendingRef.current;
          sourceSwitchAutoPlayPendingRef.current = false;
          const canplayVideo = player.video as HTMLVideoElement | undefined;
          if (
            (shouldAutoPlayAfterSourceSwitch ||
              (playbackSessionStateRef.current.playbackIntent === 'playing' &&
                canplayVideo?.paused)) &&
            isStartupWorkAllowed(playbackSessionStateRef.current) &&
            playbackSessionStateRef.current.playbackIntent !== 'user-paused'
          ) {
            void canplayVideo?.play().catch((error: unknown) => {
              if (
                error instanceof DOMException &&
                error.name === 'NotAllowedError'
              ) {
                playbackQualityRef.current.autoplayBlocked();
                dispatchPlaybackSessionEvent({
                  type: 'startup.activity',
                  nowMs: performance.now(),
                  autoplayBlocked: true,
                });
              }
            });
          }

          // Keep resume-sync pending while duration is unknown so we do not
          // persist a collapsed 0 playhead (prod 4619b870).
          if (sourceSwitchSavePendingRef.current && clearQueuedResume) {
            sourceSwitchSavePendingRef.current = false;
            setTimeout(() => {
              if (
                artPlayerRef.current !== player ||
                hlsRecoveryStateRef.current.playbackSessionId !==
                  finalizedSessionId ||
                sourceChangeAttemptIdRef.current !== finalizedAttemptId
              ) {
                return;
              }
              void requestSaveCurrentPlayProgress('resume-sync');
            }, 0);
          }

          const resolvedBrowserQuality =
            resolveVideoQualityLabel(
              canplayVideo?.videoHeight ?? 0,
              canplayVideo?.videoWidth ?? 0
            ) ?? undefined;
          if (resolvedBrowserQuality) {
            currentPlaybackQualityRef.current = resolvedBrowserQuality;
          }
          if (!startupFeedbackSentRef.current) {
            startupFeedbackSentRef.current = true;
            const measured = precomputedVideoInfoRef.current.get(
              getCurrentSourceKey()
            );
            const browserInfo = isBrowserSourceMeasurement(measured)
              ? measured
              : undefined;
            const startedAt = playbackStartupStartedAtRef.current;
            const startupTimeMs =
              startedAt && startedAt > 0 ? Date.now() - startedAt : undefined;
            rememberCurrentSourcePlaybackQuality({
              mode: 'direct',
              startupTimeMs,
              browserQuality: resolvedBrowserQuality,
              browserSpeedLabel: browserInfo?.loadSpeed,
              confidence: 'high',
            });
            void reportPlaybackFeedback({
              sourceKey: getCurrentSourceKey(),
              platform: getPlaybackProbePlatform(),
              playbackDomain: getCurrentPlaybackDomain(),
              title: videoTitleRef.current,
              playbackMode: playbackModeRef.current,
              startupSuccess: true,
              startupTimeMs,
              browserQuality: resolvedBrowserQuality,
              browserPingMs: browserInfo?.pingTime || undefined,
              browserSpeedLabel: browserInfo?.loadSpeed,
            });
          }
          // Repeated canplay/playing notifications do not start a new media
          // epoch. Keep its identity stable for saves already in flight.
          const progressEpoch = progressMediaEpochRef.current;
          if (
            !progressEpoch.ready ||
            progressEpoch.episodeIndex !== currentEpisodeIndexRef.current
          ) {
            progressMediaEpochRef.current = {
              episodeIndex: currentEpisodeIndexRef.current,
              ready: true,
            };
          }
          startupMediaReadyRef.current = true;
          startupSelectionPendingFirstFrameRef.current = false;
          if (playbackStableStartAtRef.current <= 0) {
            playbackStableStartAtRef.current = Date.now();
          }
          syncProbeCoordinatorCriticalWindows(playbackSessionStateRef.current);
          if (completedAutoUpgrade) {
            const upgradedQuality =
              resolvedBrowserQuality || completedAutoUpgrade.targetQuality;
            showAdSkipMarkFeedback(`已自动升级至 ${upgradedQuality} 清晰度`);
            emitPlaybackDebugLog(
              'auto-quality-upgrade-success',
              '清晰度自动升级完成',
              {
                sourceKey: completedAutoUpgrade.targetSourceKey,
                quality: upgradedQuality,
                episodeIndex: completedAutoUpgrade.episodeIndex,
              }
            );
          } else if (!completedAutoUpgradeRollback) {
            maybeTriggerAutoQualityUpgradeRef.current('media-ready');
          }
          if (episodeHistoryPendingRef.current)
            void adoptFurtherServerPlayhead();
          return true;
        };

        const mountHlsStream = (
          video: HTMLVideoElement,
          url: string,
          art: { option: { url: string } },
          options: { isDirectSwitch?: boolean } = {}
        ) => {
          if (!canApplyStartupResult() || url !== videoUrlRef.current) return;
          // MMS uses <source>, so ArtPlayer's video.src comparison misses URL changes.
          art.option.url = url;
          removeHlsVideoRecoveryListeners(video);
          const observedEpisode = currentEpisodeIndexRef.current;
          const observedSource = getCurrentSourceKey();
          const existingHls = video.hls as
            | { bandwidthEstimate?: number }
            | undefined;
          const rawPreviousBw =
            lastActiveHlsSourceKeyRef.current === observedSource &&
            typeof existingHls?.bandwidthEstimate === 'number' &&
            Number.isFinite(existingHls.bandwidthEstimate) &&
            existingHls.bandwidthEstimate > 0
              ? existingHls.bandwidthEstimate
              : undefined;
          if (rawPreviousBw !== undefined) {
            lastSameSourceHlsBwRef.current = {
              sourceKey: observedSource,
              bandwidthEstimate: rawPreviousBw,
            };
          } else if (
            lastSameSourceHlsBwRef.current?.sourceKey !== observedSource
          ) {
            lastSameSourceHlsBwRef.current = null;
          }
          if (video.hls) {
            video.hls.destroy();
            video.hls = undefined;
          }
          lastActiveHlsSourceKeyRef.current = observedSource;
          hlsThroughputRef.current = {
            recentFragmentBitrateBps: null,
            activeFragZeroBytes: false,
            activeFragSn: null,
            activeFrag: null,
            empiricalBitrate: createEmpiricalVideoBitrateState(),
          };
          const qualityAttemptId = sourceChangeAttemptIdRef.current;
          const qualitySessionId =
            playbackAttemptReporterRef.current.getSessionId();
          const hlsSessionId = hlsRecoveryStateRef.current.playbackSessionId;
          const hlsPlaybackUrl = url;
          const hlsVideo = video;

          const bandwidthEstimate =
            rawPreviousBw ??
            (lastSameSourceHlsBwRef.current?.sourceKey === observedSource
              ? lastSameSourceHlsBwRef.current.bandwidthEstimate
              : undefined) ??
            getInitialHlsBandwidthEstimate(
              url,
              precomputedVideoInfoRef.current.get(observedSource)
            );
          const initialResume = initialHlsResumeRef.current;
          initialHlsResumeRef.current = null;
          const hasInitialResume =
            initialResume?.url === url &&
            initialResume.sourceKey === observedSource &&
            initialResume.episodeIndex === observedEpisode &&
            initialResume.position === resumeTimeRef.current;
          const hasDirectSwitchResume =
            Boolean(options.isDirectSwitch) &&
            (process.env.NEXT_PUBLIC_HLS_RESUME_START_ENABLED ?? 'true') ===
              'true' &&
            !episodeMetadataPendingRef.current &&
            resumeTimeRef.current != null &&
            Number.isFinite(resumeTimeRef.current) &&
            resumeTimeRef.current > 0 &&
            shouldApplyQueuedResumeForEpisode({
              queuedEpisodeIndex: resumeEpisodeIndexRef.current,
              currentEpisodeIndex: observedEpisode,
            });
          const startPosition = hasInitialResume
            ? initialResume.position
            : hasDirectSwitchResume
            ? resumeTimeRef.current ?? undefined
            : undefined;
          const resumeIntentVersion = historyIntentVersionRef.current;
          let hlsRefForGuard: Hls | null = null;
          const isCurrentMedia = () =>
            hlsRefForGuard !== null &&
            video.hls === hlsRefForGuard &&
            artPlayerRef.current?.video === video &&
            hlsRecoveryStateRef.current.playbackSessionId === hlsSessionId &&
            sourceChangeAttemptIdRef.current === qualityAttemptId &&
            playbackAttemptReporterRef.current.getSessionId() ===
              qualitySessionId &&
            currentEpisodeIndexRef.current === observedEpisode &&
            getCurrentSourceKey() === observedSource;
          const isCurrentResumeAttempt = () =>
            historyIntentVersionRef.current === resumeIntentVersion &&
            playbackSessionStateRef.current.startup?.status === 'active' &&
            isCurrentMedia();
          const resumeGracePreviewMs =
            Number.isSafeInteger(HLS_RESUME_GRACE_PREVIEW_MS) &&
            HLS_RESUME_GRACE_PREVIEW_MS > 0
              ? HLS_RESUME_GRACE_PREVIEW_MS
              : undefined;
          const PrewarmAwareFragmentBaseLoader = createPrewarmAwareLoaderClass(
            Hls.DefaultConfig.loader,
            () => nextEpisodePrewarmRef.current,
            {
              shouldIntercept: () =>
                playbackModeRef.current === 'direct' && isCurrentMedia(),
            }
          );
          const resumeFragmentLoader =
            hasInitialResume && startPosition !== undefined
              ? createHlsResumeFragmentLoader(
                  PrewarmAwareFragmentBaseLoader as typeof Hls.DefaultConfig.loader,
                  startPosition,
                  (lastProgressAtMs) => {
                    if (!isCurrentResumeAttempt()) return;
                    resumeStartupProgressRef.current =
                      lastProgressAtMs === null
                        ? null
                        : {
                            progress: {
                              attemptId: qualityAttemptId,
                              sourceKey: observedSource,
                              lastProgressAtMs,
                              ...(resumeGracePreviewMs === undefined
                                ? {}
                                : { extraWaitMs: resumeGracePreviewMs }),
                            },
                            isCurrent: isCurrentResumeAttempt,
                          };
                    if (lastProgressAtMs === null) armStartupTimer();
                  }
                )
              : undefined;

          const CustomHlsJsLoader = createCustomHlsJsLoader(Hls, {
            isCurrentAttempt: isCurrentMedia,
            capturedSourceKey: observedSource,
            capturedEpisodeIndex: observedEpisode,
          });

          const hlsPlaybackConfig = buildHlsPlaybackConfig(
            getPlaybackProbePlatform()
          );
          const hls = new Hls({
            ...hlsPlaybackConfig,
            ...(bandwidthEstimate === undefined
              ? {}
              : { abrEwmaDefaultEstimate: bandwidthEstimate }),
            ...(startPosition === undefined ? {} : { startPosition }),
            ...(resumeFragmentLoader ? { fLoader: resumeFragmentLoader } : {}),
            debug: false, // 关闭日志
            enableWorker: true, // WebWorker 解码，降低主线程压力
            lowLatencyMode: false, // 点播场景优先稳定性，避免低缓冲导致频繁卡顿
            manifestLoadingTimeOut: 8000,
            manifestLoadingMaxRetry: 0,
            levelLoadingTimeOut: 8000,
            levelLoadingMaxRetry: 0,

            /* 自定义loader */
            loader: CustomHlsJsLoader as any,
          });
          hlsRefForGuard = hls;

          applyVideoElementPolicy(video);
          video.hls = hls;
          qualityFrameCleanupRef.current?.();
          if (playbackQualityRef.current.isPending()) {
            qualityFrameCleanupRef.current = observePlaybackFirstFrame(video, {
              isCurrent: () =>
                canApplyStartupResult() &&
                video.hls === hls &&
                sourceChangeAttemptIdRef.current === qualityAttemptId &&
                playbackAttemptReporterRef.current.getSessionId() ===
                  qualitySessionId,
              isReady: () =>
                progressMediaEpochRef.current.ready &&
                progressMediaEpochRef.current.episodeIndex ===
                  currentEpisodeIndexRef.current &&
                sourceChangeMediaAttemptRef.current === null &&
                resumeTimeRef.current == null,
              onFrame: (evidence) => {
                dispatchPlaybackSessionEvent({
                  type: 'startup.frame',
                  nowMs: performance.now(),
                  attemptId: qualityAttemptId,
                });
                if (
                  playbackSessionStateRef.current.startup?.status ===
                  'succeeded'
                )
                  playbackQualityRef.current.frame(qualityAttemptId, evidence);
              },
              onPaused: (paused) => {
                playbackQualityRef.current.setPaused(paused);
                dispatchPlaybackSessionEvent({
                  type: 'startup.activity',
                  nowMs: performance.now(),
                  paused,
                  ...(!paused ? { autoplayBlocked: false } : {}),
                });
              },
            });
          }
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (!canApplyStartupResult() || video.hls !== hls) return;
            const sourceChangeAttempt = sourceChangeMediaAttemptRef.current;
            const expectedUrl = sourceChangeAttempt?.expectedPlaybackUrl;
            const urlMatches =
              !expectedUrl ||
              expectedUrl === url ||
              expectedUrl === videoUrlRef.current;
            if (
              sourceChangeAttempt &&
              sourceChangeAttempt.attemptId ===
                sourceChangeAttemptIdRef.current &&
              sourceChangeAttempt.sourceKey === getCurrentSourceKey() &&
              urlMatches &&
              video.hls === hls
            ) {
              sourceChangeAttempt.manifestReady = true;
              sourceChangeAttempt.hls = hls;
              if (!sourceChangeAttempt.expectedPlaybackUrl) {
                sourceChangeAttempt.expectedPlaybackUrl = url;
              }
              // A matching early canplay may already be latched. Finalize on
              // a microtask so the initial ArtPlayer assignment can finish.
              queueMicrotask(() => {
                if (
                  isCurrentMedia() &&
                  finalizeSourceChangeMediaReady('manifest')
                ) {
                  playbackPreparation.markFrameReady();
                }
              });
            }
          });
          hls.loadSource(url);
          hls.attachMedia(video);
          const qoe = playbackQoeRef.current;
          if (startPosition !== undefined) {
            hls.once(Hls.Events.LEVEL_UPDATED, (_, { details }) => {
              if (!isCurrentMedia() || !canApplyStartupResult()) return;
              if (
                !details.live &&
                startPosition >= details.fragmentStart &&
                startPosition < details.edge &&
                clampSourceSwitchResumeTime({
                  resumeTime: startPosition,
                  duration: details.edge,
                }) === startPosition
              )
                return;

              // Stop before hls.js requests a segment on the invalid timeline.
              hls.config.startPosition = -1;
              hls.stopLoad();
              queueMicrotask(() => {
                if (isCurrentMedia() && canApplyStartupResult()) {
                  hls.startLoad(details.live ? hls.liveSyncPosition ?? 0 : 0);
                }
              });
            });
          }
          const syncBufferedProgress = () => {
            if (isCurrentMedia()) bufferedProgressRef.current?.sync();
          };
          hls.on(Hls.Events.FRAG_BUFFERED, syncBufferedProgress);
          if (Hls.Events.BUFFER_FLUSHED) {
            hls.on(Hls.Events.BUFFER_FLUSHED, syncBufferedProgress);
          }

          // Exp 1B: Track recent fragment throughput via data.frag.stats (NOT
          // data.stats!) and active fragment zero-bytes TTFB state.
          if (Hls.Events.FRAG_LOADING) {
            hls.on(Hls.Events.FRAG_LOADING, (_event: any, data: any) => {
              if (!isCurrentMedia()) return;
              const frag = data?.frag;
              if (frag?.type === 'main' && frag.sn !== 'initSegment') {
                hlsThroughputRef.current.activeFragZeroBytes =
                  (frag.stats?.loaded ?? 0) === 0;
                hlsThroughputRef.current.activeFragSn = frag.sn ?? null;
                hlsThroughputRef.current.activeFrag = frag;
              }
            });
          }
          const clearActiveFragTracking = (frag?: {
            type?: string;
            sn?: number | string;
          }) => {
            if (
              frag &&
              (frag.type !== 'main' ||
                frag.sn === 'initSegment' ||
                (hlsThroughputRef.current.activeFragSn !== null &&
                  frag.sn !== undefined &&
                  frag.sn !== hlsThroughputRef.current.activeFragSn))
            ) {
              return;
            }
            hlsThroughputRef.current.activeFragZeroBytes = false;
            hlsThroughputRef.current.activeFragSn = null;
            hlsThroughputRef.current.activeFrag = null;
          };
          const fragLoadProgressEvent = (
            Hls.Events as unknown as Record<string, string | undefined>
          ).FRAG_LOAD_PROGRESS;
          if (fragLoadProgressEvent) {
            hls.on(fragLoadProgressEvent as any, (_event: any, data: any) => {
              if (!isCurrentMedia()) return;
              const frag = data?.frag;
              if (
                frag &&
                (frag.type !== 'main' ||
                  frag.sn === 'initSegment' ||
                  (hlsThroughputRef.current.activeFragSn !== null &&
                    frag.sn !== undefined &&
                    frag.sn !== hlsThroughputRef.current.activeFragSn))
              ) {
                return;
              }
              const loaded = frag?.stats?.loaded ?? 0;
              if (loaded > 0) {
                hlsThroughputRef.current.activeFragZeroBytes = false;
              }
            });
          }
          const fragLoadEmergencyAbortedEvent = (
            Hls.Events as unknown as Record<string, string | undefined>
          ).FRAG_LOAD_EMERGENCY_ABORTED;
          if (fragLoadEmergencyAbortedEvent) {
            hls.on(
              fragLoadEmergencyAbortedEvent as any,
              (_event: any, data: any) => {
                if (!isCurrentMedia()) return;
                clearActiveFragTracking(data?.frag);
              }
            );
          }
          if (Hls.Events.FRAG_LOADED) {
            hls.on(Hls.Events.FRAG_LOADED, (_event: any, data: any) => {
              if (!isCurrentMedia()) return;
              const frag = data?.frag;
              if (!frag || frag.type !== 'main' || frag.sn === 'initSegment') {
                return;
              }
              const stats = frag.stats;
              const loaded = stats?.loaded ?? 0;
              const loading = stats?.loading;
              const elapsedMs = loading
                ? (loading.end ?? 0) - (loading.start || loading.first || 0)
                : 0;
              if (
                Number.isFinite(loaded) &&
                loaded > 0 &&
                Number.isFinite(elapsedMs) &&
                elapsedMs > 0
              ) {
                hlsThroughputRef.current.recentFragmentBitrateBps =
                  (loaded * 8 * 1000) / elapsedMs;
              }
              const durationSeconds =
                typeof frag.duration === 'number' ? frag.duration : 0;
              hlsThroughputRef.current.empiricalBitrate =
                recordEmpiricalVideoBitrateSample(
                  hlsThroughputRef.current.empiricalBitrate,
                  { loadedBytes: loaded, durationSeconds }
                );
              hlsThroughputRef.current.activeFragZeroBytes = false;
              hlsThroughputRef.current.activeFragSn = null;
              hlsThroughputRef.current.activeFrag = null;
            });
          }

          let deferredPrefetchFault: {
            fragStart: number;
            fragEnd: number;
            fragUrl?: string | null;
            errorType?: string;
            errorDetails?: string;
          } | null = null;

          const isObserving = () =>
            document.visibilityState !== 'hidden' &&
            playbackSessionStateRef.current.playbackIntent !== 'user-paused' &&
            !video.paused &&
            !video.seeking &&
            !video.ended;
          let verified = false;
          let qoeWaitingTimer: ReturnType<typeof setTimeout> | null = null;
          const clearQoeWaiting = () => {
            if (qoeWaitingTimer !== null) clearTimeout(qoeWaitingTimer);
            qoeWaitingTimer = null;
          };
          const observeInterruption = () => {
            clearQoeWaiting();
            qoe.interrupt();
            if (verified) {
              verified = false;
              setVerifiedPlayback(null);
            }
          };
          if (Hls.Events.DESTROYING) {
            hls.on(Hls.Events.DESTROYING, () => {
              deferredPrefetchFault = null;
              clearQoeWaiting();
            });
          }
          const executeRecoveryPlan = (
            reason: string,
            action: HlsRecoveryAction
          ) => {
            switch (action) {
              case 'nudge-playback': {
                console.warn(`${reason}，尝试微调播放位置`);
                const nudged = tryNudgePlayback(video);
                if (!nudged) {
                  hls.startLoad(
                    resolveHlsRestartLoadPosition({
                      liveCurrentTime: video.currentTime,
                      rememberedPlayhead: getRememberedPlayheadSeconds(),
                    })
                  );
                }
                void video.play().catch(() => undefined);
                return true;
              }
              case 'restart-load':
                console.warn(`${reason}，尝试重新拉取分片`);
                hlsRecoveryStateRef.current.networkRecoveryAttempts += 1;
                hls.startLoad(
                  resolveHlsRestartLoadPosition({
                    liveCurrentTime: video.currentTime,
                    rememberedPlayhead: getRememberedPlayheadSeconds(),
                  })
                );
                void video.play().catch(() => undefined);
                return true;
              case 'recover-media':
                console.warn(`${reason}，尝试恢复媒体解码器`);
                hlsRecoveryStateRef.current.mediaRecoveryAttempts += 1;
                hls.recoverMediaError();
                void video.play().catch(() => undefined);
                return true;
              case 'switch-source':
                void trySwitchToNextAvailableSource(reason);
                return true;
              case 'destroy':
                console.error(reason);
                hls.destroy();
                setPlaybackError(
                  '当前线路不可恢复，请稍后重试或切换线路',
                  'source-unavailable'
                );
                return true;
              default:
                return false;
            }
          };

          const triggerRecovery = (
            reason: string,
            errorType?: string,
            errorDetails?: string,
            fatal = false,
            options?: {
              singleSegmentFault?: boolean;
              faultFragmentEndSeconds?: number | null;
              transientTimeout?: boolean;
              terminalHttpDead?: boolean;
            }
          ) => {
            if (!isCurrentMedia()) return;
            const now = Date.now();
            const state = hlsRecoveryStateRef.current;
            const legacyIsUserPaused = state.userPausedAt > 0 && video.paused;
            if (
              (!fatal || !isPlaybackRecoverySessionAuthorityEnabled()) &&
              !isSessionAutomaticEffectAllowed(
                'same-source-recovery',
                now,
                legacyIsUserPaused
              )
            ) {
              emitPlaybackDebugLog(
                'hls-recovery-ignored',
                '已忽略 HLS.js 自动恢复',
                {
                  action: 'ignore',
                  planReason: 'intent-gate',
                  intentAuthority: getPlaybackIntentAuthorityMode(),
                  playbackIntent:
                    playbackSessionStateRef.current.playbackIntent,
                  errorType,
                  errorDetails,
                  fatal,
                  currentTime: Number((video.currentTime || 0).toFixed(2)),
                  paused: video.paused,
                  seeking: video.seeking,
                  playbackSessionId: state.playbackSessionId,
                },
                {
                  playbackUrl: video.currentSrc || videoUrlRef.current,
                }
              );
              return;
            }

            const useLegacyGuard =
              getPlaybackIntentAuthorityMode() === 'legacy';
            const guard = shouldTriggerHlsWaitingRecovery({
              timerSessionId: hlsSessionId,
              currentSessionId: state.playbackSessionId,
              timerPlaybackUrl: hlsPlaybackUrl,
              currentPlaybackUrl: getHlsRecoveryGuardPlaybackUrl({
                videoCurrentSrc: video.currentSrc,
                playbackUrl: videoUrlRef.current,
                fallbackUrl: url,
              }),
              isSameVideoElement: artPlayerRef.current?.video === hlsVideo,
              isEnded: video.ended,
              isUserPaused: useLegacyGuard ? legacyIsUserPaused : false,
              isSeeking: resolveHlsRecoveryIsSeeking({
                authorityMode: getPlaybackIntentAuthorityMode(),
                sessionPlaybackIntent:
                  playbackSessionStateRef.current.playbackIntent,
                legacyIsSeeking: state.isSeeking,
                videoSeeking: video.seeking,
                fatal,
              }),
              nowMs: now,
              manualInteractionUntilMs: useLegacyGuard
                ? state.manualInteractionUntil
                : 0,
              seekBufferGraceUntilMs: useLegacyGuard
                ? state.seekBufferGraceUntil
                : 0,
            });
            if (!guard.shouldTrigger) {
              emitPlaybackDebugLog(
                'hls-recovery-ignored',
                '已忽略 HLS.js 自动恢复',
                {
                  action: 'ignore',
                  planReason: guard.reason,
                  errorType,
                  errorDetails,
                  fatal,
                  currentTime: Number((video.currentTime || 0).toFixed(2)),
                  paused: video.paused,
                  seeking: video.seeking,
                  playbackSessionId: state.playbackSessionId,
                  manualInteractionUntil: state.manualInteractionUntil,
                  seekBufferGraceUntil: state.seekBufferGraceUntil,
                },
                {
                  playbackUrl: video.currentSrc || videoUrlRef.current,
                }
              );
              return;
            }

            if (
              fatal &&
              isCurrentMedia() &&
              isObserving() &&
              verified &&
              video.readyState < 3
            )
              observeInterruption();

            const isStallDetail =
              errorDetails === 'bufferStalledError' ||
              errorDetails === 'bufferNudgeOnStall' ||
              errorDetails === 'waitingTimeout';

            if (isStallDetail) {
              if (
                state.stallWindowStartedAt <= 0 ||
                now - state.stallWindowStartedAt > 30000
              ) {
                state.stallWindowStartedAt = now;
                state.stallWindowCount = 0;
              }
              state.stallCount += 1;
              state.stallWindowCount += 1;
            } else if (
              state.lastErrorAt > 0 &&
              now - state.lastErrorAt > 20000
            ) {
              state.networkRecoveryAttempts = 0;
              state.mediaRecoveryAttempts = 0;
            }
            state.lastErrorAt = now;

            const errorClass: 'network' | 'media' | 'buffer-stall' | 'unknown' =
              isStallDetail
                ? 'buffer-stall'
                : errorType === 'networkError'
                ? 'network'
                : errorType === 'mediaError'
                ? 'media'
                : 'unknown';
            const singleSegmentFault = Boolean(
              options?.singleSegmentFault ||
                (fatal &&
                  (errorDetails === 'fragLoadError' ||
                    errorDetails === 'fragLoadTimeOut' ||
                    errorDetails === 'bufferStalledError') &&
                  (video.currentTime || 0) >= 1)
            );

            const isWaitingTimeout = errorDetails === 'waitingTimeout';
            const isTransientTimeout = Boolean(options?.transientTimeout);
            const confirmedFault =
              !isWaitingTimeout &&
              !isTransientTimeout &&
              Boolean(
                singleSegmentFault ||
                  errorClass === 'media' ||
                  fatal ||
                  errorDetails === 'fragLoadError'
              );

            // Session recovery authority: HLS feeds evidence only; no private R ladder.
            if (isPlaybackRecoverySessionAuthorityEnabled()) {
              syncPlaybackSessionSources();
              const sessionResult = dispatchPlaybackSessionEvent({
                type: 'recovery.runtimeEvidence',
                nowMs: now,
                snapshot: getCurrentVideoSnapshot(),
                evidence: {
                  platform: getPlaybackRuntimePlatform(),
                  stallCandidate: true,
                  hardFailure: fatal,
                  errorClass,
                  singleSegmentFault,
                  confirmedFault,
                  networkSuspect: networkSuspectActiveRef.current,
                  transientTimeout: Boolean(options?.transientTimeout),
                  terminalHttpDead: Boolean(options?.terminalHttpDead),
                  faultFragmentEndSeconds:
                    typeof options?.faultFragmentEndSeconds === 'number' &&
                    Number.isFinite(options.faultFragmentEndSeconds)
                      ? options.faultFragmentEndSeconds
                      : null,
                  hls: {
                    stallCount: state.stallCount,
                    stallWindowCount: state.stallWindowCount,
                    fatal,
                    errorType: errorType || null,
                  },
                },
              });

              const switchEffect = sessionResult.effects.find(
                (
                  effect
                ): effect is Extract<
                  PlaybackSessionEffect,
                  { type: 'switchSource' }
                > => effect.type === 'switchSource'
              );
              if (switchEffect) {
                state.lastRecoveryAction = 'switch-source';
                state.lastRecoveryActionAt = now;
                void runAutoRecoverySourceSwitch(
                  switchEffect,
                  reason || 'HLS.js 恢复切源'
                );
                return;
              }

              if (
                sessionResult.effects.some(
                  (effect) =>
                    effect.type === 'sameSourceRecover' ||
                    effect.type === 'applyRecoveryResume'
                )
              ) {
                state.lastRecoveryActionAt = now;
              }
              return;
            }

            const plan = getHlsRecoveryPlan({
              fatal,
              errorType,
              errorDetails,
              playbackMode: playbackModeRef.current,
              stallCount: state.stallCount,
              stallWindowCount: state.stallWindowCount,
              networkRecoveryAttempts: state.networkRecoveryAttempts,
              mediaRecoveryAttempts: state.mediaRecoveryAttempts,
              hasAlternativeSource: Boolean(getNextRecoverySource()),
              hasStartedPlayback:
                state.lastHealthyProgressAt > 0 ||
                state.lastPlaybackTime > 1 ||
                video.currentTime > 1,
              currentTimeSeconds: video.currentTime || 0,
              readyState: video.readyState,
            });

            if (plan.action === 'ignore') {
              return;
            }

            const minRecoveryIntervalMs =
              plan.action === 'nudge-playback'
                ? 1500
                : plan.action === 'restart-load' ||
                  plan.action === 'recover-media'
                ? 5000
                : 0;
            if (
              minRecoveryIntervalMs > 0 &&
              state.lastRecoveryAction === plan.action &&
              state.lastRecoveryActionAt > 0 &&
              now - state.lastRecoveryActionAt < minRecoveryIntervalMs
            ) {
              return;
            }

            const bufferedRanges = Array.from(
              { length: video.buffered.length },
              (_, index) => ({
                start: Number(video.buffered.start(index).toFixed(2)),
                end: Number(video.buffered.end(index).toFixed(2)),
              })
            );

            emitPlaybackDebugLog(
              'hls-recovery',
              reason || plan.reason,
              {
                action: plan.action,
                planReason: plan.reason,
                errorType,
                errorDetails,
                fatal,
                stallCount: state.stallCount,
                stallWindowCount: state.stallWindowCount,
                stallWindowAgeMs:
                  state.stallWindowStartedAt > 0
                    ? now - state.stallWindowStartedAt
                    : 0,
                networkRecoveryAttempts: state.networkRecoveryAttempts,
                mediaRecoveryAttempts: state.mediaRecoveryAttempts,
                currentTime: Number((video.currentTime || 0).toFixed(2)),
                readyState: video.readyState,
                networkState: video.networkState,
                paused: video.paused,
                ended: video.ended,
                playbackMode: playbackModeRef.current,
                bufferedRanges,
                lastHealthyProgressAt: state.lastHealthyProgressAt,
              },
              {
                playbackUrl: video.currentSrc || videoUrlRef.current,
              }
            );
            state.lastRecoveryAction = plan.action;
            state.lastRecoveryActionAt = now;
            executeRecoveryPlan(reason || plan.reason, plan.action);
          };

          const tryApplyDeadDiscontinuityEscape = (input: {
            fragStart: number;
            fragEnd?: number | null;
            fragUrl?: string | null;
            errorType?: string;
            errorDetails?: string;
          }): boolean => {
            const plan = resolveDeadDiscontinuityEscape({
              failedFragStartSeconds: input.fragStart,
              failedFragEndSeconds: input.fragEnd ?? null,
              failedFragUrl: input.fragUrl ?? null,
              playlistContent: latestMediaPlaylistRef.current?.content ?? null,
              playlistUrl: latestMediaPlaylistRef.current?.url ?? null,
              activeAdSkipWindows:
                playbackSessionStateRef.current.adSkipWindows,
            });
            if (!plan) {
              return false;
            }
            const fromTime = video.currentTime || 0;
            if (plan.kind === 'ad-skip-window') {
              const windowKey =
                plan.matchedAdSkipWindowKey ||
                `dead-ad:${plan.blockStartSeconds.toFixed(
                  3
                )}-${plan.blockEndSeconds.toFixed(3)}`;
              applyAdSkipSystemSeek({
                targetTime: plan.targetTimeSeconds,
                windowKey,
                platform: getPlaybackRuntimePlatform(),
                reason: 'skip',
              });
              Promise.resolve().then(() => {
                if (isCurrentMedia() && video.hls === hls) {
                  hls.startLoad(plan.targetTimeSeconds);
                }
              });
              if (plan.shouldDiscloseUndo) {
                clearAdSkipUndoDismissTimer();
                const dismissAfterMs = 6000;
                setAdSkipUndoToast({
                  windowKey,
                  restoreTimeSeconds: fromTime,
                  dismissAfterMs,
                });
                adSkipUndoDismissTimerRef.current = setTimeout(() => {
                  setAdSkipUndoToast((current) =>
                    current?.windowKey === windowKey ? null : current
                  );
                  adSkipUndoDismissTimerRef.current = null;
                }, dismissAfterMs);
              }
              emitPlaybackDebugLog(
                'hls-dead-ad-window-skipped',
                '广告分段死链超时，已直接跳过整个广告时间窗',
                {
                  windowKey,
                  fromTime: Number(fromTime.toFixed(2)),
                  targetTime: plan.targetTimeSeconds,
                  blockStartSeconds: plan.blockStartSeconds,
                  blockEndSeconds: plan.blockEndSeconds,
                  errorType: input.errorType,
                  errorDetails: input.errorDetails,
                  shouldDiscloseUndo: plan.shouldDiscloseUndo,
                },
                {
                  playbackUrl: video.currentSrc || videoUrlRef.current,
                }
              );
              return true;
            }

            if (plan.shouldDiscloseUndo) {
              showDeadSegmentUndoToast(fromTime);
            }
            emitPlaybackDebugLog(
              'hls-dead-discontinuity-block-escape',
              '异域不连续分段失效，跳过整个失效区块',
              {
                fromTime: Number(fromTime.toFixed(2)),
                targetTime: plan.targetTimeSeconds,
                blockStartSeconds: plan.blockStartSeconds,
                blockEndSeconds: plan.blockEndSeconds,
                hosts: plan.hosts,
                disclosureKind: plan.disclosureKind,
                errorType: input.errorType,
                errorDetails: input.errorDetails,
              },
              {
                playbackUrl: video.currentSrc || videoUrlRef.current,
              }
            );
            triggerRecovery(
              '异域不连续分段失效，跳过整个失效区块',
              input.errorType,
              input.errorDetails,
              true,
              {
                singleSegmentFault: true,
                faultFragmentEndSeconds: plan.blockEndSeconds,
              }
            );
            return true;
          };

          const flushDeferredPrefetchFaultIfApproachingGap = (
            force = false
          ) => {
            if (!deferredPrefetchFault || !isCurrentMedia()) return false;
            const currentTime = video.currentTime || 0;
            const forwardBuffer = getForwardBufferSecondsFromVideo(video);
            if (
              force ||
              forwardBuffer <= 1.2 ||
              currentTime >= deferredPrefetchFault.fragStart - 1.0
            ) {
              const fault = deferredPrefetchFault;
              deferredPrefetchFault = null;
              if (
                tryApplyDeadDiscontinuityEscape({
                  fragStart: fault.fragStart,
                  fragEnd: fault.fragEnd,
                  fragUrl: fault.fragUrl ?? null,
                  errorType: fault.errorType,
                  errorDetails: fault.errorDetails,
                })
              ) {
                return true;
              }
              triggerRecovery(
                '预加载分片失效，接近缺口触发跳过',
                fault.errorType,
                fault.errorDetails,
                true,
                {
                  singleSegmentFault: true,
                  faultFragmentEndSeconds: fault.fragEnd,
                }
              );
              return true;
            }
            return false;
          };

          const handleVideoWaiting = () => {
            if (!isCurrentMedia()) return;
            if (!isVideoNearBufferedEnd(video)) {
              setBufferingCriticalWindow(true, 'video-waiting');
            }
            if (flushDeferredPrefetchFaultIfApproachingGap(true)) {
              return;
            }
            // A short wait can end before the watchdog's first tick, with
            // no timeupdate until the buffer is already full again.
            if (
              isObserving() &&
              progressMediaEpochRef.current.ready &&
              sourceChangeMediaAttemptRef.current === null &&
              resumeTimeRef.current == null &&
              playbackStarvationRef.current.rebufferStartedAtMs == null
            ) {
              reportPlaybackStarvation(video);
            }
            if (verified && isObserving() && qoeWaitingTimer === null) {
              qoeWaitingTimer = setTimeout(() => {
                if (isCurrentMedia() && isObserving() && video.readyState < 3)
                  observeInterruption();
                else clearQoeWaiting();
              }, PLAYBACK_INTERRUPTION_MS);
            }
            clearWaitingRecoveryTimer();
            resetProgressiveSourceProbeStability();
            if (typeof window === 'undefined') {
              return;
            }

            const timerSessionId =
              hlsRecoveryStateRef.current.playbackSessionId;
            const timerPlaybackUrl = getHlsRecoveryGuardPlaybackUrl({
              videoCurrentSrc: video.currentSrc,
              playbackUrl: videoUrlRef.current,
              fallbackUrl: url,
            });
            const timerVideo = video;
            const startedAt = Date.now();
            // One waiting event is not a ladder tick: hls.js stalls once, then
            // a nudge can move the playhead without playback actually resuming.
            let progressAnchorMs = startedAt;
            let progressAnchorPlayhead = video.currentTime || 0;
            const isSourceRecoveryInFlight = () =>
              playbackSessionStateRef.current.recoveryInFlight === 'R3';
            const watchStall = () => {
              waitingRecoveryTimerRef.current = window.setTimeout(() => {
                if (!isCurrentMedia()) return;
                waitingRecoveryTimerRef.current = null;
                const state = hlsRecoveryStateRef.current;
                const now = Date.now();
                const legacyIsUserPaused =
                  state.userPausedAt > 0 && video.paused;
                const intentGate = resolveAutomaticEffectGate({
                  kind: 'same-source-recovery',
                  nowMs: now,
                  sessionState: playbackSessionStateRef.current,
                  legacyAllowed: !legacyIsUserPaused,
                });
                if (!intentGate.allowed) {
                  // Settle and seek guards are temporary. Stopping here
                  // drops the stall for good once the guard expires.
                  if (
                    intentGate.deniedBy === 'source-switch-settle' ||
                    intentGate.deniedBy === 'seek-settled' ||
                    intentGate.deniedBy === 'seeking'
                  ) {
                    watchStall();
                    return;
                  }
                  emitPlaybackDebugLog(
                    'hls-recovery-ignored',
                    '已忽略 HLS.js waiting 恢复',
                    {
                      reason: 'intent-gate',
                      intentAuthority: getPlaybackIntentAuthorityMode(),
                      playbackIntent:
                        playbackSessionStateRef.current.playbackIntent,
                      timerSessionId,
                      currentSessionId: state.playbackSessionId,
                      startedAt,
                      waitedMs: now - startedAt,
                      currentTime: Number((video.currentTime || 0).toFixed(2)),
                      paused: video.paused,
                    },
                    {
                      playbackUrl:
                        video.currentSrc || videoUrlRef.current || url,
                    }
                  );
                  return;
                }

                const useLegacyGuard =
                  getPlaybackIntentAuthorityMode() === 'legacy';
                const guard = shouldTriggerHlsWaitingRecovery({
                  timerSessionId,
                  currentSessionId: state.playbackSessionId,
                  timerPlaybackUrl,
                  currentPlaybackUrl: getHlsRecoveryGuardPlaybackUrl({
                    videoCurrentSrc: video.currentSrc,
                    playbackUrl: videoUrlRef.current,
                    fallbackUrl: url,
                  }),
                  isSameVideoElement:
                    artPlayerRef.current?.video === timerVideo,
                  isEnded: video.ended,
                  isUserPaused: useLegacyGuard ? legacyIsUserPaused : false,
                  isSeeking: resolveHlsRecoveryIsSeeking({
                    authorityMode: getPlaybackIntentAuthorityMode(),
                    sessionPlaybackIntent:
                      playbackSessionStateRef.current.playbackIntent,
                    legacyIsSeeking: state.isSeeking,
                    videoSeeking: video.seeking,
                  }),
                  nowMs: now,
                  manualInteractionUntilMs: useLegacyGuard
                    ? state.manualInteractionUntil
                    : 0,
                  seekBufferGraceUntilMs: useLegacyGuard
                    ? state.seekBufferGraceUntil
                    : 0,
                });
                if (!guard.shouldTrigger) {
                  if (
                    guard.reason === 'user-seeking' ||
                    guard.reason === 'seek-buffer-grace' ||
                    guard.reason === 'manual-interaction-grace'
                  ) {
                    watchStall();
                    return;
                  }
                  emitPlaybackDebugLog(
                    'hls-recovery-ignored',
                    '已忽略 HLS.js waiting 恢复',
                    {
                      reason: guard.reason,
                      timerSessionId,
                      currentSessionId: state.playbackSessionId,
                      startedAt,
                      waitedMs: now - startedAt,
                      currentTime: Number((video.currentTime || 0).toFixed(2)),
                      readyState: video.readyState,
                      networkState: video.networkState,
                      paused: video.paused,
                      seeking: video.seeking,
                      ended: video.ended,
                    },
                    {
                      playbackUrl:
                        video.currentSrc || videoUrlRef.current || url,
                    }
                  );
                  return;
                }

                const livePlayhead = video.currentTime || 0;
                const elapsedSeconds = (now - progressAnchorMs) / 1000;
                const keepingUp =
                  !systemSeekInFlightRef.current &&
                  playbackSessionStateRef.current.recoveryInFlight == null &&
                  livePlayhead - progressAnchorPlayhead >
                    Math.max(0.25, elapsedSeconds * 0.5);
                if (keepingUp) {
                  return;
                }
                if (
                  reportPlaybackStarvation(video) ||
                  isSourceRecoveryInFlight()
                ) {
                  return;
                }
                if (now - startedAt >= 4000) {
                  const beforePlayhead = video.currentTime || 0;
                  triggerRecovery(
                    '播放器等待缓冲超时',
                    'mediaError',
                    'waitingTimeout',
                    false
                  );
                  if (isSourceRecoveryInFlight()) {
                    return;
                  }
                  const afterPlayhead = video.currentTime || 0;
                  if (Math.abs(afterPlayhead - beforePlayhead) > 0.01) {
                    progressAnchorMs = Date.now();
                    progressAnchorPlayhead = afterPlayhead;
                  }
                }
                watchStall();
              }, 1000);
            };
            watchStall();
          };

          const handleVideoCanplay = () => {
            clearWaitingRecoveryTimer();
            setBufferingCriticalWindow(false);
          };

          const handleVideoStalled = () => {
            revealDrainedPlaybackFailure(video);
          };

          let initialHlsSeek = false;
          const handleVideoSeeking = () => {
            if (isCurrentMedia()) {
              clearQoeWaiting();
              qoe.resetProgress();
            }
            // Even a browser/system seek makes an older history read stale.
            // This does not relabel that seek as a user gesture.
            historyReadSequenceRef.current += 1;
            resetProgressiveSourceProbeStability();
            initialHlsSeek =
              startPosition !== undefined &&
              hls.config.startPosition === startPosition &&
              resumeTimeRef.current === startPosition &&
              Math.abs(video.currentTime - startPosition) <= 0.05;
            const hasConfirmedUserSeekGesture =
              scrubberDragActiveRef.current ||
              Date.now() <= pendingUserSeekGestureUntilRef.current;
            if (
              initialHlsSeek ||
              (systemSeekInFlightRef.current && !hasConfirmedUserSeekGesture)
            ) {
              return;
            }
            markHlsUserSeeking(video.currentTime || 0);
          };

          const handleVideoSeeked = () => {
            resetProgressiveSourceProbeStability();
            const ownership = classifyVideoSeekedOwnership({
              systemSeekInFlight: systemSeekInFlightRef.current,
              systemSeekResidual: systemSeekResidualRef.current,
              initialHlsSeek,
            });
            if (ownership === 'system-in-flight') {
              const settledAdSkipKey = adSkipSeekInFlightWindowKeyRef.current;
              clearSystemSeekInFlight();
              if (settledAdSkipKey) {
                dispatchPlaybackSessionEvent({
                  type: 'adSkip.settled',
                  windowKey: settledAdSkipKey,
                });
                maybeTriggerNextEpisodePrewarm(video);
              }
              settleSystemRecoverySeekIfNeeded();
              if (
                playbackSessionStateRef.current.playbackIntent !==
                  'user-paused' &&
                video.paused
              ) {
                void video.play().catch(() => undefined);
              }
              return;
            }
            if (ownership === 'system-residual') {
              systemSeekResidualRef.current = false;
              if (
                playbackSessionStateRef.current.playbackIntent !==
                  'user-paused' &&
                video.paused
              ) {
                void video.play().catch(() => undefined);
              }
              return;
            }
            if (ownership === 'initial-hls') {
              initialHlsSeek = false;
              return;
            }
            markHlsUserSeeked(video.currentTime || 0);
          };

          // Single attempt-scoped handlers invoked by the consolidated ArtPlayer
          // video:timeupdate and video:playing listeners (eliminates 8Hz duplicate
          // DOM + ArtPlayer listeners and honors ad-skip early return).
          activeMediaAttemptHandlersRef.current = {
            onTimeupdate: (activeVideo) => {
              if (!isCurrentMedia() || activeVideo !== video) return false;
              if (flushDeferredPrefetchFaultIfApproachingGap(false)) {
                return true;
              }
              if (
                isObserving() &&
                progressMediaEpochRef.current.ready &&
                sourceChangeMediaAttemptRef.current === null &&
                resumeTimeRef.current == null
              ) {
                if (qoe.progress(video.currentTime, video.playbackRate)) {
                  clearQoeWaiting();
                  if (!verified) {
                    verified = true;
                    setVerifiedPlayback({
                      sourceKey: observedSource,
                      episodeIndex: observedEpisode,
                    });
                  }
                }
              } else {
                clearQoeWaiting();
                qoe.resetProgress();
              }
              if (
                dispatchTimeupdateForAdSkip(video, getPlaybackRuntimePlatform())
              ) {
                return true;
              }
              return false;
            },
            onPlaying: (activeVideo) => {
              if (!isCurrentMedia() || activeVideo !== video) return;
              clearWaitingRecoveryTimer();
              setBufferingCriticalWindow(false);
            },
            onUserSeek: () => {
              if (!deferredPrefetchFault) return;
              deferredPrefetchFault = null;
              if (isCurrentMedia() && video.hls === hls) {
                // Fatal prefetch fragLoadError causes hls.js to call stopLoad().
                // When the user manually seeks past or away from the deferred
                // gap, explicitly wake the loader at the new playhead.
                Promise.resolve().then(() => {
                  if (isCurrentMedia() && video.hls === hls) {
                    const target = Number.isFinite(video.currentTime)
                      ? video.currentTime
                      : -1;
                    hls.startLoad(target);
                  }
                });
              }
            },
          };

          const recoveryListeners = Object.entries({
            waiting: handleVideoWaiting,
            canplay: handleVideoCanplay,
            stalled: handleVideoStalled,
            seeking: handleVideoSeeking,
            seeked: handleVideoSeeked,
          }).map(([event, handle]) => {
            const listener = () => {
              if (isCurrentMedia()) handle();
            };
            video.addEventListener(event, listener);
            return () => video.removeEventListener(event, listener);
          });
          video.cleanupHlsRecoveryListeners = () => {
            for (const remove of recoveryListeners) remove();
          };

          hls.on(Hls.Events.ERROR, function (event: any, data: any) {
            if (!isCurrentMedia()) return;
            const fatal = Boolean(data?.fatal);
            const errorType = data?.type as string | undefined;
            const errorDetails = data?.details as string | undefined;

            if (
              errorDetails === 'fragLoadError' ||
              errorDetails === 'fragLoadTimeOut' ||
              errorDetails === 'fragLoadAborted'
            ) {
              clearActiveFragTracking(data?.frag);
            }

            // Track HTTP 401/403 auth failures so alternate tokenized sources
            // on the same episodeMediaKey remain eligible in recovery selection.
            const httpStatus =
              data?.response?.code ?? data?.networkDetails?.status;
            if (httpStatus === 401 || httpStatus === 403) {
              authFailedSourceKeysRef.current.add(observedSource);
            }

            const isManifestOrLevelError =
              errorDetails === 'manifestLoadError' ||
              errorDetails === 'levelLoadError';
            const terminalHttpDead =
              isTerminalDeadHttpStatus(httpStatus) ||
              (fatal && isManifestOrLevelError && httpStatus === 0);
            const transientTimeout =
              isTransientTimeoutErrorDetails(errorDetails) && !terminalHttpDead;
            if (terminalHttpDead) {
              recordSessionDeadDomain(
                url || video.currentSrc || videoUrlRef.current,
                {
                  status: typeof httpStatus === 'number' ? httpStatus : null,
                  reason: errorDetails,
                }
              );
            }

            // Fail-fast on deterministic 403/404/410/444/451 dead playlists so
            // hls.js does not waste retries on a confirmed dead CDN line.
            if (!fatal && terminalHttpDead && isManifestOrLevelError) {
              triggerRecovery(
                'HLS 死链快速失败',
                errorType,
                errorDetails,
                true,
                { terminalHttpDead: true }
              );
              return;
            }

            // Exp 1A/1B: Filter benign non-fatal self-healing/background events
            // so they NEVER feed stallCandidate: true into R0-R1.
            if (!fatal) {
              const forwardBuffer = getForwardBufferSecondsFromVideo(video);
              const isBenignSelfHeal =
                errorDetails === 'bufferFullError' ||
                errorDetails === 'bufferSeekOverHole' ||
                errorDetails === 'bufferNudgeOnStall' ||
                ((errorDetails === 'fragLoadError' ||
                  errorDetails === 'fragLoadTimeOut') &&
                  forwardBuffer >= 3);
              if (isBenignSelfHeal) {
                emitPlaybackDebugLog(
                  'hls-benign-nonfatal-ignored',
                  '已忽略可自愈非致命 HLS 事件',
                  {
                    errorType,
                    errorDetails,
                    forwardBuffer: Number(forwardBuffer.toFixed(2)),
                    currentTime: Number((video.currentTime || 0).toFixed(2)),
                  },
                  {
                    playbackUrl: video.currentSrc || videoUrlRef.current,
                  }
                );
                return;
              }
            }

            // Decision 1A: Deferred Prefetch 404 — when a future prefetched
            // segment fails fatal while healthy forward buffer (>= 3s) remains,
            // do NOT interrupt playback or call hls.startLoad() early (36x retry
            // storm). Consume runway seamlessly and trigger R2 escape near gap.
            if (
              fatal &&
              (errorDetails === 'fragLoadError' ||
                errorDetails === 'fragLoadTimeOut')
            ) {
              const currentTime = video.currentTime || 0;
              const forwardBuffer = getForwardBufferSecondsFromVideo(video);
              const fragStart =
                typeof data?.frag?.start === 'number' ? data.frag.start : null;
              if (
                forwardBuffer >= 3 &&
                fragStart !== null &&
                fragStart > currentTime + 1
              ) {
                const resolvedFragStart =
                  fragStart ?? currentTime + forwardBuffer;
                const resolvedFragEnd =
                  typeof data?.frag?.end === 'number'
                    ? data.frag.end
                    : resolvedFragStart +
                      (typeof data?.frag?.duration === 'number'
                        ? data.frag.duration
                        : 4);
                deferredPrefetchFault = {
                  fragStart: resolvedFragStart,
                  fragEnd: resolvedFragEnd,
                  fragUrl:
                    typeof data?.frag?.url === 'string' ? data.frag.url : null,
                  errorType,
                  errorDetails,
                };
                emitPlaybackDebugLog(
                  'hls-prefetch-fault-deferred',
                  '预加载分片致命失败但前方缓冲充足，暂缓中断等待接近缺口再跳过',
                  {
                    errorType,
                    errorDetails,
                    currentTime: Number(currentTime.toFixed(2)),
                    forwardBuffer: Number(forwardBuffer.toFixed(2)),
                    fragStart: Number(resolvedFragStart.toFixed(2)),
                    fragEnd: Number(resolvedFragEnd.toFixed(2)),
                  },
                  {
                    playbackUrl: video.currentSrc || videoUrlRef.current,
                  }
                );
                return;
              }
            }

            console.error('HLS Error:', event, data);
            if (
              fatal &&
              pendingAutoQualityUpgradeRef.current &&
              pendingAutoQualityUpgradeRef.current.attemptId ===
                qualityAttemptId &&
              rollbackPendingAutoQualityUpgradeRef.current(
                errorDetails || 'hls-fatal-error'
              )
            ) {
              return;
            }
            const directFaultFragStart =
              fatal &&
              (errorDetails === 'fragLoadError' ||
                errorDetails === 'fragLoadTimeOut') &&
              typeof data?.frag?.start === 'number' &&
              Number.isFinite(data.frag.start)
                ? data.frag.start
                : null;
            const directFaultFragEnd =
              fatal &&
              (errorDetails === 'fragLoadError' ||
                errorDetails === 'fragLoadTimeOut') &&
              typeof data?.frag?.end === 'number' &&
              Number.isFinite(data.frag.end)
                ? data.frag.end
                : null;
            if (
              directFaultFragStart !== null &&
              tryApplyDeadDiscontinuityEscape({
                fragStart: directFaultFragStart,
                fragEnd: directFaultFragEnd,
                fragUrl:
                  typeof data?.frag?.url === 'string' ? data.frag.url : null,
                errorType,
                errorDetails,
              })
            ) {
              return;
            }
            triggerRecovery(
              fatal ? 'HLS 致命错误' : 'HLS 播放异常',
              errorType,
              errorDetails,
              fatal,
              {
                ...(directFaultFragEnd !== null
                  ? { faultFragmentEndSeconds: directFaultFragEnd }
                  : {}),
                ...(transientTimeout ? { transientTimeout: true } : {}),
                ...(terminalHttpDead ? { terminalHttpDead: true } : {}),
              }
            );
          });
        };

        mountHlsOnPlayerRef.current = (player: any, nextUrl: string) => {
          const targetVideo = player?.video as HTMLVideoElement | undefined;
          if (!targetVideo) return;
          mountHlsStream(targetVideo, nextUrl, player, {
            isDirectSwitch: true,
          });
        };

        artPlayerRef.current = new Artplayer({
          container: artRef.current,
          url: videoUrl,
          poster: videoCover,
          volume: lastVolumeRef.current,
          isLive: false,
          muted: false,
          autoplay: true,
          pip: true,
          autoSize: false,
          autoMini: false,
          screenshot: false,
          setting: true,
          loop: false,
          flip: false,
          playbackRate: true,
          aspectRatio: false,
          fullscreen: true,
          fullscreenWeb: true,
          subtitleOffset: false,
          miniProgressBar: false,
          mutex: true,
          playsInline: true,
          autoPlayback: false,
          airplay: !playbackPolicy?.disableRemotePlayback,
          theme: 'rgb(var(--ui-success))',
          lang: 'zh-cn',
          hotkey: false,
          fastForward: true,
          autoOrientation: true,
          lock: true,
          moreVideoAttr: {
            crossOrigin: 'anonymous',
            ...(playbackPolicy?.disableRemotePlayback
              ? { disableRemotePlayback: true }
              : {}),
          },
          // HLS 支持配置
          customType: {
            m3u8: function (
              video: HTMLVideoElement,
              url: string,
              art: { option: { url: string } }
            ) {
              if (!canApplyStartupResult() || url !== videoUrlRef.current)
                return;
              // MMS uses <source>, so ArtPlayer's video.src comparison misses URL changes.
              art.option.url = url;
              mountHlsStream(video, url, art);
            },
          },
          icons: {
            loading:
              '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50" viewBox="0 0 50 50"><path d="M25.251 6.461c-10.318 0-18.683 8.365-18.683 18.683h4.068c0-8.07 6.545-14.615 14.615-14.615V6.461z" fill="rgb(var(--ui-accent))"><animateTransform attributeName="transform" attributeType="XML" dur="1s" from="0 25 25" repeatCount="indefinite" to="360 25 25" type="rotate"/></path></svg>',
          },
          // 控制栏配置
          controls: [
            {
              name: 'nextEpisode',
              position: 'left',
              index: 13,
              style:
                detailRef.current?.episodes &&
                detailRef.current.episodes.length > 1 &&
                currentEpisodeIndexRef.current <
                  detailRef.current.episodes.length - 1
                  ? {}
                  : { display: 'none' },
              html: '<i class="art-icon flex" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/></svg></i>',
              tooltip: '播放下一集',
              click: function () {
                handleNextEpisode();
              },
            },
            {
              name: 'markAdSkip',
              position: 'right',
              index: 8,
              html: '<span style="font-size:12px;line-height:1;white-space:nowrap;padding:6px 8px;display:inline-block;min-width:44px;text-align:center">跳广告</span>',
              tooltip: '标记广告并跳过',
              click: function () {
                handleMarkAdSkipRef.current?.();
              },
            },
            {
              name: 'cast',
              position: 'right',
              index: 9,
              html: castControlIcon,
              tooltip:
                castStatusRef.current === 'connected'
                  ? '已投屏'
                  : castStatusRef.current === 'connecting'
                  ? '正在连接投屏'
                  : '投屏',
              click: async function (this: any, component: any) {
                const castControlElement = component?.$parent as
                  | HTMLElement
                  | undefined;
                const directUrl = originalVideoUrlRef.current;
                const playbackUrl = videoUrlRef.current;

                castStatusRef.current = 'connecting';
                updateCastControlElement(
                  castControlElement,
                  'connecting',
                  '正在连接投屏'
                );

                const result = await requestCastPlayback({
                  video: this.video as HTMLVideoElement | null | undefined,
                  disableRemotePlayback:
                    playbackPolicyRef.current?.disableRemotePlayback ?? false,
                  media: {
                    title: videoTitleRef.current || videoTitle || '正在播放',
                    subtitle: `第 ${currentEpisodeIndexRef.current + 1} 集 · ${
                      detailRef.current?.source_name || ''
                    }`.trim(),
                    poster: detailRef.current?.poster || videoCover,
                    directUrl,
                    playbackUrl,
                  },
                  onNotice: (message) => showPlayerNotice(this, message),
                });

                castStatusRef.current = result.status;
                updateCastControlElement(
                  castControlElement,
                  result.status,
                  result.status === 'connected' ? '已投屏' : '投屏'
                );
                showPlayerNotice(this, result.message);
              },
            },
          ],
          // 可撤销广告跳过 / 标记反馈：挂在 ArtPlayer 内部，全屏仍可见
          layers: [
            {
              name: 'adSkipUndo',
              html: '<button type="button" aria-label="撤销广告跳过并恢复播放位置" style="border-radius:9999px;border:1px solid rgba(255,255,255,0.25);background:rgba(0,0,0,0.8);padding:8px 16px;font-size:14px;font-weight:500;color:#fff;backdrop-filter:blur(8px);cursor:pointer">已为你跳过广告 · 点此恢复</button>',
              style: {
                display: 'flex',
                position: 'absolute',
                left: '0',
                right: '0',
                bottom: '56px',
                justifyContent: 'center',
                alignItems: 'center',
                pointerEvents: 'none',
                zIndex: '50',
              },
              mounted: function (element: HTMLElement) {
                setPlayerUndoBarOpen(element, false);
                const button = element.querySelector('button');
                button?.addEventListener('click', (event) => {
                  event.stopPropagation();
                  handleUndoAdSkipRef.current?.();
                });
              },
            },
            {
              name: 'autoSourceSwitchUndo',
              html: '<button type="button" aria-label="撤销自动切换播放源" style="border-radius:12px;border:1px solid rgba(255,255,255,0.35);background:rgba(0,0,0,0.88);padding:10px 18px;font-size:15px;font-weight:600;color:#fff;backdrop-filter:blur(10px);cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,0.35)">已自动切换线路 · 点此撤销</button>',
              style: {
                display: 'flex',
                position: 'absolute',
                left: '0',
                right: '0',
                bottom: '64px',
                justifyContent: 'center',
                alignItems: 'center',
                pointerEvents: 'none',
                zIndex: '55',
              },
              mounted: function (element: HTMLElement) {
                setPlayerUndoBarOpen(element, false);
                const button = element.querySelector('button');
                button?.addEventListener('click', (event) => {
                  event.stopPropagation();
                  handleUndoAutoSourceSwitchRef.current?.();
                });
              },
            },
            {
              name: 'adSkipMarkFeedback',
              html: '<div data-ad-skip-feedback role="status" style="border-radius:9999px;border:1px solid rgba(255,255,255,0.25);background:rgba(0,0,0,0.8);padding:8px 16px;font-size:14px;font-weight:500;color:#fff;backdrop-filter:blur(8px)"></div>',
              style: {
                display: 'none',
                position: 'absolute',
                left: '0',
                right: '0',
                bottom: '56px',
                justifyContent: 'center',
                alignItems: 'center',
                pointerEvents: 'none',
                zIndex: '50',
              },
            },
          ],
        });

        const bufferedProgress = createPlaybackBufferProgress(
          artPlayerRef.current.template?.$player,
          artPlayerRef.current.video
        );
        bufferedProgressRef.current = bufferedProgress;
        artPlayerRef.current.on('video:progress', bufferedProgress.sync);
        artPlayerRef.current.on('video:durationchange', bufferedProgress.sync);
        artPlayerRef.current.on('video:emptied', bufferedProgress.clear);
        artPlayerRef.current.on('seek', () => {
          stampUserSeekGesture(1500);
        });

        // Bind real user-gesture scrubber channel + preview-on-drag / commit-on-release
        // on ArtPlayer's progress bar (Exp 3B).
        scrubberControlCleanupRef.current?.();
        const playerRootEl = artPlayerRef.current.template?.$player as
          | HTMLElement
          | undefined;
        const progressBarEl = playerRootEl?.querySelector<HTMLElement>(
          '.art-control-progress'
        );
        if (progressBarEl) {
          const boundArt = artPlayerRef.current;
          let interceptingMouseDrag = false;
          let suppressNextProgressClick = false;
          const computePreviewTarget = (clientX: number) => {
            const rect = progressBarEl.getBoundingClientRect();
            const duration = Number(boundArt?.duration || 0);
            if (!(rect.width > 0) || !(duration > 0)) return null;
            const ratio = Math.max(
              0,
              Math.min(1, (clientX - rect.left) / rect.width)
            );
            return { ratio, time: ratio * duration };
          };
          const onProgressPointerDown = (event: PointerEvent) => {
            if (isTvModeRef.current) return;
            scrubberDragActiveRef.current = true;
            stampUserSeekGesture(5000);
            const preview = computePreviewTarget(event.clientX);
            if (preview) {
              scrubberPreviewTimeRef.current = preview.time;
            }
          };
          const onProgressMouseDown = (event: MouseEvent) => {
            if (isTvModeRef.current || event.button !== 0) return;
            scrubberDragActiveRef.current = true;
            stampUserSeekGesture(5000);
            const preview = computePreviewTarget(event.clientX);
            if (preview) {
              interceptingMouseDrag = true;
              scrubberPreviewTimeRef.current = preview.time;
              event.stopImmediatePropagation();
              boundArt.emit?.('setBar', 'played', preview.ratio, event);
              boundArt.emit?.('setBar', 'hover', preview.ratio, event);
            }
          };
          const onProgressTouchStart = () => {
            if (isTvModeRef.current) return;
            scrubberDragActiveRef.current = true;
            stampUserSeekGesture(5000);
          };
          const onWindowMouseMove = (event: MouseEvent) => {
            if (!scrubberDragActiveRef.current) return;
            stampUserSeekGesture(5000);
            if (!interceptingMouseDrag) return;
            const preview = computePreviewTarget(event.clientX);
            if (preview) {
              scrubberPreviewTimeRef.current = preview.time;
              boundArt.emit?.('setBar', 'played', preview.ratio, event);
              boundArt.emit?.('setBar', 'hover', preview.ratio, event);
            }
          };
          const finishScrubberDrag = () => {
            if (!scrubberDragActiveRef.current) return;
            scrubberDragActiveRef.current = false;
            stampUserSeekGesture(1500);
            if (interceptingMouseDrag) {
              interceptingMouseDrag = false;
              const target = scrubberPreviewTimeRef.current;
              scrubberPreviewTimeRef.current = null;
              if (target != null && artPlayerRef.current === boundArt) {
                suppressNextProgressClick = true;
                boundArt.currentTime = target;
              }
            } else {
              scrubberPreviewTimeRef.current = null;
            }
          };
          const onProgressClickCapture = (event: MouseEvent) => {
            if (suppressNextProgressClick) {
              suppressNextProgressClick = false;
              event.stopImmediatePropagation();
              return;
            }
            if (!isTvModeRef.current) {
              stampUserSeekGesture(1500);
            }
          };
          progressBarEl.addEventListener(
            'pointerdown',
            onProgressPointerDown,
            true
          );
          progressBarEl.addEventListener(
            'mousedown',
            onProgressMouseDown,
            true
          );
          progressBarEl.addEventListener('touchstart', onProgressTouchStart, {
            capture: true,
            passive: true,
          });
          progressBarEl.addEventListener('click', onProgressClickCapture, true);
          window.addEventListener('mousemove', onWindowMouseMove);
          window.addEventListener('mouseup', finishScrubberDrag);
          window.addEventListener('pointerup', finishScrubberDrag);
          window.addEventListener('pointercancel', finishScrubberDrag);
          window.addEventListener('touchend', finishScrubberDrag);
          window.addEventListener('touchcancel', finishScrubberDrag);
          scrubberControlCleanupRef.current = () => {
            progressBarEl.removeEventListener(
              'pointerdown',
              onProgressPointerDown,
              true
            );
            progressBarEl.removeEventListener(
              'mousedown',
              onProgressMouseDown,
              true
            );
            progressBarEl.removeEventListener(
              'touchstart',
              onProgressTouchStart,
              true
            );
            progressBarEl.removeEventListener(
              'click',
              onProgressClickCapture,
              true
            );
            window.removeEventListener('mousemove', onWindowMouseMove);
            window.removeEventListener('mouseup', finishScrubberDrag);
            window.removeEventListener('pointerup', finishScrubberDrag);
            window.removeEventListener('pointercancel', finishScrubberDrag);
            window.removeEventListener('touchend', finishScrubberDrag);
            window.removeEventListener('touchcancel', finishScrubberDrag);
          };
        }

        // 监听播放器事件
        artPlayerRef.current.on('document:mousemove', () => {
          // A virtual remote cursor can stay over the toolbar indefinitely.
          if (isTvModeRef.current)
            artPlayerRef.current.controls.isHover = false;
        });

        artPlayerRef.current.on('ready', () => {
          setErrorKind('generic');
          setError(null);
          // 更新视频时长
          const duration = artPlayerRef.current.duration || 0;
          setVideoDuration(duration);
          applyPersistedPlaybackRate(artPlayerRef.current);
          syncAdSkipPlayerChrome();
          syncTvPlayerControls();
          scheduleTvPlayInitialFocus();
        });

        artPlayerRef.current.on('control', () => {
          syncAdSkipPlayerChrome();
        });

        artPlayerRef.current.on('video:volumechange', () => {
          const player = artPlayerRef.current;
          if (!player) return;
          const volume = player.volume;
          const muted = Boolean(player.muted || player.video?.muted);
          if (
            !muted &&
            typeof volume === 'number' &&
            Number.isFinite(volume) &&
            volume > 0
          ) {
            lastVolumeRef.current = volume;
            writePlaybackVolumePreference(volume, { muted });
          }
        });

        artPlayerRef.current.on('video:ratechange', () => {
          if (
            applyingPersistedPlaybackRateRef.current ||
            episodeMetadataPendingRef.current ||
            sourceChangeMediaAttemptRef.current !== null
          ) {
            return;
          }
          const player = artPlayerRef.current;
          if (!player) return;
          const rawRate = Number(
            player.video?.playbackRate ?? player.playbackRate
          );
          if (
            Number.isFinite(rawRate) &&
            ALLOWED_PLAYBACK_RATES.some(
              (allowed) => Math.abs(allowed - rawRate) < 1e-6
            )
          ) {
            lastPlaybackRateRef.current = rawRate;
            if (player.video) {
              try {
                player.video.defaultPlaybackRate = rawRate;
              } catch {
                // Ignore read-only defaultPlaybackRate in test doubles
              }
            }
            writePlaybackRatePreference(rawRate);
          }
        });

        artPlayerRef.current.on('video:waiting', () => {
          const waitingVideo = artPlayerRef.current?.video as
            | HTMLVideoElement
            | undefined;
          if (!isVideoNearBufferedEnd(waitingVideo)) {
            setBufferingCriticalWindow(true, 'video-waiting');
          }
          revealDrainedPlaybackFailure(artPlayerRef.current.video);
        });

        artPlayerRef.current.on('video:play', () => {
          markHlsUserPlay();
          syncTvPlayerControls();
        });

        artPlayerRef.current.on('video:pause', () => {
          resetProgressiveSourceProbeStability();
          const pause = consumeSystemPause(systemPausePendingRef.current);
          if (pause.clearPending) {
            systemPausePendingRef.current = false;
          }
          if (!pause.isUserPause) {
            syncTvPlayerControls();
            return;
          }
          const video = artPlayerRef.current.video as
            | HTMLVideoElement
            | undefined;
          // HTML5 <video> fires a synthetic 'pause' with video.ended === true
          // right before 'ended'. That is natural EOF, not a user pause, so
          // never wipe Ep N+1's completed prewarm slot right before auto-next.
          if (video?.ended) {
            syncTvPlayerControls();
            return;
          }
          markHlsUserPause(video?.currentTime || 0);
          outroCountdownStartedAtRef.current = null;
          setOutroCountdownToast(null);
          syncTvPlayerControls();
        });

        // 单一合并 video:timeupdate 入口：先做 attempt-scoped 广告跳过/QoE，
        // 命中广告跳过时立即短路，避免同 tick 重复读取 video.buffered 或触发进度/饥饿采样。
        artPlayerRef.current.on('video:timeupdate', () => {
          const player = artPlayerRef.current;
          if (!player) return;
          const progressVideo = player.video as HTMLVideoElement | undefined;
          if (
            progressVideo &&
            activeMediaAttemptHandlersRef.current?.onTimeupdate(progressVideo)
          ) {
            return;
          }
          if (progressVideo && inPlayerFailureRef.current?.deferred) {
            revealDrainedPlaybackFailure(progressVideo);
          }
          const currentTime = player.currentTime || 0;
          publishPlayTimeForUi(currentTime);
          markHlsPlaybackProgress(currentTime);
          if (progressVideo) {
            reportPlaybackStarvation(progressVideo);
          }
          scheduleProgressiveSourceProbe();
          maybeTriggerNextEpisodePrewarm(progressVideo);

          // 同时更新时长（使用 ref 避免过期闭包）
          const duration = player.duration || 0;
          if (duration > 0 && videoDurationRef.current !== duration) {
            setVideoDuration(duration);
          }

          // 按剧片头跳过 + 片尾 5 秒倒计时自动切集（仅多集剧集生效）
          const currentDetail = detailRef.current;
          const epIdx = currentEpisodeIndexRef.current;
          const totalEpCount = currentDetail?.episodes?.length ?? 0;
          const introOutroActiveConfig = introOutroConfigRef.current;
          if (
            totalEpCount > 1 &&
            introOutroActiveConfig?.enabled &&
            progressMediaEpochRef.current.ready &&
            progressMediaEpochRef.current.episodeIndex === epIdx &&
            sourceChangeMediaAttemptRef.current === null &&
            resumeTimeRef.current == null &&
            duration > 0
          ) {
            const isPausedNow =
              Boolean(progressVideo?.paused) ||
              playbackSessionStateRef.current.playbackIntent === 'user-paused';
            const isSeekingNow =
              Boolean(progressVideo?.seeking) ||
              hlsRecoveryStateRef.current.isSeeking;

            const introDecision = shouldAutoSkipIntro({
              isMultiEpisode: totalEpCount > 1,
              config: introOutroActiveConfig,
              currentTime,
              duration,
              initialResumeTime: introSkipInitialResumeTimeRef.current,
              alreadyHandledForEpisode:
                introSkipHandledEpisodeRef.current === epIdx,
              userSuppressedForEpisode:
                introSkipSuppressedEpisodeRef.current === epIdx,
              isPaused: isPausedNow,
              isSeeking: isSeekingNow,
            });
            if (introDecision.shouldSkip && introDecision.targetTime != null) {
              introSkipHandledEpisodeRef.current = epIdx;
              const fromTime = currentTime;
              const targetTime = introDecision.targetTime;
              armSystemSeekInFlight();
              player.currentTime = targetTime;
              if (introSkipUndoDismissTimerRef.current) {
                clearTimeout(introSkipUndoDismissTimerRef.current);
              }
              setIntroSkipUndoToast({
                fromTime,
                toTime: targetTime,
                episodeIndex: epIdx,
              });
              introSkipUndoDismissTimerRef.current = setTimeout(() => {
                introSkipUndoDismissTimerRef.current = null;
                setIntroSkipUndoToast(null);
              }, 6000);
            } else {
              const effectiveOutroStart = computeEffectiveOutroStartSec(
                duration,
                introOutroActiveConfig
              );
              const outroDecision = evaluateOutroSkipState({
                hasNextEpisode: epIdx + 1 < totalEpCount,
                outroStartSec: effectiveOutroStart,
                currentTime,
                duration,
                isPaused: isPausedNow,
                isSeeking: isSeekingNow,
                userCancelledForEpisode:
                  outroSkipCancelledEpisodeRef.current === epIdx,
                countdownStartedAtMs: outroCountdownStartedAtRef.current,
                nowMs: Date.now(),
              });
              if (outroDecision.status === 'advance') {
                outroCountdownStartedAtRef.current = null;
                outroSkipCancelledEpisodeRef.current = epIdx;
                setOutroCountdownToast(null);
                handleNextEpisode();
                return;
              }
              if (outroDecision.status === 'counting') {
                outroCountdownStartedAtRef.current =
                  outroDecision.countdownStartedAtMs;
                setOutroCountdownToast((prev) =>
                  prev &&
                  prev.episodeIndex === epIdx &&
                  prev.remainingSeconds === outroDecision.remainingSeconds
                    ? prev
                    : {
                        remainingSeconds: outroDecision.remainingSeconds,
                        nextEpisodeNumber: epIdx + 2,
                        episodeIndex: epIdx,
                      }
                );
              } else {
                if (outroCountdownStartedAtRef.current !== null) {
                  outroCountdownStartedAtRef.current = null;
                }
                setOutroCountdownToast((prev) => (prev ? null : prev));
              }
            }
          } else if (outroCountdownStartedAtRef.current !== null) {
            outroCountdownStartedAtRef.current = null;
            setOutroCountdownToast(null);
          }
          syncTvPlayerControls();

          const now = Date.now();
          const interval = getPlayRecordHeartbeatIntervalMs(
            getRuntimeStorageType()
          );
          if (now - lastSaveTimeRef.current > interval) {
            void requestSaveCurrentPlayProgress('heartbeat');
            lastSaveTimeRef.current = now;
          }
        });

        artPlayerRef.current.on('fullscreen', syncTvPlayerFullscreenFocus);
        artPlayerRef.current.on('fullscreenWeb', syncTvPlayerFullscreenFocus);

        // 监听视频可播放事件；与 MANIFEST_PARSED 共用 finalize，避免早到的
        // canplay 被 stale 门控丢掉后不再恢复进度。
        const metadataPlayer = artPlayerRef.current;
        artPlayerRef.current.on('video:loadedmetadata', () => {
          if (artPlayerRef.current !== metadataPlayer) return;
          if (
            episodeMetadataPendingRef.current &&
            episodePreviousHlsRef.current &&
            metadataPlayer.video.hls === episodePreviousHlsRef.current
          )
            return;

          // ArtPlayer resets switchUrl to zero in this same metadata event.
          // Earlier canplay/playing from the old resource cannot publish progress.
          if (episodeMetadataPendingRef.current) {
            metadataPlayer.currentTime = 0;
            currentPlayTimeRef.current = 0;
            hlsRecoveryStateRef.current.lastPlaybackTime = 0;
          }
          episodeMetadataPendingRef.current = false;
          applyPersistedPlaybackRate(metadataPlayer);
        });
        artPlayerRef.current.on('video:canplay', () => {
          if (finalizeSourceChangeMediaReady('canplay')) {
            playbackPreparation.markFrameReady();
          }
        });

        artPlayerRef.current.on('video:playing', () => {
          const playingVideo = artPlayerRef.current?.video as
            | HTMLVideoElement
            | undefined;
          if (playingVideo) {
            activeMediaAttemptHandlersRef.current?.onPlaying(playingVideo);
          }
          clearWaitingRecoveryTimer();
          setBufferingCriticalWindow(false);
          markHlsPlaybackProgress(artPlayerRef.current.currentTime || 0);
          if (playingVideo) {
            reportPlaybackStarvation(playingVideo);
          }
          scheduleProgressiveSourceProbe();
          finalizeSourceChangeMediaReady('playing');
          if (videoUrlRef.current) {
            clearSessionDeadDomain(videoUrlRef.current);
          }
          if (playbackStableStartAtRef.current <= 0) {
            playbackStableStartAtRef.current = Date.now();
          }
          maybeTriggerAutoQualityUpgradeRef.current('video-playing');
          // Backstop for the preparation transition: if the video is genuinely
          // playing while the overlay is still covering (e.g. its canplay was
          // swallowed by the source-change stale gate, or the source is direct
          // with no manifest), dismiss the overlay now. markFrameReady is
          // idempotent — the provider guards on phase/generation.
          playbackPreparation.markFrameReady();
        });

        artPlayerRef.current.on('error', (err: any) => {
          if (!canApplyStartupResult()) return;
          const errorSessionId = hlsRecoveryStateRef.current.playbackSessionId;
          const errorAttemptId = sourceChangeAttemptIdRef.current;
          console.error('播放器错误:', err);
          emitPlaybackDebugLog(
            'player-error',
            '播放器报告错误',
            {
              error:
                err instanceof Error
                  ? err.message
                  : typeof err === 'string'
                  ? err
                  : String(err || 'unknown'),
            },
            {
              playbackUrl:
                artPlayerRef.current?.video?.currentSrc || videoUrlRef.current,
            }
          );

          if (
            playbackSessionStateRef.current.playbackIntent === 'user-paused' ||
            playbackSessionStateRef.current.resumeIntentAfterSeek ===
              'user-paused'
          ) {
            dispatchPlaybackSessionEvent({
              type: 'video.error',
              nowMs: Date.now(),
              snapshot: getCurrentVideoSnapshot(),
            });
            return;
          }

          if (playbackSessionStateRef.current.sourceChangeInFlight) {
            if (
              pendingAutoQualityUpgradeRef.current &&
              rollbackPendingAutoQualityUpgradeRef.current('player-error')
            ) {
              return;
            }
            emitPlaybackDebugLog(
              'player-error-deferred',
              '换源或起播仍在进行，等待 HLS 结果或起播超时',
              {
                sourceChangeAttemptId: sourceChangeAttemptIdRef.current,
                sourceKey: getCurrentSourceKey(),
              }
            );
            return;
          }

          void trySwitchToNextAvailableSource(
            '播放器错误，自动切换到其他播放源'
          ).then((switched) => {
            if (
              switched ||
              !canApplyStartupResult() ||
              hlsRecoveryStateRef.current.playbackSessionId !==
                errorSessionId ||
              sourceChangeAttemptIdRef.current !== errorAttemptId
            ) {
              return;
            }

            if (!startupFeedbackSentRef.current) {
              startupFeedbackSentRef.current = true;
              const startupTimeMs =
                playbackStartupStartedAtRef.current &&
                playbackStartupStartedAtRef.current > 0
                  ? Date.now() - playbackStartupStartedAtRef.current
                  : undefined;
              const sessionError =
                err instanceof Error
                  ? err.message
                  : typeof err === 'string'
                  ? err
                  : '播放器启动失败';
              rememberCurrentSourcePlaybackQuality({
                mode: 'unavailable',
                startupTimeMs,
                lastError: sessionError,
                confidence: 'medium',
              });
              void reportPlaybackFeedback({
                sourceKey: getCurrentSourceKey(),
                platform: getPlaybackProbePlatform(),
                playbackDomain: getCurrentPlaybackDomain(),
                title: videoTitleRef.current,
                playbackMode: playbackModeRef.current,
                startupSuccess: false,
                startupTimeMs,
                sessionError,
              });
            }
          });
          return;
        });

        // 监听视频播放结束事件，自动播放下一集（4A：非阻塞封存上一集完成态并立即 0ms 切换，
        // 复用已预热资源且在下一集媒体就绪前不写入幽灵历史）
        artPlayerRef.current.on('video:ended', () => {
          const d = detailRef.current;
          const idx = currentEpisodeIndexRef.current;
          if (d && d.episodes && idx < d.episodes.length - 1) {
            if (
              !shouldAutoAdvanceEndedEpisode({
                endedEpisodeIndex: idx,
                currentEpisodeIndex: currentEpisodeIndexRef.current,
              })
            ) {
              return;
            }
            const player = artPlayerRef.current;
            const endedProgress = resolveEpisodeProgressSnapshot({
              episodeIndex: idx,
              playTime: player?.currentTime || 0,
              totalTime: player?.duration || 0,
            });
            const nextEpisodeIndex = idx + 1;
            clearEndedAutoAdvanceTimer();
            void saveCurrentPlayProgress('episode-ended', {
              episodeIndex: idx,
              completed: true,
              playTime: endedProgress.playTime,
              totalTime: endedProgress.totalTime,
            });
            dispatchPlaybackSessionEvent({
              type: 'video.ended',
              nextEpisodeIndex,
              nowMs: Date.now(),
            });
            beginEpisodeProgressEpoch(nextEpisodeIndex, false);
            setCurrentEpisodeIndex(nextEpisodeIndex);
            syncPlayUrlParam('episode', String(nextEpisodeIndex + 1));
          }
        });

        artPlayerRef.current.on('pause', () => {
          // Avoid spurious 'pause' progress saves during source/episode switch transitions.
          if (
            systemPausePendingRef.current ||
            sourceChangeMediaAttemptRef.current !== null ||
            !progressMediaEpochRef.current.ready
          ) {
            return;
          }
          void requestSaveCurrentPlayProgress('pause');
        });

        if (artPlayerRef.current?.video) {
          applyVideoElementPolicy(
            artPlayerRef.current.video as HTMLVideoElement
          );
        }
      } catch (err) {
        console.error('创建播放器失败:', err);
        setPlaybackError('播放器初始化失败', 'player');
      }
    };

    setupPlayer();

    return () => {
      cancelled = true;
    };
  }, [videoUrl, loading, playerSetupGeneration]);

  useEffect(() => {
    const playerEl = artPlayerRef.current?.template?.$player as
      | HTMLElement
      | undefined;
    const nextControl = playerEl?.querySelector<HTMLElement>(
      '.art-control-nextEpisode'
    );
    if (!nextControl) return;
    const hasNext =
      totalEpisodes > 1 && currentEpisodeIndex < totalEpisodes - 1;
    nextControl.style.display = hasNext ? '' : 'none';
    nextControl.hidden = !hasNext;
  }, [totalEpisodes, currentEpisodeIndex, videoUrl, loading]);

  // 当组件卸载时清理定时器
  useEffect(() => {
    return () => {
      if (saveIntervalRef.current) {
        clearInterval(saveIntervalRef.current);
      }

      clearSystemSeekInFlight();
      clearKeySeekDebounce();
      clearWaitingRecoveryTimer();
      clearSourceChangeTimeoutTimer();
      resetProgressiveSourceProbeStability();
      abortNextEpisodePrewarm('page-unmount');
      probeCoordinatorRef.current.clearCriticalWindow('buffering');
      probeCoordinatorRef.current.abortAll('page-unmount');
      disposeCurrentPlayer();
    };
  }, []);

  const handleSelectorProbeOutcome = useCallback(
    (outcome: {
      statuses?: Map<string, SourceStatus>;
      videoInfo?: Map<string, SourceVideoInfo>;
    }) => {
      let nextStatuses = precomputedSourceStatusesRef.current;
      let nextVideoInfo = precomputedVideoInfoRef.current;
      let changed = false;

      if (outcome.statuses && outcome.statuses.size > 0) {
        const merged = new Map(nextStatuses);
        outcome.statuses.forEach((status, key) => {
          const existing = merged.get(key);
          if (
            isBrowserSourceMeasurement(existing?.measured) &&
            !isBrowserSourceMeasurement(status.measured)
          ) {
            return;
          }
          merged.set(key, status);
          changed = true;
        });
        nextStatuses = merged;
      }

      if (outcome.videoInfo && outcome.videoInfo.size > 0) {
        const merged = new Map(nextVideoInfo);
        outcome.videoInfo.forEach((info, key) => {
          const existing = merged.get(key);
          if (
            isBrowserSourceMeasurement(existing) &&
            !isBrowserSourceMeasurement(info)
          ) {
            return;
          }
          merged.set(key, info);
          changed = true;
        });
        nextVideoInfo = merged;
      }

      if (!changed) return;
      setPrecomputedSourceStatuses(nextStatuses);
      setPrecomputedVideoInfo(nextVideoInfo);
      updateSourceSelectionScores(
        availableSourcesRef.current,
        nextStatuses,
        nextVideoInfo
      );
      syncPlaybackSessionSources();
    },
    []
  );

  const dismissMissingEpisodePrompt = () => {
    setMissingEpisodePrompt(null);
  };

  const applyPersistedPlaybackRate = (player: any) => {
    if (!player) return;
    const targetRate = lastPlaybackRateRef.current;
    if (!Number.isFinite(targetRate) || targetRate <= 0) return;
    applyingPersistedPlaybackRateRef.current = true;
    try {
      if (player.video) {
        try {
          player.video.defaultPlaybackRate = targetRate;
        } catch {
          // Ignore read-only defaultPlaybackRate in test doubles
        }
        if (Math.abs((player.video.playbackRate || 1) - targetRate) > 0.001) {
          player.video.playbackRate = targetRate;
        }
      }
      if (
        typeof player.playbackRate === 'number' &&
        Math.abs(player.playbackRate - targetRate) > 0.001
      ) {
        player.playbackRate = targetRate;
      }
    } catch {
      // Ignore player mock setter errors
    } finally {
      applyingPersistedPlaybackRateRef.current = false;
    }
  };

  const seriesContentKey = buildWatchProgressContentKey({
    title: searchTitle || videoTitle || detail?.title || '',
    year: detail?.year || videoYear || '',
  });

  useEffect(() => {
    const loaded = seriesContentKey
      ? readSeriesIntroOutroConfig(seriesContentKey)
      : null;
    introOutroConfigRef.current = loaded;
    setIntroOutroConfig(loaded);
    introSkipHandledEpisodeRef.current = null;
    introSkipSuppressedEpisodeRef.current = null;
    outroSkipCancelledEpisodeRef.current = null;
    outroCountdownStartedAtRef.current = null;
    setIntroSkipUndoToast(null);
    setOutroCountdownToast(null);
  }, [seriesContentKey]);

  useEffect(
    () => () => {
      if (introSkipUndoDismissTimerRef.current) {
        clearTimeout(introSkipUndoDismissTimerRef.current);
        introSkipUndoDismissTimerRef.current = null;
      }
    },
    []
  );

  const handleChangeIntroOutroConfig = (
    next: Omit<SeriesIntroOutroConfig, 'updatedAt'>
  ) => {
    if (!seriesContentKey) return;
    const saved = writeSeriesIntroOutroConfig(seriesContentKey, next);
    introOutroConfigRef.current = saved;
    setIntroOutroConfig(saved);
    introSkipSuppressedEpisodeRef.current = null;
    outroSkipCancelledEpisodeRef.current = null;
    if (!saved?.enabled || saved.outroSec <= 0) {
      outroCountdownStartedAtRef.current = null;
      setOutroCountdownToast(null);
    }
  };

  const handleClearIntroOutroConfig = () => {
    if (seriesContentKey) {
      clearSeriesIntroOutroConfig(seriesContentKey);
    }
    introOutroConfigRef.current = null;
    setIntroOutroConfig(null);
    outroCountdownStartedAtRef.current = null;
    if (introSkipUndoDismissTimerRef.current) {
      clearTimeout(introSkipUndoDismissTimerRef.current);
      introSkipUndoDismissTimerRef.current = null;
    }
    setIntroSkipUndoToast(null);
    setOutroCountdownToast(null);
  };

  const handleUndoIntroSkip = () => {
    const toast = introSkipUndoToast;
    if (introSkipUndoDismissTimerRef.current) {
      clearTimeout(introSkipUndoDismissTimerRef.current);
      introSkipUndoDismissTimerRef.current = null;
    }
    setIntroSkipUndoToast(null);
    if (!toast) return;
    introSkipSuppressedEpisodeRef.current = toast.episodeIndex;
    const player = artPlayerRef.current;
    if (player && currentEpisodeIndexRef.current === toast.episodeIndex) {
      armSystemSeekInFlight();
      player.currentTime = Math.max(0, toast.fromTime);
    }
  };

  const handleCancelOutroSkip = () => {
    outroSkipCancelledEpisodeRef.current = currentEpisodeIndexRef.current;
    outroCountdownStartedAtRef.current = null;
    setOutroCountdownToast(null);
  };

  const handleMissingEpisodeSwitchAlternate = () => {
    const prompt = missingEpisodePrompt;
    setMissingEpisodePrompt(null);
    if (!prompt) return;
    const alternate = prompt.alternateSourcesWithEpisode[0];
    if (alternate) {
      if (errorKind === 'missing-episode' && error) {
        setError(null);
        setErrorKind('generic');
        startupInitRef.current?.({ retry: true, selectedSource: alternate });
        return;
      }
      void handleSourceChange(alternate.source, alternate.id, alternate.title, {
        autoRecovery: false,
        reason: `切换到含第 ${prompt.requestedEpisodeNumber} 集的线路`,
      });
      return;
    }
    setEpisodeSelectorTab('sources');
    setIsEpisodeSelectorCollapsed(false);
  };

  const handleMissingEpisodeReselect = () => {
    setMissingEpisodePrompt(null);
    setEpisodeSelectorTab('episodes');
    setIsEpisodeSelectorCollapsed(false);
  };

  const handleMissingEpisodePlayFirst = () => {
    const prompt = missingEpisodePrompt;
    setMissingEpisodePrompt(null);
    if (!prompt) return;
    if (errorKind === 'missing-episode' && error) {
      const target =
        prompt.targetSource ||
        availableSourcesRef.current.find((item) => item.episodes?.[0]?.trim());
      if (target) {
        setError(null);
        setErrorKind('generic');
        syncPlayUrlParam('episode', '1');
        setCurrentEpisodeIndex(0);
        startupInitRef.current?.({ retry: true, selectedSource: target });
      }
      return;
    }
    if (prompt.targetSource) {
      void handleSourceChange(
        prompt.targetSource.source,
        prompt.targetSource.id,
        prompt.targetSource.title,
        {
          autoRecovery: false,
          allowFallbackToFirstEpisode: true,
          reason: '用户选择从第 1 集播放',
        }
      );
      return;
    }
    switchToEpisodeIndex(0);
  };

  const startupControls = {
    startupPresentation,
    startupPanelProps: {
      selecting:
        startupPresentation === 'selecting-source' ||
        startupPresentation === 'loading-sources',
      loadingSources: startupPresentation === 'loading-sources',
      hasSources: availableSources.length > 0,
      onContinue: handleStartupContinue,
      onManual: handleStartupManual,
      onReload: handleStartupReloadSources,
      onLeave: handleStartupLeave,
      onSearch: () =>
        router.push(
          `/search?q=${encodeURIComponent(searchTitle || videoTitle)}`
        ),
    },
    availableSources,
    currentEpisodeIndex,
    currentSource,
    currentId,
    sourceSearchLoading,
    sourceSearchError,
    handleStartupManualSource,
    precomputedSourceStatuses,
    precomputedVideoInfo,
    sourceSelectionScores,
    sessionFailedSourceKeys,
    probeCoordinator: probeCoordinatorRef.current,
    handleSelectorProbeOutcome,
  };

  if (loading) {
    return {
      phase: 'loading' as const,
      isTvMode,
      videoTitle,
      ...startupControls,
    };
  }

  if (error) {
    return {
      phase: 'error' as const,
      altRetryHref,
      error,
      errorKind,
      fromDiscover: fromDiscoverParam,
      handleMissingEpisodePlayFirst,
      handleMissingEpisodeSwitchAlternate,
      isTvMode,
      missingEpisodePrompt,
      router,
      searchTitle,
      videoTitle,
    };
  }

  return {
    phase: 'ready' as const,
    ...startupControls,
    adSkipMarkFeedback,
    networkSlowNotice,
    deadSegmentUndoToast,
    handleUndoDeadSegmentSkip,
    currentPlaybackVerified:
      verifiedPlayback?.sourceKey ===
        getSourceIdentityKey(currentSource, currentId) &&
      verifiedPlayback?.episodeIndex === currentEpisodeIndex,
    artPlayerRef,
    artRef,
    currentPlayTimeRef,
    detail,
    dismissMissingEpisodePrompt,
    favorited,
    handleEpisodeChange,
    handleChangeIntroOutroConfig,
    handleClearIntroOutroConfig,
    handleUndoIntroSkip,
    handleCancelOutroSkip,
    handleMissingEpisodePlayFirst,
    handleMissingEpisodeReselect,
    handleMissingEpisodeSwitchAlternate,
    handleNextEpisode,
    handleSourceChange,
    handleToggleFavorite,
    inPlayerFailure,
    introOutroConfig,
    introSkipUndoToast,
    outroCountdownToast,
    isEpisodeSelectorCollapsed,
    episodeSelectorTab,
    episodeWatchStatusMap,
    setEpisodeSelectorTab,
    handleOpenRecoveryPanel,
    handleRetryPlayback,
    isTvMode,
    isVideoLoading,
    missingEpisodePrompt,
    playbackDebugCollapsed,
    playbackDebugEnabled,
    playbackDebugEvents,
    playbackMode,
    playbackPolicyRef,
    router,
    searchTitle,
    setInPlayerFailure,
    setIsEpisodeSelectorCollapsed,
    setPlaybackDebugCollapsed,
    totalEpisodes,
    videoCover,
    videoDuration,
    videoLoadingStage,
    sourceSwitchProgress,
    videoTitle,
    videoUrl,
    videoYear,
  };
}

const PlayFallback = () => {
  return (
    <PageLayout activePath='/play'>
      <InitialLoadingOverlay />
    </PageLayout>
  );
};

export default function PlayPage() {
  return (
    <Suspense fallback={<PlayFallback />}>
      <PlayPageClient />
    </Suspense>
  );
}
