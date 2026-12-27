import { episodeMediaKey } from '@/lib/episode-media-key';
import type { HlsAdSkipWindow } from '@/lib/hls-ad-skip';
import {
  createInitialPlaybackSessionState,
  reducePlaybackSession,
} from '@/lib/playback-session';
import {
  badPointScopeKey,
  MAX_ESCAPE_COUNT,
  RECOVERY_R0_SOFT_OBSERVE_MS,
  RECOVERY_R1_MAX_ATTEMPTS,
  RECOVERY_R2_MAX_ATTEMPTS,
  STALL_EPISODE_MAX_FORWARD_ESCAPES,
} from '@/lib/playback-session/recovery';
import {
  MAX_RECOVERY_PROBE_BATCHES,
  MAX_UNVERIFIED_RECOVERY_ATTEMPTS,
} from '@/lib/playback-session/reducer';
import type {
  PlaybackSessionEffect,
  PlaybackSessionEvent,
  PlaybackSessionState,
  RecoveryProbe,
} from '@/lib/playback-session/types';
import type { SearchResult, SourceStatus } from '@/lib/types';

// ---------------------------------------------------------------------------
// Deterministic Seeded PRNG (Mulberry32)
// ---------------------------------------------------------------------------

function createPrng(seed: number) {
  let a = seed >>> 0;
  return {
    next(): number {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    int(min: number, maxInclusive: number): number {
      return min + Math.floor(this.next() * (maxInclusive - min + 1));
    },
    pick<T>(items: readonly T[]): T {
      return items[Math.floor(this.next() * items.length)];
    },
  };
}

// ---------------------------------------------------------------------------
// Fixture Builders
// ---------------------------------------------------------------------------

function makeSource(
  source: string,
  id: string,
  episodes: string[]
): SearchResult {
  return {
    id,
    source,
    source_name: `${source}-${id}`,
    title: 'Invariant Harness Drama',
    year: '2026',
    poster: '',
    episodes,
  };
}

function buildHarnessSources(): SearchResult[] {
  const sharedEp0 = 'https://cdn-shared.example/drama/ep0.m3u8';
  return [
    makeSource('srcA', '1', [
      sharedEp0,
      'https://cdn-a.example/drama/ep1.m3u8',
      'https://cdn-a.example/drama/ep2.m3u8',
    ]),
    // Duplicate media URL with srcA on ep0 (tests duplicate-url exclusion)
    makeSource('srcB', '2', [
      sharedEp0,
      'https://cdn-b.example/drama/ep1.m3u8',
      'https://cdn-b.example/drama/ep2.m3u8',
    ]),
    // Short source: only has ep0 (lacks ep1 and ep2)
    makeSource('srcShort', '3', ['https://cdn-short.example/drama/ep0.m3u8']),
    // Healthy verified alternate on distinct host
    makeSource('srcDirect', '4', [
      'https://cdn-direct.example/drama/ep0.m3u8',
      'https://cdn-direct.example/drama/ep1.m3u8',
      'https://cdn-direct.example/drama/ep2.m3u8',
    ]),
    // Unverified alternate on distinct host
    makeSource('srcUnknown', '5', [
      'https://cdn-unknown.example/drama/ep0.m3u8',
      'https://cdn-unknown.example/drama/ep1.m3u8',
      'https://cdn-unknown.example/drama/ep2.m3u8',
    ]),
  ];
}

function buildAdWindows(): HlsAdSkipWindow[] {
  return [
    {
      startTimeSeconds: 60,
      endTimeSeconds: 75,
      ruleId: 'discontinuity-ad',
      confidence: 'high',
      action: 'filter',
      origin: 'analyzer',
      trustTier: 'recoverable',
    },
    {
      startTimeSeconds: 180,
      endTimeSeconds: 192,
      ruleId: 'confirmed-ad',
      confidence: 'high',
      action: 'filter',
      origin: 'persisted',
      trustTier: 'silent',
    },
  ];
}

function createSeededSession(options?: {
  episodeIndex?: number;
  withStartup?: boolean;
  withAdWindows?: boolean;
}): PlaybackSessionState {
  const sources = buildHarnessSources();
  const statuses = new Map<string, SourceStatus>([
    ['srcDirect-4', { kind: 'direct', reason: 'verified' }],
    ['srcB-2', { kind: 'direct', reason: 'duplicate-url-verified' }],
    ['srcShort-3', { kind: 'direct', reason: 'short-source' }],
  ]);
  const scores = new Map<string, { score: number }>([
    ['srcB-2', { score: 95 }],
    ['srcShort-3', { score: 90 }],
    ['srcDirect-4', { score: 80 }],
    ['srcUnknown-5', { score: 40 }],
  ]);

  let state = createInitialPlaybackSessionState();
  if (options?.withStartup) {
    state = reducePlaybackSession(state, {
      type: 'startup.started',
      nowMs: 1_000,
    }).state;
  }
  state = reducePlaybackSession(state, {
    type: 'sources.loaded',
    sources,
    currentSourceKey: 'srcA-1',
    currentEpisodeIndex: options?.episodeIndex ?? 0,
    contentKey: 'drama::2026',
    sourceStatuses: statuses,
    sourceScores: scores,
  }).state;
  state = reducePlaybackSession(state, {
    type: 'sourceChange.started',
    attemptId: 1,
    sourceKey: 'srcA-1',
  }).state;
  state = reducePlaybackSession(state, {
    type: 'sourceChange.completed',
    attemptId: 1,
    sourceKey: 'srcA-1',
    nowMs: 1_200,
    automatic: false,
  }).state;
  if (options?.withStartup) {
    state = reducePlaybackSession(state, {
      type: 'startup.frame',
      nowMs: 1_250,
      attemptId: 1,
    }).state;
  }
  if (options?.withAdWindows !== false) {
    state = reducePlaybackSession(state, {
      type: 'adSkipWindows.loaded',
      windows: buildAdWindows(),
    }).state;
  }
  return state;
}

// ---------------------------------------------------------------------------
// 5 Playback Invariants (REVIEW.md §3 + ADR 0007 + ADR 0009)
// ---------------------------------------------------------------------------

const USER_INTENT_CHANGING_EVENTS = new Set<PlaybackSessionEvent['type']>([
  'user.play',
  'user.pause',
  'user.seekStarted',
  'user.seekSettled',
  'user.switchSource',
  'user.switchEpisode',
  'user.markAdSkip',
  'user.undoAdSkip',
  'user.undoAutoSourceSwitch',
  'startup.started',
  'startup.retry',
]);

const AUTOMATIC_PLAYBACK_EFFECTS = new Set<PlaybackSessionEffect['type']>([
  'sameSourceRecover',
  'switchSource',
  'skipAdWindow',
  'probeRecoverySources',
]);

interface InvariantTracker {
  forwardEscapesInEpisode: number;
  lastSkippedWindowAtTime: { windowKey: string; time: number } | null;
}

interface InvariantViolation {
  invariant:
    | '1-identity'
    | '2-user-intent'
    | '3-stale-isolation'
    | '4-no-runaway'
    | '5-disclosure-resume';
  message: string;
}

function checkStepInvariants(
  prev: PlaybackSessionState,
  event: PlaybackSessionEvent,
  next: PlaybackSessionState,
  effects: PlaybackSessionEffect[],
  tracker: InvariantTracker
): InvariantViolation[] {
  const violations: InvariantViolation[] = [];

  // -------------------------------------------------------------------------
  // Invariant 1: Identity Consistency (episodeIndex / sourceKey / badPointScope)
  // -------------------------------------------------------------------------
  for (const effect of effects) {
    if (effect.type === 'switchSource') {
      if (effect.episodeIndex !== next.currentEpisodeIndex) {
        violations.push({
          invariant: '1-identity',
          message: `switchSource episodeIndex (${effect.episodeIndex}) !== state.currentEpisodeIndex (${next.currentEpisodeIndex})`,
        });
      }
      const targetUrl = effect.source.episodes?.[effect.episodeIndex];
      if (!targetUrl) {
        violations.push({
          invariant: '1-identity',
          message: `switchSource selected ${effect.sourceKey} which lacks episode ${effect.episodeIndex}`,
        });
      }
      if (effect.sourceKey === prev.currentSourceKey) {
        violations.push({
          invariant: '1-identity',
          message: `switchSource selected currentSourceKey (${effect.sourceKey})`,
        });
      }
      // Must not switch to a candidate sharing the exact same episodeMediaKey
      // as the currently failing source or an already-attempted failing source.
      if (targetUrl) {
        const targetMediaKey = episodeMediaKey(targetUrl);
        const failedSources = prev.sources.filter((s) => {
          const k = `${s.source}-${s.id}`;
          return k === prev.currentSourceKey || prev.recoveredSourceKeys.has(k);
        });
        for (const failed of failedSources) {
          const failedUrl = failed.episodes?.[prev.currentEpisodeIndex];
          if (failedUrl && episodeMediaKey(failedUrl) === targetMediaKey) {
            violations.push({
              invariant: '1-identity',
              message: `switchSource selected duplicate media URL (${targetUrl}) already failed by ${failed.source}-${failed.id}`,
            });
          }
        }
      }
    }
  }

  // Attempt ID monotonicity within a session (except explicit startup.started)
  if (
    event.type !== 'startup.started' &&
    next.currentSourceChangeAttemptId < prev.currentSourceChangeAttemptId
  ) {
    violations.push({
      invariant: '1-identity',
      message: `currentSourceChangeAttemptId regressed from ${prev.currentSourceChangeAttemptId} to ${next.currentSourceChangeAttemptId} on ${event.type}`,
    });
  }

  // BadPoint scope consistency
  const activeScopeKey = badPointScopeKey(
    next.contentKey,
    next.currentEpisodeIndex
  );
  if (activeScopeKey) {
    const scoped = next.badPointsByScope.get(activeScopeKey);
    if (scoped && scoped.length !== next.badPoints.length) {
      violations.push({
        invariant: '1-identity',
        message: `badPoints (${next.badPoints.length}) diverged from badPointsByScope[${activeScopeKey}] (${scoped.length})`,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Invariant 2: User Intent Priority
  // -------------------------------------------------------------------------
  if (
    (prev.playbackIntent === 'user-paused' ||
      prev.playbackIntent === 'seeking') &&
    !USER_INTENT_CHANGING_EVENTS.has(event.type)
  ) {
    for (const effect of effects) {
      if (AUTOMATIC_PLAYBACK_EFFECTS.has(effect.type)) {
        violations.push({
          invariant: '2-user-intent',
          message: `Emitted automatic effect "${effect.type}" while playbackIntent="${prev.playbackIntent}" on ${event.type}`,
        });
      }
    }
  }

  if (
    prev.playbackIntent === 'user-paused' &&
    !USER_INTENT_CHANGING_EVENTS.has(event.type) &&
    event.type !== 'video.ended' &&
    next.playbackIntent !== 'user-paused'
  ) {
    violations.push({
      invariant: '2-user-intent',
      message: `Non-user event ${event.type} overwrote user-paused intent to "${next.playbackIntent}"`,
    });
  }

  // ADR 0007 §5: Explicit confirmed user scrub must cancel in-flight recovery
  // and take over Playback Intent as 'seeking'.
  if (
    event.type === 'user.seekStarted' &&
    event.confirmedUserGesture === true
  ) {
    if (next.playbackIntent !== 'seeking') {
      violations.push({
        invariant: '2-user-intent',
        message: `Confirmed user.seekStarted was ignored (prev recoveryInFlight=${prev.recoveryInFlight}, next playbackIntent=${next.playbackIntent})`,
      });
    }
    if (next.recoveryInFlight !== null) {
      violations.push({
        invariant: '2-user-intent',
        message: `Confirmed user.seekStarted did not clear recoveryInFlight (${next.recoveryInFlight})`,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Invariant 3: Stale Event Isolation
  // -------------------------------------------------------------------------
  if (
    event.type === 'sourceChange.started' &&
    event.attemptId < prev.currentSourceChangeAttemptId
  ) {
    if (
      next.currentSourceChangeAttemptId !== prev.currentSourceChangeAttemptId ||
      next.sourceChangeSourceKey !== prev.sourceChangeSourceKey ||
      effects.length > 0
    ) {
      violations.push({
        invariant: '3-stale-isolation',
        message: `Stale sourceChange.started(attemptId=${event.attemptId} < current=${prev.currentSourceChangeAttemptId}) mutated session state`,
      });
    }
  }

  if (
    event.type === 'sourceChange.completed' &&
    event.attemptId !== prev.currentSourceChangeAttemptId
  ) {
    if (next !== prev || effects.length > 0) {
      violations.push({
        invariant: '3-stale-isolation',
        message: `Stale sourceChange.completed(attemptId=${event.attemptId}, current=${prev.currentSourceChangeAttemptId}) mutated state or emitted effects`,
      });
    }
  }

  if (
    event.type === 'timer.sourceChangeTimeout' &&
    event.attemptId !== prev.currentSourceChangeAttemptId
  ) {
    if (next !== prev || effects.length > 0) {
      violations.push({
        invariant: '3-stale-isolation',
        message: `Stale timer.sourceChangeTimeout(attemptId=${event.attemptId}, current=${prev.currentSourceChangeAttemptId}) mutated state or emitted effects`,
      });
    }
  }

  if (
    event.type === 'sources.discoveryFinished' &&
    prev.sourceDiscoveryPending &&
    event.discoveryId !== prev.sourceDiscoveryId
  ) {
    if (next !== prev || effects.length > 0) {
      violations.push({
        invariant: '3-stale-isolation',
        message: `Stale sources.discoveryFinished(id=${event.discoveryId}, active=${prev.sourceDiscoveryId}) mutated state or emitted effects`,
      });
    }
  }

  if (
    event.type === 'recovery.probeFinished' &&
    prev.deferredSourceRecovery?.probe !== event.probe
  ) {
    if (next !== prev || effects.length > 0) {
      violations.push({
        invariant: '3-stale-isolation',
        message: `Stale recovery.probeFinished mutated state or emitted effects`,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Invariant 4: No Runaway Loops
  // -------------------------------------------------------------------------
  if (next.escapeCount > MAX_ESCAPE_COUNT) {
    violations.push({
      invariant: '4-no-runaway',
      message: `escapeCount (${next.escapeCount}) exceeded MAX_ESCAPE_COUNT (${MAX_ESCAPE_COUNT})`,
    });
  }

  if (next.unverifiedRecoveryAttempts > MAX_UNVERIFIED_RECOVERY_ATTEMPTS) {
    violations.push({
      invariant: '4-no-runaway',
      message: `unverifiedRecoveryAttempts (${next.unverifiedRecoveryAttempts}) exceeded cap ${MAX_UNVERIFIED_RECOVERY_ATTEMPTS}`,
    });
  }

  if (next.recoveryProbeBatches > MAX_RECOVERY_PROBE_BATCHES) {
    violations.push({
      invariant: '4-no-runaway',
      message: `recoveryProbeBatches (${next.recoveryProbeBatches}) exceeded cap ${MAX_RECOVERY_PROBE_BATCHES}`,
    });
  }

  if (next.r1AttemptCount > RECOVERY_R1_MAX_ATTEMPTS + 1) {
    violations.push({
      invariant: '4-no-runaway',
      message: `r1AttemptCount (${next.r1AttemptCount}) exceeded cap`,
    });
  }

  if (next.r2AttemptCount > RECOVERY_R2_MAX_ATTEMPTS + 1) {
    violations.push({
      invariant: '4-no-runaway',
      message: `r2AttemptCount (${next.r2AttemptCount}) exceeded cap`,
    });
  }

  // Track forward escapes per Stall Episode (ADR 0007: max 1 forward escape)
  if (!next.stallEpisodeActive) {
    tracker.forwardEscapesInEpisode = 0;
  } else {
    const didForwardEscape = effects.some(
      (e) =>
        e.type === 'emitDebugEvent' && e.eventType === 'recovery.escape.scaled'
    );
    if (didForwardEscape) {
      tracker.forwardEscapesInEpisode += 1;
      if (tracker.forwardEscapesInEpisode > STALL_EPISODE_MAX_FORWARD_ESCAPES) {
        violations.push({
          invariant: '4-no-runaway',
          message: `Emitted ${tracker.forwardEscapesInEpisode} forward Segment-Scaled Escapes in one Stall Episode (max ${STALL_EPISODE_MAX_FORWARD_ESCAPES})`,
        });
      }
    }
  }

  // Suppressed ad-skip windows must never auto-skip again; same position must not loop
  if (
    event.type === 'user.seekStarted' ||
    event.type === 'user.switchEpisode'
  ) {
    tracker.lastSkippedWindowAtTime = null;
  }
  for (const effect of effects) {
    if (effect.type === 'skipAdWindow' && event.type === 'video.timeupdate') {
      if (prev.suppressedAdSkipWindowKeys.has(effect.windowKey)) {
        violations.push({
          invariant: '4-no-runaway',
          message: `Auto-skipped user-suppressed ad window ${effect.windowKey}`,
        });
      }
      const prevSkip = tracker.lastSkippedWindowAtTime;
      if (
        prevSkip &&
        prevSkip.windowKey === effect.windowKey &&
        Math.abs(prevSkip.time - event.snapshot.currentTime) < 0.01
      ) {
        violations.push({
          invariant: '4-no-runaway',
          message: `Repeated skipAdWindow on ${effect.windowKey} at same time ${event.snapshot.currentTime}`,
        });
      }
      tracker.lastSkippedWindowAtTime = {
        windowKey: effect.windowKey,
        time: event.snapshot.currentTime,
      };
    }
  }

  // -------------------------------------------------------------------------
  // Invariant 5: Monotonic / Clean Recovery Disclosure & Resume Time
  // -------------------------------------------------------------------------
  if (next.recoveryResumeTime !== next.pendingResumeTime) {
    violations.push({
      invariant: '5-disclosure-resume',
      message: `recoveryResumeTime (${next.recoveryResumeTime}) !== pendingResumeTime (${next.pendingResumeTime})`,
    });
  }

  if (
    next.recoveryResumeTime !== null &&
    (!Number.isFinite(next.recoveryResumeTime) || next.recoveryResumeTime < 0)
  ) {
    violations.push({
      invariant: '5-disclosure-resume',
      message: `Invalid recoveryResumeTime: ${next.recoveryResumeTime}`,
    });
  }

  const switchEffect = effects.find(
    (e): e is Extract<PlaybackSessionEffect, { type: 'switchSource' }> =>
      e.type === 'switchSource'
  );
  if (
    switchEffect &&
    prev.currentSourceKey &&
    prev.currentSourceKey !== switchEffect.sourceKey
  ) {
    const hasDisclosure = effects.some(
      (e) =>
        e.type === 'showAutoSourceSwitchUndo' &&
        e.previousSourceKey === prev.currentSourceKey &&
        e.currentSourceKey === switchEffect.sourceKey
    );
    if (!hasDisclosure) {
      violations.push({
        invariant: '5-disclosure-resume',
        message: `Silent R3 switchSource (${prev.currentSourceKey} -> ${switchEffect.sourceKey}) without showAutoSourceSwitchUndo disclosure`,
      });
    }
    if (
      !next.recoverableAutoSourceSwitch ||
      next.recoverableAutoSourceSwitch.previousSourceKey !==
        prev.currentSourceKey ||
      next.recoverableAutoSourceSwitch.currentSourceKey !==
        switchEffect.sourceKey
    ) {
      violations.push({
        invariant: '5-disclosure-resume',
        message: `recoverableAutoSourceSwitch state does not match emitted switchSource (${prev.currentSourceKey} -> ${switchEffect.sourceKey})`,
      });
    }
  }

  if (
    next.recoveryStage === 'exhausted' &&
    (next.stallEpisodeActive || next.recoveryInFlight !== null)
  ) {
    violations.push({
      invariant: '5-disclosure-resume',
      message: `Exhausted recovery stage left stallEpisodeActive=${next.stallEpisodeActive}, recoveryInFlight=${next.recoveryInFlight}`,
    });
  }

  return violations;
}

// ---------------------------------------------------------------------------
// Seeded Fuzzer Driver (100 seeds × 45 steps = 4,500 transitions)
// ---------------------------------------------------------------------------

interface FuzzViolationReport {
  seed: number;
  step: number;
  event: PlaybackSessionEvent;
  violations: InvariantViolation[];
}

function runFuzzSeed(seed: number, steps: number): FuzzViolationReport[] {
  const rng = createPrng(seed);
  let state = createSeededSession({
    episodeIndex: rng.int(0, 2),
    withStartup: rng.next() < 0.35,
    withAdWindows: true,
  });

  let nowMs = 5_000;
  let currentTime = rng.int(5, 100);
  let nextAttemptId = 2;
  let nextDiscoveryId = 1;
  let activeProbe: RecoveryProbe | null = null;
  const staleProbes: RecoveryProbe[] = [];
  const tracker: InvariantTracker = {
    forwardEscapesInEpisode: 0,
    lastSkippedWindowAtTime: null,
  };
  const failures: FuzzViolationReport[] = [];

  for (let step = 0; step < steps; step += 1) {
    nowMs += rng.int(200, 4_500);
    const roll = rng.next();
    let event: PlaybackSessionEvent;

    if (roll < 0.08) {
      event = { type: 'user.pause' };
    } else if (roll < 0.16) {
      event = { type: 'user.play' };
    } else if (roll < 0.24) {
      // Mix confirmed user gestures (75%) and ambiguous iOS buffer-repair seeks (25%)
      const confirmed = rng.next() < 0.75;
      event = {
        type: 'user.seekStarted',
        nowMs,
        confirmedUserGesture: confirmed,
      };
    } else if (roll < 0.31) {
      currentTime = rng.int(0, 210);
      event = { type: 'user.seekSettled', nowMs };
    } else if (roll < 0.37) {
      const target = rng.pick(state.sources);
      event = {
        type: 'user.switchSource',
        sourceKey: `${target.source}-${target.id}`,
        nowMs,
      };
    } else if (roll < 0.42) {
      event = {
        type: 'user.switchEpisode',
        episodeIndex: rng.int(0, 2),
        nowMs,
      };
    } else if (roll < 0.52) {
      // Stall / waiting / runtime evidence
      const kind = rng.int(0, 3);
      if (kind === 0) {
        event = {
          type: 'video.waiting',
          nowMs,
          snapshot: {
            currentTime,
            duration: 600,
            nearbySegmentDurationSeconds: 4,
          },
        };
      } else if (kind === 1) {
        event = {
          type: 'video.stalled',
          nowMs,
          snapshot: {
            currentTime,
            duration: 600,
            nearbySegmentDurationSeconds: 4,
          },
        };
      } else if (kind === 2) {
        event = {
          type: 'recovery.runtimeEvidence',
          nowMs,
          snapshot: {
            currentTime,
            duration: 600,
            nearbySegmentDurationSeconds: 4,
          },
          evidence: {
            platform: rng.next() < 0.5 ? 'hlsjs' : 'apple-hlsjs',
            stallCandidate: true,
            hardFailure: rng.next() < 0.35,
            starved: rng.next() < 0.25,
            hls: { stallCount: rng.int(1, 3), fatal: rng.next() < 0.25 },
          },
        };
      } else {
        event = {
          type: 'video.error',
          nowMs,
          snapshot: { currentTime, duration: 600 },
          errorCode: 3,
        };
      }
    } else if (roll < 0.61) {
      // Timeupdate (35% inside ad window [60, 75] or [180, 192])
      if (rng.next() < 0.35) {
        currentTime = rng.next() < 0.7 ? 62 + rng.int(0, 10) : 182;
      } else {
        currentTime = Math.min(590, currentTime + rng.int(1, 5));
      }
      event = {
        type: 'video.timeupdate',
        nowMs,
        snapshot: { currentTime, duration: 600 },
        platform: 'hlsjs',
      };
    } else if (roll < 0.69) {
      currentTime = Math.min(595, currentTime + rng.int(1, 4));
      event = {
        type: 'recovery.progressHealthy',
        nowMs,
        snapshot: { currentTime, duration: 600 },
      };
    } else if (roll < 0.75) {
      const kind =
        state.recoveryInFlight === 'R1' ||
        state.recoveryInFlight === 'R2' ||
        state.recoveryInFlight === 'resume'
          ? state.recoveryInFlight
          : rng.pick(['R1', 'R2', 'resume'] as const);
      event = { type: 'recovery.effectSettled', kind, nowMs };
    } else if (roll < 0.81) {
      // Fresh or stale sourceChange.started / completed / timeout
      const sub = rng.int(0, 2);
      const isStale =
        rng.next() < 0.5 && state.currentSourceChangeAttemptId > 1;
      const attemptId = isStale
        ? Math.max(1, state.currentSourceChangeAttemptId - 1)
        : sub === 0
        ? nextAttemptId++
        : state.currentSourceChangeAttemptId;
      const sourceKey =
        state.sourceChangeSourceKey || state.currentSourceKey || 'srcA-1';
      if (sub === 0) {
        event = { type: 'sourceChange.started', attemptId, sourceKey };
      } else if (sub === 1) {
        event = {
          type: 'sourceChange.completed',
          attemptId,
          sourceKey,
          nowMs,
          automatic: rng.next() < 0.5,
        };
      } else {
        event = {
          type: 'timer.sourceChangeTimeout',
          attemptId,
          sourceKey,
          snapshot: { currentTime, duration: 600 },
          nowMs,
        };
      }
    } else if (roll < 0.87) {
      // Discovery started/finished (including stale discoveryId)
      if (!state.sourceDiscoveryPending || rng.next() < 0.4) {
        event = {
          type: 'sources.discoveryStarted',
          discoveryId: nextDiscoveryId++,
        };
      } else {
        const stale = rng.next() < 0.4 && (state.sourceDiscoveryId ?? 0) > 1;
        event = {
          type: 'sources.discoveryFinished',
          discoveryId: stale
            ? (state.sourceDiscoveryId ?? 1) - 1
            : state.sourceDiscoveryId ?? 1,
          snapshot: { currentTime, duration: 600 },
          nowMs,
        };
      }
    } else if (roll < 0.92) {
      // Probe finished (active or stale)
      const useStale = staleProbes.length > 0 && rng.next() < 0.5;
      const probe = useStale
        ? rng.pick(staleProbes)
        : activeProbe || {
            candidates: [
              {
                sourceKey: 'srcUnknown-5',
                url: 'https://cdn-unknown.example/drama/ep0.m3u8',
              },
            ],
            position: currentTime,
          };
      event = {
        type: 'recovery.probeFinished',
        probe,
        winner:
          rng.next() < 0.5 ? probe.candidates[0]?.sourceKey ?? null : null,
        nowMs,
      };
    } else if (roll < 0.96) {
      // Ad skip undo or auto-switch undo
      if (state.recoverableAdSkip && rng.next() < 0.6) {
        event = {
          type: 'user.undoAdSkip',
          windowKey: state.recoverableAdSkip.windowKey,
          nowMs,
        };
      } else if (state.recoverableAutoSourceSwitch) {
        event = {
          type: 'user.undoAutoSourceSwitch',
          previousSourceKey:
            state.recoverableAutoSourceSwitch.previousSourceKey,
          nowMs,
        };
      } else {
        event = { type: 'recovery.cancel' };
      }
    } else {
      // recovery.switchSkipped or recovery.switchFailed
      if (rng.next() < 0.5) {
        event = {
          type: 'recovery.switchSkipped',
          sourceKey: state.currentSourceKey || 'srcA-1',
          reason: 'auto-recovery',
          nowMs,
          snapshot: { currentTime, duration: 600 },
        };
      } else {
        event = {
          type: 'recovery.switchFailed',
          sourceKey: state.currentSourceKey || 'srcA-1',
        };
      }
    }

    const result = reducePlaybackSession(state, event);
    const violations = checkStepInvariants(
      state,
      event,
      result.state,
      result.effects,
      tracker
    );
    if (violations.length > 0) {
      failures.push({ seed, step, event, violations });
    }

    // Track probes & simulate source reload side-effects from emitted effects
    for (const effect of result.effects) {
      if (effect.type === 'probeRecoverySources') {
        if (activeProbe) staleProbes.push(activeProbe);
        activeProbe = effect.probe;
      } else if (
        effect.type === 'sameSourceRecover' &&
        effect.targetTime != null
      ) {
        currentTime = effect.targetTime;
      } else if (effect.type === 'skipAdWindow') {
        currentTime = effect.targetTime;
      } else if (effect.type === 'switchSource') {
        // Mirror adapter updating currentSourceKey on sources.loaded after switch
        const loaded = reducePlaybackSession(result.state, {
          type: 'sources.loaded',
          sources: result.state.sources,
          currentSourceKey: effect.sourceKey,
          currentEpisodeIndex: effect.episodeIndex,
          contentKey: result.state.contentKey,
          sourceStatuses: result.state.sourceStatuses,
          sourceScores: result.state.sourceScores,
          measuredVideoInfo: result.state.measuredVideoInfo,
          recoveredSourceKeys: result.state.recoveredSourceKeys,
        });
        state = loaded.state;
        continue;
      }
    }

    state = result.state;
  }

  return failures;
}

// ---------------------------------------------------------------------------
// 1. Targeted Adversarial Cross-Action Scenarios
// ---------------------------------------------------------------------------

describe('Cross-Action Targeted Adversarial Scenarios', () => {
  describe('User scrub during R0 / R1 / R2 / R3 recovery (ADR 0007 §5)', () => {
    it('cancels R0 observe when user scrubs with confirmedUserGesture: true', () => {
      const s0 = createSeededSession();
      const r0 = reducePlaybackSession(s0, {
        type: 'video.waiting',
        nowMs: 10_000,
        snapshot: { currentTime: 40, duration: 600 },
      }).state;
      expect(r0.recoveryStage).toBe('R0');

      const scrubbed = reducePlaybackSession(r0, {
        type: 'user.seekStarted',
        nowMs: 10_500,
        confirmedUserGesture: true,
      });
      expect(scrubbed.state.playbackIntent).toBe('seeking');
      expect(scrubbed.state.stallEpisodeActive).toBe(false);
      expect(scrubbed.state.recoveryStage).toBe('idle');
    });

    it('cancels in-flight R1 recovery when user explicitly scrubs (confirmedUserGesture: true)', () => {
      let s = createSeededSession();
      // Enter R0
      s = reducePlaybackSession(s, {
        type: 'video.waiting',
        nowMs: 10_000,
        snapshot: { currentTime: 40, duration: 600 },
      }).state;
      // Escalate to R1 (in-flight)
      const r1 = reducePlaybackSession(s, {
        type: 'video.waiting',
        nowMs: 10_000 + RECOVERY_R0_SOFT_OBSERVE_MS + 100,
        snapshot: { currentTime: 40, duration: 600 },
      });
      expect(r1.state.recoveryStage).toBe('R1');
      expect(r1.state.recoveryInFlight).toBe('R1');

      // User explicitly scrubs the progress bar while R1 is in flight!
      const scrubbed = reducePlaybackSession(r1.state, {
        type: 'user.seekStarted',
        nowMs: 12_800,
        confirmedUserGesture: true,
      });

      // ADR 0007 §5 & REVIEW.md Invariant #2: explicit confirmed scrub must win!
      expect(scrubbed.state.playbackIntent).toBe('seeking');
      expect(scrubbed.state.recoveryInFlight).toBeNull();
      expect(scrubbed.state.stallEpisodeActive).toBe(false);
    });

    it('cancels in-flight R2 escape when user explicitly scrubs (confirmedUserGesture: true)', () => {
      let s = createSeededSession();
      let now = 10_000;
      // Seed a bad point near 40s so R0 shortcuts straight to R2
      s = {
        ...s,
        badPoints: [
          {
            sourceKey: 'srcA-1',
            timeSeconds: 40,
            hitCount: 1,
            updatedAtMs: 5_000,
          },
        ],
      };
      s = reducePlaybackSession(s, {
        type: 'video.waiting',
        nowMs: now,
        snapshot: {
          currentTime: 40,
          duration: 600,
          nearbySegmentDurationSeconds: 4,
        },
      }).state;
      now += RECOVERY_R0_SOFT_OBSERVE_MS + 100;
      const r2 = reducePlaybackSession(s, {
        type: 'video.waiting',
        nowMs: now,
        snapshot: {
          currentTime: 40,
          duration: 600,
          nearbySegmentDurationSeconds: 4,
        },
      });
      expect(r2.state.recoveryStage).toBe('R2');
      expect(r2.state.recoveryInFlight).toBe('R2');

      const scrubbed = reducePlaybackSession(r2.state, {
        type: 'user.seekStarted',
        nowMs: now + 200,
        confirmedUserGesture: true,
      });

      expect(scrubbed.state.playbackIntent).toBe('seeking');
      expect(scrubbed.state.recoveryInFlight).toBeNull();
    });

    it('cancels in-flight R3 switch when user explicitly scrubs (confirmedUserGesture: true)', () => {
      const s = createSeededSession();
      const r3 = reducePlaybackSession(s, {
        type: 'recovery.runtimeEvidence',
        nowMs: 10_000,
        snapshot: { currentTime: 40, duration: 600 },
        evidence: { platform: 'hlsjs', starved: true },
      });
      expect(r3.state.recoveryStage).toBe('R3');
      expect(r3.state.recoveryInFlight).toBe('R3');

      const scrubbed = reducePlaybackSession(r3.state, {
        type: 'user.seekStarted',
        nowMs: 10_200,
        confirmedUserGesture: true,
      });

      expect(scrubbed.state.playbackIntent).toBe('seeking');
      expect(scrubbed.state.recoveryInFlight).toBeNull();
    });
  });

  describe('User pause during startup or recovery', () => {
    it('pauses startup clock and blocks automatic recovery while user-paused', () => {
      let s = createInitialPlaybackSessionState();
      s = reducePlaybackSession(s, {
        type: 'startup.started',
        nowMs: 1_000,
      }).state;
      s = reducePlaybackSession(s, {
        type: 'sources.loaded',
        sources: buildHarnessSources(),
        currentSourceKey: 'srcA-1',
        currentEpisodeIndex: 0,
        contentKey: 'drama::2026',
        sourceStatuses: new Map([['srcDirect-4', { kind: 'direct' }]]),
      }).state;
      s = reducePlaybackSession(s, {
        type: 'sourceChange.started',
        attemptId: 1,
        sourceKey: 'srcA-1',
      }).state;

      // User pauses during startup
      s = reducePlaybackSession(s, { type: 'user.pause' }).state;
      expect(s.playbackIntent).toBe('user-paused');
      expect(s.startup?.paused).toBe(true);

      // Even after 40s tick, startup budget must NOT expire while paused
      const afterTick = reducePlaybackSession(s, {
        type: 'startup.tick',
        nowMs: 45_000,
      });
      expect(afterTick.effects).toEqual([]);
      expect(afterTick.state.startup?.status).toBe('active');
      expect(afterTick.state.startup?.activeWaitMs).toBe(0);

      // Stall events during pause must not emit automatic recovery
      const afterStall = reducePlaybackSession(afterTick.state, {
        type: 'video.stalled',
        nowMs: 46_000,
        snapshot: { currentTime: 10, duration: 600 },
      });
      expect(
        afterStall.effects.some((e) => AUTOMATIC_PLAYBACK_EFFECTS.has(e.type))
      ).toBe(false);
    });

    it('cancels active R2 recovery on user pause and preserves Bad Points', () => {
      let s = createSeededSession();
      s = {
        ...s,
        badPoints: [
          {
            sourceKey: 'srcA-1',
            timeSeconds: 40,
            hitCount: 1,
            updatedAtMs: 5_000,
          },
        ],
      };
      s = reducePlaybackSession(s, {
        type: 'video.waiting',
        nowMs: 10_000,
        snapshot: {
          currentTime: 40,
          duration: 600,
          nearbySegmentDurationSeconds: 4,
        },
      }).state;
      s = reducePlaybackSession(s, {
        type: 'video.waiting',
        nowMs: 12_600,
        snapshot: {
          currentTime: 40,
          duration: 600,
          nearbySegmentDurationSeconds: 4,
        },
      }).state;
      expect(s.recoveryStage).toBe('R2');
      const bpCount = s.badPoints.length;

      const paused = reducePlaybackSession(s, { type: 'user.pause' });
      expect(paused.state.playbackIntent).toBe('user-paused');
      expect(paused.state.recoveryStage).toBe('idle');
      expect(paused.state.recoveryInFlight).toBeNull();
      expect(paused.state.badPoints.length).toBe(bpCount);
    });
  });

  describe('Backward scrub into Ad Skip Window vs explicit undo (ADR 0009 Decision #2)', () => {
    it('re-detects and skips an already-skipped Ad Skip Window after backward scrub past grace', () => {
      let s = createSeededSession({ withAdWindows: true });

      // 1. First pass enters [60, 75] -> skips to 75.35
      const firstSkip = reducePlaybackSession(s, {
        type: 'video.timeupdate',
        nowMs: 10_000,
        snapshot: { currentTime: 61, duration: 600 },
        platform: 'hlsjs',
      });
      expect(firstSkip.effects.some((e) => e.type === 'skipAdWindow')).toBe(
        true
      );
      s = firstSkip.state;

      // 2. User scrubs backward into the ad window (not clicking Undo!)
      s = reducePlaybackSession(s, {
        type: 'user.seekStarted',
        nowMs: 20_000,
        confirmedUserGesture: true,
      }).state;
      s = reducePlaybackSession(s, {
        type: 'user.seekSettled',
        nowMs: 20_300,
      }).state;

      // 3. During seek-settled short guard (<4000ms), must NOT skip yet
      const duringGuard = reducePlaybackSession(s, {
        type: 'video.timeupdate',
        nowMs: 22_000,
        snapshot: { currentTime: 62, duration: 600 },
        platform: 'hlsjs',
      });
      expect(duringGuard.effects.some((e) => e.type === 'skipAdWindow')).toBe(
        false
      );

      // 4. After seek-settled guard & manual-seek grace expire, ADR 0009
      // requires re-detecting and skipping the ad window again!
      const afterGuard = reducePlaybackSession(duringGuard.state, {
        type: 'video.timeupdate',
        nowMs: 26_000,
        snapshot: { currentTime: 63, duration: 600 },
        platform: 'hlsjs',
      });
      expect(afterGuard.effects).toContainEqual(
        expect.objectContaining({
          type: 'skipAdWindow',
          windowKey: 'discontinuity-ad:60.000-75.000',
        })
      );
    });

    it('keeps explicit user.undoAdSkip suppressed even after backward scrub and guard expiry', () => {
      let s = createSeededSession({ withAdWindows: true });

      const firstSkip = reducePlaybackSession(s, {
        type: 'video.timeupdate',
        nowMs: 10_000,
        snapshot: { currentTime: 61, duration: 600 },
        platform: 'hlsjs',
      });
      s = firstSkip.state;

      // User explicitly clicks Undo -> confirms window is NOT an ad
      const undone = reducePlaybackSession(s, {
        type: 'user.undoAdSkip',
        windowKey: 'discontinuity-ad:60.000-75.000',
        nowMs: 10_800,
      });
      expect(undone.effects).toContainEqual(
        expect.objectContaining({
          type: 'restoreAdSkipWindow',
          targetTime: 60,
        })
      );
      s = undone.state;

      // Even after scrub + guard expiry, explicitly undone window stays suppressed
      s = reducePlaybackSession(s, {
        type: 'user.seekStarted',
        nowMs: 20_000,
        confirmedUserGesture: true,
      }).state;
      s = reducePlaybackSession(s, {
        type: 'user.seekSettled',
        nowMs: 20_300,
      }).state;
      const afterGuard = reducePlaybackSession(s, {
        type: 'video.timeupdate',
        nowMs: 26_000,
        snapshot: { currentTime: 63, duration: 600 },
        platform: 'hlsjs',
      });
      expect(afterGuard.effects.some((e) => e.type === 'skipAdWindow')).toBe(
        false
      );
    });
  });

  describe('Pause -> Episode switch (ADR 0009 Decision #1)', () => {
    it('starts playing intent on new episode, seals old episode progress, and isolates old episode scope', () => {
      let s = createSeededSession({ episodeIndex: 0, withAdWindows: true });
      // Record an ep0 bad point and pause
      s = {
        ...s,
        badPoints: [
          {
            sourceKey: 'srcA-1',
            timeSeconds: 45,
            hitCount: 1,
            updatedAtMs: 5_000,
          },
        ],
      };
      s = reducePlaybackSession(s, { type: 'user.pause' }).state;
      expect(s.playbackIntent).toBe('user-paused');

      // Actively pick episode 1 while paused
      const switched = reducePlaybackSession(s, {
        type: 'user.switchEpisode',
        episodeIndex: 1,
        nowMs: 15_000,
      });

      expect(switched.state.playbackIntent).toBe('playing');
      expect(switched.state.currentEpisodeIndex).toBe(1);
      expect(switched.state.badPoints).toEqual([]);
      expect(switched.state.adSkipWindows).toEqual([]);
      expect(switched.state.recoveryResumeTime).toBeNull();
      expect(switched.effects).toContainEqual({
        type: 'saveProgress',
        reason: 'episode-change',
        episodeIndex: 0,
      });
    });
  });

  describe('Stale callbacks isolation (old attemptId / episodeIndex / discoveryId / probe)', () => {
    it('rejects stale sourceChange.started with an older attemptId after startup succeeded', () => {
      let s = createSeededSession({ withStartup: true });
      // Advance to attemptId = 3
      s = reducePlaybackSession(s, {
        type: 'sourceChange.started',
        attemptId: 3,
        sourceKey: 'srcDirect-4',
      }).state;
      s = reducePlaybackSession(s, {
        type: 'sourceChange.completed',
        attemptId: 3,
        sourceKey: 'srcDirect-4',
        nowMs: 5_000,
        automatic: false,
      }).state;
      expect(s.currentSourceChangeAttemptId).toBe(3);

      // Stale sourceChange.started from attemptId = 2 arrives late!
      const afterStaleStart = reducePlaybackSession(s, {
        type: 'sourceChange.started',
        attemptId: 2,
        sourceKey: 'srcA-1',
      });

      // REVIEW.md Invariant #3: stale attemptId must NOT roll back attemptId or clobber state
      expect(afterStaleStart.state.currentSourceChangeAttemptId).toBe(3);
      expect(afterStaleStart.state.sourceChangeInFlight).toBe(false);
      expect(afterStaleStart.state.sourceChangeSourceKey).toBeNull();
    });

    it('ignores stale sourceChange.completed, timeout, discoveryFinished, and probeFinished after episode switch', () => {
      let s = createSeededSession({ episodeIndex: 0 });
      // Trigger discovery + deferred recovery on ep0
      s = reducePlaybackSession(s, {
        type: 'sources.discoveryStarted',
        discoveryId: 7,
      }).state;
      // Start attempt 2
      s = reducePlaybackSession(s, {
        type: 'sourceChange.started',
        attemptId: 2,
        sourceKey: 'srcA-1',
      }).state;

      // Switch to ep1
      s = reducePlaybackSession(s, {
        type: 'user.switchEpisode',
        episodeIndex: 1,
        nowMs: 20_000,
      }).state;

      // Stale attempt 1 completed
      const staleComplete = reducePlaybackSession(s, {
        type: 'sourceChange.completed',
        attemptId: 1,
        sourceKey: 'srcA-1',
        nowMs: 20_500,
        automatic: false,
      });
      expect(staleComplete.state).toBe(s);
      expect(staleComplete.effects).toEqual([]);

      // Stale attempt 1 timeout
      const staleTimeout = reducePlaybackSession(s, {
        type: 'timer.sourceChangeTimeout',
        attemptId: 1,
        sourceKey: 'srcA-1',
        snapshot: { currentTime: 0 },
        nowMs: 21_000,
      });
      expect(staleTimeout.state).toBe(s);
      expect(staleTimeout.effects).toEqual([]);

      // Stale discoveryId 6
      const staleDiscovery = reducePlaybackSession(s, {
        type: 'sources.discoveryFinished',
        discoveryId: 6,
        snapshot: { currentTime: 0 },
        nowMs: 21_500,
      });
      expect(staleDiscovery.state).toBe(s);
      expect(staleDiscovery.effects).toEqual([]);

      // Stale probeFinished
      const staleProbe = reducePlaybackSession(s, {
        type: 'recovery.probeFinished',
        probe: {
          candidates: [
            {
              sourceKey: 'srcUnknown-5',
              url: 'https://cdn-unknown.example/drama/ep0.m3u8',
            },
          ],
          position: 42,
        },
        winner: 'srcUnknown-5',
        nowMs: 22_000,
      });
      expect(staleProbe.state).toBe(s);
      expect(staleProbe.effects).toEqual([]);
    });
  });

  describe('R3 candidate filtering: duplicate media URL & missing episode N', () => {
    it('skips duplicate-URL source (srcB-2) on ep0 and switches directly to distinct healthy source (srcDirect-4)', () => {
      const s = createSeededSession({ episodeIndex: 0 });
      // srcB-2 has HIGHER score (95) than srcDirect-4 (80), AND is direct,
      // but shares the exact same ep0 URL as failing srcA-1!
      const r3 = reducePlaybackSession(s, {
        type: 'recovery.runtimeEvidence',
        nowMs: 10_000,
        snapshot: { currentTime: 35, duration: 600 },
        evidence: { platform: 'hlsjs', starved: true },
      });

      const sw = r3.effects.find((e) => e.type === 'switchSource');
      expect(sw).toBeDefined();
      expect(sw && sw.type === 'switchSource' ? sw.sourceKey : null).not.toBe(
        'srcB-2'
      );
      // srcShort-3 has ep0 (score 90) -> must pick a distinct URL (srcShort-3 or srcDirect-4)
      if (sw && sw.type === 'switchSource') {
        expect(sw.episodeIndex).toBe(0);
        expect(episodeMediaKey(sw.source.episodes[0])).not.toBe(
          episodeMediaKey(s.sources[0].episodes[0])
        );
      }
    });

    it('skips episode-missing source (srcShort-3) on ep1 and preserves episodeIndex=1 (ADR 0009 Decision #4)', () => {
      // Make srcB-2 also share ep1 URL with srcA-1, leaving srcShort-3 (missing ep1) and srcDirect-4 (has ep1)
      const sharedEp1 = 'https://cdn-shared.example/drama/ep1.m3u8';
      const sources = [
        makeSource('srcA', '1', ['https://a/0.m3u8', sharedEp1]),
        makeSource('srcB', '2', ['https://b/0.m3u8', sharedEp1]),
        makeSource('srcShort', '3', ['https://short/0.m3u8']), // lacks ep1!
        makeSource('srcDirect', '4', ['https://d/0.m3u8', 'https://d/1.m3u8']),
      ];
      const s = reducePlaybackSession(createInitialPlaybackSessionState(), {
        type: 'sources.loaded',
        sources,
        currentSourceKey: 'srcA-1',
        currentEpisodeIndex: 1,
        contentKey: 'drama::2026',
        sourceStatuses: new Map<string, SourceStatus>([
          ['srcB-2', { kind: 'direct' }],
          ['srcShort-3', { kind: 'direct' }],
          ['srcDirect-4', { kind: 'direct' }],
        ]),
        sourceScores: new Map([
          ['srcB-2', { score: 99 }],
          ['srcShort-3', { score: 95 }],
          ['srcDirect-4', { score: 50 }],
        ]),
      }).state;

      const r3 = reducePlaybackSession(s, {
        type: 'recovery.runtimeEvidence',
        nowMs: 10_000,
        snapshot: { currentTime: 35, duration: 600 },
        evidence: { platform: 'hlsjs', starved: true },
      });

      const sw = r3.effects.find((e) => e.type === 'switchSource');
      expect(sw).toEqual(
        expect.objectContaining({
          type: 'switchSource',
          sourceKey: 'srcDirect-4',
          episodeIndex: 1,
        })
      );
      expect(r3.effects).toContainEqual(
        expect.objectContaining({
          type: 'showAutoSourceSwitchUndo',
          previousSourceKey: 'srcA-1',
          currentSourceKey: 'srcDirect-4',
        })
      );
    });
  });

  describe('Recovery exhaustion with and without remaining buffer', () => {
    it('reaches clean exhausted state with showInPlayerFailure when all alternatives are unusable, and handles buffered vs unbuffered ticks without looping', () => {
      const sharedUrl = 'https://cdn-shared.example/drama/ep1.m3u8';
      const sources = [
        makeSource('srcA', '1', ['https://a/0.m3u8', sharedUrl]),
        makeSource('srcDup', '2', ['https://b/0.m3u8', sharedUrl]),
        makeSource('srcShort', '3', ['https://short/0.m3u8']),
      ];
      const s = reducePlaybackSession(createInitialPlaybackSessionState(), {
        type: 'sources.loaded',
        sources,
        currentSourceKey: 'srcA-1',
        currentEpisodeIndex: 1,
        contentKey: 'drama::2026',
        sourceStatuses: new Map<string, SourceStatus>([
          ['srcDup-2', { kind: 'direct' }],
          ['srcShort-3', { kind: 'direct' }],
        ]),
      }).state;

      const exhausted = reducePlaybackSession(s, {
        type: 'recovery.runtimeEvidence',
        nowMs: 10_000,
        snapshot: { currentTime: 40, duration: 600 },
        evidence: { platform: 'hlsjs', starved: true },
      });

      expect(exhausted.state.recoveryStage).toBe('exhausted');
      expect(exhausted.state.stallEpisodeActive).toBe(false);
      expect(exhausted.state.recoveryInFlight).toBeNull();
      expect(exhausted.effects).toContainEqual({
        type: 'showInPlayerFailure',
        reason: 'recovery-exhausted',
        actions: ['retry', 'switch-source', 'leave'],
      });

      // Case A: Remaining buffer allows playback to keep advancing (healthy progress)
      // Must NOT crash or emit bogus switches; a brief 5s healthy beat keeps
      // exhausted sticky (D4-A), while 30s continuous healthy progress clears it.
      let bufferedState = exhausted.state;
      for (let i = 1; i <= 10; i += 1) {
        const tick = reducePlaybackSession(bufferedState, {
          type: 'recovery.progressHealthy',
          nowMs: 10_000 + i * 500,
          snapshot: { currentTime: 40 + i * 0.5, duration: 600 },
        });
        expect(tick.effects.some((e) => e.type === 'switchSource')).toBe(false);
        bufferedState = tick.state;
      }
      expect(bufferedState.recoveryStage).toBe('exhausted');

      const sustained = reducePlaybackSession(bufferedState, {
        type: 'recovery.progressHealthy',
        nowMs: 10_500 + 30_000,
        snapshot: { currentTime: 40.5 + 30, duration: 600 },
      });
      expect(sustained.effects.some((e) => e.type === 'switchSource')).toBe(
        false
      );
      expect(sustained.state.recoveryStage).toBe('idle');

      // Case B: No remaining buffer (repeated waiting/stalled at same spot)
      // Must not emit switchSource, re-enter R0, or crash.
      const unbufferedWaiting = reducePlaybackSession(exhausted.state, {
        type: 'video.waiting',
        nowMs: 11_000,
        snapshot: { currentTime: 40, duration: 600 },
      });
      expect(unbufferedWaiting.state.recoveryStage).toBe('exhausted');
      expect(unbufferedWaiting.effects).toEqual([]);
    });
  });

  describe('User-paused recovery.switchSkipped & stale adSkipInFlightWindowKey', () => {
    it('does not mutate recoveryInFlight/recoverableAutoSourceSwitch when recovery.switchSkipped arrives while user-paused', () => {
      let s = createSeededSession();
      s = {
        ...s,
        playbackIntent: 'user-paused',
        recoverableAutoSourceSwitch: {
          previousSourceKey: 'srcA-1',
          currentSourceKey: 'srcDirect-4',
          switchedAtMs: 5_000,
        },
      };
      const res = reducePlaybackSession(s, {
        type: 'recovery.switchSkipped',
        sourceKey: 'srcDirect-4',
        reason: 'auto-recovery',
        nowMs: 6_000,
        snapshot: { currentTime: 20, duration: 600 },
      });
      expect(res.effects).toEqual([]);
      expect(res.state.recoverableAutoSourceSwitch).toEqual(
        s.recoverableAutoSourceSwitch
      );
    });
  });
});

// ---------------------------------------------------------------------------
// 2. Deterministic Seeded Cross-Action Fuzzer (100 seeds × 45 steps)
// ---------------------------------------------------------------------------

describe('Cross-Action Seeded Invariant Fuzzer (100 seeds × 45 steps = 4,500 transitions)', () => {
  const SEED_COUNT = 100;
  const STEPS_PER_SEED = 45;

  it(`holds all 5 REVIEW.md playback invariants across ${SEED_COUNT} seeded traces (${
    SEED_COUNT * STEPS_PER_SEED
  } transitions)`, () => {
    const allViolations: FuzzViolationReport[] = [];

    for (let seed = 1; seed <= SEED_COUNT; seed += 1) {
      const seedFailures = runFuzzSeed(seed, STEPS_PER_SEED);
      allViolations.push(...seedFailures);
    }

    if (allViolations.length > 0) {
      const byInvariant = new Map<string, number>();
      for (const v of allViolations) {
        for (const item of v.violations) {
          byInvariant.set(
            item.invariant,
            (byInvariant.get(item.invariant) || 0) + 1
          );
        }
      }
      const uniqueSeeds = new Set(allViolations.map((v) => v.seed));
      const summaryLines = [
        `Fuzzer caught ${allViolations.length} violating steps across ${uniqueSeeds.size}/${SEED_COUNT} seeds:`,
        ...Array.from(byInvariant.entries()).map(
          ([inv, count]) => `  - ${inv}: ${count} hits`
        ),
        'First 5 concrete examples:',
        ...allViolations
          .slice(0, 5)
          .map(
            (v) =>
              `  seed=${v.seed} step=${v.step} event=${
                v.event.type
              }: ${v.violations
                .map((x) => `[${x.invariant}] ${x.message}`)
                .join('; ')}`
          ),
      ];
      throw new Error(summaryLines.join('\n'));
    }

    expect(allViolations).toEqual([]);
  });
});
