import {
  classifyVideoSeekedOwnership,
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

describe('media timeline collapse (鬼谜东宫 iPad)', () => {
  it('detects readyState 0 + null duration as a collapsed timeline', () => {
    expect(isCollapsedMediaTimeline({ readyState: 0, duration: null })).toBe(
      true
    );
  });

  it('keeps the remembered playhead when live media reports 0', () => {
    // Export session 0a38d627: heartbeat at 2315.04, then R0 with currentTime 0.
    expect(
      resolveRememberedPlayhead({
        liveCurrentTime: 0,
        rememberedPlayhead: 2315.04,
      })
    ).toBeCloseTo(2315.04, 5);
  });

  it('does not restart-load from 0 after a healthy mid-episode playhead', () => {
    const startPosition = resolveHlsRestartLoadPosition({
      liveCurrentTime: 0,
      rememberedPlayhead: 2315.04,
    });

    expect(startPosition).toBeGreaterThan(2300);
  });

  it('still uses the live playhead when it looks like mid-playback', () => {
    expect(
      resolveHlsRestartLoadPosition({
        liveCurrentTime: 120.5,
        rememberedPlayhead: 118,
      })
    ).toBeCloseTo(119.5, 5);
  });

  it('does not let a collapsed scrub (live 0) wipe a mid-episode remembered playhead', () => {
    // User dragged the bar while media was dead; seeking reported 0:00.
    const kept = resolveRememberedPlayhead({
      liveCurrentTime: 0,
      rememberedPlayhead: 2315.04,
    });
    expect(kept).toBeCloseTo(2315.04, 5);
  });
});

describe('getHlsRecoveryPlan', () => {
  it('nudges playback first when a non-fatal stall happens', () => {
    expect(
      getHlsRecoveryPlan({
        fatal: false,
        errorType: 'mediaError',
        errorDetails: 'bufferStalledError',
        playbackMode: 'direct',
        stallCount: 1,
        networkRecoveryAttempts: 0,
        mediaRecoveryAttempts: 0,
        hasAlternativeSource: true,
      })
    ).toEqual({
      action: 'nudge-playback',
      reason: '缓冲停滞，尝试微调播放位置恢复',
    });
  });

  it('escalates repeated direct stalls to source switching', () => {
    expect(
      getHlsRecoveryPlan({
        fatal: false,
        errorType: 'mediaError',
        errorDetails: 'bufferStalledError',
        playbackMode: 'direct',
        stallCount: 2,
        stallWindowCount: 5,
        networkRecoveryAttempts: 1,
        mediaRecoveryAttempts: 1,
        hasAlternativeSource: true,
      })
    ).toEqual({
      action: 'switch-source',
      reason: '当前线路持续卡顿，切换到其他播放源',
    });
  });

  it('destroys hls when repeated stalls have no alternative source', () => {
    expect(
      getHlsRecoveryPlan({
        fatal: false,
        errorType: 'mediaError',
        errorDetails: 'waitingTimeout',
        playbackMode: 'direct',
        stallCount: 2,
        stallWindowCount: 5,
        networkRecoveryAttempts: 1,
        mediaRecoveryAttempts: 1,
        hasAlternativeSource: false,
      })
    ).toEqual({
      action: 'destroy',
      reason: '当前线路持续卡顿且无可用候选源，停止当前 HLS 实例',
    });
  });

  it('restarts load before giving up on repeated network errors', () => {
    expect(
      getHlsRecoveryPlan({
        fatal: true,
        errorType: 'networkError',
        errorDetails: 'fragLoadError',
        playbackMode: 'direct',
        stallCount: 0,
        stallWindowCount: 0,
        networkRecoveryAttempts: 0,
        mediaRecoveryAttempts: 0,
        hasAlternativeSource: false,
      })
    ).toEqual({
      action: 'restart-load',
      reason: '致命网络错误，重新拉取分片',
    });
  });

  it('switches source immediately when a manifest fails before playback starts', () => {
    expect(
      getHlsRecoveryPlan({
        fatal: true,
        errorType: 'networkError',
        errorDetails: 'manifestLoadError',
        playbackMode: 'direct',
        stallCount: 0,
        stallWindowCount: 0,
        networkRecoveryAttempts: 0,
        mediaRecoveryAttempts: 0,
        hasAlternativeSource: true,
        hasStartedPlayback: false,
        currentTimeSeconds: 0,
        readyState: 0,
      })
    ).toEqual({
      action: 'switch-source',
      reason: '当前线路起播失败，切换到其他播放源',
    });
  });

  it('switches source immediately when a manifest times out before playback starts', () => {
    expect(
      getHlsRecoveryPlan({
        fatal: true,
        errorType: 'networkError',
        errorDetails: 'manifestLoadTimeOut',
        playbackMode: 'direct',
        stallCount: 0,
        stallWindowCount: 0,
        networkRecoveryAttempts: 0,
        mediaRecoveryAttempts: 0,
        hasAlternativeSource: true,
        hasStartedPlayback: false,
        currentTimeSeconds: 0,
        readyState: 0,
      })
    ).toEqual({
      action: 'switch-source',
      reason: '当前线路起播失败，切换到其他播放源',
    });
  });

  it('does not switch source for startup manifest failure when no alternative source exists', () => {
    expect(
      getHlsRecoveryPlan({
        fatal: true,
        errorType: 'networkError',
        errorDetails: 'manifestLoadError',
        playbackMode: 'direct',
        stallCount: 0,
        stallWindowCount: 0,
        networkRecoveryAttempts: 0,
        mediaRecoveryAttempts: 0,
        hasAlternativeSource: false,
        hasStartedPlayback: false,
        currentTimeSeconds: 0,
        readyState: 0,
      })
    ).toEqual({
      action: 'restart-load',
      reason: '致命网络错误，重新拉取分片',
    });
  });

  it('restarts load for fatal manifest errors after playback has started', () => {
    expect(
      getHlsRecoveryPlan({
        fatal: true,
        errorType: 'networkError',
        errorDetails: 'manifestLoadError',
        playbackMode: 'direct',
        stallCount: 0,
        stallWindowCount: 0,
        networkRecoveryAttempts: 0,
        mediaRecoveryAttempts: 0,
        hasAlternativeSource: true,
        hasStartedPlayback: true,
        currentTimeSeconds: 120,
        readyState: 4,
      })
    ).toEqual({
      action: 'restart-load',
      reason: '致命网络错误，重新拉取分片',
    });
  });

  it('escalates repeated network errors to source switching', () => {
    expect(
      getHlsRecoveryPlan({
        fatal: false,
        errorType: 'networkError',
        errorDetails: 'fragLoadTimeOut',
        playbackMode: 'direct',
        stallCount: 0,
        stallWindowCount: 0,
        networkRecoveryAttempts: 2,
        mediaRecoveryAttempts: 0,
        hasAlternativeSource: true,
      })
    ).toEqual({
      action: 'switch-source',
      reason: '网络错误重复发生，切换到其他播放源',
    });
  });
});

describe('getHlsRecoveryProgressUpdate', () => {
  it('does not mark playback healthy on tiny progress after a stall', () => {
    expect(
      getHlsRecoveryProgressUpdate({
        currentTime: 100.2,
        now: 10_000,
        lastProgressTime: 100,
        lastProgressAt: 9_500,
        healthyWindowStartedAt: 9_500,
        healthyWindowStartedTime: 100,
        hasActiveStallWindow: true,
      })
    ).toEqual({
      healthy: false,
      lastProgressTime: 100.2,
      lastProgressAt: 10_000,
      healthyWindowStartedAt: 9_500,
      healthyWindowStartedTime: 100,
    });
  });

  it('marks playback healthy only after sustained time progression', () => {
    expect(
      getHlsRecoveryProgressUpdate({
        currentTime: 101.7,
        now: 17_500,
        lastProgressTime: 100.8,
        lastProgressAt: 14_000,
        healthyWindowStartedAt: 10_000,
        healthyWindowStartedTime: 100,
        hasActiveStallWindow: true,
      })
    ).toEqual({
      healthy: true,
      lastProgressTime: 101.7,
      lastProgressAt: 17_500,
      healthyWindowStartedAt: 17_500,
      healthyWindowStartedTime: 101.7,
    });
  });

  it('marks playback healthy when playback clearly advances after an expired window', () => {
    expect(
      getHlsRecoveryProgressUpdate({
        currentTime: 120.6,
        now: 30_000,
        lastProgressTime: 120,
        lastProgressAt: 12_000,
        healthyWindowStartedAt: 10_000,
        healthyWindowStartedTime: 119.8,
        hasActiveStallWindow: true,
      }).healthy
    ).toBe(true);
  });

  it('continues emitting Tick 2+ healthy updates while Session recovery is still active even if local stall window cleared', () => {
    const tick2 = getHlsRecoveryProgressUpdate({
      currentTime: 105.6,
      now: 15_000,
      lastProgressTime: 105.0,
      lastProgressAt: 14_400,
      healthyWindowStartedAt: 14_000,
      healthyWindowStartedTime: 104.5,
      hasActiveStallWindow: false,
      hasActiveSessionRecovery: true,
    });
    expect(tick2.healthy).toBe(true);

    expect(
      shouldResetHlsStallWindowAfterProgress({
        healthy: true,
        sessionStallEpisodeEnded: false,
        hasActiveSessionRecovery: true,
      })
    ).toBe(false);
    expect(
      shouldResetHlsStallWindowAfterProgress({
        healthy: true,
        sessionStallEpisodeEnded: true,
        hasActiveSessionRecovery: true,
      })
    ).toBe(true);
  });
});

describe('shouldTriggerHlsWaitingRecovery', () => {
  const baseInput = {
    timerSessionId: 3,
    currentSessionId: 3,
    timerPlaybackUrl: 'https://media.example.com/show/index.m3u8',
    currentPlaybackUrl: 'https://media.example.com/show/index.m3u8',
    isSameVideoElement: true,
    isEnded: false,
    isUserPaused: false,
    isSeeking: false,
    nowMs: 20_000,
    manualInteractionUntilMs: 0,
    seekBufferGraceUntilMs: 0,
  };

  it('allows recovery for a current stalled session without user interaction guards', () => {
    expect(shouldTriggerHlsWaitingRecovery(baseInput)).toEqual({
      shouldTrigger: true,
    });
  });

  it('ignores waiting timers from an expired playback session', () => {
    expect(
      shouldTriggerHlsWaitingRecovery({
        ...baseInput,
        timerSessionId: 2,
      })
    ).toEqual({
      shouldTrigger: false,
      reason: 'stale-session',
    });
  });

  it('ignores waiting timers after the playback url has changed', () => {
    expect(
      shouldTriggerHlsWaitingRecovery({
        ...baseInput,
        currentPlaybackUrl: 'https://media.example.com/show/next.m3u8',
      })
    ).toEqual({
      shouldTrigger: false,
      reason: 'stale-url',
    });
  });

  it('ignores waiting recovery while the user has paused playback', () => {
    expect(
      shouldTriggerHlsWaitingRecovery({
        ...baseInput,
        isUserPaused: true,
      })
    ).toEqual({
      shouldTrigger: false,
      reason: 'user-paused',
    });
  });

  it('ignores waiting recovery while the user is seeking', () => {
    expect(
      shouldTriggerHlsWaitingRecovery({
        ...baseInput,
        isSeeking: true,
      })
    ).toEqual({
      shouldTrigger: false,
      reason: 'user-seeking',
    });
  });

  it('ignores waiting recovery during the manual interaction grace window', () => {
    expect(
      shouldTriggerHlsWaitingRecovery({
        ...baseInput,
        manualInteractionUntilMs: 25_000,
      })
    ).toEqual({
      shouldTrigger: false,
      reason: 'manual-interaction-grace',
    });
  });

  it('ignores waiting recovery during the post-seek buffering grace window', () => {
    expect(
      shouldTriggerHlsWaitingRecovery({
        ...baseInput,
        seekBufferGraceUntilMs: 25_000,
      })
    ).toEqual({
      shouldTrigger: false,
      reason: 'seek-buffer-grace',
    });
  });

  it('ignores waiting recovery when the video element has been replaced', () => {
    expect(
      shouldTriggerHlsWaitingRecovery({
        ...baseInput,
        isSameVideoElement: false,
      })
    ).toEqual({
      shouldTrigger: false,
      reason: 'stale-video',
    });
  });

  it('ignores waiting recovery after playback has ended', () => {
    expect(
      shouldTriggerHlsWaitingRecovery({
        ...baseInput,
        isEnded: true,
      })
    ).toEqual({
      shouldTrigger: false,
      reason: 'ended',
    });
  });
});

describe('getHlsRecoveryGuardPlaybackUrl', () => {
  it('prefers the logical HLS playback url over a MediaSource blob url', () => {
    expect(
      getHlsRecoveryGuardPlaybackUrl({
        videoCurrentSrc: 'blob:https://app.example.com/session-id',
        playbackUrl: 'https://media.example.com/show/index.m3u8',
        fallbackUrl: 'https://media.example.com/show/fallback.m3u8',
      })
    ).toBe('https://media.example.com/show/index.m3u8');
  });

  it('uses fallback url before the video currentSrc', () => {
    expect(
      getHlsRecoveryGuardPlaybackUrl({
        videoCurrentSrc: 'blob:https://app.example.com/session-id',
        playbackUrl: '',
        fallbackUrl: 'https://media.example.com/show/index.m3u8',
      })
    ).toBe('https://media.example.com/show/index.m3u8');
  });

  it('falls back to currentSrc when no logical playback url is available', () => {
    expect(
      getHlsRecoveryGuardPlaybackUrl({
        videoCurrentSrc: 'https://media.example.com/video.mp4',
        playbackUrl: '',
        fallbackUrl: '',
      })
    ).toBe('https://media.example.com/video.mp4');
  });
});

describe('resolveHlsRecoveryIsSeeking', () => {
  it('returns false in session mode when videoSeeking is true from a residual system seek while sessionPlaybackIntent is playing', () => {
    expect(
      resolveHlsRecoveryIsSeeking({
        authorityMode: 'session',
        sessionPlaybackIntent: 'playing',
        legacyIsSeeking: true,
        videoSeeking: true,
        fatal: false,
      })
    ).toBe(false);

    expect(
      resolveHlsRecoveryIsSeeking({
        authorityMode: 'session',
        sessionPlaybackIntent: 'playing',
        legacyIsSeeking: false,
        videoSeeking: true,
      })
    ).toBe(false);
  });

  it('ignores raw videoSeeking in session mode for user-paused and seek-settled intents', () => {
    expect(
      resolveHlsRecoveryIsSeeking({
        authorityMode: 'session',
        sessionPlaybackIntent: 'user-paused',
        legacyIsSeeking: true,
        videoSeeking: true,
      })
    ).toBe(false);

    expect(
      resolveHlsRecoveryIsSeeking({
        authorityMode: 'session',
        sessionPlaybackIntent: 'seek-settled',
        legacyIsSeeking: true,
        videoSeeking: true,
      })
    ).toBe(false);
  });

  it('returns true in session mode when sessionPlaybackIntent is seeking during an active user drag', () => {
    expect(
      resolveHlsRecoveryIsSeeking({
        authorityMode: 'session',
        sessionPlaybackIntent: 'seeking',
        legacyIsSeeking: false,
        videoSeeking: false,
      })
    ).toBe(true);

    expect(
      resolveHlsRecoveryIsSeeking({
        authorityMode: 'session',
        sessionPlaybackIntent: 'seeking',
        legacyIsSeeking: false,
        videoSeeking: true,
        fatal: false,
      })
    ).toBe(true);
  });

  it('allows fatal errors in session mode to reach PlaybackSession intent gating even while seeking', () => {
    expect(
      resolveHlsRecoveryIsSeeking({
        authorityMode: 'session',
        sessionPlaybackIntent: 'seeking',
        legacyIsSeeking: true,
        videoSeeking: true,
        fatal: true,
      })
    ).toBe(false);
  });

  it('preserves legacy legacyIsSeeking || videoSeeking behavior in legacy mode', () => {
    expect(
      resolveHlsRecoveryIsSeeking({
        authorityMode: 'legacy',
        sessionPlaybackIntent: 'playing',
        legacyIsSeeking: false,
        videoSeeking: true,
      })
    ).toBe(true);

    expect(
      resolveHlsRecoveryIsSeeking({
        authorityMode: 'legacy',
        sessionPlaybackIntent: 'playing',
        legacyIsSeeking: true,
        videoSeeking: false,
      })
    ).toBe(true);

    expect(
      resolveHlsRecoveryIsSeeking({
        authorityMode: 'legacy',
        sessionPlaybackIntent: 'seeking',
        legacyIsSeeking: false,
        videoSeeking: false,
      })
    ).toBe(false);

    expect(
      resolveHlsRecoveryIsSeeking({
        authorityMode: 'legacy',
        sessionPlaybackIntent: 'playing',
        legacyIsSeeking: false,
        videoSeeking: true,
        fatal: true,
      })
    ).toBe(true);
  });
});

describe('classifyVideoSeekedOwnership', () => {
  it('classifies an active in-flight system seek as system-in-flight', () => {
    expect(
      classifyVideoSeekedOwnership({
        systemSeekInFlight: true,
        systemSeekResidual: false,
        initialHlsSeek: false,
      })
    ).toBe('system-in-flight');

    expect(
      classifyVideoSeekedOwnership({
        systemSeekInFlight: true,
        systemSeekResidual: true,
        initialHlsSeek: true,
      })
    ).toBe('system-in-flight');
  });

  it('classifies a late seeked event after a recovery seek timeout as system-residual rather than user', () => {
    expect(
      classifyVideoSeekedOwnership({
        systemSeekInFlight: false,
        systemSeekResidual: true,
        initialHlsSeek: false,
      })
    ).toBe('system-residual');

    expect(
      classifyVideoSeekedOwnership({
        systemSeekInFlight: false,
        systemSeekResidual: true,
        initialHlsSeek: true,
      })
    ).toBe('system-residual');
  });

  it('classifies an initial HLS startPosition seek as initial-hls', () => {
    expect(
      classifyVideoSeekedOwnership({
        systemSeekInFlight: false,
        systemSeekResidual: false,
        initialHlsSeek: true,
      })
    ).toBe('initial-hls');
  });

  it('classifies a genuine user seek as user when no system or initial seek flags are active', () => {
    expect(
      classifyVideoSeekedOwnership({
        systemSeekInFlight: false,
        systemSeekResidual: false,
        initialHlsSeek: false,
      })
    ).toBe('user');
  });
});
