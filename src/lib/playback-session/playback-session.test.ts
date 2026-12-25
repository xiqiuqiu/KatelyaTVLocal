import { analyzeM3U8AdCandidates } from '@/lib/hls-ad-filter';
import { toHlsAdSkipWindows } from '@/lib/hls-ad-skip';
import {
  allowsAutomaticEffect,
  createInitialPlaybackSessionState,
  DEFAULT_SEEK_SETTLED_AD_SKIP_GUARD_MS,
  reducePlaybackSession,
} from '@/lib/playback-session';
import type { SearchResult, SourceStatus } from '@/lib/types';

function createSource(
  source: string,
  id: string,
  episodes: string[] = [1, 2, 3].map((n) => `${source}-${id}/ep-${n}.m3u8`)
): SearchResult {
  return {
    id,
    source,
    title: `${source}-${id}`,
    year: '2026',
    poster: '',
    episodes,
    source_name: source,
  };
}

function loadSources({
  sourceStatuses = new Map<string, SourceStatus>(),
  sourceScores = new Map<string, { score: number }>(),
  recoveredSourceKeys = new Set<string>(),
  currentEpisodeIndex = 2,
  measuredVideoInfo,
}: {
  sourceStatuses?: Map<string, SourceStatus>;
  sourceScores?: Map<string, { score: number }>;
  recoveredSourceKeys?: Set<string>;
  currentEpisodeIndex?: number;
  measuredVideoInfo?: Map<
    string,
    {
      quality: string;
      loadSpeed: string;
      pingTime: number;
      speedSource?: 'backend' | 'browser' | 'feedback' | 'none';
      speedPending?: boolean;
      hasError?: boolean;
    }
  >;
} = {}) {
  const sources = [
    createSource('current', '1'),
    createSource('short', '2', ['ep-1.m3u8']),
    createSource('bad', '3'),
    createSource('spare', '4'),
    createSource('direct', '5'),
  ];
  const initial = createInitialPlaybackSessionState();

  return reducePlaybackSession(initial, {
    type: 'sources.loaded',
    sources,
    currentSourceKey: 'current-1',
    currentEpisodeIndex,
    sourceStatuses,
    sourceScores,
    recoveredSourceKeys,
    measuredVideoInfo,
  }).state;
}

describe('Playback Session Intent gate', () => {
  it('freezes automatic effects after explicit pause until play', () => {
    const paused = reducePlaybackSession(loadSources(), {
      type: 'user.pause',
    }).state;

    expect(paused.playbackIntent).toBe('user-paused');
    expect(allowsAutomaticEffect(paused, 'ad-skip', 10_000)).toBe(false);
    expect(allowsAutomaticEffect(paused, 'same-source-recovery', 10_000)).toBe(
      false
    );
    expect(allowsAutomaticEffect(paused, 'auto-source-switch', 10_000)).toBe(
      false
    );

    const afterWaiting = reducePlaybackSession(paused, {
      type: 'video.waiting',
      nowMs: 10_000,
      snapshot: { currentTime: 438.123 },
    });
    expect(afterWaiting.effects).toEqual([
      {
        type: 'emitDebugEvent',
        eventType: 'intent.gate.denied',
        message: 'Automatic effect gated by Playback Intent',
        details: {
          deniedBy: 'user-paused',
          kind: 'same-source-recovery',
        },
      },
    ]);
    expect(afterWaiting.state.playbackIntent).toBe('user-paused');

    const afterFatal = reducePlaybackSession(paused, {
      type: 'recovery.runtimeEvidence',
      nowMs: 10_000,
      snapshot: { currentTime: 438.123 },
      evidence: {
        platform: 'hlsjs',
        stallCandidate: true,
        hardFailure: true,
        hls: { stallCount: 1, fatal: true },
      },
    });
    expect(afterFatal.effects).toEqual([
      {
        type: 'showInPlayerFailure',
        reason: 'source-unavailable-paused',
        actions: ['retry', 'switch-source', 'leave'],
      },
      expect.objectContaining({
        type: 'emitDebugEvent',
        eventType: 'intent.gate.denied',
        details: expect.objectContaining({ deniedBy: 'user-paused' }),
      }),
    ]);

    const afterPlay = reducePlaybackSession(paused, {
      type: 'user.play',
    }).state;
    expect(afterPlay.playbackIntent).toBe('playing');
    expect(allowsAutomaticEffect(afterPlay, 'auto-source-switch', 10_000)).toBe(
      true
    );
  });

  it('does not treat ambiguous media pause snapshots as user pause intent', () => {
    const playing = loadSources();
    expect(playing.playbackIntent).toBe('playing');

    const afterMediaPauseShape = reducePlaybackSession(playing, {
      type: 'video.waiting',
      nowMs: 10_000,
      snapshot: {
        currentTime: 12,
        paused: true,
        readyState: 4,
      },
    });

    expect(afterMediaPauseShape.state.playbackIntent).toBe('playing');
  });

  it('freezes all automatic effects while seeking', () => {
    const seeking = reducePlaybackSession(loadSources(), {
      type: 'user.seekStarted',
      nowMs: 10_000,
    }).state;

    expect(seeking.playbackIntent).toBe('seeking');
    expect(allowsAutomaticEffect(seeking, 'ad-skip', 10_100)).toBe(false);
    expect(allowsAutomaticEffect(seeking, 'same-source-recovery', 10_100)).toBe(
      false
    );
    expect(allowsAutomaticEffect(seeking, 'auto-source-switch', 10_100)).toBe(
      false
    );

    const afterStall = reducePlaybackSession(seeking, {
      type: 'video.stalled',
      nowMs: 10_100,
      snapshot: { currentTime: 50 },
    });
    expect(afterStall.effects).toEqual([
      expect.objectContaining({
        type: 'emitDebugEvent',
        eventType: 'intent.gate.denied',
      }),
    ]);
  });

  it('applies seek-settled protection windows per Intent contract', () => {
    const seeking = reducePlaybackSession(loadSources(), {
      type: 'user.seekStarted',
      nowMs: 10_000,
    }).state;
    const settled = reducePlaybackSession(seeking, {
      type: 'user.seekSettled',
      nowMs: 10_500,
    }).state;

    expect(settled.playbackIntent).toBe('seek-settled');

    // Within S1/S2 window (~4s): all auto effects denied
    expect(allowsAutomaticEffect(settled, 'ad-skip', 13_000)).toBe(false);
    expect(allowsAutomaticEffect(settled, 'same-source-recovery', 13_000)).toBe(
      false
    );
    expect(allowsAutomaticEffect(settled, 'auto-source-switch', 13_000)).toBe(
      false
    );

    // After S1/S2 window but still inside S3 window (≥10s): only auto switch denied
    expect(allowsAutomaticEffect(settled, 'ad-skip', 15_000)).toBe(true);
    expect(allowsAutomaticEffect(settled, 'same-source-recovery', 15_000)).toBe(
      true
    );
    expect(allowsAutomaticEffect(settled, 'auto-source-switch', 15_000)).toBe(
      false
    );

    // After S3 window: all allowed while still seek-settled
    expect(allowsAutomaticEffect(settled, 'auto-source-switch', 21_000)).toBe(
      true
    );
    expect(settled.playbackIntent).toBe('seek-settled');
  });

  it('treats manual source and episode switches as implied play with settle', () => {
    const paused = reducePlaybackSession(loadSources(), {
      type: 'user.pause',
    }).state;

    const afterSource = reducePlaybackSession(paused, {
      type: 'user.switchSource',
      sourceKey: 'direct-5',
      nowMs: 10_000,
    }).state;

    expect(afterSource.playbackIntent).toBe('playing');
    expect(afterSource.currentSourceKey).toBe('direct-5');
    expect(
      allowsAutomaticEffect(afterSource, 'auto-source-switch', 10_500)
    ).toBe(false);
    expect(
      allowsAutomaticEffect(afterSource, 'auto-source-switch', 12_100)
    ).toBe(true);

    const afterEpisode = reducePlaybackSession(paused, {
      type: 'user.switchEpisode',
      episodeIndex: 1,
      nowMs: 20_000,
    }).state;

    expect(afterEpisode.playbackIntent).toBe('playing');
    expect(afterEpisode.currentEpisodeIndex).toBe(1);
    expect(allowsAutomaticEffect(afterEpisode, 'ad-skip', 20_500)).toBe(false);
    expect(allowsAutomaticEffect(afterEpisode, 'ad-skip', 22_100)).toBe(true);
  });

  it.each([
    {
      label: 'source',
      event: {
        type: 'user.switchSource' as const,
        sourceKey: 'direct-5',
        nowMs: 20_000,
      },
    },
    {
      label: 'episode',
      event: {
        type: 'user.switchEpisode' as const,
        episodeIndex: 1,
        nowMs: 20_000,
      },
    },
  ])(
    'clears stale recovery state after a manual $label switch',
    ({ event }) => {
      const recovering = {
        ...loadSources(),
        recoveryStage: 'R2' as const,
        stallEpisodeActive: true,
        r0EnteredAtMs: 10_000,
        r1AttemptCount: 1,
        r2AttemptCount: 1,
        recoveryInFlight: 'R2' as const,
        recoveryResumeTime: 132,
        pendingResumeTime: 132,
        recoverableAutoSourceSwitch: {
          previousSourceKey: 'current-1',
          currentSourceKey: 'direct-5',
          switchedAtMs: 10_000,
        },
      };

      const result = reducePlaybackSession(recovering, event).state;

      expect(result).toMatchObject({
        recoveryStage: 'idle',
        stallEpisodeActive: false,
        r0EnteredAtMs: null,
        r1AttemptCount: 0,
        r2AttemptCount: 0,
        recoveryInFlight: null,
        recoveryResumeTime: null,
        pendingResumeTime: null,
        recoverableAutoSourceSwitch: null,
      });
    }
  );

  it('keeps user-paused freeze across seek until play or implied-play', () => {
    const paused = reducePlaybackSession(loadSources(), {
      type: 'user.pause',
    }).state;
    const seeking = reducePlaybackSession(paused, {
      type: 'user.seekStarted',
      nowMs: 10_000,
    }).state;
    const settled = reducePlaybackSession(seeking, {
      type: 'user.seekSettled',
      nowMs: 10_500,
    }).state;

    expect(settled.playbackIntent).toBe('user-paused');
    expect(allowsAutomaticEffect(settled, 'auto-source-switch', 30_000)).toBe(
      false
    );
  });
});

describe('Playback Session automatic recovery', () => {
  function loadPlayableAlts(overrides: Parameters<typeof loadSources>[0] = {}) {
    return loadSources({
      sourceStatuses: new Map<string, SourceStatus>([
        ['bad-3', { kind: 'unavailable' }],
        ['spare-4', { kind: 'unavailable' }],
        ['direct-5', { kind: 'direct' }],
      ]),
      sourceScores: new Map([
        ['spare-4', { score: 99 }],
        ['direct-5', { score: 10 }],
      ]),
      ...overrides,
    });
  }

  it('enters R0 observe on soft stall without privately escalating to R3', () => {
    const state = loadPlayableAlts();

    const result = reducePlaybackSession(state, {
      type: 'video.waiting',
      nowMs: 10_000,
      snapshot: { currentTime: 438.123 },
    });

    expect(result.state.recoveryStage).toBe('R0');
    expect(result.state.stallEpisodeActive).toBe(true);
    expect(
      result.effects.some((effect) => effect.type === 'switchSource')
    ).toBe(false);
  });

  it('escalates R0 → R1 same-source recover after soft observe window', () => {
    const r0 = reducePlaybackSession(loadPlayableAlts(), {
      type: 'video.waiting',
      nowMs: 10_000,
      snapshot: { currentTime: 438.123 },
    }).state;

    const result = reducePlaybackSession(r0, {
      type: 'video.waiting',
      nowMs: 12_600,
      snapshot: { currentTime: 438.123 },
    });

    expect(result.state.recoveryStage).toBe('R1');
    expect(result.state.recoveryInFlight).toBe('R1');
    expect(result.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'sameSourceRecover',
          stage: 'R1',
        }),
      ])
    );
    expect(
      result.effects.some((effect) => effect.type === 'switchSource')
    ).toBe(false);
  });

  it('uses restart-load with remembered playhead when media timeline collapsed', () => {
    // 鬼谜东宫 iPad: R0 arrived with currentTime 0 / duration null / readyState 0
    // while the session still knew the mid-episode playhead (~2315).
    const r0 = reducePlaybackSession(loadPlayableAlts(), {
      type: 'video.waiting',
      nowMs: 10_000,
      snapshot: {
        currentTime: 2315.04,
        duration: null,
        readyState: 0,
      },
    }).state;

    const result = reducePlaybackSession(r0, {
      type: 'video.waiting',
      nowMs: 12_600,
      snapshot: {
        currentTime: 2315.04,
        duration: null,
        readyState: 0,
      },
    });

    expect(result.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'sameSourceRecover',
          stage: 'R1',
          action: 'restart-load',
          targetTime: 2315.04,
        }),
      ])
    );
  });

  it('escalates to R2 escape when playhead is inside a known fault interval', () => {
    const withBadPoint = {
      ...loadPlayableAlts(),
      badPoints: [
        {
          sourceKey: 'current-1',
          timeSeconds: 438.12,
          hitCount: 1,
          updatedAtMs: 9_000,
        },
      ],
    };

    const r0 = reducePlaybackSession(withBadPoint, {
      type: 'video.waiting',
      nowMs: 10_000,
      snapshot: { currentTime: 438.123 },
    }).state;

    const result = reducePlaybackSession(r0, {
      type: 'video.waiting',
      nowMs: 12_600,
      snapshot: { currentTime: 438.123 },
    });

    expect(result.state.recoveryStage).toBe('R2');
    expect(result.state.recoveryResumeTime).toBeGreaterThan(438.123);
    expect(result.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'sameSourceRecover',
          stage: 'R2',
          action: 'escape-bad-point',
        }),
      ])
    );
    expect(
      result.effects.some((effect) => effect.type === 'applyRecoveryResume')
    ).toBe(false);
  });

  it('keeps Recovery Resume Time as Session authority and only applies via effects', () => {
    const withBadPoint = {
      ...loadPlayableAlts(),
      badPoints: [
        {
          sourceKey: 'current-1',
          timeSeconds: 100,
          hitCount: 2,
          updatedAtMs: 9_000,
        },
      ],
    };
    const r0 = reducePlaybackSession(withBadPoint, {
      type: 'video.waiting',
      nowMs: 10_000,
      snapshot: { currentTime: 100 },
    }).state;
    const escaped = reducePlaybackSession(r0, {
      type: 'video.waiting',
      nowMs: 12_600,
      snapshot: { currentTime: 100 },
    });

    expect(escaped.state.recoveryResumeTime).toBe(
      escaped.state.pendingResumeTime
    );
    expect(escaped.state.recoveryResumeTime).toBeGreaterThan(100);
    const escapeEffect = escaped.effects.find(
      (effect) =>
        effect.type === 'sameSourceRecover' &&
        effect.action === 'escape-bad-point'
    ) as { targetTime: number | null };
    expect(escapeEffect.targetTime).toBe(escaped.state.recoveryResumeTime);
  });

  it('cancels recovery without erasing bad points', () => {
    const withBadPoint = {
      ...loadPlayableAlts(),
      badPoints: [
        {
          sourceKey: 'current-1',
          timeSeconds: 50,
          hitCount: 1,
          updatedAtMs: 1_000,
        },
      ],
    };
    const r0 = reducePlaybackSession(withBadPoint, {
      type: 'video.waiting',
      nowMs: 10_000,
      snapshot: { currentTime: 50 },
    }).state;

    const cancelled = reducePlaybackSession(r0, { type: 'recovery.cancel' });

    expect(cancelled.state.recoveryStage).toBe('idle');
    expect(cancelled.state.stallEpisodeActive).toBe(false);
    expect(cancelled.state.badPoints).toEqual(withBadPoint.badPoints);
  });

  it('scopes bad points by contentKey+episodeIndex; episode change hides prior scope', () => {
    const initial = reducePlaybackSession(createInitialPlaybackSessionState(), {
      type: 'sources.loaded',
      sources: [createSource('current', '1')],
      currentSourceKey: 'current-1',
      currentEpisodeIndex: 0,
      contentKey: 'title-a',
    }).state;

    const withPoint = {
      ...initial,
      badPoints: [
        {
          sourceKey: 'current-1',
          timeSeconds: 40,
          hitCount: 1,
          updatedAtMs: 1_000,
        },
      ],
    };

    const nextEpisode = reducePlaybackSession(withPoint, {
      type: 'user.switchEpisode',
      episodeIndex: 1,
      nowMs: 20_000,
    }).state;

    expect(nextEpisode.badPoints).toEqual([]);
    expect(nextEpisode.badPointsByScope.get('title-a::0')).toEqual(
      withPoint.badPoints
    );

    const back = reducePlaybackSession(nextEpisode, {
      type: 'user.switchEpisode',
      episodeIndex: 0,
      nowMs: 30_000,
    }).state;
    expect(back.badPoints).toEqual(withPoint.badPoints);
  });

  it('switches via R3 hard-failure path using Availability + Session attempted', () => {
    const state = loadPlayableAlts();

    const result = reducePlaybackSession(state, {
      type: 'video.error',
      nowMs: 10_000,
      snapshot: { currentTime: 438.123 },
      errorCode: 3,
    });

    expect(result.effects).toEqual(
      expect.arrayContaining([
        {
          type: 'switchSource',
          sourceKey: 'direct-5',
          source: state.sources[4],
          episodeIndex: 2,
          resumeTime: 436.62,
          reason: 'auto-recovery',
        },
      ])
    );
    expect(result.state.recoveryStage).toBe('R3');
    expect(result.state.recoveryResumeTime).toBe(436.62);
    expect(result.state.recoveredSourceKeys.has('current-1')).toBe(true);
    expect(result.state.recoveredSourceKeys.has('direct-5')).toBe(true);
  });

  it('does not switch while user paused', () => {
    const state = reducePlaybackSession(loadSources(), {
      type: 'user.pause',
    }).state;

    const result = reducePlaybackSession(state, {
      type: 'video.waiting',
      nowMs: 10_000,
      snapshot: { currentTime: 438.123 },
    });

    expect(result.effects).toEqual([
      expect.objectContaining({
        type: 'emitDebugEvent',
        eventType: 'intent.gate.denied',
      }),
    ]);
    expect(result.state.recoveryStage).toBe('idle');
  });

  it('does not switch during manual seek grace', () => {
    const state = reducePlaybackSession(loadSources(), {
      type: 'user.seekStarted',
      nowMs: 10_000,
    }).state;

    const result = reducePlaybackSession(state, {
      type: 'video.stalled',
      nowMs: 12_000,
      snapshot: { currentTime: 438.123 },
    });

    expect(result.effects).toEqual([
      expect.objectContaining({
        type: 'emitDebugEvent',
        eventType: 'intent.gate.denied',
      }),
    ]);
  });

  it('does not switch to a source without the current episode', () => {
    const state = loadSources({
      sourceStatuses: new Map<string, SourceStatus>([
        ['bad-3', { kind: 'unavailable' }],
        ['spare-4', { kind: 'unavailable' }],
        ['direct-5', { kind: 'unavailable' }],
      ]),
      sourceScores: new Map([['short-2', { score: 999 }]]),
    });

    const result = reducePlaybackSession(state, {
      type: 'video.error',
      nowMs: 10_000,
      snapshot: { currentTime: 438.123 },
      errorCode: 3,
    });

    expect(
      result.effects.filter((effect) => effect.type === 'switchSource')
    ).toEqual([]);
    expect(result.state.recoveryStage).toBe('exhausted');
  });

  it('selects a backend-rescued playable source via Availability, not status-kind alone', () => {
    const state = loadSources({
      sourceStatuses: new Map<string, SourceStatus>([
        ['bad-3', { kind: 'unavailable' }],
        ['spare-4', { kind: 'unavailable' }],
        [
          'direct-5',
          {
            kind: 'unavailable',
            reason: '该源近期在本机不可用',
            fromMemory: true,
          },
        ],
      ]),
      measuredVideoInfo: new Map([
        [
          'direct-5',
          {
            quality: '1080p',
            loadSpeed: '后端 2.4 MB/s · 280ms',
            pingTime: 280,
            speedSource: 'backend',
            speedPending: false,
          },
        ],
      ]),
    });

    const result = reducePlaybackSession(state, {
      type: 'video.error',
      nowMs: 10_000,
      snapshot: { currentTime: 438.123 },
    });

    expect(result.effects).toEqual(
      expect.arrayContaining([
        {
          type: 'switchSource',
          sourceKey: 'direct-5',
          source: state.sources[4],
          episodeIndex: 2,
          resumeTime: 436.62,
          reason: 'auto-recovery',
        },
      ])
    );
  });

  it('does not switch to an already recovered source', () => {
    const state = loadSources({
      recoveredSourceKeys: new Set(['direct-5']),
      sourceStatuses: new Map<string, SourceStatus>([
        ['bad-3', { kind: 'unavailable' }],
        ['spare-4', { kind: 'unavailable' }],
        ['direct-5', { kind: 'direct' }],
      ]),
      sourceScores: new Map([['direct-5', { score: 999 }]]),
    });

    const result = reducePlaybackSession(state, {
      type: 'video.error',
      nowMs: 10_000,
      snapshot: { currentTime: 438.123 },
    });

    expect(
      result.effects.filter((effect) => effect.type === 'switchSource')
    ).toEqual([]);
  });

  it('keeps the queued resume on a later R3 without recording connection failures as bad points', () => {
    const first = reducePlaybackSession(
      loadSources({
        sourceStatuses: new Map<string, SourceStatus>([
          ['direct-5', { kind: 'direct' }],
          ['spare-4', { kind: 'direct' }],
        ]),
        sourceScores: new Map([
          ['direct-5', { score: 10 }],
          ['spare-4', { score: 5 }],
        ]),
      }),
      {
        type: 'video.error',
        nowMs: 10_000,
        snapshot: { currentTime: 438.123 },
      }
    );

    expect(first.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'switchSource',
          resumeTime: 436.62,
        }),
      ])
    );
    expect(first.state.badPoints).toEqual([]);

    const afterSwitch = reducePlaybackSession(
      {
        ...first.state,
        currentSourceKey: 'direct-5',
        sourceChangeInFlight: false,
        recoveryStage: 'idle',
        stallEpisodeActive: false,
        recoveryInFlight: null,
      },
      {
        type: 'video.error',
        nowMs: 20_000,
        snapshot: { currentTime: 436.5 },
      }
    );

    expect(afterSwitch.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'switchSource',
          sourceKey: 'spare-4',
        }),
      ])
    );
    const switchEffect = afterSwitch.effects.find(
      (effect) => effect.type === 'switchSource'
    ) as { resumeTime: number | null };
    expect(switchEffect.resumeTime).toBe(436.62);
    expect(afterSwitch.state.badPoints).toEqual([]);
  });

  it('carries an R2 escape target across sources without extending its known fault interval', () => {
    const state = createInitialPlaybackSessionState({
      ...loadPlayableAlts(),
      recoveryResumeTime: 40,
      badPoints: [
        {
          sourceKey: 'current-1',
          timeSeconds: 33,
          escapeEndSeconds: 40,
          hitCount: 2,
          updatedAtMs: 1_000,
        },
      ],
    });
    const result = reducePlaybackSession(state, {
      type: 'video.error',
      nowMs: 10_000,
      snapshot: { currentTime: 0 },
    });
    expect(result.effects).toContainEqual(
      expect.objectContaining({ type: 'switchSource', resumeTime: 40 })
    );
    expect(result.state.badPoints).toBe(state.badPoints);
    expect(result.state.badPointsByScope).toBe(state.badPointsByScope);
  });

  it('ignores stale source change timeout attempts', () => {
    const state = reducePlaybackSession(loadSources(), {
      type: 'sourceChange.started',
      attemptId: 2,
      sourceKey: 'current-1',
    }).state;

    const result = reducePlaybackSession(state, {
      type: 'timer.sourceChangeTimeout',
      attemptId: 1,
      sourceKey: 'current-1',
      nowMs: 25_000,
      snapshot: { currentTime: 0 },
    });

    expect(result.effects).toEqual([]);
    expect(result.state).toBe(state);
  });

  it('switches to another usable source when the active source change times out', () => {
    const state = reducePlaybackSession(
      loadSources({
        sourceStatuses: new Map<string, SourceStatus>([
          ['bad-3', { kind: 'unavailable' }],
          ['spare-4', { kind: 'unavailable' }],
          ['direct-5', { kind: 'direct' }],
        ]),
        sourceScores: new Map([['direct-5', { score: 20 }]]),
      }),
      {
        type: 'sourceChange.started',
        attemptId: 2,
        sourceKey: 'current-1',
      }
    ).state;

    const result = reducePlaybackSession(state, {
      type: 'timer.sourceChangeTimeout',
      attemptId: 2,
      sourceKey: 'current-1',
      nowMs: 25_000,
      snapshot: { currentTime: 438.123 },
    });

    expect(result.effects).toEqual(
      expect.arrayContaining([
        {
          type: 'switchSource',
          sourceKey: 'direct-5',
          source: state.sources[4],
          episodeIndex: 2,
          resumeTime: 436.62,
          reason: 'source-timeout',
        },
      ])
    );
    expect(result.state.sourceChangeInFlight).toBe(false);
    expect(result.state.sourceChangeSourceKey).toBeNull();
    expect(result.state.recoveredSourceKeys.has('current-1')).toBe(true);
    expect(result.state.recoveredSourceKeys.has('direct-5')).toBe(true);
  });

  it('keeps a failed recovery target excluded alongside the previous source to prevent retry loops', () => {
    const switched = reducePlaybackSession(
      loadSources({
        sourceStatuses: new Map<string, SourceStatus>([
          ['bad-3', { kind: 'unavailable' }],
          ['spare-4', { kind: 'unavailable' }],
          ['direct-5', { kind: 'direct' }],
        ]),
      }),
      {
        type: 'video.error',
        nowMs: 10_000,
        snapshot: { currentTime: 438.123 },
      }
    ).state;

    const result = reducePlaybackSession(switched, {
      type: 'recovery.switchFailed',
      sourceKey: 'direct-5',
    });

    expect(switched.recoverableAutoSourceSwitch).not.toBeNull();
    expect(result.state.recoveredSourceKeys.has('current-1')).toBe(true);
    expect(result.state.recoveredSourceKeys.has('direct-5')).toBe(true);
    expect(result.state.recoverableAutoSourceSwitch).toBeNull();
  });

  it('preserves explicit or pending resumeTime on user.switchSource', () => {
    const base = loadSources();
    const withExplicit = reducePlaybackSession(base, {
      type: 'user.switchSource',
      sourceKey: 'direct-5',
      nowMs: 10_000,
      resumeTime: 185.5,
    });
    expect(withExplicit.state.recoveryResumeTime).toBe(185.5);
    expect(withExplicit.state.pendingResumeTime).toBe(185.5);
    expect(withExplicit.state.recoveryInFlight).toBe('resume');

    // Pending resume in-flight carried across a manual switch without explicit arg
    const carried = reducePlaybackSession(withExplicit.state, {
      type: 'user.switchSource',
      sourceKey: 'spare-4',
      nowMs: 12_000,
    });
    expect(carried.state.recoveryResumeTime).toBe(185.5);
    expect(carried.state.recoveryInFlight).toBe('resume');
  });

  it('keeps suppressedAdSkipWindowKeys across adSkipWindows.loaded reloads and clears adSkipInFlightWindowKey on adSkip.settled', () => {
    let state = reducePlaybackSession(loadSources(), {
      type: 'adSkipWindows.loaded',
      windows: [
        {
          startTimeSeconds: 10,
          endTimeSeconds: 20,
          ruleId: 'rule-1',
          confidence: 'high',
          action: 'filter',
        },
      ],
    }).state;

    // Trigger ad skip -> adSkipInFlightWindowKey set
    const skipped = reducePlaybackSession(state, {
      type: 'video.timeupdate',
      nowMs: 10_000,
      snapshot: { currentTime: 12 },
    });
    expect(skipped.state.adSkipInFlightWindowKey).toBe('rule-1:10.000-20.000');

    // adSkip.settled clears in-flight cleanly (mismatched key ignored)
    const wrongSettle = reducePlaybackSession(skipped.state, {
      type: 'adSkip.settled',
      windowKey: 'other',
    });
    expect(wrongSettle.state.adSkipInFlightWindowKey).toBe(
      'rule-1:10.000-20.000'
    );
    const settled = reducePlaybackSession(skipped.state, {
      type: 'adSkip.settled',
      windowKey: 'rule-1:10.000-20.000',
    });
    expect(settled.state.adSkipInFlightWindowKey).toBeNull();

    // User clicks Undo -> window suppressed
    const undone = reducePlaybackSession(settled.state, {
      type: 'user.undoAdSkip',
      windowKey: 'rule-1:10.000-20.000',
      nowMs: 10_500,
    });
    expect(
      undone.state.suppressedAdSkipWindowKeys.has('rule-1:10.000-20.000')
    ).toBe(true);

    // Level reload dispatches adSkipWindows.loaded -> suppression stays intact!
    state = reducePlaybackSession(undone.state, {
      type: 'adSkipWindows.loaded',
      windows: [
        {
          startTimeSeconds: 10,
          endTimeSeconds: 20,
          ruleId: 'rule-1',
          confidence: 'high',
          action: 'filter',
        },
      ],
    }).state;
    expect(state.suppressedAdSkipWindowKeys.has('rule-1:10.000-20.000')).toBe(
      true
    );
  });

  it('clears recoverableAdSkip when R3 auto source switch fires', () => {
    let state = loadSources({
      sourceStatuses: new Map<string, SourceStatus>([
        ['direct-5', { kind: 'direct' }],
      ]),
    });
    state = reducePlaybackSession(state, {
      type: 'adSkipWindows.loaded',
      windows: [
        {
          startTimeSeconds: 10,
          endTimeSeconds: 20,
          ruleId: 'rule-1',
          confidence: 'high',
          action: 'filter',
        },
      ],
    }).state;
    state = reducePlaybackSession(state, {
      type: 'video.timeupdate',
      nowMs: 10_000,
      snapshot: { currentTime: 12 },
    }).state;
    expect(state.recoverableAdSkip).not.toBeNull();

    const switched = reducePlaybackSession(state, {
      type: 'recovery.runtimeEvidence',
      nowMs: 11_000,
      snapshot: { currentTime: 25 },
      evidence: { platform: 'hlsjs', starved: true },
    });
    expect(switched.effects.some((e) => e.type === 'switchSource')).toBe(true);
    expect(switched.state.recoverableAdSkip).toBeNull();
  });

  it('supports dedicated 0.9s ad-skip post-seek guard distinct from 4s/10s recovery guards', () => {
    let state = createInitialPlaybackSessionState({
      seekSettledAdSkipGuardMs: DEFAULT_SEEK_SETTLED_AD_SKIP_GUARD_MS,
    });
    state = reducePlaybackSession(state, {
      type: 'adSkipWindows.loaded',
      windows: [
        {
          startTimeSeconds: 60,
          endTimeSeconds: 68,
          ruleId: 'short-ad',
          confidence: 'high',
          action: 'filter',
        },
      ],
    }).state;

    // First skip
    state = reducePlaybackSession(state, {
      type: 'video.timeupdate',
      nowMs: 10_000,
      snapshot: { currentTime: 61 },
    }).state;

    // Backward scrub into ad window
    state = reducePlaybackSession(state, {
      type: 'user.seekStarted',
      nowMs: 20_000,
      confirmedUserGesture: true,
    }).state;
    state = reducePlaybackSession(state, {
      type: 'user.seekSettled',
      nowMs: 20_200,
    }).state;

    // At +500ms (< 900ms): ad-skip blocked
    const insideShort = reducePlaybackSession(state, {
      type: 'video.timeupdate',
      nowMs: 20_700,
      snapshot: { currentTime: 61 },
    });
    expect(insideShort.effects).toEqual([]);

    // At +950ms (>= 900ms): ad-skip re-fires promptly, while recovery remains guarded!
    expect(allowsAutomaticEffect(state, 'ad-skip', 21_150)).toBe(true);
    expect(allowsAutomaticEffect(state, 'same-source-recovery', 21_150)).toBe(
      false
    );
    expect(allowsAutomaticEffect(state, 'auto-source-switch', 21_150)).toBe(
      false
    );
    const afterShort = reducePlaybackSession(state, {
      type: 'video.timeupdate',
      nowMs: 21_150,
      snapshot: { currentTime: 61.5 },
    });
    expect(afterShort.effects).toContainEqual(
      expect.objectContaining({
        type: 'skipAdWindow',
        windowKey: 'short-ad:60.000-68.000',
      })
    );
    // Subsequent timeupdate in same window does not loop
    const noLoop = reducePlaybackSession(afterShort.state, {
      type: 'video.timeupdate',
      nowMs: 21_300,
      snapshot: { currentTime: 61.7 },
    });
    expect(noLoop.effects).toEqual([]);
  });

  it('refunds unverifiedRecoveryAttempts when recovery.switchSkipped skips an unverified candidate', () => {
    const state = loadSources({
      sourceStatuses: new Map<string, SourceStatus>([
        ['bad-3', { kind: 'idle' }],
        ['spare-4', { kind: 'idle' }],
        ['direct-5', { kind: 'idle' }],
      ]),
    });

    const first = reducePlaybackSession(state, {
      type: 'recovery.runtimeEvidence',
      nowMs: 10_000,
      snapshot: { currentTime: 100 },
      evidence: { platform: 'hlsjs', starved: true },
    });
    const firstSwitch = first.effects.find((e) => e.type === 'switchSource');
    expect(firstSwitch?.type).toBe('switchSource');
    expect(first.state.unverifiedRecoveryAttempts).toBe(1);

    // Candidate was skipped before media load -> refund + advance to next
    const skipped = reducePlaybackSession(first.state, {
      type: 'recovery.switchSkipped',
      sourceKey:
        firstSwitch && firstSwitch.type === 'switchSource'
          ? firstSwitch.sourceKey
          : 'bad-3',
      reason: 'auto-recovery',
      nowMs: 10_100,
      snapshot: { currentTime: 100 },
    });
    expect(skipped.effects.some((e) => e.type === 'switchSource')).toBe(true);
    // Refunded 1 then spent 1 on next unverified candidate => still 1 (not 2!)
    expect(skipped.state.unverifiedRecoveryAttempts).toBe(1);
  });

  it('routes mid-play single-segment fatal and fatal buffer-stall to 1 silent R2 escape before R3 (Decision 1A)', () => {
    const state = loadSources({
      sourceStatuses: new Map<string, SourceStatus>([
        ['direct-5', { kind: 'direct' }],
      ]),
    });

    // 1st single-segment fatal at t=120 with 4s segment -> 1 silent R2 forward escape
    const r2 = reducePlaybackSession(state, {
      type: 'recovery.runtimeEvidence',
      nowMs: 10_000,
      snapshot: {
        currentTime: 120,
        duration: 600,
        readyState: 3,
        nearbySegmentDurationSeconds: 4,
      },
      evidence: {
        platform: 'hlsjs',
        hardFailure: true,
        singleSegmentFault: true,
        errorClass: 'network',
        hls: { stallCount: 1, fatal: true, errorType: 'networkError' },
      },
    });
    expect(r2.effects.some((e) => e.type === 'switchSource')).toBe(false);
    expect(r2.effects).toContainEqual(
      expect.objectContaining({
        type: 'sameSourceRecover',
        stage: 'R2',
        action: 'escape-bad-point',
        targetTime: 124,
      })
    );
    expect(r2.state.escapeCount).toBe(1);

    const settled = reducePlaybackSession(r2.state, {
      type: 'recovery.effectSettled',
      kind: 'R2',
      nowMs: 10_200,
    }).state;

    // 2nd fatal after R2 forward escape spent -> escalates straight to R3!
    const r3 = reducePlaybackSession(settled, {
      type: 'recovery.runtimeEvidence',
      nowMs: 11_000,
      snapshot: {
        currentTime: 124,
        duration: 600,
        readyState: 3,
        nearbySegmentDurationSeconds: 4,
      },
      evidence: {
        platform: 'hlsjs',
        hardFailure: true,
        errorClass: 'buffer-stall',
        hls: { stallCount: 2, fatal: true, errorType: 'mediaError' },
      },
    });
    expect(r3.effects).toContainEqual(
      expect.objectContaining({
        type: 'switchSource',
        sourceKey: 'direct-5',
      })
    );
  });

  it('clears known faultFragmentEndSeconds + 0.5s when deferred R2 triggers before the gap', () => {
    const state = loadSources({
      sourceStatuses: new Map<string, SourceStatus>([
        ['direct-5', { kind: 'direct' }],
      ]),
    });

    // Reproduces live preview trace: broken frag [1021.46, 1024.78], deferred R2
    // fires ~1.0s early at 1020.4s. Without fragEnd clearance, a default 4s jump
    // lands at 1024.4s (still inside the broken frag) and escalates to R3.
    const r2 = reducePlaybackSession(state, {
      type: 'recovery.runtimeEvidence',
      nowMs: 20_000,
      snapshot: {
        currentTime: 1020.4,
        duration: 3297.56,
        readyState: 4,
        nearbySegmentDurationSeconds: 4,
      },
      evidence: {
        platform: 'hlsjs',
        hardFailure: true,
        singleSegmentFault: true,
        faultFragmentEndSeconds: 1024.78,
        errorClass: 'network',
        hls: { stallCount: 1, fatal: true, errorType: 'networkError' },
      },
    });

    expect(r2.effects.some((e) => e.type === 'switchSource')).toBe(false);
    expect(r2.effects).toContainEqual(
      expect.objectContaining({
        type: 'sameSourceRecover',
        stage: 'R2',
        action: 'escape-bad-point',
        targetTime: 1025.28,
      })
    );
  });

  it('uses error-typed R1 actions without blind -1.5s rewind or MediaSource detach on network stalls', () => {
    let state = loadSources({
      sourceStatuses: new Map<string, SourceStatus>([
        ['direct-5', { kind: 'direct' }],
      ]),
    });

    // Enter R0 with network errorClass
    state = reducePlaybackSession(state, {
      type: 'recovery.runtimeEvidence',
      nowMs: 10_000,
      snapshot: { currentTime: 100, duration: 600, readyState: 3 },
      evidence: {
        platform: 'hlsjs',
        stallCandidate: true,
        errorClass: 'network',
        hls: { stallCount: 1, fatal: false, errorType: 'networkError' },
      },
    }).state;

    // R1 attempt 1 on network stall -> resume-playback (no rewind, no XHR abort)
    const r1a = reducePlaybackSession(state, {
      type: 'recovery.runtimeEvidence',
      nowMs: 12_600,
      snapshot: { currentTime: 100, duration: 600, readyState: 3 },
      evidence: {
        platform: 'hlsjs',
        stallCandidate: true,
        errorClass: 'network',
        hls: { stallCount: 2, fatal: false, errorType: 'networkError' },
      },
    });
    expect(r1a.effects).toContainEqual(
      expect.objectContaining({
        type: 'sameSourceRecover',
        stage: 'R1',
        action: 'resume-playback',
        targetTime: null,
      })
    );

    // Attempts 2 & 3 on network stall -> restart-load, NEVER recover-media
    let cursor = reducePlaybackSession(r1a.state, {
      type: 'recovery.effectSettled',
      kind: 'R1',
      nowMs: 12_700,
    }).state;
    const seenActions: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const next = reducePlaybackSession(cursor, {
        type: 'recovery.runtimeEvidence',
        nowMs: 14_000 + i * 2_000,
        snapshot: { currentTime: 100, duration: 600, readyState: 3 },
        evidence: {
          platform: 'hlsjs',
          stallCandidate: true,
          errorClass: 'network',
          hls: { stallCount: 3 + i, fatal: false, errorType: 'networkError' },
        },
      });
      const rec = next.effects.find((e) => e.type === 'sameSourceRecover');
      if (rec && rec.type === 'sameSourceRecover') {
        seenActions.push(rec.action);
      }
      cursor = reducePlaybackSession(next.state, {
        type: 'recovery.effectSettled',
        kind: 'R1',
        nowMs: 14_100 + i * 2_000,
      }).state;
    }
    expect(seenActions).toEqual(['restart-load', 'restart-load']);
    expect(seenActions).not.toContain('recover-media');
  });

  it('clears stuck R2 seek via recovery.seekTimeout and escalates to R3 without deadlock', () => {
    const state = loadSources({
      sourceStatuses: new Map<string, SourceStatus>([
        ['direct-5', { kind: 'direct' }],
      ]),
    });

    const r2 = reducePlaybackSession(state, {
      type: 'recovery.runtimeEvidence',
      nowMs: 10_000,
      snapshot: {
        currentTime: 80,
        duration: 600,
        readyState: 3,
        nearbySegmentDurationSeconds: 4,
      },
      evidence: {
        platform: 'hlsjs',
        hardFailure: true,
        singleSegmentFault: true,
        hls: { stallCount: 1, fatal: true },
      },
    });
    expect(r2.state.recoveryInFlight).toBe('R2');

    // R2 seek hangs -> bounded recovery.seekTimeout escalates to R3
    const timedOut = reducePlaybackSession(r2.state, {
      type: 'recovery.seekTimeout',
      kind: 'R2',
      nowMs: 13_500,
      snapshot: { currentTime: 80, duration: 600, readyState: 1 },
    });
    expect(timedOut.effects).toContainEqual(
      expect.objectContaining({
        type: 'switchSource',
        sourceKey: 'direct-5',
      })
    );
    expect(timedOut.state.recoveryStage).toBe('R3');
  });

  it('probes unknown candidates on mid-play soft-stall R3 when verified candidates are exhausted and does not burn probe batch on success', () => {
    let state = loadSources({
      sourceStatuses: new Map<string, SourceStatus>([
        ['bad-3', { kind: 'idle' }],
        ['spare-4', { kind: 'idle' }],
        ['direct-5', { kind: 'idle' }],
      ]),
    });

    let probeEffect:
      | Extract<
          ReturnType<typeof reducePlaybackSession>['effects'][number],
          { type: 'probeRecoverySources' }
        >
      | undefined;

    for (let tick = 0; tick < 20; tick += 1) {
      const nowMs = 10_000 + tick * 3_000;
      const result = reducePlaybackSession(state, {
        type: 'video.waiting',
        nowMs,
        snapshot: { currentTime: 120, duration: 600, readyState: 3 },
      });
      state = result.state;
      const foundProbe = result.effects.find(
        (e): e is Extract<typeof e, { type: 'probeRecoverySources' }> =>
          e.type === 'probeRecoverySources'
      );
      if (foundProbe) {
        probeEffect = foundProbe;
        break;
      }
      const sameSource = result.effects.find(
        (e) => e.type === 'sameSourceRecover'
      );
      if (sameSource && sameSource.type === 'sameSourceRecover') {
        state = reducePlaybackSession(state, {
          type: 'recovery.effectSettled',
          kind: sameSource.stage,
          nowMs: nowMs + 100,
        }).state;
      }
    }

    expect(probeEffect).toBeDefined();
    expect(state.unverifiedRecoveryAttempts).toBe(0);
    if (!probeEffect) throw new Error('Expected probeRecoverySources');

    // Successful probe winner must NOT burn a failed probe batch slot
    const winner = probeEffect.probe.candidates[0].sourceKey;
    const finished = reducePlaybackSession(state, {
      type: 'recovery.probeFinished',
      probe: probeEffect.probe,
      winner,
      nowMs: 80_000,
    });
    expect(finished.effects).toContainEqual(
      expect.objectContaining({ type: 'switchSource', sourceKey: winner })
    );
    expect(finished.state.recoveryProbeBatches).toBe(0);
  });

  it('defers timer.sourceChangeTimeout during seek-settled when viable candidates exist instead of falsely exhausting', () => {
    let state = loadSources({
      sourceStatuses: new Map<string, SourceStatus>([
        ['direct-5', { kind: 'direct' }],
      ]),
    });
    state = reducePlaybackSession(state, {
      type: 'sourceChange.started',
      attemptId: 2,
      sourceKey: 'current-1',
    }).state;
    state = reducePlaybackSession(state, {
      type: 'user.seekStarted',
      nowMs: 10_000,
      confirmedUserGesture: true,
    }).state;
    state = reducePlaybackSession(state, {
      type: 'user.seekSettled',
      nowMs: 10_200,
    }).state;

    // Timeout arrives inside seek-settled long guard (10s)
    const timedOut = reducePlaybackSession(state, {
      type: 'timer.sourceChangeTimeout',
      attemptId: 2,
      sourceKey: 'current-1',
      nowMs: 12_000,
      snapshot: { currentTime: 60 },
    });
    expect(timedOut.state.recoveryStage).not.toBe('exhausted');
    expect(timedOut.effects.some((e) => e.type === 'showInPlayerFailure')).toBe(
      false
    );
    expect(timedOut.effects).toContainEqual(
      expect.objectContaining({
        type: 'emitDebugEvent',
        eventType: 'source-timeout.deferred',
      })
    );
  });

  it('supports badPoints.purgeOverlap, badPoints.remember, episode.syncScope, and recoveredSources.reset actions', () => {
    let state = {
      ...loadSources({ currentEpisodeIndex: 0 }),
      contentKey: 'show::2026' as string | null,
    };
    state = reducePlaybackSession(state, {
      type: 'badPoints.remember',
      timeSeconds: 65,
      nowMs: 10_000,
    }).state;
    expect(state.badPoints).toHaveLength(1);
    expect(state.badPointsByScope.get('show::2026::0')).toHaveLength(1);

    state = reducePlaybackSession(state, {
      type: 'badPoints.purgeOverlap',
      startTimeSeconds: 60,
      endTimeSeconds: 75,
    }).state;
    expect(state.badPoints).toHaveLength(0);
    expect(state.badPointsByScope.get('show::2026::0')).toHaveLength(0);

    state = {
      ...state,
      recoveredSourceKeys: new Set(['bad-3']),
      unverifiedRecoveryAttempts: 1,
    };
    state = reducePlaybackSession(state, {
      type: 'episode.syncScope',
      episodeIndex: 1,
    }).state;
    expect(state.currentEpisodeIndex).toBe(1);
    expect(state.recoveredSourceKeys.size).toBe(0);

    state = {
      ...state,
      recoveredSourceKeys: new Set(['spare-4']),
      unverifiedRecoveryAttempts: 2,
    };
    state = reducePlaybackSession(state, {
      type: 'recoveredSources.reset',
    }).state;
    expect(state.recoveredSourceKeys.size).toBe(0);
    expect(state.unverifiedRecoveryAttempts).toBe(0);
  });
});

describe('Playback Session Ad Skip Window effects', () => {
  function loadAdWindows() {
    return reducePlaybackSession(createInitialPlaybackSessionState(), {
      type: 'adSkipWindows.loaded',
      windows: [
        {
          startTimeSeconds: 10,
          endTimeSeconds: 20,
          ruleId: 'rule-1',
          confidence: 'high',
          action: 'filter',
        },
      ],
    }).state;
  }

  it('returns a dedicated skipAdWindow effect for playback inside an ad window', () => {
    const loaded = loadAdWindows();

    const result = reducePlaybackSession(loaded, {
      type: 'video.timeupdate',
      nowMs: 10_000,
      platform: 'apple-hlsjs',
      snapshot: { currentTime: 12 },
    });

    expect(result.effects).toEqual([
      {
        type: 'skipAdWindow',
        targetTime: 20.35,
        windowKey: 'rule-1:10.000-20.000',
        reason: 'hls-ad-window',
        platform: 'apple-hlsjs',
      },
      {
        type: 'showAdSkipUndo',
        windowKey: 'rule-1:10.000-20.000',
        restoreTimeSeconds: 10,
        dismissAfterMs: 5000,
      },
      expect.objectContaining({
        type: 'emitDebugEvent',
        eventType: 'adSkip.emitted',
      }),
    ]);
  });

  it('emits a recoverable undo toast effect with every automatic ad skip', () => {
    const loaded = loadAdWindows();

    const result = reducePlaybackSession(loaded, {
      type: 'video.timeupdate',
      nowMs: 10_000,
      platform: 'hlsjs',
      snapshot: { currentTime: 12 },
    });

    expect(result.effects).toContainEqual({
      type: 'showAdSkipUndo',
      windowKey: 'rule-1:10.000-20.000',
      restoreTimeSeconds: 10,
      dismissAfterMs: 5000,
    });
    expect(result.state.recoverableAdSkip).toEqual({
      windowKey: 'rule-1:10.000-20.000',
      restoreTimeSeconds: 10,
      skippedAtMs: 10_000,
    });
  });

  it('does not auto-skip observe-tier windows loaded from confirmation evidence', () => {
    const loaded = reducePlaybackSession(createInitialPlaybackSessionState(), {
      type: 'adSkipWindows.loaded',
      windows: [
        {
          startTimeSeconds: 10,
          endTimeSeconds: 20,
          ruleId: 'rule-1',
          confidence: 'high',
          action: 'filter',
          origin: 'persisted',
          // Counts only — reducer must resolve observe on load.
          confirmCount: 1,
          undoCount: 2,
          trustScore: 0,
        },
      ],
    }).state;

    expect(loaded.adSkipWindows[0].trustTier).toBe('observe');

    const result = reducePlaybackSession(loaded, {
      type: 'video.timeupdate',
      nowMs: 10_000,
      snapshot: { currentTime: 12 },
    });

    expect(result.effects).toEqual([]);
    expect(result.state.recoverableAdSkip).toBeNull();
  });

  it('auto-skips silent-tier windows without an undo toast', () => {
    const loaded = reducePlaybackSession(createInitialPlaybackSessionState(), {
      type: 'adSkipWindows.loaded',
      windows: [
        {
          startTimeSeconds: 10,
          endTimeSeconds: 20,
          ruleId: 'rule-1',
          confidence: 'high',
          action: 'filter',
          origin: 'persisted',
          // Counts only — reducer must resolve silent on load.
          confirmCount: 3,
          undoCount: 0,
          trustScore: 3,
        },
      ],
    }).state;

    expect(loaded.adSkipWindows[0].trustTier).toBe('silent');

    const result = reducePlaybackSession(loaded, {
      type: 'video.timeupdate',
      nowMs: 10_000,
      platform: 'hlsjs',
      snapshot: { currentTime: 12 },
    });

    expect(result.effects).toEqual([
      {
        type: 'skipAdWindow',
        targetTime: 20.35,
        windowKey: 'rule-1:10.000-20.000',
        reason: 'hls-ad-window',
        platform: 'hlsjs',
      },
      expect.objectContaining({
        type: 'emitDebugEvent',
        eventType: 'adSkip.emitted',
        details: expect.objectContaining({
          trustTier: 'silent',
        }),
      }),
    ]);
    expect(result.effects).not.toContainEqual(
      expect.objectContaining({ type: 'showAdSkipUndo' })
    );
    expect(result.state.recoverableAdSkip).toBeNull();
  });

  it('does not clear an in-flight recoverable undo when a silent window skips', () => {
    const loaded = reducePlaybackSession(createInitialPlaybackSessionState(), {
      type: 'adSkipWindows.loaded',
      windows: [
        {
          startTimeSeconds: 10,
          endTimeSeconds: 20,
          ruleId: 'recoverable-1',
          confidence: 'high',
          action: 'filter',
          trustTier: 'recoverable',
        },
        {
          startTimeSeconds: 30,
          endTimeSeconds: 40,
          ruleId: 'silent-1',
          confidence: 'high',
          action: 'filter',
          trustTier: 'silent',
        },
      ],
    }).state;

    const afterRecoverable = reducePlaybackSession(loaded, {
      type: 'video.timeupdate',
      nowMs: 10_000,
      snapshot: { currentTime: 12 },
    }).state;

    const afterSilent = reducePlaybackSession(afterRecoverable, {
      type: 'video.timeupdate',
      nowMs: 10_100,
      snapshot: { currentTime: 32 },
    });

    expect(afterSilent.effects).toContainEqual(
      expect.objectContaining({
        type: 'skipAdWindow',
        windowKey: 'silent-1:30.000-40.000',
      })
    );
    expect(afterSilent.effects).not.toContainEqual(
      expect.objectContaining({ type: 'showAdSkipUndo' })
    );
    expect(afterSilent.state.recoverableAdSkip).toEqual({
      windowKey: 'recoverable-1:10.000-20.000',
      restoreTimeSeconds: 10,
      skippedAtMs: 10_000,
    });
  });

  it('treats cold-start loaded windows as recoverable (toast + skip)', () => {
    const loaded = reducePlaybackSession(createInitialPlaybackSessionState(), {
      type: 'adSkipWindows.loaded',
      windows: [
        {
          startTimeSeconds: 10,
          endTimeSeconds: 20,
          ruleId: 'cue-out',
          confidence: 'high',
          action: 'filter',
          origin: 'analyzer',
        },
      ],
    }).state;

    expect(loaded.adSkipWindows[0].trustTier).toBe('recoverable');

    const result = reducePlaybackSession(loaded, {
      type: 'video.timeupdate',
      nowMs: 10_000,
      snapshot: { currentTime: 12 },
    });

    expect(result.effects).toContainEqual(
      expect.objectContaining({ type: 'skipAdWindow' })
    );
    expect(result.effects).toContainEqual(
      expect.objectContaining({ type: 'showAdSkipUndo' })
    );
  });

  it('does not repeat the same Ad Skip Window after a skip effect', () => {
    const loaded = loadAdWindows();
    const skipped = reducePlaybackSession(loaded, {
      type: 'video.timeupdate',
      nowMs: 10_000,
      snapshot: { currentTime: 12 },
    }).state;

    const result = reducePlaybackSession(skipped, {
      type: 'video.timeupdate',
      nowMs: 10_100,
      snapshot: { currentTime: 13 },
    });

    expect(result.effects).toEqual([]);
  });

  it('does not skip during manual seek grace', () => {
    const loaded = loadAdWindows();
    const seeking = reducePlaybackSession(loaded, {
      type: 'user.seekStarted',
      nowMs: 10_000,
    }).state;

    const result = reducePlaybackSession(seeking, {
      type: 'video.timeupdate',
      nowMs: 11_000,
      snapshot: { currentTime: 12 },
    });

    expect(result.effects).toEqual([]);
  });

  it('does not skip while user-paused or inside seek-settled short guard', () => {
    const paused = reducePlaybackSession(loadAdWindows(), {
      type: 'user.pause',
    }).state;
    expect(
      reducePlaybackSession(paused, {
        type: 'video.timeupdate',
        nowMs: 10_000,
        snapshot: { currentTime: 12 },
      }).effects
    ).toEqual([]);

    const seeking = reducePlaybackSession(loadAdWindows(), {
      type: 'user.seekStarted',
      nowMs: 10_000,
    }).state;
    const settled = reducePlaybackSession(seeking, {
      type: 'user.seekSettled',
      nowMs: 10_500,
    }).state;

    expect(
      reducePlaybackSession(settled, {
        type: 'video.timeupdate',
        nowMs: 12_000,
        snapshot: { currentTime: 12 },
      }).effects
    ).toEqual([]);

    expect(
      reducePlaybackSession(settled, {
        type: 'video.timeupdate',
        nowMs: 15_000,
        snapshot: { currentTime: 12 },
      }).effects
    ).toEqual([
      {
        type: 'skipAdWindow',
        targetTime: 20.35,
        windowKey: 'rule-1:10.000-20.000',
        reason: 'hls-ad-window',
        platform: 'hlsjs',
      },
      {
        type: 'showAdSkipUndo',
        windowKey: 'rule-1:10.000-20.000',
        restoreTimeSeconds: 10,
        dismissAfterMs: 5000,
      },
      expect.objectContaining({
        type: 'emitDebugEvent',
        eventType: 'adSkip.emitted',
      }),
    ]);
  });

  it('cancels in-flight Ad Skip on explicit pause', () => {
    const loaded = loadAdWindows();
    const withPending = {
      ...loaded,
      adSkipInFlightWindowKey: 'rule-1:10.000-20.000',
    };

    const result = reducePlaybackSession(withPending, { type: 'user.pause' });

    expect(result.state.playbackIntent).toBe('user-paused');
    expect(result.state.adSkipInFlightWindowKey).toBeNull();
    expect(result.effects).toEqual([
      {
        type: 'cancelAdSkip',
        windowKey: 'rule-1:10.000-20.000',
        reason: 'user-paused',
      },
      expect.objectContaining({
        type: 'emitDebugEvent',
        eventType: 'adSkip.cancelled',
      }),
    ]);
  });

  it('suppresses Ad Skip while R1+ recovery is in-flight', () => {
    const loaded = {
      ...loadAdWindows(),
      recoveryStage: 'R1' as const,
      stallEpisodeActive: true,
      recoveryInFlight: 'R1' as const,
    };

    const result = reducePlaybackSession(loaded, {
      type: 'video.timeupdate',
      nowMs: 10_000,
      snapshot: { currentTime: 12 },
    });

    expect(result.effects).toEqual([]);
  });

  it('suppresses Ad Skip while Recovery Resume is pending/in-flight', () => {
    const loaded = {
      ...loadAdWindows(),
      recoveryResumeTime: 55,
      pendingResumeTime: 55,
      recoveryInFlight: 'resume' as const,
    };

    const result = reducePlaybackSession(loaded, {
      type: 'video.timeupdate',
      nowMs: 10_000,
      snapshot: { currentTime: 12 },
    });

    expect(result.effects).toEqual([]);
  });

  it('allows Ad Skip alongside R0 observe when Intent permits', () => {
    const loaded = {
      ...loadAdWindows(),
      recoveryStage: 'R0' as const,
      stallEpisodeActive: true,
      r0EnteredAtMs: 9_000,
      recoveryInFlight: null,
    };

    const result = reducePlaybackSession(loaded, {
      type: 'video.timeupdate',
      nowMs: 10_000,
      snapshot: { currentTime: 12 },
    });

    expect(result.effects).toEqual([
      {
        type: 'skipAdWindow',
        targetTime: 20.35,
        windowKey: 'rule-1:10.000-20.000',
        reason: 'hls-ad-window',
        platform: 'hlsjs',
      },
      {
        type: 'showAdSkipUndo',
        windowKey: 'rule-1:10.000-20.000',
        restoreTimeSeconds: 10,
        dismissAfterMs: 5000,
      },
      expect.objectContaining({
        type: 'emitDebugEvent',
        eventType: 'adSkip.emitted',
      }),
    ]);
  });

  it('allows optional S1 only after resume settles', () => {
    const pending = {
      ...loadAdWindows(),
      recoveryResumeTime: 55,
      pendingResumeTime: 55,
      recoveryInFlight: 'resume' as const,
    };

    expect(
      reducePlaybackSession(pending, {
        type: 'video.timeupdate',
        nowMs: 10_000,
        snapshot: { currentTime: 12 },
      }).effects
    ).toEqual([]);

    const settled = reducePlaybackSession(pending, {
      type: 'recovery.effectSettled',
      kind: 'resume',
      nowMs: 11_000,
    }).state;

    expect(settled.recoveryResumeTime).toBeNull();
    expect(settled.recoveryInFlight).toBeNull();

    expect(
      reducePlaybackSession(settled, {
        type: 'video.timeupdate',
        nowMs: 11_100,
        snapshot: { currentTime: 12 },
      }).effects
    ).toEqual([
      {
        type: 'skipAdWindow',
        targetTime: 20.35,
        windowKey: 'rule-1:10.000-20.000',
        reason: 'hls-ad-window',
        platform: 'hlsjs',
      },
      {
        type: 'showAdSkipUndo',
        windowKey: 'rule-1:10.000-20.000',
        restoreTimeSeconds: 10,
        dismissAfterMs: 5000,
      },
      expect.objectContaining({
        type: 'emitDebugEvent',
        eventType: 'adSkip.emitted',
      }),
    ]);
  });

  it('undo restores to window start, suppresses re-skip, and records confirmation', () => {
    const skipped = reducePlaybackSession(loadAdWindows(), {
      type: 'video.timeupdate',
      nowMs: 10_000,
      snapshot: { currentTime: 12 },
    }).state;

    const undone = reducePlaybackSession(skipped, {
      type: 'user.undoAdSkip',
      windowKey: 'rule-1:10.000-20.000',
      nowMs: 10_500,
    });

    expect(undone.effects).toEqual([
      {
        type: 'restoreAdSkipWindow',
        targetTime: 10,
        windowKey: 'rule-1:10.000-20.000',
      },
      expect.objectContaining({
        type: 'emitDebugEvent',
        eventType: 'adSkip.undone',
        details: expect.objectContaining({
          windowKey: 'rule-1:10.000-20.000',
          restoreTimeSeconds: 10,
          confirmation: 'wrong',
        }),
      }),
    ]);
    expect(undone.state.recoverableAdSkip).toBeNull();
    expect(undone.state.adSkipInFlightWindowKey).toBeNull();
    expect(
      undone.state.suppressedAdSkipWindowKeys.has('rule-1:10.000-20.000')
    ).toBe(true);
    expect(undone.state.lastUserSeekAtMs).toBe(10_500);

    const insideAgain = reducePlaybackSession(undone.state, {
      type: 'video.timeupdate',
      nowMs: 15_000,
      snapshot: { currentTime: 12 },
    });
    expect(insideAgain.effects).toEqual([]);
  });

  it('after undo, a manual seek forward is not immediately re-skipped', () => {
    const skipped = reducePlaybackSession(loadAdWindows(), {
      type: 'video.timeupdate',
      nowMs: 10_000,
      snapshot: { currentTime: 12 },
    }).state;
    const undone = reducePlaybackSession(skipped, {
      type: 'user.undoAdSkip',
      windowKey: 'rule-1:10.000-20.000',
      nowMs: 10_500,
    }).state;

    // Explicit manual seek (not just timeupdate) stamps grace via undo's
    // lastUserSeekAtMs; suppress also blocks after grace expires.
    const seeking = reducePlaybackSession(undone, {
      type: 'user.seekStarted',
      nowMs: 10_600,
    }).state;
    const settled = reducePlaybackSession(seeking, {
      type: 'user.seekSettled',
      nowMs: 10_700,
    }).state;
    const duringGrace = reducePlaybackSession(settled, {
      type: 'video.timeupdate',
      nowMs: 11_000,
      snapshot: { currentTime: 15 },
    });
    expect(duringGrace.effects).toEqual([]);
  });

  it('dismisses recoverable undo state when the toast expires', () => {
    const skipped = reducePlaybackSession(loadAdWindows(), {
      type: 'video.timeupdate',
      nowMs: 10_000,
      snapshot: { currentTime: 12 },
    }).state;

    const dismissed = reducePlaybackSession(skipped, {
      type: 'adSkipUndo.dismissed',
      windowKey: 'rule-1:10.000-20.000',
    });

    expect(dismissed.state.recoverableAdSkip).toBeNull();
    expect(dismissed.effects).toEqual([]);
  });

  it('marks a user Ad Skip Window for this session and seeks immediately', () => {
    const result = reducePlaybackSession(createInitialPlaybackSessionState(), {
      type: 'user.markAdSkip',
      nowMs: 10_000,
      platform: 'hlsjs',
      window: {
        startTimeSeconds: 10,
        endTimeSeconds: 14,
        ruleId: 'user-mark',
        confidence: 'high',
        action: 'filter',
        origin: 'user-mark',
      },
    });

    expect(result.state.adSkipWindows).toEqual([
      expect.objectContaining({
        startTimeSeconds: 10,
        endTimeSeconds: 14,
        origin: 'user-mark',
      }),
    ]);
    expect(result.effects).toEqual([
      {
        type: 'skipAdWindow',
        targetTime: 14.35,
        windowKey: 'user-mark:10.000-14.000',
        reason: 'hls-ad-window',
        platform: 'hlsjs',
      },
      {
        type: 'showAdSkipUndo',
        windowKey: 'user-mark:10.000-14.000',
        restoreTimeSeconds: 10,
        dismissAfterMs: 5000,
      },
      expect.objectContaining({
        type: 'emitDebugEvent',
        eventType: 'adSkip.marked',
        details: expect.objectContaining({
          windowKey: 'user-mark:10.000-14.000',
          confirmation: 'mark',
        }),
      }),
    ]);
  });

  it('keeps session-local user marks when analyzer windows reload', () => {
    const marked = reducePlaybackSession(createInitialPlaybackSessionState(), {
      type: 'user.markAdSkip',
      nowMs: 10_000,
      window: {
        startTimeSeconds: 10,
        endTimeSeconds: 14,
        ruleId: 'user-mark',
        confidence: 'high',
        action: 'filter',
        origin: 'user-mark',
      },
    }).state;

    const reloaded = reducePlaybackSession(marked, {
      type: 'adSkipWindows.loaded',
      windows: [
        {
          startTimeSeconds: 40,
          endTimeSeconds: 50,
          ruleId: 'rule-2',
          confidence: 'high',
          action: 'filter',
        },
      ],
    });

    expect(reloaded.state.adSkipWindows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          startTimeSeconds: 10,
          endTimeSeconds: 14,
          origin: 'user-mark',
        }),
        expect.objectContaining({
          startTimeSeconds: 40,
          endTimeSeconds: 50,
          ruleId: 'rule-2',
        }),
      ])
    );
  });

  it('does not keep the previous episode windows when the next episode loads empty', () => {
    const marked = reducePlaybackSession(
      loadSources({ currentEpisodeIndex: 0 }),
      {
        type: 'user.markAdSkip',
        nowMs: 10_000,
        window: {
          startTimeSeconds: 10,
          endTimeSeconds: 14,
          ruleId: 'user-mark',
          confidence: 'high',
          action: 'filter',
          origin: 'user-mark',
        },
      }
    ).state;
    const switched = reducePlaybackSession(marked, {
      type: 'user.switchEpisode',
      episodeIndex: 1,
      nowMs: 11_000,
    }).state;

    const loaded = reducePlaybackSession(switched, {
      type: 'adSkipWindows.loaded',
      windows: [],
    });

    expect(loaded.state.adSkipWindows).toEqual([]);
  });

  it('preserves persisted Ad Skip Windows across analyzer reloads', () => {
    const withPersisted = reducePlaybackSession(
      createInitialPlaybackSessionState(),
      {
        type: 'adSkipWindows.loaded',
        windows: [
          {
            startTimeSeconds: 10,
            endTimeSeconds: 20,
            ruleId: 'user-mark',
            confidence: 'high',
            action: 'filter',
            origin: 'persisted',
          },
        ],
      }
    ).state;

    const reloaded = reducePlaybackSession(withPersisted, {
      type: 'adSkipWindows.loaded',
      windows: [
        {
          startTimeSeconds: 40,
          endTimeSeconds: 50,
          ruleId: 'rule-2',
          confidence: 'high',
          action: 'filter',
        },
      ],
    });

    expect(reloaded.state.adSkipWindows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          startTimeSeconds: 10,
          endTimeSeconds: 20,
          origin: 'persisted',
        }),
        expect.objectContaining({
          startTimeSeconds: 40,
          endTimeSeconds: 50,
          ruleId: 'rule-2',
        }),
      ])
    );
  });
});

describe('Playback Session progress-save effects', () => {
  it('returns a saveProgress effect without deciding whether the record should be persisted', () => {
    const state = createInitialPlaybackSessionState();

    const result = reducePlaybackSession(state, {
      type: 'progressSave.requested',
      reason: 'resume-sync',
    });

    expect(result.state).toBe(state);
    expect(result.effects).toEqual([
      {
        type: 'saveProgress',
        reason: 'resume-sync',
      },
      {
        type: 'emitDebugEvent',
        eventType: 'progressSave.requested',
        message: 'Progress save requested',
        details: { reason: 'resume-sync' },
      },
    ]);
  });

  it('emits adSkip lifecycle debug events for loaded / emitted / cancelled', () => {
    const withWindows = reducePlaybackSession(loadSources(), {
      type: 'adSkipWindows.loaded',
      windows: [
        {
          startTimeSeconds: 10,
          endTimeSeconds: 20,
          ruleId: 'rule-1',
          confidence: 'high',
          action: 'filter',
        },
      ],
    });

    expect(withWindows.effects).toContainEqual({
      type: 'emitDebugEvent',
      eventType: 'adSkip.loaded',
      message: 'Ad skip windows loaded',
      details: {
        windowCount: 1,
        loadedWindowCount: 1,
        preservedSessionWindowCount: 0,
        observeCount: 0,
        recoverableCount: 1,
        silentCount: 0,
      },
    });

    const emitted = reducePlaybackSession(withWindows.state, {
      type: 'video.timeupdate',
      nowMs: 20_000,
      platform: 'hlsjs',
      snapshot: { currentTime: 12 },
    });

    expect(emitted.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'skipAdWindow' }),
        expect.objectContaining({
          type: 'emitDebugEvent',
          eventType: 'adSkip.emitted',
        }),
      ])
    );

    const cancelled = reducePlaybackSession(emitted.state, {
      type: 'user.pause',
    });
    expect(cancelled.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'cancelAdSkip' }),
        expect.objectContaining({
          type: 'emitDebugEvent',
          eventType: 'adSkip.cancelled',
        }),
      ])
    );
  });

  it('emits a previous-episode save intent before switching episodes', () => {
    const state = loadSources({ currentEpisodeIndex: 1 });

    const result = reducePlaybackSession(state, {
      type: 'user.switchEpisode',
      episodeIndex: 2,
      nowMs: 5_000,
    });

    expect(result.state.currentEpisodeIndex).toBe(2);
    expect(result.effects).toContainEqual({
      type: 'saveProgress',
      reason: 'episode-change',
      episodeIndex: 1,
    });
  });

  it('drops the previous episode ad windows when the episode changes', () => {
    const marked = reducePlaybackSession(
      loadSources({ currentEpisodeIndex: 0 }),
      {
        type: 'user.markAdSkip',
        nowMs: 10_000,
        window: {
          startTimeSeconds: 10,
          endTimeSeconds: 14,
          ruleId: 'user-mark',
          confidence: 'high',
          action: 'filter',
          origin: 'user-mark',
        },
      }
    ).state;

    const switched = reducePlaybackSession(marked, {
      type: 'user.switchEpisode',
      episodeIndex: 1,
      nowMs: 11_000,
    });

    expect(switched.state.currentEpisodeIndex).toBe(1);
    expect(switched.state.adSkipWindows).toEqual([]);
    expect(switched.state.lastAdSkipWindowKey).toBeNull();
    expect(switched.state.recoverableAdSkip).toBeNull();
  });

  it('drops ad windows when ended advances and when the source changes', () => {
    const withWindow = reducePlaybackSession(
      loadSources({ currentEpisodeIndex: 0 }),
      {
        type: 'adSkipWindows.loaded',
        windows: [
          {
            startTimeSeconds: 10,
            endTimeSeconds: 14,
            ruleId: 'user-mark',
            confidence: 'high',
            action: 'filter',
            origin: 'persisted',
          },
        ],
      }
    ).state;

    const ended = reducePlaybackSession(withWindow, {
      type: 'video.ended',
      nextEpisodeIndex: 1,
      nowMs: 12_000,
    });
    expect(ended.state.adSkipWindows).toEqual([]);

    const switchedSource = reducePlaybackSession(withWindow, {
      type: 'user.switchSource',
      sourceKey: 'direct-5',
      nowMs: 12_000,
    });
    expect(switchedSource.state.adSkipWindows).toEqual([]);
  });

  it('drops ad windows when an automatic recovery reports a new source', () => {
    const withWindow = reducePlaybackSession(loadSources(), {
      type: 'adSkipWindows.loaded',
      windows: [
        {
          startTimeSeconds: 10,
          endTimeSeconds: 14,
          ruleId: 'user-mark',
          confidence: 'high',
          action: 'filter',
          origin: 'persisted',
        },
      ],
    }).state;

    const recovered = reducePlaybackSession(withWindow, {
      type: 'sources.loaded',
      sources: withWindow.sources,
      currentSourceKey: 'direct-5',
      currentEpisodeIndex: withWindow.currentEpisodeIndex,
    });

    expect(recovered.state.currentSourceKey).toBe('direct-5');
    expect(recovered.state.adSkipWindows).toEqual([]);
    expect(recovered.state.recoverableAdSkip).toBeNull();
  });

  it('emits a completed save intent before ended→next auto-advance', () => {
    const state = loadSources({ currentEpisodeIndex: 0 });

    const result = reducePlaybackSession(state, {
      type: 'video.ended',
      nextEpisodeIndex: 1,
      nowMs: 9_000,
    });

    expect(result.state.currentEpisodeIndex).toBe(1);
    expect(result.state.playbackIntent).toBe('playing');
    expect(result.effects[0]).toEqual({
      type: 'saveProgress',
      reason: 'episode-ended',
      episodeIndex: 0,
      completed: true,
    });
  });
});

// 预重构验收：全平台统一到 seek 式 Ad Skip Window。分析器高置信候选与
// 已知规则命中作为冷启动种子被载入为 Ad Skip Window，桌面、安卓与
// Apple MMS hls.js 均经由 reducer 的 adSkipWindows.loaded + skipAdWindow 以
// seek 跳过，而非物理删除广告分片。
describe('Unified cold-start seed → seek Ad Skip Window (pre-refactor #35)', () => {
  const contentSegments = [
    '#EXTINF:10.0,',
    'content-1.ts',
    '#EXTINF:10.0,',
    'content-2.ts',
    '#EXTINF:10.0,',
    'content-3.ts',
    '#EXTINF:10.0,',
    'content-4.ts',
    '#EXTINF:10.0,',
    'content-5.ts',
    '#EXTINF:10.0,',
    'content-6.ts',
  ];

  function buildCueMarkerPlaylist(): string {
    return [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:10',
      '#EXTINF:10,',
      'content-before.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXT-X-CUE-OUT:20',
      '#EXTINF:10,',
      'ad-1.ts',
      '#EXTINF:10,',
      'ad-2.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXT-X-CUE-IN',
      '#EXTINF:10,',
      'content-after-1.ts',
      '#EXTINF:10,',
      'content-after-2.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');
  }

  // 如意 ryplay 22 秒中插广告：稳定 6 片段正片组之间夹一个短变长 6 片段广告组。
  function buildRyplayMidrollPlaylist(): string {
    return [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:12',
      ...contentSegments,
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:6.0,',
      'ad-1.ts',
      '#EXTINF:2.0,',
      'ad-2.ts',
      '#EXTINF:4.0,',
      'ad-3.ts',
      '#EXTINF:4.0,',
      'ad-4.ts',
      '#EXTINF:2.0,',
      'ad-5.ts',
      '#EXTINF:4.0,',
      'ad-6.ts',
      '#EXT-X-DISCONTINUITY',
      ...contentSegments,
      '#EXT-X-ENDLIST',
    ].join('\n');
  }

  function loadSeedWindowsFrom(playlist: string, baseUrl: string) {
    const analysis = analyzeM3U8AdCandidates(playlist, baseUrl);
    const windows = toHlsAdSkipWindows(analysis.candidates);
    const loaded = reducePlaybackSession(createInitialPlaybackSessionState(), {
      type: 'adSkipWindows.loaded',
      windows,
    });
    return { windows, state: loaded.state };
  }

  it.each(['hlsjs', 'apple-hlsjs'] as const)(
    'loads analyzer high-confidence candidates as seed windows and seeks past them on %s',
    (platform) => {
      const { windows, state } = loadSeedWindowsFrom(
        buildCueMarkerPlaylist(),
        'https://media.example.com/show/index.m3u8'
      );

      expect(windows).toEqual([
        expect.objectContaining({
          startTimeSeconds: 10,
          endTimeSeconds: 30,
          confidence: 'high',
          action: 'filter',
        }),
      ]);

      const result = reducePlaybackSession(state, {
        type: 'video.timeupdate',
        nowMs: 10_000,
        platform,
        snapshot: { currentTime: 15 },
      });

      expect(result.effects).toContainEqual(
        expect.objectContaining({
          type: 'skipAdWindow',
          targetTime: 30.35,
          reason: 'hls-ad-window',
          platform,
        })
      );
    }
  );

  it('loads known-rule hits as seed windows and unifies the seek skip across platforms', () => {
    const baseUrl = 'https://v.ryplay12.com/20260109/clip/index.m3u8';
    const { windows, state } = loadSeedWindowsFrom(
      buildRyplayMidrollPlaylist(),
      baseUrl
    );

    expect(windows).toEqual([
      expect.objectContaining({
        startTimeSeconds: 60,
        endTimeSeconds: 82,
        ruleId: 'ruyi-ryplay-22s-midroll-v1',
        confidence: 'high',
        action: 'filter',
      }),
    ]);

    for (const platform of ['hlsjs', 'apple-hlsjs'] as const) {
      const result = reducePlaybackSession(state, {
        type: 'video.timeupdate',
        nowMs: 10_000,
        platform,
        snapshot: { currentTime: 65 },
      });

      expect(result.effects).toContainEqual(
        expect.objectContaining({
          type: 'skipAdWindow',
          targetTime: 82.35,
          reason: 'hls-ad-window',
          platform,
        })
      );
    }
  });

  it('still honors manual-seek grace and already-skipped guards on the unified path', () => {
    const { state } = loadSeedWindowsFrom(
      buildCueMarkerPlaylist(),
      'https://media.example.com/show/index.m3u8'
    );

    const seeking = reducePlaybackSession(state, {
      type: 'user.seekStarted',
      nowMs: 10_000,
    }).state;
    expect(
      reducePlaybackSession(seeking, {
        type: 'video.timeupdate',
        nowMs: 11_000,
        platform: 'hlsjs',
        snapshot: { currentTime: 15 },
      }).effects
    ).toEqual([]);

    const skipped = reducePlaybackSession(state, {
      type: 'video.timeupdate',
      nowMs: 20_000,
      platform: 'hlsjs',
      snapshot: { currentTime: 15 },
    }).state;
    expect(
      reducePlaybackSession(skipped, {
        type: 'video.timeupdate',
        nowMs: 20_100,
        platform: 'hlsjs',
        snapshot: { currentTime: 16 },
      }).effects
    ).toEqual([]);
  });
});
