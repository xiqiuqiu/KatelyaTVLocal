import type { SourcePlaybackMode, SourceVideoInfo } from './types';

const BROWSER_ABR_SAMPLE_TTL_MS = 60_000;
const MAX_INITIAL_BANDWIDTH_BPS = 5_000_000;

export function getInitialHlsBandwidthEstimate(
  url: string,
  info?: SourceVideoInfo,
  now = Date.now()
): number | undefined {
  const sample = info?.browserBandwidthSample;
  if (
    info?.speedSource !== 'browser' ||
    info.hasError ||
    info.speedPending ||
    !sample ||
    sample.episodeUrl !== url ||
    !(
      sample.measuredAt <= now &&
      now - sample.measuredAt <= BROWSER_ABR_SAMPLE_TTL_MS
    ) ||
    !Number.isFinite(sample.bandwidthBps) ||
    sample.bandwidthBps <= 0
  )
    return undefined;

  // Source rankings and CDN/server samples have a different network path.
  // Let hls.js choose the rendition and update the estimate during playback.
  return Math.min(sample.bandwidthBps, MAX_INITIAL_BANDWIDTH_BPS);
}

export function getVideoQualityLabel(
  height: number,
  width?: number
): string | null {
  if (!Number.isFinite(height) || height <= 0) return null;
  const validWidth =
    typeof width === 'number' && Number.isFinite(width) && width > 0
      ? width
      : 0;
  const maxDim = Math.max(height, validWidth);
  if (height >= 2160 || maxDim >= 3840) return '4K';
  if (height >= 1440 || maxDim >= 2560) return '2K';
  if (height >= 1080 || maxDim >= 1900) return '1080p';
  if (height >= 720 || maxDim >= 1260) return '720p';
  if (height >= 480 || maxDim >= 840) return '480p';
  return 'SD';
}

export type HlsPlaybackRuntime = 'hlsjs';
/**
 * 广告处理已统一为单一 seek 式 Ad Skip Window 路径（ADR 0004）：
 * 所有运行时均以 `skip` 表示“喂入时间窗后由 reducer 经 seek 跳过”，
 * 不再区分桌面/安卓 `client-filter`（物理删分片）与 iOS `ios-skip`。
 */
export type HlsPlaylistFilterMode = 'skip' | 'none';
export type HlsSegmentMode = 'direct';
export type HlsRecoveryProfile = 'hlsjs';
export type PlaybackProbePlatform =
  | 'apple-hlsjs'
  | 'android-hlsjs'
  | 'desktop-hlsjs';

export type HlsPlaybackPolicyReason = 'direct-preferred' | 'device-unsupported';

export interface AppleDeviceDetectionInput {
  userAgent?: string | null;
  platform?: string | null;
  userAgentDataPlatform?: string | null;
  maxTouchPoints?: number | null;
}

export interface ApplePlaybackCapabilities {
  isAppleDevice: boolean;
  hasManagedMediaSource: boolean;
  hlsJsSupported: boolean;
}

export interface HlsPlaybackPolicyInput {
  directUrl: string;
  appleCapabilities: ApplePlaybackCapabilities;
}

export interface HlsPlaybackPolicyResult {
  mode: SourcePlaybackMode;
  url: string;
  runtime: HlsPlaybackRuntime;
  playlistFilter: HlsPlaylistFilterMode;
  segmentMode: HlsSegmentMode;
  recoveryProfile: HlsRecoveryProfile;
  reason: HlsPlaybackPolicyReason;
  deviceUnsupported: boolean;
  disableRemotePlayback: boolean;
}

export function detectAppleDevice({
  userAgent,
  platform,
  userAgentDataPlatform,
  maxTouchPoints,
}: AppleDeviceDetectionInput): boolean {
  const normalizedUserAgent = userAgent || '';
  const normalizedPlatform = userAgentDataPlatform || platform || '';

  if (/\b(iPad|iPhone|iPod)\b/i.test(normalizedUserAgent)) {
    return true;
  }

  return (
    normalizedPlatform === 'MacIntel' &&
    typeof maxTouchPoints === 'number' &&
    maxTouchPoints > 1
  );
}

export function detectPlaybackProbePlatform(
  input: AppleDeviceDetectionInput
): PlaybackProbePlatform {
  if (detectAppleDevice(input)) {
    return 'apple-hlsjs';
  }

  if (/\bAndroid\b/i.test(input.userAgent || '')) {
    return 'android-hlsjs';
  }

  return 'desktop-hlsjs';
}

export function resolveHlsPlaybackPolicy({
  directUrl,
  appleCapabilities,
}: HlsPlaybackPolicyInput): HlsPlaybackPolicyResult {
  const deviceUnsupported =
    appleCapabilities.isAppleDevice &&
    (!appleCapabilities.hasManagedMediaSource ||
      !appleCapabilities.hlsJsSupported);

  return {
    mode: 'direct',
    url: directUrl,
    runtime: 'hlsjs',
    playlistFilter: 'skip',
    segmentMode: 'direct',
    recoveryProfile: 'hlsjs',
    reason: deviceUnsupported ? 'device-unsupported' : 'direct-preferred',
    deviceUnsupported,
    disableRemotePlayback: appleCapabilities.isAppleDevice,
  };
}

export interface HlsBufferProfile {
  maxBufferLength: number;
  maxMaxBufferLength: number;
  backBufferLength: number;
  maxBufferSize: number;
}

export interface HlsLoadRetryPolicy {
  maxNumRetry: number;
  retryDelayMs: number;
  maxRetryDelayMs: number;
}

export interface HlsLoaderPolicyConfig {
  default: {
    maxTimeToFirstByteMs: number;
    maxLoadTimeMs: number;
    timeoutRetry: HlsLoadRetryPolicy;
    errorRetry: HlsLoadRetryPolicy;
  };
}

export interface HlsTunedRecoveryConfig {
  maxBufferHole: number;
  nudgeMaxRetry: number;
  fragLoadPolicy: HlsLoaderPolicyConfig;
  keyLoadPolicy: HlsLoaderPolicyConfig;
}

/**
 * Decision 6A: Mobile-unified buffer profile (iOS Apple MMS Runtime & Android)
 * bounds forward/back buffers and memory at 30s / 30s / 30MB while desktop
 * retains 60s / 90s.
 */
export const HLS_BUFFER_PROFILES: Record<
  'mobile' | 'desktop',
  HlsBufferProfile
> = {
  mobile: {
    maxBufferLength: 30,
    maxMaxBufferLength: 30,
    backBufferLength: 30,
    maxBufferSize: 30 * 1024 * 1024,
  },
  desktop: {
    maxBufferLength: 60,
    maxMaxBufferLength: 60,
    backBufferLength: 90,
    maxBufferSize: 60 * 1024 * 1024,
  },
};

/**
 * Decision 6A & Recovery Resilience Slice 1:
 * Tuned hls.js recovery/loader defaults aligned with PlaybackSession's R0–R3
 * ladder and single-segment R2 escape.
 * Healthy CN CDNs routinely exhibit 5–7s TTFB on mid-episode segments, so
 * fragLoadPolicy allows 7.5s TTFB / 12s load time with 2 timeout retries while
 * keeping errorRetry at 1 so dead 403/404/444 links fail fast.
 */
export const HLS_TUNED_RECOVERY_CONFIG: HlsTunedRecoveryConfig = {
  maxBufferHole: 0.3,
  nudgeMaxRetry: 3,
  fragLoadPolicy: {
    default: {
      maxTimeToFirstByteMs: 7500,
      maxLoadTimeMs: 12000,
      timeoutRetry: {
        maxNumRetry: 2,
        retryDelayMs: 500,
        maxRetryDelayMs: 1500,
      },
      errorRetry: {
        maxNumRetry: 1,
        retryDelayMs: 500,
        maxRetryDelayMs: 1000,
      },
    },
  },
  keyLoadPolicy: {
    default: {
      maxTimeToFirstByteMs: 5000,
      maxLoadTimeMs: 8000,
      timeoutRetry: {
        maxNumRetry: 1,
        retryDelayMs: 500,
        maxRetryDelayMs: 1000,
      },
      errorRetry: {
        maxNumRetry: 1,
        retryDelayMs: 500,
        maxRetryDelayMs: 1000,
      },
    },
  },
};

/**
 * Decision D1-C (Progress-Coupled Recovery Seek-Settle Timeout):
 * Base TTFB timeout while waiting for first byte (0 bytes loaded) fails fast
 * on black-hole hangs while remaining strictly above fragLoadPolicy TTFB.
 */
export const RECOVERY_SEEK_SETTLE_TTFB_TIMEOUT_MS =
  HLS_TUNED_RECOVERY_CONFIG.fragLoadPolicy.default.maxTimeToFirstByteMs + 1000;

/**
 * Decision D1-C hard cap: extended settle timeout ONLY while an active
 * fragment download has received bytes (streaming progress), giving slow body
 * transfers headroom without premature R3 source switches.
 */
export const RECOVERY_SEEK_SETTLE_STREAMING_TIMEOUT_MS =
  HLS_TUNED_RECOVERY_CONFIG.fragLoadPolicy.default.maxLoadTimeMs + 2000;

export interface RecoverySeekSettleDeadlineInput {
  startedAtMs: number;
  nowMs: number;
  hasActiveFragProgress: boolean;
}

export interface RecoverySeekSettleDeadlineResult {
  expired: boolean;
  remainingMs: number;
  limitMs: number;
}

export function resolveRecoverySeekSettleDeadlineMs(
  input: RecoverySeekSettleDeadlineInput
): RecoverySeekSettleDeadlineResult {
  const limitMs = input.hasActiveFragProgress
    ? RECOVERY_SEEK_SETTLE_STREAMING_TIMEOUT_MS
    : RECOVERY_SEEK_SETTLE_TTFB_TIMEOUT_MS;
  const elapsedMs = Math.max(0, input.nowMs - input.startedAtMs);
  const remainingMs = Math.max(0, limitMs - elapsedMs);

  return {
    expired: elapsedMs >= limitMs,
    remainingMs,
    limitMs,
  };
}

export const TERMINAL_DEAD_HTTP_STATUSES = [403, 404, 410, 444, 451] as const;

const TERMINAL_DEAD_HTTP_STATUS_SET: ReadonlySet<number> = new Set(
  TERMINAL_DEAD_HTTP_STATUSES
);

const TRANSIENT_TIMEOUT_ERROR_DETAILS: ReadonlySet<string> = new Set([
  'fragLoadTimeOut',
  'manifestLoadTimeOut',
  'levelLoadTimeOut',
  'keyLoadTimeOut',
]);

export function isTerminalDeadHttpStatus(
  status: number | null | undefined
): boolean {
  return (
    typeof status === 'number' &&
    Number.isInteger(status) &&
    TERMINAL_DEAD_HTTP_STATUS_SET.has(status)
  );
}

export function isTransientTimeoutErrorDetails(
  details: string | null | undefined
): boolean {
  return (
    typeof details === 'string' && TRANSIENT_TIMEOUT_ERROR_DETAILS.has(details)
  );
}

export function resolveHlsBufferProfile(
  platform: PlaybackProbePlatform
): HlsBufferProfile {
  if (platform === 'apple-hlsjs' || platform === 'android-hlsjs') {
    return { ...HLS_BUFFER_PROFILES.mobile };
  }
  return { ...HLS_BUFFER_PROFILES.desktop };
}

export function buildHlsPlaybackConfig(
  platform: PlaybackProbePlatform
): HlsBufferProfile & HlsTunedRecoveryConfig {
  return {
    ...resolveHlsBufferProfile(platform),
    maxBufferHole: HLS_TUNED_RECOVERY_CONFIG.maxBufferHole,
    nudgeMaxRetry: HLS_TUNED_RECOVERY_CONFIG.nudgeMaxRetry,
    fragLoadPolicy: {
      default: {
        ...HLS_TUNED_RECOVERY_CONFIG.fragLoadPolicy.default,
        timeoutRetry: {
          ...HLS_TUNED_RECOVERY_CONFIG.fragLoadPolicy.default.timeoutRetry,
        },
        errorRetry: {
          ...HLS_TUNED_RECOVERY_CONFIG.fragLoadPolicy.default.errorRetry,
        },
      },
    },
    keyLoadPolicy: {
      default: {
        ...HLS_TUNED_RECOVERY_CONFIG.keyLoadPolicy.default,
        timeoutRetry: {
          ...HLS_TUNED_RECOVERY_CONFIG.keyLoadPolicy.default.timeoutRetry,
        },
        errorRetry: {
          ...HLS_TUNED_RECOVERY_CONFIG.keyLoadPolicy.default.errorRetry,
        },
      },
    },
  };
}
