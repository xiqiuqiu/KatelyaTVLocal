import { shouldStartProgressiveSourceProbe } from '@/lib/progressive-source-probe';
import type { SourceVideoInfo } from '@/lib/types';

/** Steady warmup still waits this long after playback has actually been moving. */
export const BACKUP_PROBE_STEADY_DELAY_MS = 10_000;
/** Start a backup probe once the forward buffer reaches this, even after a stall. */
export const BACKUP_PROBE_START_BUFFER_SECONDS = 2.5;
/** Cancel an in-flight backup probe below this so it cannot eat the last runway. */
export const BACKUP_PROBE_ABORT_BUFFER_SECONDS = 1.5;
/** Steady probes still want a comfortable forward buffer before they begin. */
export const BACKUP_PROBE_STEADY_BUFFER_SECONDS = 5;
/** After a recent rebuffer, try the next backup sooner than the idle interval. */
export const BACKUP_PROBE_URGENT_INTERVAL_MS = 4_000;
export const BACKUP_PROBE_IDLE_INTERVAL_MS = 20_000;

export type BackupProbeWarmupReason = 'steady' | 'urgent' | 'blocked';

export interface BackupProbeWarmupInput {
  now: number;
  stablePlaybackStartedAt: number;
  isPaused: boolean;
  isEnded: boolean;
  isSeeking: boolean;
  isVideoLoading: boolean;
  inFlight: boolean;
  /** Page is in the background or the media element is not attached. */
  hidden: boolean;
  forwardBufferSeconds: number;
  playbackRate: number;
  /** Rebuffers that already finished inside the recent window. */
  recentRebufferCount: number;
}

export interface BackupProbeWarmupDecision {
  start: boolean;
  reason: BackupProbeWarmupReason;
}

function isUserHeld(input: BackupProbeWarmupInput): boolean {
  return (
    input.isPaused ||
    input.isEnded ||
    input.isSeeking ||
    input.isVideoLoading ||
    input.hidden ||
    input.inFlight
  );
}

/**
 * Decide when a backup probe may run.
 * A recent stall no longer has to buy another full quiet period: once a short
 * runway is back, one low-priority probe can start. The idle path still waits
 * for ten seconds and a deeper buffer.
 */
export function planBackupProbeWarmup(
  input: BackupProbeWarmupInput
): BackupProbeWarmupDecision {
  if (isUserHeld(input)) {
    return { start: false, reason: 'blocked' };
  }

  const rate = Math.max(0.25, input.playbackRate || 1);
  const startBuffer = BACKUP_PROBE_START_BUFFER_SECONDS * rate;
  const steadyBuffer = BACKUP_PROBE_STEADY_BUFFER_SECONDS * rate;

  if (
    input.recentRebufferCount > 0 &&
    input.forwardBufferSeconds >= startBuffer
  ) {
    return { start: true, reason: 'urgent' };
  }

  const steady = shouldStartProgressiveSourceProbe({
    now: input.now,
    stablePlaybackStartedAt: input.stablePlaybackStartedAt,
    stablePlaybackDelayMs: BACKUP_PROBE_STEADY_DELAY_MS,
    isPaused: false,
    isEnded: false,
    isSeeking: false,
    isVideoLoading: false,
    isRecoveryActive: false,
    inFlight: false,
    foregroundReady: input.forwardBufferSeconds >= steadyBuffer,
  });

  return steady
    ? { start: true, reason: 'steady' }
    : { start: false, reason: 'blocked' };
}

export function backupProbeIntervalMs(recentRebufferCount: number): number {
  return recentRebufferCount > 0
    ? BACKUP_PROBE_URGENT_INTERVAL_MS
    : BACKUP_PROBE_IDLE_INTERVAL_MS;
}

export function shouldAbortBackupProbe(input: {
  forwardBufferSeconds: number;
  playbackRate: number;
  isPaused: boolean;
  isSeeking: boolean;
  isEnded: boolean;
  hidden: boolean;
  isVideoLoading: boolean;
}): boolean {
  if (
    input.isPaused ||
    input.isSeeking ||
    input.isEnded ||
    input.hidden ||
    input.isVideoLoading
  ) {
    return true;
  }
  const rate = Math.max(0.25, input.playbackRate || 1);
  return input.forwardBufferSeconds < BACKUP_PROBE_ABORT_BUFFER_SECONDS * rate;
}

function parseSpeedBitsPerSecond(loadSpeed: string): number | null {
  const match = loadSpeed.match(/^([\d.]+)\s*(KB\/s|MB\/s)$/);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const bytesPerSecond =
    match[2] === 'MB/s' ? value * 1024 * 1024 : value * 1024;
  return bytesPerSecond * 8;
}

/**
 * A probe that finishes is not evidence the line can keep realtime playback.
 * Demote only when both the measured throughput and the variant bitrate exist
 * and the throughput is below the bitrate. Missing numbers stay undecided.
 */
export function browserProbeSustainsPlayback(
  info: Pick<
    SourceVideoInfo,
    'loadSpeed' | 'playbackBitrateBps' | 'browserSpeedUnmeasured' | 'hasError'
  >
): boolean {
  if (info.hasError || info.browserSpeedUnmeasured) return true;
  const bitrate = info.playbackBitrateBps;
  if (
    typeof bitrate !== 'number' ||
    !Number.isFinite(bitrate) ||
    bitrate <= 0
  ) {
    return true;
  }
  const measured = parseSpeedBitsPerSecond(info.loadSpeed);
  if (measured == null) return true;
  return measured >= bitrate;
}
