import type { PlaybackProbePlatform } from './hls-playback-policy';
import { clampSourceSwitchResumeTime } from './playback-source-switch';

/**
 * Platforms allowed to pass `startPosition` directly to hls.js on cold-start
 * resume. `apple-hlsjs` is intentionally excluded (ADR 0006 / ManagedMediaSource
 * seek semantics require queued post-readyState resume instead).
 */
export const DIRECT_HLS_RESUME_PLATFORMS: readonly PlaybackProbePlatform[] = [
  'desktop-hlsjs',
  'android-hlsjs',
] as const;

export interface DirectInitialHlsResumeInput {
  enabled?: boolean;
  platform: PlaybackProbePlatform;
  retry?: boolean;
  selectedSource?: boolean;
  fellBackFromHistory?: boolean;
  historyEpisodeNumber?: number | null;
  restoredEpisodeIndex: number;
  restoredResumeTime: number | null | undefined;
  duration: number | null | undefined;
  url: string | null | undefined;
  clampedResumeTime?: number | null;
}

/**
 * Determines whether cold-start playback can pass `startPosition` directly to
 * hls.js (skipping t=0 startup download -> seek -> rebuffer).
 *
 * Applies to both homepage/continue-watching card clicks and direct URL opens
 * on `desktop-hlsjs` and `android-hlsjs`, while strictly excluding `apple-hlsjs`.
 */
export function shouldUseDirectInitialHlsResume(
  input: DirectInitialHlsResumeInput
): boolean {
  const isEnabled =
    input.enabled ??
    (process.env.NEXT_PUBLIC_HLS_RESUME_START_ENABLED ?? 'true') === 'true';
  if (!isEnabled) {
    return false;
  }

  if (input.retry || input.selectedSource || input.fellBackFromHistory) {
    return false;
  }

  if (!DIRECT_HLS_RESUME_PLATFORMS.includes(input.platform)) {
    return false;
  }

  if (
    !Number.isInteger(input.restoredEpisodeIndex) ||
    input.restoredEpisodeIndex < 0 ||
    input.historyEpisodeNumber !== input.restoredEpisodeIndex + 1
  ) {
    return false;
  }

  const { restoredResumeTime, duration, url } = input;
  if (
    restoredResumeTime == null ||
    !Number.isFinite(restoredResumeTime) ||
    restoredResumeTime <= 0
  ) {
    return false;
  }

  if (
    duration == null ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    restoredResumeTime >= duration
  ) {
    return false;
  }

  const clampedResumeTime =
    input.clampedResumeTime ??
    clampSourceSwitchResumeTime({
      resumeTime: restoredResumeTime,
      duration,
    });
  if (clampedResumeTime !== restoredResumeTime) {
    return false;
  }

  return typeof url === 'string' && url.trim().length > 0;
}
