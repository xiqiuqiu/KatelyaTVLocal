import type { SearchResult, SourceStatus } from '@/lib/types';

import {
  advanceRecoveryLadder,
  ESCAPE_BUDGET_RESET_HEALTHY_SECONDS,
  HEALTHY_SUSTAINED_SECONDS,
  isConfirmedBadPointFault,
} from './recovery';
import {
  createInitialPlaybackSessionState,
  reducePlaybackSession,
} from './reducer';
import type {
  PlaybackSessionEffect,
  PlaybackSessionState,
  RecoveryRuntimeEvidence,
} from './types';

function createSource(
  source: string,
  id: string,
  episodes: string[] = [
    `https://${source}.cdn.test/ep1.m3u8`,
    `https://${source}.cdn.test/ep2.m3u8`,
  ]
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

function loadPlaying(
  sources: SearchResult[],
  options: {
    currentSourceKey?: string;
    currentEpisodeIndex?: number;
    contentKey?: string;
    sourceStatuses?: Map<string, SourceStatus>;
    sourceScores?: Map<string, { score: number }>;
  } = {}
): PlaybackSessionState {
  const loaded = reducePlaybackSession(createInitialPlaybackSessionState(), {
    type: 'sources.loaded',
    sources,
    currentSourceKey:
      options.currentSourceKey ?? `${sources[0].source}-${sources[0].id}`,
    currentEpisodeIndex: options.currentEpisodeIndex ?? 0,
    contentKey: options.contentKey ?? 'drama::2026',
    sourceStatuses: options.sourceStatuses ?? new Map(),
    sourceScores: options.sourceScores ?? new Map(),
  }).state;
  return reducePlaybackSession(loaded, { type: 'user.play' }).state;
}

function findSameSourceRecover(
  effects: PlaybackSessionEffect[]
): Extract<PlaybackSessionEffect, { type: 'sameSourceRecover' }> | null {
  const found = effects.find((e) => e.type === 'sameSourceRecover');
  return found && found.type === 'sameSourceRecover' ? found : null;
}

function reachExhaustedSoloSource(nowMs = 10_000): PlaybackSessionState {
  const solo = loadPlaying([createSource('aqy', '7645')]);
  const res = reducePlaybackSession(solo, {
    type: 'recovery.runtimeEvidence',
    nowMs,
    snapshot: { currentTime: 120, duration: 2400, readyState: 2 },
    evidence: {
      platform: 'hlsjs',
      stallCandidate: true,
      starved: true,
    },
  });
  expect(res.state.recoveryStage).toBe('exhausted');
  expect(res.effects).toContainEqual(
    expect.objectContaining({
      type: 'showInPlayerFailure',
      reason: 'recovery-exhausted',
    })
  );
  return res.state;
}

describe('Slow-network resilience & PlaybackSession recovery fixes', () => {
  describe('D4-A: strict sticky exhausted + 30s sustained healthy reset', () => {
    it('D1 trace 219c5743 (aqy-7645): never re-enters R0 or re-emits recovery-exhausted on 3s stall/starvation ticks', () => {
      let state = reachExhaustedSoloSource(10_000);

      const followUpEvents = [
        {
          type: 'video.waiting' as const,
          nowMs: 13_000,
          snapshot: { currentTime: 120, duration: 2400, readyState: 2 },
        },
        {
          type: 'video.stalled' as const,
          nowMs: 16_000,
          snapshot: { currentTime: 120, duration: 2400, readyState: 2 },
        },
        {
          type: 'recovery.runtimeEvidence' as const,
          nowMs: 19_000,
          snapshot: { currentTime: 120, duration: 2400, readyState: 2 },
          evidence: {
            platform: 'hlsjs' as const,
            stallCandidate: true,
            starved: true,
          },
        },
        {
          type: 'recovery.runtimeEvidence' as const,
          nowMs: 22_000,
          snapshot: { currentTime: 120, duration: 2400, readyState: 2 },
          evidence: {
            platform: 'hlsjs' as const,
            stallCandidate: true,
            errorClass: 'network' as const,
            hls: { stallCount: 3, fatal: false, errorType: 'networkError' },
          },
        },
        {
          type: 'video.error' as const,
          nowMs: 25_000,
          snapshot: { currentTime: 120, duration: 2400, readyState: 2 },
          errorCode: 2,
        },
      ];

      for (const event of followUpEvents) {
        const next = reducePlaybackSession(state, event);
        expect(next.state.recoveryStage).toBe('exhausted');
        expect(next.state.stallEpisodeActive).toBe(false);
        expect(next.state.recoveryInFlight).toBeNull();
        expect(next.effects).toEqual([]);
        state = next.state;
      }
    });

    it('D1 trace b5351051: 3.5s brief healthy beat does NOT clear exhausted, while 30s sustained healthy playback DOES reset it', () => {
      let state = reachExhaustedSoloSource(10_000);
      let currentTime = 120;
      let nowMs = 11_000;

      // Anchor + 5s (> HEALTHY_SUSTAINED_SECONDS = 3.5s, < 30s) healthy ticks
      for (let i = 0; i <= 10; i += 1) {
        const tick = reducePlaybackSession(state, {
          type: 'recovery.progressHealthy',
          nowMs,
          snapshot: { currentTime, duration: 2400, readyState: 4 },
        });
        expect(tick.state.recoveryStage).toBe('exhausted');
        expect(
          tick.effects.some(
            (e) =>
              e.type === 'emitDebugEvent' &&
              e.eventType === 'recovery.stall-episode.ended'
          )
        ).toBe(false);
        state = tick.state;
        nowMs += 500;
        currentTime += 0.5;
      }

      // Sanity: we exceeded the short 3.5s threshold but stayed exhausted
      expect(currentTime - 120).toBeGreaterThan(HEALTHY_SUSTAINED_SECONDS);
      expect(state.recoveryStage).toBe('exhausted');

      // A stall arrives after the brief healthy beat -> breaks continuity,
      // MUST stay exhausted and emit ZERO recovery-exhausted / showInPlayerFailure!
      const briefStall = reducePlaybackSession(state, {
        type: 'recovery.runtimeEvidence',
        nowMs,
        snapshot: { currentTime, duration: 2400, readyState: 2 },
        evidence: {
          platform: 'hlsjs',
          stallCandidate: true,
          starved: true,
        },
      });
      expect(briefStall.state.recoveryStage).toBe('exhausted');
      expect(briefStall.state.healthyProgressAnchorMs).toBeNull();
      expect(briefStall.effects).toEqual([]);

      // Now playback runs continuously healthy for 29s -> still exhausted
      state = briefStall.state;
      const runStartMs = nowMs + 1_000;
      const runStartTime = currentTime;
      state = reducePlaybackSession(state, {
        type: 'recovery.progressHealthy',
        nowMs: runStartMs,
        snapshot: { currentTime: runStartTime, duration: 2400, readyState: 4 },
      }).state;
      const at29s = reducePlaybackSession(state, {
        type: 'recovery.progressHealthy',
        nowMs: runStartMs + 29_000,
        snapshot: {
          currentTime: runStartTime + 29,
          duration: 2400,
          readyState: 4,
        },
      });
      expect(at29s.state.recoveryStage).toBe('exhausted');

      // Reaching 30s continuous healthy playback cleanly resets exhausted -> idle
      const at30s = reducePlaybackSession(at29s.state, {
        type: 'recovery.progressHealthy',
        nowMs: runStartMs + ESCAPE_BUDGET_RESET_HEALTHY_SECONDS * 1000,
        snapshot: {
          currentTime: runStartTime + ESCAPE_BUDGET_RESET_HEALTHY_SECONDS,
          duration: 2400,
          readyState: 4,
        },
      });
      expect(at30s.state.recoveryStage).toBe('idle');
      expect(at30s.state.stallEpisodeActive).toBe(false);
      expect(at30s.effects).toContainEqual(
        expect.objectContaining({
          type: 'emitDebugEvent',
          eventType: 'recovery.stall-episode.ended',
          details: expect.objectContaining({ previousStage: 'exhausted' }),
        })
      );

      // After 30s reset, a new stall can cleanly re-enter R0
      const freshStall = reducePlaybackSession(at30s.state, {
        type: 'video.waiting',
        nowMs: runStartMs + 35_000,
        snapshot: {
          currentTime: runStartTime + 35,
          duration: 2400,
          readyState: 2,
        },
      });
      expect(freshStall.state.recoveryStage).toBe('R0');
      expect(freshStall.state.stallEpisodeActive).toBe(true);
    });

    it('preserves explicit exhausted reset paths while keeping user.play and ambiguous seeks sticky', () => {
      const exhausted = reachExhaustedSoloSource(10_000);

      // user.play does NOT silently clear exhausted
      const afterPlay = reducePlaybackSession(exhausted, { type: 'user.play' });
      expect(afterPlay.state.recoveryStage).toBe('exhausted');

      // Ambiguous browser seeking (confirmedUserGesture: false) does NOT clear exhausted
      const afterAmbiguousSeek = reducePlaybackSession(exhausted, {
        type: 'user.seekStarted',
        nowMs: 11_000,
        confirmedUserGesture: false,
      });
      expect(afterAmbiguousSeek.state.recoveryStage).toBe('exhausted');

      // Same-source background sources.loaded refresh does NOT clear exhausted
      const afterSameSourceReload = reducePlaybackSession(exhausted, {
        type: 'sources.loaded',
        sources: exhausted.sources,
        currentSourceKey: 'aqy-7645',
        currentEpisodeIndex: 0,
        contentKey: 'drama::2026',
      });
      expect(afterSameSourceReload.state.recoveryStage).toBe('exhausted');

      // Explicit resets DO clear exhausted -> idle
      expect(
        reducePlaybackSession(exhausted, {
          type: 'user.switchSource',
          sourceKey: 'alt-2',
          nowMs: 12_000,
        }).state.recoveryStage
      ).toBe('idle');

      expect(
        reducePlaybackSession(exhausted, {
          type: 'user.switchEpisode',
          episodeIndex: 1,
          nowMs: 12_000,
        }).state.recoveryStage
      ).toBe('idle');

      expect(
        reducePlaybackSession(exhausted, {
          type: 'user.seekStarted',
          nowMs: 12_000,
          confirmedUserGesture: true,
        }).state.recoveryStage
      ).toBe('idle');

      expect(
        reducePlaybackSession(exhausted, {
          type: 'recovery.cancel',
        }).state.recoveryStage
      ).toBe('idle');

      expect(
        reducePlaybackSession(exhausted, {
          type: 'recoveredSources.reset',
        }).state.recoveryStage
      ).toBe('idle');

      expect(
        reducePlaybackSession(exhausted, {
          type: 'sources.loaded',
          sources: [createSource('aqy', '7645'), createSource('alt', '2')],
          currentSourceKey: 'alt-2',
          currentEpisodeIndex: 0,
          contentKey: 'drama::2026',
        }).state.recoveryStage
      ).toBe('idle');
    });
  });

  describe('Decision 3A: confirmed-fault-only Bad Point recording', () => {
    it('classifies confirmed vs unconfirmed faults accurately via isConfirmedBadPointFault', () => {
      // Legacy omitted evidence keeps backward compatibility
      expect(isConfirmedBadPointFault(null)).toBe(true);
      expect(isConfirmedBadPointFault(undefined)).toBe(true);

      // Explicit confirmedFault overrides
      expect(
        isConfirmedBadPointFault({
          platform: 'hlsjs',
          confirmedFault: false,
          singleSegmentFault: true,
          errorClass: 'media',
          hls: { stallCount: 1, fatal: true },
        })
      ).toBe(false);
      expect(
        isConfirmedBadPointFault({
          platform: 'hlsjs',
          confirmedFault: true,
          errorClass: 'network',
        })
      ).toBe(true);

      // Soft network / transient timeout -> NOT confirmed fault
      expect(
        isConfirmedBadPointFault({
          platform: 'hlsjs',
          errorClass: 'network',
          hardFailure: false,
          hls: { stallCount: 2, fatal: false, errorType: 'networkError' },
        })
      ).toBe(false);
      expect(
        isConfirmedBadPointFault({
          platform: 'hlsjs',
          transientTimeout: true,
          hardFailure: false,
          hls: { stallCount: 1, fatal: false },
        })
      ).toBe(false);

      // Confirmed faults: singleSegmentFault, media error, non-transient fatal
      expect(
        isConfirmedBadPointFault({
          platform: 'hlsjs',
          singleSegmentFault: true,
          errorClass: 'network',
          hardFailure: true,
          hls: { stallCount: 1, fatal: true, errorType: 'networkError' },
        })
      ).toBe(true);
      expect(
        isConfirmedBadPointFault({
          platform: 'hlsjs',
          errorClass: 'media',
          hls: { stallCount: 1, fatal: false, errorType: 'mediaError' },
        })
      ).toBe(true);
      expect(
        isConfirmedBadPointFault({
          platform: 'hlsjs',
          hls: { stallCount: 1, fatal: true },
        })
      ).toBe(true);
    });

    it('does NOT record a Bad Point during R2 on pure soft network / slow-TTFB stalls and still escalates cleanly to R3', () => {
      let state = loadPlaying(
        [createSource('slow', '1'), createSource('direct', '2')],
        {
          sourceStatuses: new Map<string, SourceStatus>([
            ['direct-2', { kind: 'direct' }],
          ]),
        }
      );
      const softNetworkEvidence: RecoveryRuntimeEvidence = {
        platform: 'hlsjs',
        stallCandidate: true,
        errorClass: 'network',
        hardFailure: false,
        hls: { stallCount: 2, fatal: false, errorType: 'networkError' },
      };

      let sawR2 = false;
      let switchedToDirect = false;
      for (let tick = 0; tick < 20; tick += 1) {
        const nowMs = 10_000 + tick * 3_000;
        const step = reducePlaybackSession(state, {
          type: 'recovery.runtimeEvidence',
          nowMs,
          snapshot: { currentTime: 150, duration: 1200, readyState: 2 },
          evidence: softNetworkEvidence,
        });
        state = step.state;

        expect(state.badPoints).toEqual([]);
        expect(
          step.effects.some(
            (e) =>
              e.type === 'emitDebugEvent' &&
              e.eventType === 'badPoint.remembered'
          )
        ).toBe(false);

        if (
          step.effects.some(
            (e) => e.type === 'switchSource' && e.sourceKey === 'direct-2'
          )
        ) {
          switchedToDirect = true;
          break;
        }
        const rec = findSameSourceRecover(step.effects);
        if (rec) {
          if (rec.stage === 'R2') {
            sawR2 = true;
          }
          state = reducePlaybackSession(state, {
            type: 'recovery.effectSettled',
            kind: rec.stage,
            nowMs: nowMs + 100,
          }).state;
        }
      }

      expect(sawR2).toBe(true);
      expect(switchedToDirect).toBe(true);
      expect(state.badPoints).toEqual([]);
    });

    it('does NOT record a Bad Point when recovery.seekTimeout escalates from R1 into R2', () => {
      let state = loadPlaying(
        [createSource('slow', '1'), createSource('direct', '2')],
        {
          sourceStatuses: new Map<string, SourceStatus>([
            ['direct-2', { kind: 'direct' }],
          ]),
        }
      );
      // Put state at R1 attempt 3 in-flight so seekTimeout escalates to R2
      state = {
        ...state,
        recoveryStage: 'R1',
        stallEpisodeActive: true,
        r0EnteredAtMs: 1_000,
        r1AttemptCount: 3,
        recoveryInFlight: 'R1',
      };

      const timedOut = reducePlaybackSession(state, {
        type: 'recovery.seekTimeout',
        kind: 'R1',
        nowMs: 12_000,
        snapshot: { currentTime: 240, duration: 1200, readyState: 2 },
      });

      const r2 = findSameSourceRecover(timedOut.effects);
      expect(r2).toMatchObject({ stage: 'R2', action: 'escape-bad-point' });
      expect(timedOut.state.badPoints).toEqual([]);
      expect(
        timedOut.effects.some(
          (e) =>
            e.type === 'emitDebugEvent' && e.eventType === 'badPoint.remembered'
        )
      ).toBe(false);
    });

    it('D1 trace 6746b0de: confirmed single-segment 404 DOES record a Bad Point and R2 forward-escapes cleanly', () => {
      const state = loadPlaying(
        [createSource('current', '1'), createSource('direct', '2')],
        {
          sourceStatuses: new Map<string, SourceStatus>([
            ['direct-2', { kind: 'direct' }],
          ]),
        }
      );

      const rescued = reducePlaybackSession(state, {
        type: 'recovery.runtimeEvidence',
        nowMs: 10_000,
        snapshot: {
          currentTime: 320,
          duration: 2400,
          readyState: 3,
          nearbySegmentDurationSeconds: 5,
        },
        evidence: {
          platform: 'hlsjs',
          hardFailure: true,
          singleSegmentFault: true,
          confirmedFault: true,
          errorClass: 'network',
          hls: { stallCount: 1, fatal: true, errorType: 'networkError' },
        },
      });

      expect(rescued.effects.some((e) => e.type === 'switchSource')).toBe(
        false
      );
      expect(findSameSourceRecover(rescued.effects)).toMatchObject({
        stage: 'R2',
        action: 'escape-bad-point',
        targetTime: 325,
      });
      expect(rescued.state.badPoints).toHaveLength(1);
      expect(rescued.state.badPoints[0]).toMatchObject({
        sourceKey: 'current-1',
        timeSeconds: 320,
        escapeEndSeconds: 325,
      });
      expect(rescued.effects).toContainEqual(
        expect.objectContaining({
          type: 'emitDebugEvent',
          eventType: 'badPoint.remembered',
        })
      );
    });
  });

  describe('D1-C: fatal short-circuit during in-flight R2', () => {
    it('D1 trace c489d741: fatal 404 during in-flight R2 immediately short-circuits to R3 without waiting for seekTimeout', () => {
      const state = loadPlaying(
        [createSource('broken', '1'), createSource('direct', '2')],
        {
          sourceStatuses: new Map<string, SourceStatus>([
            ['direct-2', { kind: 'direct' }],
          ]),
        }
      );

      // Step 1: Single-segment fault triggers R2 forward escape (120 -> 124)
      const r2 = reducePlaybackSession(state, {
        type: 'recovery.runtimeEvidence',
        nowMs: 10_000,
        snapshot: {
          currentTime: 120,
          duration: 1800,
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
      expect(r2.state.recoveryStage).toBe('R2');
      expect(r2.state.recoveryInFlight).toBe('R2');
      expect(r2.state.recoveryResumeTime).toBe(124);

      // Step 2: Soft waiting while R2 is in-flight still waits (no premature escalation)
      const softWaiting = reducePlaybackSession(r2.state, {
        type: 'video.waiting',
        nowMs: 10_500,
        snapshot: { currentTime: 124, duration: 1800, readyState: 1 },
      });
      expect(softWaiting.state.recoveryInFlight).toBe('R2');
      expect(softWaiting.effects).toEqual([]);

      // Step 3: Fatal 404 on the R2 target segment arrives while recoveryInFlight === 'R2'
      // Must IMMEDIATELY short-circuit to R3 switchSource without waiting for seekTimeout!
      const fatalDuringR2 = reducePlaybackSession(r2.state, {
        type: 'recovery.runtimeEvidence',
        nowMs: 10_800,
        snapshot: { currentTime: 124, duration: 1800, readyState: 1 },
        evidence: {
          platform: 'hlsjs',
          hardFailure: true,
          singleSegmentFault: true,
          terminalHttpDead: true,
          errorClass: 'network',
          hls: { stallCount: 2, fatal: true, errorType: 'networkError' },
        },
      });

      expect(fatalDuringR2.state.recoveryStage).toBe('R3');
      expect(fatalDuringR2.state.recoveryInFlight).toBe('R3');
      expect(fatalDuringR2.effects).toContainEqual(
        expect.objectContaining({
          type: 'switchSource',
          sourceKey: 'direct-2',
          resumeTime: 124,
        })
      );
      expect(fatalDuringR2.effects).toContainEqual(
        expect.objectContaining({
          type: 'showAutoSourceSwitchUndo',
          previousSourceKey: 'broken-1',
          currentSourceKey: 'direct-2',
        })
      );
    });

    it('short-circuits cleanly to exhausted + showInPlayerFailure when fatal hits during in-flight R2 with no alternate candidates', () => {
      const state = loadPlaying([createSource('solo', '1')]);
      const r2 = reducePlaybackSession(state, {
        type: 'recovery.runtimeEvidence',
        nowMs: 10_000,
        snapshot: {
          currentTime: 120,
          duration: 1800,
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

      const fatalDuringR2 = reducePlaybackSession(r2.state, {
        type: 'recovery.runtimeEvidence',
        nowMs: 10_600,
        snapshot: { currentTime: 124, duration: 1800, readyState: 1 },
        evidence: {
          platform: 'hlsjs',
          hls: { stallCount: 2, fatal: true, errorType: 'networkError' },
        },
      });

      expect(fatalDuringR2.state.recoveryStage).toBe('exhausted');
      expect(fatalDuringR2.state.stallEpisodeActive).toBe(false);
      expect(fatalDuringR2.state.recoveryInFlight).toBeNull();
      expect(fatalDuringR2.effects).toContainEqual(
        expect.objectContaining({
          type: 'showInPlayerFailure',
          reason: 'recovery-exhausted',
        })
      );
    });

    it('clears recoveryInFlight in advanceRecoveryLadder and short-circuits terminalHttpDead during in-flight R2 without hardFailure flag', () => {
      const state = loadPlaying(
        [createSource('broken', '1'), createSource('direct', '2')],
        {
          sourceStatuses: new Map<string, SourceStatus>([
            ['direct-2', { kind: 'direct' }],
          ]),
        }
      );
      const inFlightR2: PlaybackSessionState = {
        ...state,
        recoveryStage: 'R2',
        stallEpisodeActive: true,
        r2AttemptCount: 1,
        recoveryInFlight: 'R2',
        recoveryResumeTime: 124,
        pendingResumeTime: 124,
      };

      // Direct ladder contract: fatal during in-flight R2 clears recoveryInFlight immediately
      const ladder = advanceRecoveryLadder(inFlightR2, {
        snapshot: { currentTime: 124, duration: 1800, readyState: 1 },
        nowMs: 11_000,
        evidence: {
          platform: 'hlsjs',
          terminalHttpDead: true,
        },
      });
      expect(ladder.state.recoveryInFlight).toBeNull();
      expect(ladder.effects).toContainEqual(
        expect.objectContaining({
          type: 'emitDebugEvent',
          eventType: 'recovery.stage.exhausted-same-source',
        })
      );

      // Reducer path with terminalHttpDead-only evidence short-circuits straight to R3 switchSource
      const reduced = reducePlaybackSession(inFlightR2, {
        type: 'recovery.runtimeEvidence',
        nowMs: 11_000,
        snapshot: { currentTime: 124, duration: 1800, readyState: 1 },
        evidence: {
          platform: 'hlsjs',
          terminalHttpDead: true,
        },
      });
      expect(reduced.state.recoveryStage).toBe('R3');
      expect(reduced.effects).toContainEqual(
        expect.objectContaining({
          type: 'switchSource',
          sourceKey: 'direct-2',
          resumeTime: 124,
        })
      );
    });
  });

  describe('Decision 1A: network_suspect stay-put signal', () => {
    it('holds current source on soft ladder R3 evaluation when networkSuspect is true', () => {
      let state = loadPlaying(
        [createSource('slow-cur', '1'), createSource('direct-alt', '2')],
        {
          sourceStatuses: new Map<string, SourceStatus>([
            ['direct-alt-2', { kind: 'direct' }],
          ]),
        }
      );
      const softSuspectEvidence: RecoveryRuntimeEvidence = {
        platform: 'hlsjs',
        stallCandidate: true,
        errorClass: 'network',
        networkSuspect: true,
        hls: { stallCount: 2, fatal: false, errorType: 'networkError' },
      };

      let sawHold = false;
      for (let tick = 0; tick < 20; tick += 1) {
        const nowMs = 10_000 + tick * 3_000;
        const step = reducePlaybackSession(state, {
          type: 'recovery.runtimeEvidence',
          nowMs,
          snapshot: { currentTime: 220, duration: 1800, readyState: 2 },
          evidence: softSuspectEvidence,
        });
        state = step.state;
        expect(step.effects.some((e) => e.type === 'switchSource')).toBe(false);
        if (
          step.effects.some(
            (e) =>
              e.type === 'emitDebugEvent' &&
              e.eventType === 'recovery.network-suspect-hold'
          )
        ) {
          sawHold = true;
          break;
        }
        const rec = findSameSourceRecover(step.effects);
        if (rec) {
          state = reducePlaybackSession(state, {
            type: 'recovery.effectSettled',
            kind: rec.stage,
            nowMs: nowMs + 100,
          }).state;
        }
      }

      expect(sawHold).toBe(true);
      expect(state.currentSourceKey).toBe('slow-cur-1');
    });
    it('holds current source and emits recovery.network-suspect-hold on soft starvation instead of switching blindly', () => {
      const state = loadPlaying(
        [createSource('slow-cur', '1'), createSource('direct-alt', '2')],
        {
          sourceStatuses: new Map<string, SourceStatus>([
            ['direct-alt-2', { kind: 'direct' }],
          ]),
        }
      );

      const held = reducePlaybackSession(state, {
        type: 'recovery.runtimeEvidence',
        nowMs: 20_000,
        snapshot: { currentTime: 300, duration: 1800, readyState: 2 },
        evidence: {
          platform: 'hlsjs',
          stallCandidate: true,
          starved: true,
          networkSuspect: true,
        },
      });

      expect(held.effects.some((e) => e.type === 'switchSource')).toBe(false);
      expect(held.effects.some((e) => e.type === 'probeRecoverySources')).toBe(
        false
      );
      expect(held.effects.some((e) => e.type === 'showInPlayerFailure')).toBe(
        false
      );
      expect(held.state.currentSourceKey).toBe('slow-cur-1');
      expect(held.state.recoveryStage).toBe('idle');
      expect(held.effects).toContainEqual(
        expect.objectContaining({
          type: 'emitDebugEvent',
          eventType: 'recovery.network-suspect-hold',
        })
      );
    });

    it('immediately switches source when a fatal / terminal dead failure arrives even with networkSuspect: true', () => {
      const state = loadPlaying(
        [createSource('dead-cur', '1'), createSource('direct-alt', '2')],
        {
          sourceStatuses: new Map<string, SourceStatus>([
            ['direct-alt-2', { kind: 'direct' }],
          ]),
        }
      );

      const switched = reducePlaybackSession(state, {
        type: 'recovery.runtimeEvidence',
        nowMs: 20_000,
        snapshot: { currentTime: 300, duration: 1800, readyState: 2 },
        evidence: {
          platform: 'hlsjs',
          hardFailure: true,
          terminalHttpDead: true,
          networkSuspect: true,
          hls: { stallCount: 1, fatal: true, errorType: 'networkError' },
        },
      });

      expect(switched.effects).toContainEqual(
        expect.objectContaining({
          type: 'switchSource',
          sourceKey: 'direct-alt-2',
        })
      );
      expect(
        switched.effects.some(
          (e) =>
            e.type === 'emitDebugEvent' &&
            e.eventType === 'recovery.network-suspect-hold'
        )
      ).toBe(false);
    });
  });

  describe('ADR 0007 / 0009 Playback Intent protection', () => {
    it('blocks fatal R2 short-circuit and networkSuspect hold while user-paused', () => {
      const base = loadPlaying(
        [createSource('cur', '1'), createSource('direct', '2')],
        {
          sourceStatuses: new Map<string, SourceStatus>([
            ['direct-2', { kind: 'direct' }],
          ]),
        }
      );
      const paused: PlaybackSessionState = {
        ...reducePlaybackSession(base, { type: 'user.pause' }).state,
        recoveryStage: 'R2',
        stallEpisodeActive: true,
        recoveryInFlight: 'R2',
      };

      const fatalWhilePaused = reducePlaybackSession(paused, {
        type: 'recovery.runtimeEvidence',
        nowMs: 12_000,
        snapshot: { currentTime: 124, duration: 1800, readyState: 1 },
        evidence: {
          platform: 'hlsjs',
          hardFailure: true,
          terminalHttpDead: true,
          hls: { stallCount: 2, fatal: true },
        },
      });
      expect(
        fatalWhilePaused.effects.some((e) => e.type === 'switchSource')
      ).toBe(false);
      expect(fatalWhilePaused.effects).toContainEqual(
        expect.objectContaining({
          type: 'emitDebugEvent',
          eventType: 'intent.gate.denied',
        })
      );

      const suspectWhilePaused = reducePlaybackSession(
        reducePlaybackSession(base, { type: 'user.pause' }).state,
        {
          type: 'recovery.runtimeEvidence',
          nowMs: 12_000,
          snapshot: { currentTime: 124, duration: 1800, readyState: 2 },
          evidence: {
            platform: 'hlsjs',
            starved: true,
            networkSuspect: true,
          },
        }
      );
      expect(
        suspectWhilePaused.effects.some((e) => e.type === 'switchSource')
      ).toBe(false);
      expect(
        suspectWhilePaused.effects.some(
          (e) =>
            e.type === 'emitDebugEvent' &&
            e.eventType === 'recovery.network-suspect-hold'
        )
      ).toBe(false);
    });

    it('blocks fatal R2 short-circuit and networkSuspect hold while seeking', () => {
      const base = loadPlaying(
        [createSource('cur', '1'), createSource('direct', '2')],
        {
          sourceStatuses: new Map<string, SourceStatus>([
            ['direct-2', { kind: 'direct' }],
          ]),
        }
      );
      const seeking = reducePlaybackSession(base, {
        type: 'user.seekStarted',
        nowMs: 10_000,
        confirmedUserGesture: true,
      }).state;

      const fatalWhileSeeking = reducePlaybackSession(
        {
          ...seeking,
          recoveryStage: 'R2',
          stallEpisodeActive: true,
          recoveryInFlight: 'R2',
        },
        {
          type: 'recovery.runtimeEvidence',
          nowMs: 10_200,
          snapshot: { currentTime: 200, duration: 1800, readyState: 1 },
          evidence: {
            platform: 'hlsjs',
            hardFailure: true,
            terminalHttpDead: true,
            hls: { stallCount: 1, fatal: true },
          },
        }
      );
      expect(
        fatalWhileSeeking.effects.some((e) => e.type === 'switchSource')
      ).toBe(false);

      const suspectWhileSeeking = reducePlaybackSession(seeking, {
        type: 'recovery.runtimeEvidence',
        nowMs: 10_200,
        snapshot: { currentTime: 200, duration: 1800, readyState: 2 },
        evidence: {
          platform: 'hlsjs',
          starved: true,
          networkSuspect: true,
        },
      });
      expect(
        suspectWhileSeeking.effects.some(
          (e) =>
            e.type === 'switchSource' ||
            (e.type === 'emitDebugEvent' &&
              e.eventType === 'recovery.network-suspect-hold')
        )
      ).toBe(false);
    });

    it('respects seek-settled long guard for networkSuspect starvation and fatal R2 R3 auto-switch', () => {
      const base = loadPlaying(
        [createSource('cur', '1'), createSource('direct', '2')],
        {
          sourceStatuses: new Map<string, SourceStatus>([
            ['direct-2', { kind: 'direct' }],
          ]),
        }
      );
      let state = reducePlaybackSession(base, {
        type: 'user.seekStarted',
        nowMs: 10_000,
        confirmedUserGesture: true,
      }).state;
      state = reducePlaybackSession(state, {
        type: 'user.seekSettled',
        nowMs: 10_200,
      }).state;

      // Inside seek-settled long guard (10_200 + 5_000 < 10_200 + 10_000)
      const suspectInGuard = reducePlaybackSession(state, {
        type: 'recovery.runtimeEvidence',
        nowMs: 15_200,
        snapshot: { currentTime: 200, duration: 1800, readyState: 2 },
        evidence: {
          platform: 'hlsjs',
          starved: true,
          networkSuspect: true,
        },
      });
      expect(
        suspectInGuard.effects.some((e) => e.type === 'switchSource')
      ).toBe(false);
      expect(
        suspectInGuard.effects.some(
          (e) =>
            e.type === 'emitDebugEvent' &&
            e.eventType === 'recovery.network-suspect-hold'
        )
      ).toBe(false);

      const fatalInGuard = reducePlaybackSession(
        {
          ...state,
          recoveryStage: 'R2',
          stallEpisodeActive: true,
          recoveryInFlight: 'R2',
        },
        {
          type: 'recovery.runtimeEvidence',
          nowMs: 15_200,
          snapshot: { currentTime: 200, duration: 1800, readyState: 1 },
          evidence: {
            platform: 'hlsjs',
            hardFailure: true,
            terminalHttpDead: true,
            hls: { stallCount: 1, fatal: true },
          },
        }
      );
      expect(fatalInGuard.effects.some((e) => e.type === 'switchSource')).toBe(
        false
      );
    });
  });
});
