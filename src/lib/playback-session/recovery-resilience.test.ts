import { buildSourceAvailabilityList } from '@/lib/source-availability/index';
import type { SearchResult, SourceStatus } from '@/lib/types';

import {
  ESCAPE_BUDGET_RESET_HEALTHY_SECONDS,
  RECOVERY_BUDGET_RESET_HEALTHY_SECONDS,
} from './recovery';
import {
  createInitialPlaybackSessionState,
  MAX_RECOVERY_PROBE_BATCHES,
  MAX_UNVERIFIED_RECOVERY_ATTEMPTS,
  RECOVERY_PROBE_BATCH_SIZE,
  reducePlaybackSession,
} from './reducer';
import type { PlaybackSessionState } from './types';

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
    demotedDomains?: Set<string>;
  } = {}
): PlaybackSessionState {
  const loaded = reducePlaybackSession(createInitialPlaybackSessionState(), {
    type: 'sources.loaded',
    sources,
    currentSourceKey:
      options.currentSourceKey ?? `${sources[0].source}-${sources[0].id}`,
    currentEpisodeIndex: options.currentEpisodeIndex ?? 0,
    contentKey: options.contentKey ?? 'title::2026',
    sourceStatuses: options.sourceStatuses ?? new Map(),
    sourceScores: options.sourceScores ?? new Map(),
    demotedDomains: options.demotedDomains,
  }).state;
  return reducePlaybackSession(loaded, { type: 'user.play' }).state;
}

describe('Recovery Resilience Slice 3 regressions (D1 traces + 1A/2A/3A)', () => {
  it('exports the confirmed 1A recovery budget and decay constants', () => {
    expect(MAX_UNVERIFIED_RECOVERY_ATTEMPTS).toBe(4);
    expect(MAX_RECOVERY_PROBE_BATCHES).toBe(4);
    expect(RECOVERY_PROBE_BATCH_SIZE).toBe(3);
    expect(ESCAPE_BUDGET_RESET_HEALTHY_SECONDS).toBe(30);
    expect(RECOVERY_BUDGET_RESET_HEALTHY_SECONDS).toBe(60);
  });

  describe('D1 trace 7ce095e4: transient startup/episode-start timeout R1 retry', () => {
    it('emits 1 fast in-place R1 restart-load on first transient timeout instead of immediately exhausting', () => {
      const onlySource = createSource('solo', '1');
      const state = loadPlaying([onlySource]);

      const first = reducePlaybackSession(state, {
        type: 'recovery.runtimeEvidence',
        nowMs: 10_000,
        snapshot: { currentTime: 0, readyState: 0 },
        evidence: {
          platform: 'hlsjs',
          stallCandidate: true,
          hardFailure: true,
          transientTimeout: true,
        },
      });

      expect(first.state.recoveryStage).toBe('R1');
      expect(first.state.r1AttemptCount).toBe(1);
      expect(first.state.recoveryInFlight).toBe('R1');
      expect(first.effects).toContainEqual({
        type: 'sameSourceRecover',
        stage: 'R1',
        action: 'restart-load',
        targetTime: 0,
        reason: 'transient-timeout-r1-retry-in-place',
      });
      expect(first.effects.some((e) => e.type === 'showInPlayerFailure')).toBe(
        false
      );
      expect(first.effects.some((e) => e.type === 'switchSource')).toBe(false);

      // R1 settles, then fails a second time -> escalates immediately to R3 / exhausted
      const settled = reducePlaybackSession(first.state, {
        type: 'recovery.effectSettled',
        kind: 'R1',
        nowMs: 11_000,
      }).state;

      const second = reducePlaybackSession(settled, {
        type: 'recovery.runtimeEvidence',
        nowMs: 14_000,
        snapshot: { currentTime: 0, readyState: 0 },
        evidence: {
          platform: 'hlsjs',
          stallCandidate: true,
          hardFailure: true,
          transientTimeout: true,
        },
      });

      expect(second.effects.some((e) => e.type === 'sameSourceRecover')).toBe(
        false
      );
      expect(second.state.recoveryStage).toBe('exhausted');
      expect(second.effects).toContainEqual(
        expect.objectContaining({
          type: 'showInPlayerFailure',
          reason: 'recovery-exhausted',
        })
      );
    });

    it('escalates to R3 switchSource on second transient timeout when an alternate exists', () => {
      const sources = [
        createSource('flaky', '1'),
        createSource('healthy', '2'),
      ];
      const state = loadPlaying(sources, {
        sourceStatuses: new Map<string, SourceStatus>([
          ['healthy-2', { kind: 'direct' }],
        ]),
      });

      const first = reducePlaybackSession(state, {
        type: 'recovery.runtimeEvidence',
        nowMs: 10_000,
        snapshot: { currentTime: 0.4, readyState: 1 },
        evidence: {
          platform: 'hlsjs',
          stallCandidate: true,
          hardFailure: true,
          transientTimeout: true,
        },
      });
      expect(first.effects).toContainEqual(
        expect.objectContaining({
          type: 'sameSourceRecover',
          stage: 'R1',
          action: 'restart-load',
          targetTime: 0.4,
        })
      );

      const settled = reducePlaybackSession(first.state, {
        type: 'recovery.effectSettled',
        kind: 'R1',
        nowMs: 10_500,
      }).state;

      const second = reducePlaybackSession(settled, {
        type: 'recovery.runtimeEvidence',
        nowMs: 12_000,
        snapshot: { currentTime: 0.4, readyState: 1 },
        evidence: {
          platform: 'hlsjs',
          stallCandidate: true,
          hardFailure: true,
          transientTimeout: true,
        },
      });
      expect(second.effects.some((e) => e.type === 'sameSourceRecover')).toBe(
        false
      );
      expect(second.effects).toContainEqual(
        expect.objectContaining({
          type: 'switchSource',
          sourceKey: 'healthy-2',
        })
      );
    });

    it('skips same-source R1 retry immediately when terminalHttpDead is true', () => {
      const sources = [createSource('dead', '1'), createSource('healthy', '2')];
      const state = loadPlaying(sources, {
        sourceStatuses: new Map<string, SourceStatus>([
          ['healthy-2', { kind: 'direct' }],
        ]),
      });

      const result = reducePlaybackSession(state, {
        type: 'recovery.runtimeEvidence',
        nowMs: 10_000,
        snapshot: { currentTime: 0 },
        evidence: {
          platform: 'hlsjs',
          stallCandidate: true,
          hardFailure: true,
          transientTimeout: true,
          terminalHttpDead: true,
        },
      });

      expect(result.effects.some((e) => e.type === 'sameSourceRecover')).toBe(
        false
      );
      expect(result.effects).toContainEqual(
        expect.objectContaining({
          type: 'switchSource',
          sourceKey: 'healthy-2',
        })
      );
    });
  });

  describe('D1 trace 4d96edff: 3 dead lines + 4th healthy line and domain demotion (2A + 3A)', () => {
    it('reaches the 4th healthy line across 3 dead unverified lines without exhausting', () => {
      const sources = [
        createSource('start', '0'),
        createSource('dead1', '1'),
        createSource('dead2', '2'),
        createSource('dead3', '3'),
        createSource('healthy', '4'),
      ];
      let state = loadPlaying(sources);
      const switched: string[] = [];

      for (let i = 0; i < 4; i += 1) {
        const res = reducePlaybackSession(state, {
          type: 'recovery.runtimeEvidence',
          nowMs: 10_000 + i * 5_000,
          snapshot: { currentTime: 0 },
          evidence: {
            platform: 'hlsjs',
            hardFailure: true,
            terminalHttpDead: true,
          },
        });
        const sw = res.effects.find((e) => e.type === 'switchSource');
        if (!sw || sw.type !== 'switchSource') {
          throw new Error(`Expected switchSource at step ${i}`);
        }
        switched.push(sw.sourceKey);
        state = reducePlaybackSession(res.state, {
          type: 'sources.loaded',
          sources,
          currentSourceKey: sw.sourceKey,
          currentEpisodeIndex: 0,
        }).state;
      }

      expect(switched).toEqual(['dead1-1', 'dead2-2', 'dead3-3', 'healthy-4']);
      expect(state.unverifiedRecoveryAttempts).toBe(4);
    });

    it('demotes dead domains behind healthy domains, preserves demotions across episodes, and keeps manual switching open', () => {
      const sources = [
        createSource('current', '0', [
          'https://cur.cdn.test/ep1.m3u8',
          'https://cur.cdn.test/ep2.m3u8',
        ]),
        createSource('dead1', '1', [
          'https://dead1.cdn.test/ep1.m3u8',
          'https://dead1.cdn.test/ep2.m3u8',
        ]),
        createSource('dead2', '2', [
          'https://dead2.cdn.test/ep1.m3u8',
          'https://dead2.cdn.test/ep2.m3u8',
        ]),
        createSource('dead3', '3', [
          'https://dead3.cdn.test/ep1.m3u8',
          'https://dead3.cdn.test/ep2.m3u8',
        ]),
        createSource('healthy', '4', [
          'https://healthy.cdn.test/ep1.m3u8',
          'https://healthy.cdn.test/ep2.m3u8',
        ]),
      ];
      const scores = new Map([
        ['dead1-1', { score: 100 }],
        ['dead2-2', { score: 95 }],
        ['dead3-3', { score: 90 }],
        ['healthy-4', { score: 10 }],
      ]);
      const demotedDomains = new Set([
        'dead1.cdn.test',
        'dead2.cdn.test',
        'dead3.cdn.test',
      ]);

      const state = loadPlaying(sources, {
        sourceScores: scores,
        demotedDomains,
      });

      const firstSwitch = reducePlaybackSession(state, {
        type: 'recovery.runtimeEvidence',
        nowMs: 10_000,
        snapshot: { currentTime: 0 },
        evidence: {
          platform: 'hlsjs',
          hardFailure: true,
          terminalHttpDead: true,
        },
      });
      expect(firstSwitch.effects).toContainEqual(
        expect.objectContaining({
          type: 'switchSource',
          sourceKey: 'healthy-4',
        })
      );

      // Episode switch keeps demotedDomains intact (User Choice 3A)
      const nextEp = reducePlaybackSession(state, {
        type: 'user.switchEpisode',
        episodeIndex: 1,
        nowMs: 20_000,
      }).state;
      expect(nextEp.demotedDomains).toEqual(demotedDomains);

      // Subsequent sources.loaded without explicit demotedDomains keeps them
      const reloadedEp = reducePlaybackSession(nextEp, {
        type: 'sources.loaded',
        sources,
        currentSourceKey: 'current-0',
        currentEpisodeIndex: 1,
        sourceScores: scores,
      }).state;
      expect(reloadedEp.demotedDomains).toEqual(demotedDomains);

      const ep2Switch = reducePlaybackSession(reloadedEp, {
        type: 'recovery.runtimeEvidence',
        nowMs: 25_000,
        snapshot: { currentTime: 0 },
        evidence: {
          platform: 'hlsjs',
          hardFailure: true,
          terminalHttpDead: true,
        },
      });
      expect(ep2Switch.effects).toContainEqual(
        expect.objectContaining({
          type: 'switchSource',
          sourceKey: 'healthy-4',
          episodeIndex: 1,
        })
      );

      // Demoted domains remain manually selectable
      const availability = buildSourceAvailabilityList({
        sources,
        currentSourceKey: 'current-0',
        currentEpisodeIndex: 1,
        demotedDomains,
      });
      expect(
        availability.find((i) => i.sourceKey === 'dead1-1')?.manualSwitch.mode
      ).not.toBe('blocked');
    });
  });

  describe('D1 trace 8aba892a: late sourceChange.completed race + dead vs timeout probe split', () => {
    function setupInFlightProbe() {
      const sources = [
        createSource('cur', '0'),
        createSource('b1', '1'),
        createSource('b2', '2'),
        createSource('b3', '3'),
        createSource('b4', '4'),
        createSource('dead', '5'),
        createSource('slow1', '6'),
        createSource('slow2', '7'),
        createSource('fresh1', '8'),
        createSource('fresh2', '9'),
      ];
      let state = loadPlaying(sources);
      for (const key of ['b1-1', 'b2-2', 'b3-3', 'b4-4']) {
        const res = reducePlaybackSession(state, {
          type: 'recovery.runtimeEvidence',
          nowMs: 10_000,
          snapshot: { currentTime: 120 },
          evidence: {
            platform: 'hlsjs',
            hardFailure: true,
            terminalHttpDead: true,
          },
        });
        state = reducePlaybackSession(res.state, {
          type: 'sources.loaded',
          sources,
          currentSourceKey: key,
          currentEpisodeIndex: 0,
        }).state;
      }
      state = reducePlaybackSession(state, {
        type: 'sourceChange.started',
        attemptId: 4,
        sourceKey: 'b4-4',
      }).state;
      const probing = reducePlaybackSession(state, {
        type: 'timer.sourceChangeTimeout',
        attemptId: 4,
        sourceKey: 'b4-4',
        snapshot: { currentTime: 120 },
        nowMs: 30_000,
      });
      const probe = probing.state.deferredSourceRecovery?.probe;
      if (!probe) throw new Error('Expected in-flight probe');
      return { state: probing.state, probe };
    }

    it('preserves an in-flight recovery probe when late sourceChange.completed arrives for the SAME stalling source', () => {
      const { state, probe } = setupInFlightProbe();

      // Late sourceChange.completed arrives for b4-4 while probe is still in flight
      const lateCompleted = reducePlaybackSession(state, {
        type: 'sourceChange.completed',
        attemptId: 4,
        sourceKey: 'b4-4',
        nowMs: 30_100,
        automatic: true,
      });

      expect(lateCompleted.state.deferredSourceRecovery?.probe).toBe(probe);
      expect(lateCompleted.state.sourceChangeInFlight).toBe(false);

      // Probe finishes 400ms later -> switches cleanly to winner without re-probing!
      const finished = reducePlaybackSession(lateCompleted.state, {
        type: 'recovery.probeFinished',
        probe,
        winner: 'slow1-6',
        nowMs: 30_500,
      });
      expect(finished.effects).toContainEqual(
        expect.objectContaining({
          type: 'switchSource',
          sourceKey: 'slow1-6',
        })
      );
      expect(finished.state.deferredSourceRecovery).toBeNull();
    });

    it('splits deadSourceKeys vs timedOutSourceKeys so timed-out lines remain retryable behind fresh lines', () => {
      const { state, probe } = setupInFlightProbe();
      expect(probe.candidates.map((c) => c.sourceKey)).toEqual([
        'dead-5',
        'slow1-6',
        'slow2-7',
      ]);

      // Batch 1: dead-5 is dead (404), slow1-6 & slow2-7 merely timed out
      const batch2 = reducePlaybackSession(state, {
        type: 'recovery.probeFinished',
        probe,
        winner: null,
        deadSourceKeys: ['dead-5'],
        timedOutSourceKeys: ['slow1-6', 'slow2-7'],
        nowMs: 34_000,
      });

      expect(batch2.state.probedRecoverySourceKeys.has('dead-5')).toBe(true);
      expect(batch2.state.probedRecoverySourceKeys.has('slow1-6')).toBe(false);
      expect(batch2.state.probedRecoverySourceKeys.has('slow2-7')).toBe(false);
      expect(batch2.state.timedOutRecoverySourceKeys?.has('slow1-6')).toBe(
        true
      );
      expect(batch2.state.timedOutRecoverySourceKeys?.has('slow2-7')).toBe(
        true
      );

      // Batch 2 tries fresh lines first (fresh1-8, fresh2-9) and fills 3rd slot with slow1-6 (NEVER dead-5)
      const probe2 = batch2.state.deferredSourceRecovery?.probe;
      if (!probe2) throw new Error('Expected batch 2 probe');
      expect(probe2.candidates.map((c) => c.sourceKey)).toEqual([
        'fresh1-8',
        'fresh2-9',
        'slow1-6',
      ]);
      expect(probe2.candidates.map((c) => c.sourceKey)).not.toContain('dead-5');

      // Batch 2 fails with fresh1-8 & fresh2-9 dead, slow1-6 timed out -> batch 3 retries slow1-6 & slow2-7
      const batch3 = reducePlaybackSession(batch2.state, {
        type: 'recovery.probeFinished',
        probe: probe2,
        winner: null,
        deadSourceKeys: ['fresh1-8', 'fresh2-9'],
        timedOutSourceKeys: ['slow1-6'],
        nowMs: 38_000,
      });
      const probe3 = batch3.state.deferredSourceRecovery?.probe;
      if (!probe3)
        throw new Error('Expected batch 3 probe retrying timed-out lines');
      expect(probe3.candidates.map((c) => c.sourceKey)).toEqual([
        'slow1-6',
        'slow2-7',
      ]);

      // Slow line finally wins on retry!
      const recovered = reducePlaybackSession(batch3.state, {
        type: 'recovery.probeFinished',
        probe: probe3,
        winner: 'slow2-7',
        nowMs: 40_000,
      });
      expect(recovered.effects).toContainEqual(
        expect.objectContaining({
          type: 'switchSource',
          sourceKey: 'slow2-7',
        })
      );
      expect(recovered.state.timedOutRecoverySourceKeys?.has('slow2-7')).toBe(
        false
      );
    });
  });

  describe('D1 trace e300e740: 3-candidate probe batch covering 12 candidates across 4 batches', () => {
    it('probes 3 distinct-host candidates per batch across 4 batches (12 total) on soft-stall R3', () => {
      const sources = [
        createSource('cur', '0'),
        ...Array.from({ length: 13 }, (_, idx) =>
          createSource(`alt${idx + 1}`, String(idx + 1))
        ),
      ];
      let state = loadPlaying(sources);

      // Climb soft stall ladder to R3 -> emits first 3-candidate probe batch
      let probe = state.deferredSourceRecovery?.probe;
      for (let tick = 0; tick < 20 && !probe; tick += 1) {
        const nowMs = 10_000 + tick * 3_000;
        const step = reducePlaybackSession(state, {
          type: 'video.waiting',
          nowMs,
          snapshot: { currentTime: 120, duration: 600, readyState: 3 },
        });
        state = step.state;
        probe = state.deferredSourceRecovery?.probe;
        const recover = step.effects.find(
          (e) => e.type === 'sameSourceRecover'
        );
        if (recover && recover.type === 'sameSourceRecover') {
          state = reducePlaybackSession(state, {
            type: 'recovery.effectSettled',
            kind: recover.stage,
            nowMs: nowMs + 100,
          }).state;
        }
      }

      if (!probe) throw new Error('Expected initial soft-stall probe');
      const probedKeys: string[] = [];

      for (let batch = 0; batch < 4; batch += 1) {
        expect(probe.candidates).toHaveLength(3);
        probedKeys.push(...probe.candidates.map((c) => c.sourceKey));
        const next = reducePlaybackSession(state, {
          type: 'recovery.probeFinished',
          probe,
          winner: null,
          nowMs: 80_000 + batch * 5_000,
        });
        state = next.state;
        if (batch < 3) {
          expect(state.recoveryProbeBatches).toBe(batch + 1);
          expect(state.recoveryStage).not.toBe('exhausted');
          probe = state.deferredSourceRecovery?.probe;
          if (!probe) throw new Error(`Expected probe batch ${batch + 2}`);
        } else {
          expect(state.recoveryProbeBatches).toBe(4);
          expect(state.recoveryStage).toBe('exhausted');
          expect(next.effects).toContainEqual(
            expect.objectContaining({ type: 'showInPlayerFailure' })
          );
        }
      }

      expect(new Set(probedKeys).size).toBe(12);
    });
  });

  describe('60s continuous healthy playback budget decay (User Choice 1A)', () => {
    it('decays unverifiedRecoveryAttempts, recoveryProbeBatches, and timedOutRecoverySourceKeys after 60s continuous healthy playback even when idle', () => {
      let state: PlaybackSessionState = {
        ...loadPlaying([createSource('a', '1'), createSource('b', '2')]),
        unverifiedRecoveryAttempts: 4,
        recoveryProbeBatches: 3,
        timedOutRecoverySourceKeys: new Set(['slow-1']),
        stallEpisodeActive: false,
        recoveryStage: 'idle',
        escapeCount: 0,
      };

      // Anchor at t=100s, now=10_000ms
      state = reducePlaybackSession(state, {
        type: 'recovery.progressHealthy',
        snapshot: { currentTime: 100 },
        nowMs: 10_000,
      }).state;

      // After 30s (still < 60s): recovery budget must NOT have decayed yet
      state = reducePlaybackSession(state, {
        type: 'recovery.progressHealthy',
        snapshot: { currentTime: 130 },
        nowMs: 40_000,
      }).state;
      expect(state.unverifiedRecoveryAttempts).toBe(4);
      expect(state.recoveryProbeBatches).toBe(3);
      expect(state.timedOutRecoverySourceKeys?.size).toBe(1);

      // After 60s continuous healthy playback -> full recovery budget reset
      const decayed = reducePlaybackSession(state, {
        type: 'recovery.progressHealthy',
        snapshot: { currentTime: 160 },
        nowMs: 70_000,
      });
      expect(decayed.state.unverifiedRecoveryAttempts).toBe(0);
      expect(decayed.state.recoveryProbeBatches).toBe(0);
      expect(decayed.state.timedOutRecoverySourceKeys?.size).toBe(0);
      expect(decayed.state.recoveryBudgetHealthyAnchorMs).toBeNull();
      expect(decayed.effects).toContainEqual(
        expect.objectContaining({
          type: 'emitDebugEvent',
          eventType: 'recovery.budget.decayed',
        })
      );
    });

    it('keeps tracking 60s recovery decay independently across the 30s escape-budget reset', () => {
      let state: PlaybackSessionState = {
        ...loadPlaying([createSource('a', '1'), createSource('b', '2')]),
        unverifiedRecoveryAttempts: 3,
        recoveryProbeBatches: 2,
        timedOutRecoverySourceKeys: new Set(['slow-1']),
        escapeCount: 1,
        escapeForwardSpanSeconds: 12,
        stallEpisodeActive: false,
        recoveryStage: 'idle',
      };

      state = reducePlaybackSession(state, {
        type: 'recovery.progressHealthy',
        snapshot: { currentTime: 200 },
        nowMs: 10_000,
      }).state;

      // At 30s: escape budget clears to 0, while 60s recovery anchor survives!
      state = reducePlaybackSession(state, {
        type: 'recovery.progressHealthy',
        snapshot: { currentTime: 230 },
        nowMs: 40_000,
      }).state;
      expect(state.escapeCount).toBe(0);
      expect(state.healthyProgressAnchorMs).toBeNull();
      expect(state.unverifiedRecoveryAttempts).toBe(3);
      expect(state.recoveryBudgetHealthyAnchorMs).toBe(10_000);

      // At 60s (same continuous run): recovery budget decays cleanly!
      state = reducePlaybackSession(state, {
        type: 'recovery.progressHealthy',
        snapshot: { currentTime: 260 },
        nowMs: 70_000,
      }).state;
      expect(state.unverifiedRecoveryAttempts).toBe(0);
      expect(state.recoveryProbeBatches).toBe(0);
      expect(state.timedOutRecoverySourceKeys?.size).toBe(0);
    });

    it.each(['stall', 'pause', 'seek'] as const)(
      'breaks the 60s healthy continuity anchor on %s so fragmented runs do not prematurely decay',
      (interruption) => {
        let state: PlaybackSessionState = {
          ...loadPlaying([createSource('a', '1'), createSource('b', '2')]),
          unverifiedRecoveryAttempts: 3,
          recoveryProbeBatches: 2,
          timedOutRecoverySourceKeys: new Set(['slow-1']),
        };

        // 40s healthy run
        state = reducePlaybackSession(state, {
          type: 'recovery.progressHealthy',
          snapshot: { currentTime: 100 },
          nowMs: 10_000,
        }).state;
        state = reducePlaybackSession(state, {
          type: 'recovery.progressHealthy',
          snapshot: { currentTime: 140 },
          nowMs: 50_000,
        }).state;
        expect(state.recoveryBudgetHealthyAnchorMs).toBe(10_000);

        if (interruption === 'stall') {
          state = reducePlaybackSession(state, {
            type: 'video.waiting',
            snapshot: { currentTime: 140 },
            nowMs: 51_000,
          }).state;
        } else if (interruption === 'pause') {
          state = reducePlaybackSession(state, { type: 'user.pause' }).state;
          state = reducePlaybackSession(state, { type: 'user.play' }).state;
        } else {
          state = reducePlaybackSession(state, {
            type: 'user.seekStarted',
            nowMs: 51_000,
            confirmedUserGesture: true,
          }).state;
          state = reducePlaybackSession(state, {
            type: 'user.seekSettled',
            nowMs: 51_200,
          }).state;
        }

        expect(state.recoveryBudgetHealthyAnchorMs).toBeNull();

        // Another 40s after interruption (total 80s wall time, but only 40s continuous) -> NOT decayed
        state = reducePlaybackSession(state, {
          type: 'recovery.progressHealthy',
          snapshot: { currentTime: 140 },
          nowMs: 52_000,
        }).state;
        state = reducePlaybackSession(state, {
          type: 'recovery.progressHealthy',
          snapshot: { currentTime: 180 },
          nowMs: 92_000,
        }).state;
        expect(state.unverifiedRecoveryAttempts).toBe(3);
        expect(state.recoveryProbeBatches).toBe(2);
      }
    );

    it('does not let an ambiguous browser seeking event (confirmedUserGesture: false) break the 60s anchor', () => {
      let state: PlaybackSessionState = {
        ...loadPlaying([createSource('a', '1')]),
        unverifiedRecoveryAttempts: 2,
      };
      state = reducePlaybackSession(state, {
        type: 'recovery.progressHealthy',
        snapshot: { currentTime: 100 },
        nowMs: 10_000,
      }).state;
      state = reducePlaybackSession(state, {
        type: 'user.seekStarted',
        nowMs: 30_000,
        confirmedUserGesture: false,
      }).state;
      expect(state.recoveryBudgetHealthyAnchorMs).toBe(10_000);
    });
  });

  describe('ADR 0009 user-pause and seek priority invariants', () => {
    it('blocks transient-timeout R1 retry and R3 switch while user-paused', () => {
      const state = reducePlaybackSession(
        loadPlaying([createSource('a', '1'), createSource('b', '2')]),
        { type: 'user.pause' }
      ).state;

      const result = reducePlaybackSession(state, {
        type: 'recovery.runtimeEvidence',
        nowMs: 10_000,
        snapshot: { currentTime: 0 },
        evidence: {
          platform: 'hlsjs',
          stallCandidate: true,
          hardFailure: true,
          transientTimeout: true,
        },
      });

      expect(
        result.effects.some(
          (e) =>
            e.type === 'sameSourceRecover' ||
            e.type === 'switchSource' ||
            e.type === 'probeRecoverySources'
        )
      ).toBe(false);
      expect(result.effects).toContainEqual(
        expect.objectContaining({
          type: 'showInPlayerFailure',
          reason: 'source-unavailable-paused',
        })
      );
    });

    it('blocks transient-timeout R1 retry and R3 switch while user is seeking', () => {
      const state = reducePlaybackSession(
        loadPlaying([createSource('a', '1'), createSource('b', '2')]),
        {
          type: 'user.seekStarted',
          nowMs: 9_000,
          confirmedUserGesture: true,
        }
      ).state;

      const result = reducePlaybackSession(state, {
        type: 'recovery.runtimeEvidence',
        nowMs: 10_000,
        snapshot: { currentTime: 0 },
        evidence: {
          platform: 'hlsjs',
          stallCandidate: true,
          hardFailure: true,
          transientTimeout: true,
        },
      });

      expect(
        result.effects.some(
          (e) =>
            e.type === 'sameSourceRecover' ||
            e.type === 'switchSource' ||
            e.type === 'probeRecoverySources'
        )
      ).toBe(false);
    });
  });
});
