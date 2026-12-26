import { executePlaybackSessionEffects } from './adapter-effects';
import { allowsAutomaticEffect } from './intent';
import {
  createInitialPlaybackSessionState,
  reducePlaybackSession,
} from './reducer';
import {
  getStartupSourceTimeoutMs,
  isStartupWorkAllowed,
  STARTUP_SOURCE_TIMEOUT_MS,
} from './startup-budget';
import type { PlaybackSessionEvent, PlaybackSessionState } from './types';
import type { SearchResult } from '../types';

const sources: SearchResult[] = ['first', 'second', 'third'].map((key) => ({
  source: key,
  id: '1',
  title: '测试',
  year: '2026',
  poster: '',
  source_name: key,
  episodes: [`https://example.com/${key}/video.m3u8`],
}));

function load(state: PlaybackSessionState, key = 'first-1') {
  return reducePlaybackSession(state, {
    type: 'sources.loaded',
    sources,
    currentSourceKey: key,
    currentEpisodeIndex: 0,
    contentKey: '测试::2026',
    sourceStatuses: new Map(
      sources.map((item) => [`${item.source}-1`, { kind: 'direct' }])
    ),
  }).state;
}

function start() {
  return reducePlaybackSession(load(createInitialPlaybackSessionState()), {
    type: 'startup.started',
    nowMs: 0,
  }).state;
}

function media(state: PlaybackSessionState, attemptId = 1, key = 'first-1') {
  return reducePlaybackSession(load(state, key), {
    type: 'sourceChange.started',
    attemptId,
    sourceKey: key,
  }).state;
}

function tick(state: PlaybackSessionState, nowMs: number, currentTime = 0) {
  return reducePlaybackSession(state, {
    type: 'startup.tick',
    nowMs,
    snapshot: { currentTime },
  });
}

function sourceTimeout(
  state: PlaybackSessionState,
  attemptId = 1,
  sourceKey = 'first-1'
) {
  return reducePlaybackSession(state, {
    type: 'timer.sourceChangeTimeout',
    attemptId,
    sourceKey,
    nowMs: 1_000_000,
    snapshot: { currentTime: 0 },
  });
}

describe('startup budget authority', () => {
  it('waits only for recent resume progress from the current source attempt, up to the cap', () => {
    const state = media(start());
    const progress = {
      attemptId: 1,
      sourceKey: 'first-1',
      lastProgressAtMs: STARTUP_SOURCE_TIMEOUT_MS - 50,
      extraWaitMs: 2000,
    };
    const normalDeadline = {
      type: 'startup.tick',
      nowMs: STARTUP_SOURCE_TIMEOUT_MS,
    } as const;
    const active = reducePlaybackSession(state, normalDeadline, progress);
    expect(active.effects).toEqual([]);
    expect(active.state.startup).not.toBeNull();
    if (!active.state.startup) throw new Error('Expected active startup');
    expect(getStartupSourceTimeoutMs(active.state.startup, progress)).toBe(
      STARTUP_SOURCE_TIMEOUT_MS + 1150
    );
    const releasedProgress = {
      attemptId: 1,
      sourceKey: 'first-1',
      lastProgressAtMs: STARTUP_SOURCE_TIMEOUT_MS - 50,
    };
    const released = reducePlaybackSession(
      state,
      normalDeadline,
      releasedProgress
    );
    expect(released.effects).toEqual([]);
    expect(released.state.startup).not.toBeNull();
    if (!released.state.startup) throw new Error('Expected active startup');
    expect(
      getStartupSourceTimeoutMs(released.state.startup, releasedProgress)
    ).toBe(STARTUP_SOURCE_TIMEOUT_MS + 1150);

    const hardCap = reducePlaybackSession(
      active.state,
      { type: 'startup.tick', nowMs: STARTUP_SOURCE_TIMEOUT_MS + 2000 },
      { ...progress, lastProgressAtMs: STARTUP_SOURCE_TIMEOUT_MS + 1990 }
    );
    expect(hardCap.effects).toEqual([
      { type: 'startupSourceTimeout', attemptId: 1, sourceKey: 'first-1' },
    ]);
    const noLongerReceiving = reducePlaybackSession(
      active.state,
      { type: 'startup.tick', nowMs: STARTUP_SOURCE_TIMEOUT_MS + 1150 },
      progress
    );
    expect(noLongerReceiving.effects).toEqual(hardCap.effects);
    const oldAttempt = reducePlaybackSession(state, normalDeadline, {
      ...progress,
      attemptId: 2,
    });
    expect(oldAttempt.effects).toEqual(hardCap.effects);
    expect(reducePlaybackSession(active.state, normalDeadline).effects).toEqual(
      hardCap.effects
    );
  });

  it('counts preparation before a media element exists and emits only one exhaustion', () => {
    const running = reducePlaybackSession(createInitialPlaybackSessionState(), {
      type: 'startup.started',
      startedAtMs: 100,
      nowMs: 2100,
    }).state;
    expect(running.startup?.activeWaitMs).toBe(2000);
    expect(tick(running, 30099).effects).toEqual([]);
    const expired = tick(running, 30100);
    expect(expired.state.startup?.status).toBe('waiting-choice');
    expect(expired.effects).toEqual([
      { type: 'startupBudgetExhausted', sourceKey: null, attemptId: null },
    ]);
    expect(tick(expired.state, 60_000).effects).toEqual([]);
  });

  it('does not count pre-entry time while the page is hidden', () => {
    const running = reducePlaybackSession(createInitialPlaybackSessionState(), {
      type: 'startup.started',
      startedAtMs: 0,
      nowMs: 50_000,
      hidden: true,
    }).state;
    expect(running.startup?.activeWaitMs).toBe(0);
    expect(running.startup?.status).toBe('active');
    expect(isStartupWorkAllowed(running)).toBe(false);
  });

  it.each(['paused', 'hidden', 'autoplayBlocked'] as const)(
    'suspends both clocks during %s and resumes the remaining source budget',
    (flag) => {
      let state = tick(media(start()), 4000).state;
      state = reducePlaybackSession(state, {
        type: 'startup.activity',
        nowMs: 4000,
        [flag]: true,
      }).state;
      state = tick(state, 20_000).state;
      expect(state.startup?.activeWaitMs).toBe(4000);
      expect(state.startup?.sourceWaitMs).toBe(4000);
      expect(isStartupWorkAllowed(state)).toBe(false);
      expect(
        sourceTimeout(state).effects.some(
          (effect) => effect.type === 'switchSource'
        )
      ).toBe(false);
      state = reducePlaybackSession(state, {
        type: 'startup.activity',
        nowMs: 20_000,
        [flag]: false,
      }).state;
      const remaining = STARTUP_SOURCE_TIMEOUT_MS - 4000;
      expect(tick(state, 20_000 + remaining - 1).effects).toEqual([]);
      const due = tick(state, 20_000 + remaining);
      expect(due.effects).toEqual([
        { type: 'startupSourceTimeout', attemptId: 1, sourceKey: 'first-1' },
      ]);
      expect(tick(due.state, 20_000 + remaining + 1000).effects).toEqual([]);
    }
  );

  it('pausing at 29 seconds preserves one second after resume', () => {
    let state = tick(start(), 29_000).state;
    state = reducePlaybackSession(state, { type: 'user.pause' }).state;
    state = tick(state, 100_000).state;
    expect(state.startup?.activeWaitMs).toBe(29_000);
    state = reducePlaybackSession(state, { type: 'user.play' }).state;
    expect(tick(state, 100_999).effects).toEqual([]);
    expect(tick(state, 101_000).state.startup?.status).toBe('waiting-choice');
  });

  it('canplay stops only the source clock and expiry captures the restored playhead', () => {
    let state = tick(media(start()), 9000).state;
    state = reducePlaybackSession(state, {
      type: 'sourceChange.completed',
      attemptId: 1,
      sourceKey: 'first-1',
      automatic: false,
      nowMs: 1_000_000,
    }).state;
    expect(state.startup?.status).toBe('active');
    expect(tick(state, 29_999).effects).toEqual([]);
    const expired = tick(state, 30_000, 120);
    expect(expired.state.startup?.status).toBe('waiting-choice');
    expect(expired.state.recoveryResumeTime).toBe(120);
    expect(expired.state.pendingResumeTime).toBe(120);
  });

  it('does not reset total wait across auto switches or mark the final budget interruption failed', () => {
    let state = media(start());
    const first = tick(state, 10_000);
    expect(first.effects[0]?.type).toBe('startupSourceTimeout');
    const switched = sourceTimeout(first.state);
    expect(switched.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'switchSource',
          sourceKey: 'second-1',
        }),
      ])
    );
    state = media(switched.state, 2, 'second-1');
    const second = tick(state, 20_000);
    state = media(
      sourceTimeout(second.state, 2, 'second-1').state,
      3,
      'third-1'
    );
    const expired = tick(state, 30_000, 120);
    expect(expired.effects).toEqual([
      { type: 'startupBudgetExhausted', sourceKey: 'third-1', attemptId: 3 },
    ]);
    expect(expired.state.startup?.failedSourceKeys).toEqual(
      new Set(['first-1', 'second-1'])
    );
    expect(expired.state.startup?.interruptedSourceKey).toBe('third-1');

    const retried = reducePlaybackSession(expired.state, {
      type: 'startup.retry',
      nowMs: 40_000,
    });
    expect(retried.state.startup?.activeWaitMs).toBe(0);
    expect(retried.state.recoveredSourceKeys).toEqual(
      new Set(['first-1', 'second-1'])
    );
    expect(retried.state.recoveryResumeTime).toBe(120);
    expect(retried.state.startup?.failedSourceKeys).toEqual(
      new Set(['first-1', 'second-1'])
    );
  });

  it('retains explicitly failed sources when the overall budget later expires', () => {
    let state = media(start());
    state = reducePlaybackSession(state, {
      type: 'startup.sourceFailed',
      attemptId: 1,
      sourceKey: 'first-1',
      nowMs: 2000,
    }).state;
    const expired = tick(state, 30_000);
    expect(expired.state.startup?.interruptedSourceKey).toBeNull();
    const retried = reducePlaybackSession(expired.state, {
      type: 'startup.retry',
      nowMs: 40_000,
    });
    expect(retried.state.recoveredSourceKeys.has('first-1')).toBe(true);
  });

  it('accepts a genuine current-source recovery before expiry while discovery is still pending', () => {
    let state = reducePlaybackSession(media(start()), {
      type: 'sources.discoveryStarted',
      discoveryId: 1,
    }).state;
    state = reducePlaybackSession(state, {
      type: 'sources.loaded',
      sources: [sources[0]],
      currentSourceKey: 'first-1',
      currentEpisodeIndex: 0,
    }).state;
    state = sourceTimeout(tick(state, 10_000).state).state;
    expect(state.startup?.failedSourceKeys.has('first-1')).toBe(true);
    state = reducePlaybackSession(state, {
      type: 'sourceChange.completed',
      attemptId: 1,
      sourceKey: 'first-1',
      automatic: false,
      nowMs: 1_000_000,
    }).state;
    const result = reducePlaybackSession(state, {
      type: 'startup.frame',
      nowMs: 12_000,
      attemptId: 1,
    });
    expect(result.state.startup?.status).toBe('succeeded');
    expect(result.state.startup?.failedSourceKeys.has('first-1')).toBe(false);
    expect(result.state.recoveredSourceKeys.has('first-1')).toBe(false);
    expect(tick(result.state, 30_000).effects).toEqual([]);
  });

  it.each<PlaybackSessionEvent>([
    { type: 'sourceChange.started', attemptId: 2, sourceKey: 'second-1' },
    {
      type: 'sourceChange.completed',
      attemptId: 1,
      sourceKey: 'first-1',
      automatic: true,
      nowMs: 1_000_000,
    },
    {
      type: 'timer.sourceChangeTimeout',
      attemptId: 1,
      sourceKey: 'first-1',
      snapshot: { currentTime: 0 },
      nowMs: 1_000_000,
    },
    { type: 'video.error', snapshot: { currentTime: 0 }, nowMs: 1_000_000 },
    {
      type: 'recovery.runtimeEvidence',
      snapshot: { currentTime: 0 },
      nowMs: 1_000_000,
      evidence: { platform: 'hlsjs', hardFailure: true },
    },
    {
      type: 'recovery.switchSkipped',
      sourceKey: 'first-1',
      reason: 'source-timeout',
      snapshot: { currentTime: 0 },
      nowMs: 1_000_000,
    },
  ])('ignores late $type in choice states', (event) => {
    const completed = reducePlaybackSession(media(start()), {
      type: 'sourceChange.completed',
      attemptId: 1,
      sourceKey: 'first-1',
      automatic: false,
      nowMs: 1_000_000,
    }).state;
    const waiting = tick(completed, 30_000).state;
    for (const state of [
      waiting,
      reducePlaybackSession(waiting, {
        type: 'startup.chooseSource',
        nowMs: 31_000,
      }).state,
    ]) {
      const result = reducePlaybackSession(state, event);
      expect(result.state).toBe(state);
      expect(result.effects).toEqual([]);
    }
  });

  it('ignores late or wrong-source frames and succeeds only on the active attempt', () => {
    let state = tick(media(start()), 4000).state;
    state = media(state, 2, 'second-1');
    expect(
      reducePlaybackSession(state, {
        type: 'startup.frame',
        attemptId: 1,
        nowMs: 5000,
      }).state.startup?.status
    ).toBe('active');
    const ready = reducePlaybackSession(state, {
      type: 'startup.frame',
      attemptId: 2,
      nowMs: 5000,
    });
    expect(ready.state.startup?.status).toBe('succeeded');
    expect(tick(ready.state, 50_000).effects).toEqual([]);
    expect(isStartupWorkAllowed(ready.state)).toBe(true);
    const waiting = tick(state, 30_000).state;
    expect(
      reducePlaybackSession(waiting, {
        type: 'startup.frame',
        attemptId: 2,
        nowMs: 30_001,
      }).state.startup?.status
    ).toBe('waiting-choice');
  });

  it('fetches sources only in a fresh round and waits for explicit manual selection', () => {
    const waiting = tick(start(), 30_000).state;
    const selected = reducePlaybackSession(waiting, {
      type: 'startup.chooseSource',
      nowMs: 31_000,
    }).state;
    const fetching = reducePlaybackSession(selected, {
      type: 'startup.retry',
      nowMs: 40_000,
      mode: 'sources-only',
    }).state;
    expect(isStartupWorkAllowed(fetching)).toBe(false);
    expect(
      reducePlaybackSession(fetching, {
        type: 'sourceChange.started',
        attemptId: 1,
        sourceKey: 'first-1',
      }).state
    ).toBe(fetching);
    const ready = reducePlaybackSession(fetching, {
      type: 'startup.sourcesReady',
      nowMs: 42_000,
    });
    expect(ready.state.startup?.status).toBe('selecting-source');
    expect(ready.effects).toEqual([]);
    const play = reducePlaybackSession(ready.state, {
      type: 'startup.retry',
      nowMs: 50_000,
    }).state;
    expect(isStartupWorkAllowed(play)).toBe(true);
    expect(play.startup?.activeWaitMs).toBe(0);
  });

  it('permits paused hard-failure disclosure without automatic recovery', () => {
    const paused = reducePlaybackSession(media(start()), {
      type: 'user.pause',
    }).state;
    const result = reducePlaybackSession(paused, {
      type: 'video.error',
      nowMs: 1_000_000,
      snapshot: { currentTime: 0 },
    });
    expect(result.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'showInPlayerFailure',
          reason: 'source-unavailable-paused',
        }),
      ])
    );
    expect(
      result.effects.some(
        (effect) =>
          effect.type === 'switchSource' || effect.type === 'sameSourceRecover'
      )
    ).toBe(false);
    const pending = reducePlaybackSession(paused, {
      type: 'sources.discoveryStarted',
      discoveryId: 1,
    }).state;
    expect(
      reducePlaybackSession(pending, {
        type: 'video.error',
        nowMs: 1_000_000,
        snapshot: { currentTime: 0 },
      }).effects.some((effect) => effect.type === 'showInPlayerFailure')
    ).toBe(false);
  });

  it('does not change legacy or post-start playback recovery', () => {
    const legacy = load(createInitialPlaybackSessionState());
    const started = reducePlaybackSession(media(start()), {
      type: 'startup.frame',
      nowMs: 1000,
      attemptId: 1,
    }).state;
    for (const state of [legacy, started]) {
      expect(
        allowsAutomaticEffect(state, 'auto-source-switch', 1_000_000)
      ).toBe(true);
      const failed = reducePlaybackSession(state, {
        type: 'recovery.runtimeEvidence',
        nowMs: 1_000_000,
        snapshot: { currentTime: 120 },
        evidence: { platform: 'hlsjs', hardFailure: true },
      });
      expect(failed.effects).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'switchSource' }),
        ])
      );
    }
  });

  it('leaves budget headroom for probeRecoverySources after 4 blind startup switches inside 30s', () => {
    const coldSources: SearchResult[] = [
      'first',
      'second',
      'third',
      'fourth',
      'fifth',
      'sixth',
      'seventh',
    ].map((key) => ({
      source: key,
      id: '1',
      title: '测试',
      year: '2026',
      poster: '',
      source_name: key,
      episodes: [`https://${key}.example.com/video.m3u8`],
    }));

    let state = reducePlaybackSession(createInitialPlaybackSessionState(), {
      type: 'sources.loaded',
      sources: coldSources,
      currentSourceKey: 'first-1',
      currentEpisodeIndex: 0,
      contentKey: '测试::2026',
      sourceStatuses: new Map(),
    }).state;
    state = reducePlaybackSession(state, {
      type: 'startup.started',
      nowMs: 0,
    }).state;
    state = reducePlaybackSession(state, {
      type: 'sourceChange.started',
      attemptId: 1,
      sourceKey: 'first-1',
    }).state;

    // 1st timeout at 8s -> blind switch #1 to second-1
    const t1 = tick(state, STARTUP_SOURCE_TIMEOUT_MS);
    expect(t1.effects).toEqual([
      { type: 'startupSourceTimeout', attemptId: 1, sourceKey: 'first-1' },
    ]);
    const sw1 = sourceTimeout(t1.state, 1, 'first-1');
    expect(sw1.effects).toContainEqual(
      expect.objectContaining({ type: 'switchSource', sourceKey: 'second-1' })
    );
    state = reducePlaybackSession(sw1.state, {
      type: 'sources.loaded',
      sources: coldSources,
      currentSourceKey: 'second-1',
      currentEpisodeIndex: 0,
      contentKey: '测试::2026',
      sourceStatuses: new Map(),
    }).state;
    state = reducePlaybackSession(state, {
      type: 'sourceChange.started',
      attemptId: 2,
      sourceKey: 'second-1',
    }).state;

    // 2nd timeout at 16s -> blind switch #2 to third-1
    const t2 = tick(state, STARTUP_SOURCE_TIMEOUT_MS * 2);
    expect(t2.effects).toEqual([
      { type: 'startupSourceTimeout', attemptId: 2, sourceKey: 'second-1' },
    ]);
    const sw2 = sourceTimeout(t2.state, 2, 'second-1');
    expect(sw2.effects).toContainEqual(
      expect.objectContaining({ type: 'switchSource', sourceKey: 'third-1' })
    );
    state = reducePlaybackSession(sw2.state, {
      type: 'sources.loaded',
      sources: coldSources,
      currentSourceKey: 'third-1',
      currentEpisodeIndex: 0,
      contentKey: '测试::2026',
      sourceStatuses: new Map(),
    }).state;
    state = reducePlaybackSession(state, {
      type: 'sourceChange.started',
      attemptId: 3,
      sourceKey: 'third-1',
    }).state;

    // 3rd timeout at 24s (< 30s!) -> blind switch #3 to fourth-1
    const t3 = tick(state, STARTUP_SOURCE_TIMEOUT_MS * 3);
    expect(t3.state.startup?.status).toBe('active');
    expect(t3.effects).toEqual([
      { type: 'startupSourceTimeout', attemptId: 3, sourceKey: 'third-1' },
    ]);
    const sw3 = sourceTimeout(t3.state, 3, 'third-1');
    expect(sw3.effects).toContainEqual(
      expect.objectContaining({ type: 'switchSource', sourceKey: 'fourth-1' })
    );
    state = reducePlaybackSession(sw3.state, {
      type: 'sources.loaded',
      sources: coldSources,
      currentSourceKey: 'fourth-1',
      currentEpisodeIndex: 0,
      contentKey: '测试::2026',
      sourceStatuses: new Map(),
    }).state;
    state = reducePlaybackSession(state, {
      type: 'sourceChange.started',
      attemptId: 4,
      sourceKey: 'fourth-1',
    }).state;

    // Fast fatal failure at 25s -> blind switch #4 to fifth-1
    const sw4 = reducePlaybackSession(state, {
      type: 'recovery.runtimeEvidence',
      nowMs: STARTUP_SOURCE_TIMEOUT_MS * 3 + 1_000,
      snapshot: { currentTime: 0 },
      evidence: {
        platform: 'hlsjs',
        hardFailure: true,
        terminalHttpDead: true,
      },
    });
    expect(sw4.effects).toContainEqual(
      expect.objectContaining({ type: 'switchSource', sourceKey: 'fifth-1' })
    );
    state = reducePlaybackSession(sw4.state, {
      type: 'sources.loaded',
      sources: coldSources,
      currentSourceKey: 'fifth-1',
      currentEpisodeIndex: 0,
      contentKey: '测试::2026',
      sourceStatuses: new Map(),
    }).state;
    state = reducePlaybackSession(state, {
      type: 'sourceChange.started',
      attemptId: 5,
      sourceKey: 'fifth-1',
    }).state;

    // 5th failure at 26s (< 30s!) -> emits probeRecoverySources with 4s left!
    const probed = reducePlaybackSession(state, {
      type: 'recovery.runtimeEvidence',
      nowMs: STARTUP_SOURCE_TIMEOUT_MS * 3 + 2_000,
      snapshot: { currentTime: 0 },
      evidence: {
        platform: 'hlsjs',
        hardFailure: true,
        terminalHttpDead: true,
      },
    });
    expect(probed.effects).toContainEqual(
      expect.objectContaining({ type: 'probeRecoverySources' })
    );
  });

  it('supports optional adapter sinks without changing existing effect handlers', () => {
    const onStartupBudgetExhausted = jest.fn();
    const onStartupSourceTimeout = jest.fn();
    const sink = {
      onSwitchSource: jest.fn(),
      onSameSourceRecover: jest.fn(),
      onApplyRecoveryResume: jest.fn(),
      onStartupBudgetExhausted,
      onStartupSourceTimeout,
    };
    executePlaybackSessionEffects(
      [
        { type: 'startupBudgetExhausted', sourceKey: null, attemptId: null },
        { type: 'startupSourceTimeout', attemptId: 1, sourceKey: 'first-1' },
      ],
      sink
    );
    expect(onStartupBudgetExhausted).toHaveBeenCalledTimes(1);
    expect(onStartupSourceTimeout).toHaveBeenCalledWith({
      type: 'startupSourceTimeout',
      attemptId: 1,
      sourceKey: 'first-1',
    });
    expect(sink.onSwitchSource).not.toHaveBeenCalled();
  });
});
