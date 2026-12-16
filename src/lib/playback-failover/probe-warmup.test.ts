import {
  BACKUP_PROBE_STEADY_DELAY_MS,
  browserProbeSustainsPlayback,
  planBackupProbeWarmup,
  shouldAbortBackupProbe,
} from '@/lib/playback-failover/probe-warmup';
import { shouldStartProgressiveSourceProbe } from '@/lib/progressive-source-probe';

const idle = {
  now: 30_000,
  stablePlaybackStartedAt: 10_000,
  isPaused: false,
  isEnded: false,
  isSeeking: false,
  isVideoLoading: false,
  inFlight: false,
  hidden: false,
  forwardBufferSeconds: 8,
  playbackRate: 1,
  recentRebufferCount: 0,
};

describe('backup probe warmup', () => {
  it('keeps the ten-second quiet period when playback has not stalled', () => {
    expect(
      planBackupProbeWarmup({
        ...idle,
        now: 18_000,
        forwardBufferSeconds: 8,
      })
    ).toEqual({ start: false, reason: 'blocked' });

    expect(
      planBackupProbeWarmup({
        ...idle,
        now: 10_000 + BACKUP_PROBE_STEADY_DELAY_MS,
      })
    ).toEqual({ start: true, reason: 'steady' });
  });

  it('starts during a short recovered runway after a rebuffer', () => {
    const startedAt = 10_000;
    let now = startedAt;
    let clock = startedAt;
    for (let step = 0; step < 6; step += 1) {
      now += 8_000;
      clock = now;
      expect(
        shouldStartProgressiveSourceProbe({
          now,
          stablePlaybackStartedAt: clock,
          stablePlaybackDelayMs: BACKUP_PROBE_STEADY_DELAY_MS,
          isPaused: false,
          isEnded: false,
          isSeeking: false,
          isVideoLoading: false,
          isRecoveryActive: false,
          inFlight: false,
          foregroundReady: true,
        })
      ).toBe(false);
    }

    expect(
      planBackupProbeWarmup({
        ...idle,
        now,
        stablePlaybackStartedAt: clock,
        forwardBufferSeconds: 2.5,
        recentRebufferCount: 2,
      })
    ).toEqual({ start: true, reason: 'urgent' });
  });

  it('does not probe over a pause, a seek, or the last seconds of runway', () => {
    expect(
      planBackupProbeWarmup({
        ...idle,
        isPaused: true,
        recentRebufferCount: 3,
      }).start
    ).toBe(false);
    expect(
      planBackupProbeWarmup({
        ...idle,
        isSeeking: true,
        recentRebufferCount: 3,
      }).start
    ).toBe(false);
    expect(
      planBackupProbeWarmup({
        ...idle,
        forwardBufferSeconds: 2,
        recentRebufferCount: 3,
      }).start
    ).toBe(false);
    expect(
      shouldAbortBackupProbe({
        forwardBufferSeconds: 1,
        playbackRate: 1,
        isPaused: false,
        isSeeking: false,
        isEnded: false,
        hidden: false,
        isVideoLoading: false,
      })
    ).toBe(true);
  });

  it('does not treat a finished-but-slow probe as proof the line can keep up', () => {
    expect(
      browserProbeSustainsPlayback({
        loadSpeed: '200.0 KB/s',
        playbackBitrateBps: 5_000_000,
      })
    ).toBe(false);
    expect(
      browserProbeSustainsPlayback({
        loadSpeed: '900.0 KB/s',
        playbackBitrateBps: 5_000_000,
      })
    ).toBe(true);
    expect(
      browserProbeSustainsPlayback({
        loadSpeed: '速度未测得',
        browserSpeedUnmeasured: true,
        playbackBitrateBps: 5_000_000,
      })
    ).toBe(true);
  });
});
