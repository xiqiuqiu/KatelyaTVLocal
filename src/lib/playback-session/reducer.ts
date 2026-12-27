import {
  getEffectiveAdWindowTrustTier,
  getHlsAdSkipDecision,
  getHlsAdSkipWindowKey,
} from '@/lib/hls-ad-skip';
import {
  getRewoundPlaybackResumeTime,
  resolveAutoSourceSwitchSeedTime,
  shouldIgnoreSourceChangeTimeout,
} from '@/lib/playback-source-switch';
import {
  purgeBadPointsOverlappingAdSkipWindow,
  rememberPlaybackBadPoint,
} from '@/lib/playback-stuck-escape';
import {
  selectRecoveryCandidate,
  selectRecoveryProbeCandidates,
} from '@/lib/source-availability/index';
import type { SourceSelectionScore } from '@/lib/source-selection';
import type { SearchResult } from '@/lib/types';

import { allowsAutomaticEffect, getAutomaticEffectGate } from './intent';
import {
  advanceRecoveryLadder,
  applyHealthyProgress,
  applyRecoveryBudgetDecay,
  breakHealthyProgressContinuity,
  breakRecoveryBudgetHealthyContinuity,
  cancelRecoveryEpisode,
  clearStallEpisode,
  endStallEpisodePreservingBudget,
  isRecoveryInFlightBlockingAdSkip,
  isResumePendingBlockingAdSkip,
  isSingleSegmentRecoverableFault,
  isStarvationSwitch,
  loadBadPointsForScope,
  persistBadPointsForScope,
  RECOVERY_BUDGET_RESET_HEALTHY_SECONDS,
  resetEscapeBudget,
  shouldEvaluateR3AfterLadder,
} from './recovery';
import {
  type StartupResumeProgress,
  isStartupWorkAllowed,
  reduceStartupBudget,
  STARTUP_SOURCE_TIMEOUT_MS,
} from './startup-budget';
import type {
  PlaybackSessionEffect,
  PlaybackSessionEvent,
  PlaybackSessionResult,
  PlaybackSessionSourceScore,
  PlaybackSessionState,
  RecoveryProbe,
  RecoveryRuntimeEvidence,
  VideoSnapshot,
} from './types';

const DEFAULT_MANUAL_SEEK_GRACE_MS = 4000;
const DEFAULT_SEEK_SETTLED_SHORT_GUARD_MS = 4000;
const DEFAULT_SEEK_SETTLED_LONG_GUARD_MS = 10_000;
/**
 * Decision 2A & Exp 3B: dedicated short post-seek guard (0.9s) for Ad Skip
 * Window re-entry so backward scrubs into short ad windows re-skip promptly
 * without infinite loops, independent of the 4s/10s recovery guards.
 */
export const DEFAULT_SEEK_SETTLED_AD_SKIP_GUARD_MS = 900;
const DEFAULT_SOURCE_SWITCH_SETTLE_MS = 2000;
const AD_SKIP_UNDO_DISMISS_MS = 5000;
/** R3 disclosure bar — heavier / longer-lived than Ad Skip undo (ADR 0007). */
const AUTO_SOURCE_SWITCH_UNDO_DISMISS_MS = 12_000;
export const MAX_UNVERIFIED_RECOVERY_ATTEMPTS = 4;
export const MAX_RECOVERY_PROBE_BATCHES = 4;
export const RECOVERY_PROBE_BATCH_SIZE = 3;
const STARTUP_MEDIA_EVENTS = new Set<PlaybackSessionEvent['type']>([
  'sourceChange.started',
  'sourceChange.completed',
  'timer.sourceChangeTimeout',
  'video.error',
  'video.waiting',
  'video.stalled',
  'video.timeupdate',
  'video.ended',
  'recovery.runtimeEvidence',
  'recovery.switchSkipped',
  'recovery.switchFailed',
  'recovery.effectSettled',
  'recovery.seekTimeout',
  'recovery.progressHealthy',
]);

export function createInitialPlaybackSessionState(
  input: Partial<PlaybackSessionState> = {}
): PlaybackSessionState {
  const recoveryResumeTime =
    input.recoveryResumeTime ?? input.pendingResumeTime ?? null;
  return {
    startup: null,
    sources: [],
    currentSourceKey: null,
    currentEpisodeIndex: 0,
    contentKey: null,
    sourceStatuses: new Map(),
    sourceScores: new Map(),
    measuredVideoInfo: new Map(),
    recoveredSourceKeys: new Set(),
    sourceDiscoveryPending: false,
    sourceDiscoveryId: null,
    deferredSourceRecovery: null,
    unverifiedRecoveryAttempts: 0,
    recoveryProbeBatches: 0,
    probedRecoverySourceKeys: new Set(),
    timedOutRecoverySourceKeys: new Set(),
    demotedDomains: new Set(),
    badPoints: [],
    badPointsByScope: new Map(),
    adSkipWindows: [],
    lastAdSkipWindowKey: null,
    adSkipInFlightWindowKey: null,
    suppressedAdSkipWindowKeys: new Set(),
    recoverableAdSkip: null,
    recoverableAutoSourceSwitch: null,
    recoveryStage: 'idle',
    stallEpisodeActive: false,
    r0EnteredAtMs: null,
    r1AttemptCount: 0,
    r2AttemptCount: 0,
    recoveryInFlight: null,
    healthyProgressAnchorMs: null,
    healthyProgressAnchorTime: null,
    recoveryBudgetHealthyAnchorMs: null,
    recoveryBudgetHealthyAnchorTime: null,
    escapeForwardSpanSeconds: 0,
    escapeCount: 0,
    playbackIntent: 'playing',
    resumeIntentAfterSeek: null,
    lastUserSeekAtMs: null,
    seekSettledAtMs: null,
    seekSettledShortGuardMs: DEFAULT_SEEK_SETTLED_SHORT_GUARD_MS,
    seekSettledLongGuardMs: DEFAULT_SEEK_SETTLED_LONG_GUARD_MS,
    sourceChangeInFlight: false,
    currentSourceChangeAttemptId: 0,
    sourceChangeSourceKey: null,
    sourceSwitchSettledUntilMs: null,
    manualSeekGraceMs: DEFAULT_MANUAL_SEEK_GRACE_MS,
    ...input,
    recoveryResumeTime,
    pendingResumeTime: recoveryResumeTime,
  };
}

function getSourceKey(source: { source: string; id: string }) {
  return `${source.source}-${source.id}`;
}

function toSelectionScores(
  sources: SearchResult[],
  sourceScores: Map<string, PlaybackSessionSourceScore>
): Map<string, SourceSelectionScore> {
  const scores = new Map<string, SourceSelectionScore>();
  sources.forEach((source, originalIndex) => {
    const sourceKey = getSourceKey(source);
    const score = sourceScores.get(sourceKey);
    if (!score) {
      return;
    }
    scores.set(sourceKey, {
      sourceKey,
      score: score.score,
      reason: '',
      source,
      originalIndex,
    });
  });
  return scores;
}

function setRecoveryResumeTime(
  state: PlaybackSessionState,
  resumeTime: number | null
): PlaybackSessionState {
  return {
    ...state,
    recoveryResumeTime: resumeTime,
    pendingResumeTime: resumeTime,
  };
}

function shouldAllowUnverifiedRecoveryFallback(
  reason: 'auto-recovery' | 'source-timeout',
  snapshot: VideoSnapshot,
  evidence?: RecoveryRuntimeEvidence | null
): boolean {
  // Startup hang: progressive probe never starts without stable playback, so
  // requiring direct/playable evidence leaves the user stuck on a dead source.
  if (reason === 'source-timeout') {
    return true;
  }
  // Sustained starvation and a mid-play hard failure share the evidence gap:
  // preference batches can still be in flight, so every alternate stays unknown.
  // One unverified try is recorded on recoveredSourceKeys and is not repeated.
  if (
    isStarvationSwitch(evidence) ||
    evidence?.hardFailure ||
    evidence?.hls?.fatal ||
    evidence?.terminalHttpDead
  ) {
    return true;
  }
  return (snapshot.currentTime || 0) < 1;
}

function recoveryPosition(
  state: PlaybackSessionState,
  snapshot: VideoSnapshot
) {
  const seedTime = resolveAutoSourceSwitchSeedTime({
    recoveryResumeTime: state.recoveryResumeTime,
    snapshotCurrentTime: snapshot.currentTime,
    badPoints: state.badPoints,
  });
  // A failed connection is not a bad content interval. Carry a queued resume
  // unchanged; only the first switch gets the small continuity rewind.
  return state.recoveryResumeTime != null &&
    Number.isFinite(state.recoveryResumeTime) &&
    state.recoveryResumeTime > 1
    ? seedTime
    : getRewoundPlaybackResumeTime(seedTime);
}

function recoverySelection(state: PlaybackSessionState) {
  return {
    sources: state.sources,
    currentSourceKey: state.currentSourceKey,
    currentEpisodeIndex: state.currentEpisodeIndex,
    statuses: state.sourceStatuses,
    measured: state.measuredVideoInfo,
    sourceSelectionScores: toSelectionScores(state.sources, state.sourceScores),
    demotedDomains: state.demotedDomains,
    attemptedSourceKeys:
      state.startup?.status === 'active'
        ? new Set(
            Array.from(state.recoveredSourceKeys).concat(
              Array.from(state.startup.failedSourceKeys)
            )
          )
        : state.recoveredSourceKeys,
  };
}

function planRecoveryProbe(
  state: PlaybackSessionState,
  snapshot: VideoSnapshot
): RecoveryProbe | null {
  // Decoupled from `unverifiedRecoveryAttempts`: when verified candidates are
  // exhausted on soft-stall R3 (where blind switching is disallowed), still
  // probe unknown lines instead of prematurely exhausting.
  if (state.recoveryProbeBatches >= MAX_RECOVERY_PROBE_BATCHES) return null;
  const selection = recoverySelection(state);
  const attemptedSourceKeys = new Set(selection.attemptedSourceKeys);
  state.probedRecoverySourceKeys.forEach((key) => attemptedSourceKeys.add(key));
  const candidates = selectRecoveryProbeCandidates({
    ...selection,
    attemptedSourceKeys,
    timedOutSourceKeys: state.timedOutRecoverySourceKeys,
    maxCandidates: RECOVERY_PROBE_BATCH_SIZE,
  });
  return candidates.length
    ? { candidates, position: recoveryPosition(state, snapshot) ?? 0 }
    : null;
}

function createRecoverySwitchEffect(
  state: PlaybackSessionState,
  snapshot: VideoSnapshot,
  reason: 'auto-recovery' | 'source-timeout',
  evidence?: RecoveryRuntimeEvidence | null
): {
  state: PlaybackSessionState;
  effect: Extract<PlaybackSessionEffect, { type: 'switchSource' }>;
} | null {
  const selected = selectRecoveryCandidate({
    ...recoverySelection(state),
    allowUnverifiedFallback:
      state.unverifiedRecoveryAttempts < MAX_UNVERIFIED_RECOVERY_ATTEMPTS &&
      shouldAllowUnverifiedRecoveryFallback(reason, snapshot, evidence),
  });

  if (!selected) {
    return null;
  }
  const isUnverifiedSwitch = !selected.autoRecovery.eligible;
  const unverifiedRecoveryAttempts = isUnverifiedSwitch
    ? state.unverifiedRecoveryAttempts + 1
    : state.unverifiedRecoveryAttempts;

  const candidate = selected.source;
  const sourceKey = selected.sourceKey;
  const resumeTime = recoveryPosition(state, snapshot);
  const nextRecoveredSourceKeys = new Set(state.recoveredSourceKeys);
  if (state.currentSourceKey) {
    nextRecoveredSourceKeys.add(state.currentSourceKey);
  }
  nextRecoveredSourceKeys.add(sourceKey);

  const switched = {
    ...state,
    recoveredSourceKeys: nextRecoveredSourceKeys,
    unverifiedRecoveryAttempts,
    lastUnverifiedSwitchSourceKey: isUnverifiedSwitch ? sourceKey : null,
  };

  return {
    state: {
      ...setRecoveryResumeTime(switched, resumeTime),
      recoveryStage: 'R3',
      stallEpisodeActive: false,
      recoveryInFlight: 'R3',
      r0EnteredAtMs: null,
    },
    effect: {
      type: 'switchSource',
      sourceKey,
      source: candidate,
      episodeIndex: state.currentEpisodeIndex,
      resumeTime,
      reason,
    },
  };
}

function isSoftNetworkSuspect(
  evidence: RecoveryRuntimeEvidence | null | undefined,
  hardFailure?: boolean
): boolean {
  return (
    evidence?.networkSuspect === true &&
    !hardFailure &&
    !evidence.hardFailure &&
    !evidence.hls?.fatal &&
    !evidence.terminalHttpDead
  );
}

function tryEmitR3(
  state: PlaybackSessionState,
  snapshot: VideoSnapshot,
  nowMs: number,
  reason: 'auto-recovery' | 'source-timeout',
  evidence?: RecoveryRuntimeEvidence | null,
  hardFailure?: boolean
): PlaybackSessionResult {
  // D4-A: exhausted is strictly sticky — never re-emit recovery-exhausted or
  // showInPlayerFailure until an explicit reset or 30s sustained healthy run.
  if (state.recoveryStage === 'exhausted') {
    return { state, effects: [] };
  }

  if (!allowsAutomaticEffect(state, 'auto-source-switch', nowMs)) {
    return { state, effects: [] };
  }

  // Decision 1A: when local network slowdown is suspected on a non-fatal stall,
  // hold the current slow source and emit a notice instead of switching blindly.
  if (isSoftNetworkSuspect(evidence, hardFailure)) {
    return {
      state,
      effects: [
        {
          type: 'emitDebugEvent',
          eventType: 'recovery.network-suspect-hold',
          message:
            'Held current source during suspected local network slowdown',
          details: {
            sourceKey: state.currentSourceKey,
            reason,
            starved: Boolean(evidence?.starved),
            stage: state.recoveryStage,
          },
        },
      ],
    };
  }

  if (state.deferredSourceRecovery?.probe) return { state, effects: [] };
  state = recordStartupSourceFailure(state, state.currentSourceKey);

  const recovery = createRecoverySwitchEffect(
    state,
    snapshot,
    reason,
    evidence
  );
  if (!recovery) {
    if (state.sourceDiscoveryPending) {
      return {
        state: deferSourceRecovery(state, snapshot, reason, evidence),
        effects: [],
      };
    }
    const probe = planRecoveryProbe(state, snapshot);
    if (probe) {
      const pending = deferSourceRecovery(
        state,
        snapshot,
        reason,
        evidence,
        probe
      );
      return {
        state: pending,
        effects: [{ type: 'probeRecoverySources', probe }],
      };
    }
    return {
      state: {
        ...state,
        startup:
          state.startup?.status === 'active'
            ? {
                ...state.startup,
                status: 'cancelled',
                sourceClockRunning: false,
              }
            : state.startup,
        deferredSourceRecovery: null,
        recoveryStage: 'exhausted',
        stallEpisodeActive: false,
        recoveryInFlight: null,
        recoverableAutoSourceSwitch: null,
      },
      effects: [
        {
          type: 'showInPlayerFailure',
          reason: 'recovery-exhausted',
          actions: ['retry', 'switch-source', 'leave'],
        },
        {
          type: 'emitDebugEvent',
          eventType: 'recovery-exhausted',
          message: 'Automatic recovery candidates exhausted',
          details: { reason },
        },
      ],
    };
  }

  const previousSourceKey = state.currentSourceKey;
  const cancelled = cancelInFlightAdSkip(recovery.state, 'recovery-in-flight');
  const disclosureEffects: PlaybackSessionEffect[] =
    previousSourceKey && previousSourceKey !== recovery.effect.sourceKey
      ? [
          {
            type: 'showAutoSourceSwitchUndo',
            previousSourceKey,
            currentSourceKey: recovery.effect.sourceKey,
            dismissAfterMs: AUTO_SOURCE_SWITCH_UNDO_DISMISS_MS,
          },
        ]
      : [];

  return {
    state: {
      ...recovery.state,
      deferredSourceRecovery: null,
      adSkipInFlightWindowKey: cancelled.state.adSkipInFlightWindowKey,
      recoverableAdSkip: null,
      recoverableAutoSourceSwitch:
        previousSourceKey && previousSourceKey !== recovery.effect.sourceKey
          ? {
              previousSourceKey,
              currentSourceKey: recovery.effect.sourceKey,
              switchedAtMs: nowMs,
            }
          : null,
    },
    effects: [...cancelled.effects, recovery.effect, ...disclosureEffects],
  };
}

function recordStartupSourceFailure(
  state: PlaybackSessionState,
  sourceKey: string | null
): PlaybackSessionState {
  if (
    state.startup?.status !== 'active' ||
    !sourceKey ||
    state.startup.sourceKey !== sourceKey
  )
    return state;
  return {
    ...state,
    recoveredSourceKeys: new Set(
      Array.from(state.recoveredSourceKeys).concat(sourceKey)
    ),
    startup: {
      ...state.startup,
      sourceClockRunning: false,
      failedSourceKeys: new Set(
        Array.from(state.startup.failedSourceKeys).concat(sourceKey)
      ),
    },
  };
}

function deferSourceRecovery(
  state: PlaybackSessionState,
  snapshot: VideoSnapshot,
  reason: 'auto-recovery' | 'source-timeout',
  evidence?: RecoveryRuntimeEvidence | null,
  probe?: RecoveryProbe
): PlaybackSessionState {
  return {
    ...state,
    recoveryStage: 'R3',
    stallEpisodeActive: false,
    recoveryInFlight: null,
    recoverableAutoSourceSwitch: null,
    deferredSourceRecovery: {
      probe,
      reason,
      evidence: evidence || null,
      sourceKey: state.currentSourceKey,
      attemptId: state.currentSourceChangeAttemptId,
      episodeIndex: state.currentEpisodeIndex,
      contentKey: state.contentKey,
      snapshot,
    },
  };
}

function handleStallCandidate(
  state: PlaybackSessionState,
  snapshot: VideoSnapshot,
  nowMs: number,
  options: {
    evidence?: RecoveryRuntimeEvidence | null;
    hardFailure?: boolean;
    forceR3Evaluation?: boolean;
    r3Reason?: 'auto-recovery' | 'source-timeout';
    /** Under-feeding switches now and skips same-source reload/seek. */
    starvationSwitch?: boolean;
  } = {}
): PlaybackSessionResult {
  // A stall breaks any continuous healthy run.
  state = breakHealthyProgressContinuity(state);

  // D4-A: Once exhausted, subsequent stalls/starvations must NOT re-enter R0
  // or re-emit recovery-exhausted / showInPlayerFailure.
  if (state.recoveryStage === 'exhausted') {
    return { state, effects: [] };
  }

  const effectiveHardFailure = Boolean(
    options.hardFailure ||
      options.evidence?.hardFailure ||
      options.evidence?.hls?.fatal ||
      options.evidence?.terminalHttpDead
  );

  // The post-switch settle window filters noisy soft callbacks only. A fatal
  // media error or source-change timeout must still be able to leave a broken
  // source immediately, while all user-intent gates remain in force.
  const immediateSwitch = Boolean(
    options.forceR3Evaluation || options.starvationSwitch
  );
  const gateState =
    effectiveHardFailure || immediateSwitch
      ? { ...state, sourceSwitchSettledUntilMs: null }
      : state;
  const sameSourceGate = allowsAutomaticEffect(
    gateState,
    'same-source-recovery',
    nowMs
  );
  const autoSwitchGate = allowsAutomaticEffect(
    gateState,
    'auto-source-switch',
    nowMs
  );

  if (!sameSourceGate && !autoSwitchGate) {
    const disclosureEffects: PlaybackSessionEffect[] = [];
    if (
      (state.playbackIntent === 'user-paused' ||
        state.resumeIntentAfterSeek === 'user-paused') &&
      effectiveHardFailure &&
      !state.sourceDiscoveryPending
    ) {
      disclosureEffects.push({
        type: 'showInPlayerFailure',
        reason: 'source-unavailable-paused',
        actions: ['retry', 'switch-source', 'leave'],
      });
    }
    const denied =
      getAutomaticEffectGate(gateState, 'same-source-recovery', nowMs)
        .deniedBy ||
      getAutomaticEffectGate(gateState, 'auto-source-switch', nowMs).deniedBy ||
      'user-paused';
    return {
      state,
      effects: [
        ...disclosureEffects,
        {
          type: 'emitDebugEvent',
          eventType: 'intent.gate.denied',
          message: 'Automatic effect gated by Playback Intent',
          details: {
            deniedBy: denied,
            kind: 'same-source-recovery',
          },
        },
      ],
    };
  }

  state = gateState;

  const fatalDuringInFlightR2 =
    state.recoveryInFlight === 'R2' && effectiveHardFailure;

  const singleSegmentR2 =
    !fatalDuringInFlightR2 &&
    !options.forceR3Evaluation &&
    !options.starvationSwitch &&
    isSingleSegmentRecoverableFault(state, snapshot, options.evidence);

  if (
    immediateSwitch ||
    (!singleSegmentR2 &&
      effectiveHardFailure &&
      !sameSourceGate &&
      autoSwitchGate)
  ) {
    if (!autoSwitchGate) {
      return { state, effects: [] };
    }
    return tryEmitR3(
      fatalDuringInFlightR2 ? { ...state, recoveryInFlight: null } : state,
      snapshot,
      nowMs,
      options.r3Reason || 'auto-recovery',
      options.evidence,
      effectiveHardFailure
    );
  }

  if (!sameSourceGate) {
    // Seek-settled long guard may still allow auto-switch later; soft path blocked.
    return { state, effects: [] };
  }

  // Post-seek grace: the user just chose this position, so do not immediately
  // skip forward off a pre-existing Bad Point — buffer + reload in place first.
  const suppressSkipForward =
    state.playbackIntent === 'seek-settled' &&
    state.seekSettledAtMs != null &&
    nowMs - state.seekSettledAtMs >= 0 &&
    nowMs - state.seekSettledAtMs < state.seekSettledLongGuardMs;

  const ladder = advanceRecoveryLadder(state, {
    snapshot,
    nowMs,
    evidence: options.evidence,
    hardFailure: effectiveHardFailure,
    forceR3Evaluation: options.forceR3Evaluation,
    suppressSkipForward,
    singleSegmentR2,
  });

  if (
    shouldEvaluateR3AfterLadder(ladder, {
      hardFailure: effectiveHardFailure,
      forceR3Evaluation: options.forceR3Evaluation,
    }) ||
    options.forceR3Evaluation ||
    effectiveHardFailure
  ) {
    // Same-source effects already emitted (if any) take precedence this tick
    // unless we are on a hard/forced R3 path with no same-source effect.
    const hasSameSourceEffect = ladder.effects.some(
      (effect) => effect.type === 'sameSourceRecover'
    );
    if (hasSameSourceEffect && !options.forceR3Evaluation) {
      const cancelled = cancelInFlightAdSkip(
        ladder.state,
        'recovery-in-flight'
      );
      return {
        state: {
          ...ladder.state,
          adSkipInFlightWindowKey: cancelled.state.adSkipInFlightWindowKey,
        },
        effects: [...cancelled.effects, ...ladder.effects],
      };
    }

    if (autoSwitchGate) {
      const r3 = tryEmitR3(
        ladder.state,
        snapshot,
        nowMs,
        options.r3Reason || 'auto-recovery',
        options.evidence,
        effectiveHardFailure
      );
      return {
        state: r3.state,
        effects: [
          ...ladder.effects.filter((e) => e.type === 'emitDebugEvent'),
          ...r3.effects,
        ],
      };
    }
  }

  if (ladder.effects.some((effect) => effect.type === 'sameSourceRecover')) {
    const cancelled = cancelInFlightAdSkip(ladder.state, 'recovery-in-flight');
    return {
      state: {
        ...ladder.state,
        adSkipInFlightWindowKey: cancelled.state.adSkipInFlightWindowKey,
      },
      effects: [...cancelled.effects, ...ladder.effects],
    };
  }

  return ladder;
}

function cancelInFlightAdSkip(
  state: PlaybackSessionState,
  reason:
    | 'user-paused'
    | 'seeking'
    | 'user-switch'
    | 'recovery-in-flight'
    | 'resume-pending'
): PlaybackSessionResult {
  const windowKey = state.adSkipInFlightWindowKey;
  if (!windowKey) {
    return { state, effects: [] };
  }

  return {
    state: {
      ...state,
      adSkipInFlightWindowKey: null,
    },
    effects: [
      {
        type: 'cancelAdSkip',
        windowKey,
        reason,
      },
      {
        type: 'emitDebugEvent',
        eventType: 'adSkip.cancelled',
        message: 'Ad skip cancelled',
        details: { windowKey, reason },
      },
    ],
  };
}

function withIntentTransition(
  state: PlaybackSessionState,
  nextState: PlaybackSessionState,
  cancelReason: 'user-paused' | 'seeking' | 'user-switch' | null
): PlaybackSessionResult {
  if (!cancelReason) {
    return { state: nextState, effects: [] };
  }

  const cancelled = cancelInFlightAdSkip(state, cancelReason);
  const recoveryCancelled = cancelRecoveryEpisode(cancelled.state);

  // Pause/seek cancel must not erase bad points. Episode/source switch already
  // applied scope rules on nextState — do not overwrite those.
  const preserveBadPoints =
    cancelReason === 'user-paused' || cancelReason === 'seeking';

  return {
    state: {
      ...nextState,
      startup:
        nextState.startup?.status === 'active'
          ? {
              ...nextState.startup,
              paused:
                cancelReason === 'user-paused' || cancelReason === 'seeking',
            }
          : nextState.startup,
      deferredSourceRecovery: null,
      ...pickRecoveryCancelFields(recoveryCancelled, nextState),
      ...(cancelReason === 'user-switch'
        ? { recoveryResumeTime: null, pendingResumeTime: null }
        : {}),
      adSkipInFlightWindowKey: cancelled.state.adSkipInFlightWindowKey,
      ...(preserveBadPoints
        ? {
            badPoints: state.badPoints,
            badPointsByScope: state.badPointsByScope,
          }
        : {}),
    },
    effects: cancelled.effects,
  };
}

function pickRecoveryCancelFields(
  cancelled: PlaybackSessionState,
  nextState: PlaybackSessionState
): Pick<
  PlaybackSessionState,
  | 'recoveryStage'
  | 'stallEpisodeActive'
  | 'r0EnteredAtMs'
  | 'r1AttemptCount'
  | 'r2AttemptCount'
  | 'recoveryInFlight'
  | 'recoveryResumeTime'
  | 'pendingResumeTime'
  | 'recoverableAutoSourceSwitch'
> {
  return {
    recoveryStage: cancelled.recoveryStage,
    stallEpisodeActive: cancelled.stallEpisodeActive,
    r0EnteredAtMs: cancelled.r0EnteredAtMs,
    r1AttemptCount: cancelled.r1AttemptCount,
    r2AttemptCount: cancelled.r2AttemptCount,
    recoveryInFlight: cancelled.recoveryInFlight,
    recoveryResumeTime:
      cancelled.recoveryResumeTime ?? nextState.recoveryResumeTime,
    pendingResumeTime:
      cancelled.pendingResumeTime ?? nextState.pendingResumeTime,
    recoverableAutoSourceSwitch: cancelled.recoverableAutoSourceSwitch,
  };
}

/**
 * Ad windows are timed ranges for one source+episode. Carrying them onto the
 * next episode makes that timeline seek the old range, and a later confirm
 * writes the foreign window into the new episode's shared store.
 * Analyzer reloads on the same episode do not use this — they still preserve
 * session user-marks via `adSkipWindows.loaded`.
 */
function clearAdSkipWindows(state: PlaybackSessionState): PlaybackSessionState {
  return {
    ...state,
    adSkipWindows: [],
    lastAdSkipWindowKey: null,
    adSkipInFlightWindowKey: null,
    suppressedAdSkipWindowKeys: new Set(),
    recoverableAdSkip: null,
  };
}

function switchEpisodeScope(
  state: PlaybackSessionState,
  episodeIndex: number
): PlaybackSessionState {
  const persisted = persistBadPointsForScope(
    state.badPointsByScope,
    state.contentKey,
    state.currentEpisodeIndex,
    state.badPoints
  );
  const nextBadPoints = loadBadPointsForScope(
    persisted,
    state.contentKey,
    episodeIndex
  );
  return {
    ...clearAdSkipWindows(clearStallEpisode(state)),
    deferredSourceRecovery: null,
    currentEpisodeIndex: episodeIndex,
    badPointsByScope: persisted,
    badPoints: nextBadPoints,
    recoveredSourceKeys: new Set(),
    unverifiedRecoveryAttempts: 0,
    recoveryProbeBatches: 0,
    probedRecoverySourceKeys: new Set(),
    timedOutRecoverySourceKeys: new Set(),
    recoveryBudgetHealthyAnchorMs: null,
    recoveryBudgetHealthyAnchorTime: null,
    recoveryResumeTime: null,
    pendingResumeTime: null,
  };
}

function switchTitleScope(
  state: PlaybackSessionState,
  contentKey: string | null,
  episodeIndex: number
): PlaybackSessionState {
  return {
    ...clearAdSkipWindows(clearStallEpisode(state)),
    deferredSourceRecovery: null,
    contentKey,
    currentEpisodeIndex: episodeIndex,
    badPoints: [],
    badPointsByScope: new Map(),
    recoveredSourceKeys: new Set(),
    unverifiedRecoveryAttempts: 0,
    recoveryProbeBatches: 0,
    probedRecoverySourceKeys: new Set(),
    timedOutRecoverySourceKeys: new Set(),
    recoveryBudgetHealthyAnchorMs: null,
    recoveryBudgetHealthyAnchorTime: null,
    recoveryResumeTime: null,
    pendingResumeTime: null,
  };
}

export function reducePlaybackSession(
  state: PlaybackSessionState,
  event: PlaybackSessionEvent,
  resumeProgress?: StartupResumeProgress
): PlaybackSessionResult {
  const startupBlocked =
    state.startup &&
    state.startup.status !== 'succeeded' &&
    (state.startup.status !== 'active' ||
      state.startup.mode === 'sources-only');
  if (startupBlocked && STARTUP_MEDIA_EVENTS.has(event.type)) {
    return { state, effects: [] };
  }
  switch (event.type) {
    case 'startup.started':
    case 'startup.activity':
    case 'startup.tick':
    case 'startup.frame':
    case 'startup.retry':
    case 'startup.chooseSource':
    case 'startup.sourcesReady':
    case 'startup.cancel':
    case 'startup.sourceFailed': {
      const result = reduceStartupBudget(state.startup, event, resumeProgress);
      const interrupted = state.startup?.interruptedSourceKey;
      const releaseInterrupted =
        event.type === 'startup.retry' &&
        interrupted &&
        !state.startup?.failedSourceKeys.has(interrupted);
      if (
        event.type === 'startup.activity' &&
        event.hidden &&
        state.deferredSourceRecovery?.probe
      ) {
        state = { ...state, deferredSourceRecovery: null };
      }
      const stopped =
        result.effects.some(
          (effect) => effect.type === 'startupBudgetExhausted'
        ) ||
        event.type === 'startup.cancel' ||
        event.type === 'startup.chooseSource';
      let next: PlaybackSessionState = {
        ...state,
        startup: result.startup,
        ...(event.type === 'startup.started'
          ? { currentSourceChangeAttemptId: 0 }
          : {}),
        ...(event.type === 'startup.retry'
          ? {
              recoveredSourceKeys: new Set(
                Array.from(state.recoveredSourceKeys)
                  .concat(Array.from(state.startup?.failedSourceKeys || []))
                  .filter((key) => !releaseInterrupted || key !== interrupted)
              ),
            }
          : {}),
        ...(event.type === 'startup.started' ||
        event.type === 'startup.retry' ||
        stopped
          ? {
              ...pickRecoveryCancelFields(cancelRecoveryEpisode(state), state),
              sourceChangeInFlight: false,
              sourceChangeSourceKey: null,
              sourceDiscoveryPending: false,
              deferredSourceRecovery: null,
              recoveryInFlight: null,
              recoveryStage: 'idle',
              recoverableAutoSourceSwitch: null,
            }
          : {}),
        ...(event.type === 'startup.started' || event.type === 'startup.retry'
          ? {
              playbackIntent: 'playing',
              resumeIntentAfterSeek: null,
              seekSettledAtMs: null,
              sourceSwitchSettledUntilMs: null,
              unverifiedRecoveryAttempts: 0,
              recoveryProbeBatches: 0,
              probedRecoverySourceKeys: new Set(),
              timedOutRecoverySourceKeys: new Set(),
              recoveryBudgetHealthyAnchorMs: null,
              recoveryBudgetHealthyAnchorTime: null,
            }
          : {}),
      };
      if (
        event.type === 'startup.sourceFailed' &&
        result.startup?.failedSourceKeys.has(event.sourceKey)
      ) {
        next = recordStartupSourceFailure(next, event.sourceKey);
      }
      if (
        event.type === 'startup.frame' &&
        result.startup?.status === 'succeeded' &&
        state.startup?.sourceKey &&
        state.startup.failedSourceKeys.has(state.startup.sourceKey)
      ) {
        next.recoveredSourceKeys = new Set(
          Array.from(next.recoveredSourceKeys).filter(
            (key) => key !== state.startup?.sourceKey
          )
        );
      }
      if (
        event.type === 'startup.tick' &&
        event.snapshot &&
        result.effects.some(
          (effect) => effect.type === 'startupBudgetExhausted'
        )
      ) {
        const resumeTime = Math.max(
          Number.isFinite(state.recoveryResumeTime)
            ? state.recoveryResumeTime || 0
            : 0,
          Number.isFinite(event.snapshot.currentTime)
            ? event.snapshot.currentTime
            : 0
        );
        if (resumeTime > 0) next = setRecoveryResumeTime(next, resumeTime);
      }
      return { state: next, effects: result.effects };
    }
    case 'recovery.probeFinished': {
      const pending = state.deferredSourceRecovery;
      if (pending?.probe !== event.probe) return { state, effects: [] };
      const finished = { ...state, deferredSourceRecovery: null };
      if (
        pending.sourceKey !== state.currentSourceKey ||
        pending.attemptId !== state.currentSourceChangeAttemptId ||
        pending.episodeIndex !== state.currentEpisodeIndex ||
        pending.contentKey !== state.contentKey
      )
        return { state: finished, effects: [] };
      const winner = event.probe.candidates.find(
        (candidate) => candidate.sourceKey === event.winner
      );
      const source = state.sources.find(
        (item) => getSourceKey(item) === event.winner
      );
      const validWinner =
        winner &&
        source?.episodes?.[pending.episodeIndex] === winner.url &&
        state.sourceStatuses.get(winner.sourceKey)?.kind !== 'unavailable'
          ? winner
          : null;
      // Keep this one-fragment proof local to this decision. It is not a
      // throughput measurement and must not update persistent source ranking.
      const statuses = new Map(state.sourceStatuses);
      const probedRecoverySourceKeys = new Set(state.probedRecoverySourceKeys);
      const timedOutRecoverySourceKeys = new Set(
        state.timedOutRecoverySourceKeys
      );
      if (validWinner) {
        statuses.set(validWinner.sourceKey, {
          kind: 'direct',
          reason: '续播位置分片已缓冲',
        });
        timedOutRecoverySourceKeys.delete(validWinner.sourceKey);
      } else if (
        event.deadSourceKeys !== undefined ||
        event.timedOutSourceKeys !== undefined
      ) {
        // Split dead vs timed-out outcomes: dead lines are excluded for the
        // rest of the episode, while timed-out lines are demoted to the lowest
        // retry tier instead of permanently blacklisted.
        event.deadSourceKeys?.forEach((sourceKey) => {
          probedRecoverySourceKeys.add(sourceKey);
          timedOutRecoverySourceKeys.delete(sourceKey);
        });
        event.timedOutSourceKeys?.forEach((sourceKey) => {
          if (!probedRecoverySourceKeys.has(sourceKey)) {
            timedOutRecoverySourceKeys.add(sourceKey);
          }
        });
      } else {
        // Legacy callers/tests without split arrays: exclude all failed batch
        // candidates for the rest of this episode.
        event.probe.candidates.forEach((candidate) =>
          probedRecoverySourceKeys.add(candidate.sourceKey)
        );
      }
      const result = tryEmitR3(
        {
          ...finished,
          // Only count failed probe batches against the batch cap; a batch that
          // found a working winner must not burn a failed-batch slot.
          recoveryProbeBatches: validWinner
            ? state.recoveryProbeBatches
            : state.recoveryProbeBatches + 1,
          probedRecoverySourceKeys,
          timedOutRecoverySourceKeys,
          sourceStatuses: statuses,
        },
        pending.snapshot,
        event.nowMs,
        pending.reason,
        pending.evidence
      );
      return {
        ...result,
        state: { ...result.state, sourceStatuses: state.sourceStatuses },
      };
    }

    case 'sources.discoveryStarted':
      if (
        state.sourceDiscoveryId !== null &&
        event.discoveryId <= state.sourceDiscoveryId
      ) {
        return { state, effects: [] };
      }
      return {
        state: {
          ...state,
          sourceDiscoveryPending: true,
          sourceDiscoveryId: event.discoveryId,
          deferredSourceRecovery: null,
        },
        effects: [],
      };

    case 'sources.discoveryFinished': {
      if (
        !state.sourceDiscoveryPending ||
        event.discoveryId !== state.sourceDiscoveryId
      ) {
        return { state, effects: [] };
      }
      const deferred = state.deferredSourceRecovery;
      const finished = {
        ...state,
        sourceDiscoveryPending: false,
        deferredSourceRecovery: null,
      };
      if (
        !deferred ||
        deferred.sourceKey !== state.currentSourceKey ||
        deferred.attemptId !== state.currentSourceChangeAttemptId ||
        deferred.episodeIndex !== state.currentEpisodeIndex ||
        deferred.contentKey !== state.contentKey
      )
        return { state: finished, effects: [] };
      return tryEmitR3(
        finished,
        {
          ...event.snapshot,
          currentTime: Math.max(
            event.snapshot.currentTime,
            deferred.snapshot.currentTime
          ),
        },
        event.nowMs,
        deferred.reason,
        deferred.evidence
      );
    }

    case 'sources.loaded': {
      const contentKey =
        event.contentKey !== undefined ? event.contentKey : state.contentKey;
      const titleChanged =
        contentKey != null &&
        state.contentKey != null &&
        contentKey !== state.contentKey;
      const episodeChanged =
        event.currentEpisodeIndex !== state.currentEpisodeIndex;

      let scoped = state;
      if (titleChanged) {
        scoped = switchTitleScope(state, contentKey, event.currentEpisodeIndex);
      } else if (episodeChanged) {
        scoped = switchEpisodeScope(state, event.currentEpisodeIndex);
      } else if (contentKey !== state.contentKey) {
        scoped = {
          ...state,
          contentKey,
          badPoints: loadBadPointsForScope(
            state.badPointsByScope,
            contentKey,
            event.currentEpisodeIndex
          ),
        };
      }

      // A new source (e.g. an auto-recovery switch, which does not dispatch
      // user.switchSource) starts on a fresh timeline: forget the carried
      // escape budget so the new source is not immediately R3-capped, and drop
      // ad windows so the old line cannot be confirmed onto the new one.
      const sourceChanged = event.currentSourceKey !== state.currentSourceKey;
      const rebased =
        sourceChanged && !titleChanged && !episodeChanged
          ? {
              ...breakRecoveryBudgetHealthyContinuity(
                clearAdSkipWindows(resetEscapeBudget(scoped))
              ),
              ...(scoped.recoveryStage === 'exhausted'
                ? { recoveryStage: 'idle' as const }
                : {}),
            }
          : scoped;

      return {
        state: {
          ...rebased,
          deferredSourceRecovery: sourceChanged
            ? null
            : rebased.deferredSourceRecovery,
          sources: event.sources,
          currentSourceKey: event.currentSourceKey,
          currentEpisodeIndex: event.currentEpisodeIndex,
          contentKey,
          sourceStatuses: event.sourceStatuses || new Map(),
          sourceScores: event.sourceScores || new Map(),
          measuredVideoInfo: event.measuredVideoInfo || new Map(),
          recoveredSourceKeys:
            event.recoveredSourceKeys || rebased.recoveredSourceKeys,
          demotedDomains:
            event.demotedDomains !== undefined
              ? new Set(event.demotedDomains)
              : rebased.demotedDomains,
        },
        effects: [],
      };
    }

    case 'user.play':
      return withIntentTransition(
        state,
        {
          ...state,
          startup:
            state.startup?.status === 'active'
              ? { ...state.startup, paused: false, autoplayBlocked: false }
              : state.startup,
          playbackIntent: 'playing',
          resumeIntentAfterSeek: null,
          seekSettledAtMs: null,
          sourceSwitchSettledUntilMs: null,
        },
        null
      );

    case 'user.pause':
      return withIntentTransition(
        state,
        {
          ...breakRecoveryBudgetHealthyContinuity(state),
          playbackIntent: 'user-paused',
          resumeIntentAfterSeek: null,
          seekSettledAtMs: null,
          sourceSwitchSettledUntilMs: null,
        },
        'user-paused'
      );

    case 'user.seekStarted': {
      // Ambiguous browser seeking (iOS buffer gaps) must not stamp Intent or
      // wipe the escape budget — that re-opened +20s ratchet windows in prod.
      if (event.confirmedUserGesture === false) {
        return {
          state,
          effects: [
            {
              type: 'emitDebugEvent',
              eventType: 'intent.seek.ignored',
              message: 'Ignored unconfirmed seeking (ambiguous browser event)',
              details: {
                escapeCount: state.escapeCount,
                stallEpisodeActive: state.stallEpisodeActive,
                recoveryInFlight: state.recoveryInFlight,
              },
            },
          ],
        };
      }

      // Race: automatic R1/R2/resume seeks can emit browser seeking before the
      // adapter marks systemSeekInFlight. Only unconfirmed (omitted) seeking is
      // ignored during recoveryInFlight; an explicit confirmedUserGesture: true
      // (UI scrubber drag / keyboard / TV) MUST preempt in-flight recovery and
      // take over Playback Intent as 'seeking' (ADR 0007 §5 & REVIEW.md #2).
      if (
        event.confirmedUserGesture !== true &&
        (state.recoveryInFlight === 'R1' ||
          state.recoveryInFlight === 'R2' ||
          state.recoveryInFlight === 'R3' ||
          state.recoveryInFlight === 'resume')
      ) {
        return {
          state,
          effects: [
            {
              type: 'emitDebugEvent',
              eventType: 'intent.seek.ignored',
              message: 'Ignored seeking during automatic recovery',
              details: { recoveryInFlight: state.recoveryInFlight },
            },
          ],
        };
      }

      // The user took control: forget the escape budget so their chosen
      // position starts fresh (no carried-over ratchet), and clear
      // lastAdSkipWindowKey so backward scrub into an already-skipped Ad Skip
      // Window re-detects and re-skips (ADR 0009 Decision #2).
      return withIntentTransition(
        state,
        {
          ...breakRecoveryBudgetHealthyContinuity(resetEscapeBudget(state)),
          lastAdSkipWindowKey: null,
          playbackIntent: 'seeking',
          resumeIntentAfterSeek:
            state.playbackIntent === 'user-paused' ||
            state.resumeIntentAfterSeek === 'user-paused'
              ? 'user-paused'
              : 'playing',
          lastUserSeekAtMs: event.nowMs,
          seekSettledAtMs: null,
        },
        'seeking'
      );
    }

    case 'user.seekSettled': {
      // Only a confirmed user seek (Intent === seeking) may settle into the
      // seek-settled guard. iOS ambiguous seeking is ignored on seekStarted but
      // still fires seeked — stamping seek-settled there blocked same-source
      // recovery in prod 209f363a while playIntent stayed "playing".
      if (state.playbackIntent !== 'seeking') {
        return {
          state,
          effects: [
            {
              type: 'emitDebugEvent',
              eventType: 'intent.seek.ignored',
              message: 'Ignored seekSettled without an active user seek',
              details: {
                playbackIntent: state.playbackIntent,
                escapeCount: state.escapeCount,
              },
            },
          ],
        };
      }

      const resumeIntent =
        state.resumeIntentAfterSeek === 'user-paused'
          ? 'user-paused'
          : 'seek-settled';
      return {
        state: {
          ...state,
          lastAdSkipWindowKey: null,
          playbackIntent: resumeIntent,
          startup:
            state.startup?.status === 'active'
              ? { ...state.startup, paused: resumeIntent === 'user-paused' }
              : state.startup,
          resumeIntentAfterSeek: null,
          lastUserSeekAtMs: event.nowMs,
          seekSettledAtMs: resumeIntent === 'seek-settled' ? event.nowMs : null,
        },
        effects: [],
      };
    }

    case 'user.switchSource': {
      const explicitResumeTime =
        typeof event.resumeTime === 'number' &&
        Number.isFinite(event.resumeTime) &&
        event.resumeTime > 0
          ? event.resumeTime
          : null;
      const preservedResumeTime =
        explicitResumeTime ??
        (state.recoveryInFlight === 'resume' &&
        state.recoveryResumeTime != null &&
        Number.isFinite(state.recoveryResumeTime) &&
        state.recoveryResumeTime > 0
          ? state.recoveryResumeTime
          : null);
      const switched = withIntentTransition(
        state,
        {
          ...clearAdSkipWindows(clearStallEpisode(state)),
          // A user-picked line starts a fresh blind-try budget.
          unverifiedRecoveryAttempts: 0,
          lastUnverifiedSwitchSourceKey: null,
          recoveryProbeBatches: 0,
          probedRecoverySourceKeys: new Set(),
          timedOutRecoverySourceKeys: new Set(),
          recoveryBudgetHealthyAnchorMs: null,
          recoveryBudgetHealthyAnchorTime: null,
          playbackIntent: 'playing',
          resumeIntentAfterSeek: null,
          currentSourceKey: event.sourceKey,
          seekSettledAtMs: null,
          sourceSwitchSettledUntilMs:
            event.nowMs + DEFAULT_SOURCE_SWITCH_SETTLE_MS,
        },
        'user-switch'
      );
      if (preservedResumeTime != null) {
        return {
          state: {
            ...setRecoveryResumeTime(switched.state, preservedResumeTime),
            recoveryInFlight: 'resume',
          },
          effects: switched.effects,
        };
      }
      return switched;
    }

    case 'user.switchEpisode': {
      if (event.episodeIndex === state.currentEpisodeIndex) {
        return withIntentTransition(
          state,
          {
            ...state,
            playbackIntent: 'playing',
            resumeIntentAfterSeek: null,
            seekSettledAtMs: null,
            sourceSwitchSettledUntilMs:
              event.nowMs + DEFAULT_SOURCE_SWITCH_SETTLE_MS,
          },
          'user-switch'
        );
      }

      const previousEpisodeIndex = state.currentEpisodeIndex;
      const switched = withIntentTransition(
        state,
        {
          ...switchEpisodeScope(state, event.episodeIndex),
          playbackIntent: 'playing',
          resumeIntentAfterSeek: null,
          seekSettledAtMs: null,
          sourceSwitchSettledUntilMs:
            event.nowMs + DEFAULT_SOURCE_SWITCH_SETTLE_MS,
        },
        'user-switch'
      );

      return {
        state: switched.state,
        effects: [
          {
            type: 'saveProgress',
            reason: 'episode-change',
            episodeIndex: previousEpisodeIndex,
          },
          ...switched.effects,
        ],
      };
    }

    case 'video.ended': {
      if (event.nextEpisodeIndex === state.currentEpisodeIndex) {
        return { state, effects: [] };
      }

      const previousEpisodeIndex = state.currentEpisodeIndex;
      const switched = withIntentTransition(
        state,
        {
          ...switchEpisodeScope(state, event.nextEpisodeIndex),
          playbackIntent: 'playing',
          resumeIntentAfterSeek: null,
          seekSettledAtMs: null,
          sourceSwitchSettledUntilMs:
            event.nowMs + DEFAULT_SOURCE_SWITCH_SETTLE_MS,
        },
        'user-switch'
      );

      return {
        state: switched.state,
        effects: [
          {
            type: 'saveProgress',
            reason: 'episode-ended',
            episodeIndex: previousEpisodeIndex,
            completed: true,
          },
          ...switched.effects,
        ],
      };
    }

    case 'adSkipWindows.loaded': {
      const loadedWindows = event.windows.map((window) => {
        const origin = window.origin ?? ('analyzer' as const);
        // Prefer explicit tier; else resolve from persisted confirmation counts.
        const trustTier = getEffectiveAdWindowTrustTier(window);
        return { ...window, origin, trustTier };
      });
      // Timeline range identity — not ruleId — so persisted/user-mark
      // windows do not duplicate analyzer seeds for the same interval.
      const loadedRangeKeys = new Set(
        loadedWindows.map(
          (window) =>
            `${window.startTimeSeconds.toFixed(
              3
            )}-${window.endTimeSeconds.toFixed(3)}`
        )
      );
      const preservedSessionWindows = state.adSkipWindows.filter(
        (window) =>
          (window.origin === 'user-mark' || window.origin === 'persisted') &&
          !loadedRangeKeys.has(
            `${window.startTimeSeconds.toFixed(
              3
            )}-${window.endTimeSeconds.toFixed(3)}`
          )
      );
      const mergedWindows = [...loadedWindows, ...preservedSessionWindows];

      return {
        state: {
          ...state,
          adSkipWindows: mergedWindows,
          lastAdSkipWindowKey: null,
          adSkipInFlightWindowKey: null,
          // Keep explicit Undo suppressions intact across level/manifest reloads
          // (Decision 2A / ADR 0009); only episode/source/title changes reset them.
          suppressedAdSkipWindowKeys: state.suppressedAdSkipWindowKeys,
          recoverableAdSkip: null,
        },
        effects: [
          {
            type: 'emitDebugEvent',
            eventType: 'adSkip.loaded',
            message: 'Ad skip windows loaded',
            details: {
              windowCount: mergedWindows.length,
              loadedWindowCount: loadedWindows.length,
              preservedSessionWindowCount: preservedSessionWindows.length,
              observeCount: mergedWindows.filter(
                (window) => getEffectiveAdWindowTrustTier(window) === 'observe'
              ).length,
              recoverableCount: mergedWindows.filter(
                (window) =>
                  getEffectiveAdWindowTrustTier(window) === 'recoverable'
              ).length,
              silentCount: mergedWindows.filter(
                (window) => getEffectiveAdWindowTrustTier(window) === 'silent'
              ).length,
            },
          },
        ],
      };
    }

    case 'adSkip.settled': {
      if (
        !state.adSkipInFlightWindowKey ||
        (event.windowKey != null &&
          state.adSkipInFlightWindowKey !== event.windowKey)
      ) {
        return { state, effects: [] };
      }
      return {
        state: {
          ...state,
          adSkipInFlightWindowKey: null,
        },
        effects: [],
      };
    }

    case 'badPoints.purgeOverlap': {
      const nextBadPoints = purgeBadPointsOverlappingAdSkipWindow(
        state.badPoints,
        {
          startTimeSeconds: event.startTimeSeconds,
          endTimeSeconds: event.endTimeSeconds,
          sourceKey:
            event.sourceKey !== undefined
              ? event.sourceKey
              : state.currentSourceKey,
          matchWindowSeconds: event.matchWindowSeconds,
        }
      );
      if (nextBadPoints.length === state.badPoints.length) {
        return { state, effects: [] };
      }
      return {
        state: {
          ...state,
          badPoints: nextBadPoints,
          badPointsByScope: persistBadPointsForScope(
            state.badPointsByScope,
            state.contentKey,
            state.currentEpisodeIndex,
            nextBadPoints
          ),
        },
        effects: [],
      };
    }

    case 'badPoints.remember': {
      const nextBadPoints = rememberPlaybackBadPoint(state.badPoints, {
        sourceKey:
          event.sourceKey !== undefined
            ? event.sourceKey
            : state.currentSourceKey,
        timeSeconds: event.timeSeconds,
        nowMs: event.nowMs,
        escapeEndSeconds: event.escapeEndSeconds,
      });
      return {
        state: {
          ...state,
          badPoints: nextBadPoints,
          badPointsByScope: persistBadPointsForScope(
            state.badPointsByScope,
            state.contentKey,
            state.currentEpisodeIndex,
            nextBadPoints
          ),
        },
        effects: [],
      };
    }

    case 'episode.syncScope': {
      const episodeChanged = event.episodeIndex !== state.currentEpisodeIndex;
      const persisted = episodeChanged
        ? persistBadPointsForScope(
            state.badPointsByScope,
            state.contentKey,
            state.currentEpisodeIndex,
            state.badPoints
          )
        : state.badPointsByScope;
      const nextBadPoints = episodeChanged
        ? loadBadPointsForScope(persisted, state.contentKey, event.episodeIndex)
        : state.badPoints;
      const shouldResetRecovered =
        event.resetRecoveredSources ?? episodeChanged;
      return {
        state: {
          ...state,
          currentEpisodeIndex: event.episodeIndex,
          badPointsByScope: persisted,
          badPoints: nextBadPoints,
          ...(shouldResetRecovered
            ? {
                recoveredSourceKeys: new Set<string>(),
                unverifiedRecoveryAttempts: 0,
                lastUnverifiedSwitchSourceKey: null,
                timedOutRecoverySourceKeys: new Set<string>(),
                recoveryBudgetHealthyAnchorMs: null,
                recoveryBudgetHealthyAnchorTime: null,
              }
            : {}),
        },
        effects: [],
      };
    }

    case 'recoveredSources.reset':
      return {
        state: {
          ...state,
          ...(state.recoveryStage === 'exhausted'
            ? {
                recoveryStage: 'idle' as const,
                healthyProgressAnchorMs: null,
                healthyProgressAnchorTime: null,
              }
            : {}),
          recoveredSourceKeys: new Set<string>(),
          unverifiedRecoveryAttempts: 0,
          lastUnverifiedSwitchSourceKey: null,
          timedOutRecoverySourceKeys: new Set<string>(),
          recoveryBudgetHealthyAnchorMs: null,
          recoveryBudgetHealthyAnchorTime: null,
        },
        effects: [],
      };

    case 'user.markAdSkip': {
      const markedWindow = {
        ...event.window,
        origin: event.window.origin ?? ('user-mark' as const),
      };
      const windowKey = getHlsAdSkipWindowKey(markedWindow);
      const existingIndex = state.adSkipWindows.findIndex(
        (window) => getHlsAdSkipWindowKey(window) === windowKey
      );
      const adSkipWindows =
        existingIndex >= 0
          ? state.adSkipWindows.map((window, index) =>
              index === existingIndex ? markedWindow : window
            )
          : [...state.adSkipWindows, markedWindow];

      const decision = getHlsAdSkipDecision({
        currentTimeSeconds: markedWindow.startTimeSeconds,
        windows: [markedWindow],
        nowMs: event.nowMs,
      });
      const targetTime =
        decision.targetTimeSeconds ?? markedWindow.endTimeSeconds + 0.35;
      const restoreTimeSeconds = markedWindow.startTimeSeconds;
      const suppressedAdSkipWindowKeys = new Set(
        state.suppressedAdSkipWindowKeys
      );
      suppressedAdSkipWindowKeys.delete(windowKey);

      return {
        state: {
          ...state,
          adSkipWindows,
          lastAdSkipWindowKey: windowKey,
          adSkipInFlightWindowKey: windowKey,
          recoverableAdSkip: {
            windowKey,
            restoreTimeSeconds,
            skippedAtMs: event.nowMs,
          },
          suppressedAdSkipWindowKeys,
        },
        effects: [
          {
            type: 'skipAdWindow',
            targetTime,
            windowKey,
            reason: 'hls-ad-window',
            platform: event.platform || 'hlsjs',
          },
          {
            type: 'showAdSkipUndo',
            windowKey,
            restoreTimeSeconds,
            dismissAfterMs: AD_SKIP_UNDO_DISMISS_MS,
          },
          {
            type: 'emitDebugEvent',
            eventType: 'adSkip.marked',
            message: 'User marked ad skip window',
            details: {
              windowKey,
              startTimeSeconds: markedWindow.startTimeSeconds,
              endTimeSeconds: markedWindow.endTimeSeconds,
              targetTime,
              confirmation: 'mark',
            },
          },
        ],
      };
    }

    case 'user.undoAdSkip': {
      const pending = state.recoverableAdSkip;
      if (!pending || pending.windowKey !== event.windowKey) {
        return { state, effects: [] };
      }

      const suppressedAdSkipWindowKeys = new Set(
        state.suppressedAdSkipWindowKeys
      );
      suppressedAdSkipWindowKeys.add(event.windowKey);

      return {
        state: {
          ...state,
          recoverableAdSkip: null,
          adSkipInFlightWindowKey: null,
          // Keep already-skipped distinct: clear so suppress owns re-entry.
          lastAdSkipWindowKey:
            state.lastAdSkipWindowKey === event.windowKey
              ? null
              : state.lastAdSkipWindowKey,
          suppressedAdSkipWindowKeys,
          lastUserSeekAtMs: event.nowMs,
        },
        effects: [
          {
            type: 'restoreAdSkipWindow',
            targetTime: pending.restoreTimeSeconds,
            windowKey: event.windowKey,
          },
          {
            type: 'emitDebugEvent',
            eventType: 'adSkip.undone',
            message: 'Ad skip undone (wrong window)',
            details: {
              windowKey: event.windowKey,
              restoreTimeSeconds: pending.restoreTimeSeconds,
              confirmation: 'wrong',
            },
          },
        ],
      };
    }

    case 'adSkipUndo.dismissed': {
      if (state.recoverableAdSkip?.windowKey !== event.windowKey) {
        return { state, effects: [] };
      }
      return {
        state: {
          ...state,
          recoverableAdSkip: null,
        },
        effects: [],
      };
    }

    case 'user.undoAutoSourceSwitch': {
      const pending = state.recoverableAutoSourceSwitch;
      if (!pending || pending.previousSourceKey !== event.previousSourceKey) {
        return { state, effects: [] };
      }

      const previous = state.sources.find(
        (source) => getSourceKey(source) === pending.previousSourceKey
      );
      if (!previous) {
        return {
          state: { ...state, recoverableAutoSourceSwitch: null },
          effects: [],
        };
      }

      // Undo ends the automatic switch disclosure and returns to the prior
      // source as a user-chosen Source Attempt (ends the Stall Episode).
      const cleared = clearStallEpisode({
        ...state,
        recoverableAutoSourceSwitch: null,
        currentSourceKey: pending.previousSourceKey,
        recoveredSourceKeys: new Set(
          Array.from(state.recoveredSourceKeys).filter(
            (key) => key !== pending.previousSourceKey
          )
        ),
      });

      return {
        state: cleared,
        effects: [
          {
            type: 'restoreAutoSourceSwitch',
            sourceKey: pending.previousSourceKey,
            resumeTime: state.recoveryResumeTime,
          },
          {
            type: 'emitDebugEvent',
            eventType: 'recovery.autoSourceSwitch.undone',
            message: 'Automatic source switch undone',
            details: {
              previousSourceKey: pending.previousSourceKey,
              fromSourceKey: pending.currentSourceKey,
            },
          },
        ],
      };
    }

    case 'autoSourceSwitchUndo.dismissed': {
      if (
        state.recoverableAutoSourceSwitch?.previousSourceKey !==
        event.previousSourceKey
      ) {
        return { state, effects: [] };
      }
      return {
        state: {
          ...state,
          recoverableAutoSourceSwitch: null,
        },
        effects: [],
      };
    }

    case 'progressSave.requested':
      return {
        state,
        effects: [
          { type: 'saveProgress', reason: event.reason },
          {
            type: 'emitDebugEvent',
            eventType: 'progressSave.requested',
            message: 'Progress save requested',
            details: { reason: event.reason },
          },
        ],
      };

    case 'sourceChange.started':
      if (!isStartupWorkAllowed(state)) return { state, effects: [] };
      // Enforce monotonic attemptId guard unconditionally (REVIEW.md #1 & #3),
      // not only while startup is active.
      if (
        event.attemptId < state.currentSourceChangeAttemptId ||
        (state.startup?.status === 'active' &&
          state.startup.sourceAttemptId === null &&
          event.attemptId <= state.currentSourceChangeAttemptId)
      ) {
        return { state, effects: [] };
      }
      return {
        state: {
          ...state,
          startup:
            state.startup?.status === 'active' &&
            state.startup.sourceAttemptId !== event.attemptId
              ? {
                  ...state.startup,
                  sourceAttemptId: event.attemptId,
                  sourceKey: event.sourceKey,
                  sourceWaitMs: 0,
                  sourceClockRunning: true,
                }
              : state.startup,
          deferredSourceRecovery: null,
          sourceChangeInFlight: true,
          currentSourceChangeAttemptId: event.attemptId,
          sourceChangeSourceKey: event.sourceKey,
          recoveryInFlight:
            state.recoveryResumeTime != null
              ? 'resume'
              : state.recoveryInFlight,
        },
        effects: [],
      };

    case 'sourceChange.completed':
      if (
        event.attemptId !== state.currentSourceChangeAttemptId ||
        (event.sourceKey !== state.sourceChangeSourceKey &&
          !(
            state.deferredSourceRecovery?.attemptId === event.attemptId &&
            state.deferredSourceRecovery.sourceKey === event.sourceKey &&
            state.currentSourceKey === event.sourceKey
          ))
      ) {
        return { state, effects: [] };
      }

      {
        // Race fix (prod 8aba892a): a late sourceChange.completed for the SAME
        // stalling source must NOT wipe an in-flight recovery probe (nor arm a
        // settle window that would immediately suppress the probe result).
        const preserveInFlightProbe = Boolean(
          state.deferredSourceRecovery?.probe &&
            state.deferredSourceRecovery.sourceKey === event.sourceKey
        );
        return {
          state: {
            ...state,
            startup:
              state.startup?.status === 'active'
                ? { ...state.startup, sourceClockRunning: false }
                : state.startup,
            deferredSourceRecovery: preserveInFlightProbe
              ? state.deferredSourceRecovery
              : null,
            sourceChangeInFlight: false,
            sourceChangeSourceKey: null,
            recoveryInFlight:
              state.recoveryInFlight === 'R3'
                ? 'resume'
                : state.recoveryInFlight,
            sourceSwitchSettledUntilMs: preserveInFlightProbe
              ? state.sourceSwitchSettledUntilMs
              : event.automatic
              ? event.nowMs + DEFAULT_SOURCE_SWITCH_SETTLE_MS
              : state.sourceSwitchSettledUntilMs,
          },
          effects: [
            {
              type: 'emitDebugEvent',
              eventType: 'sourceChange.completed',
              message: 'Source change completed',
              details: { attemptId: event.attemptId },
            },
          ],
        };
      }

    case 'recovery.switchFailed': {
      // Keep the failed sourceKey on recoveredSourceKeys (never delete it) so
      // subsequent recovery evaluations do not retry the same broken line.
      const recoveredSourceKeys = new Set(state.recoveredSourceKeys);
      recoveredSourceKeys.add(event.sourceKey);
      return {
        state: {
          ...state,
          recoveredSourceKeys,
          recoveryInFlight: null,
          recoverableAutoSourceSwitch: null,
          recoveryStage:
            state.recoveryStage === 'R3' ? 'idle' : state.recoveryStage,
        },
        effects: [],
      };
    }

    case 'recovery.switchSkipped': {
      // Gate with allowsAutomaticEffect BEFORE mutating recoveryInFlight /
      // recoverableAutoSourceSwitch (REVIEW.md Invariant #2).
      if (!allowsAutomaticEffect(state, 'auto-source-switch', event.nowMs)) {
        return { state, effects: [] };
      }
      const skippedStatus = state.sourceStatuses.get(event.sourceKey)?.kind;
      const wasUnverified =
        state.lastUnverifiedSwitchSourceKey != null
          ? state.lastUnverifiedSwitchSourceKey === event.sourceKey
          : skippedStatus !== 'direct' && skippedStatus !== 'playable';
      const unverifiedRecoveryAttempts =
        wasUnverified && state.unverifiedRecoveryAttempts > 0
          ? state.unverifiedRecoveryAttempts - 1
          : state.unverifiedRecoveryAttempts;
      const recoveredSourceKeys = new Set(state.recoveredSourceKeys);
      recoveredSourceKeys.add(event.sourceKey);
      // The skipped target stays on recoveredSourceKeys so selection moves on;
      // the ladder already reached R3, so retry without re-climbing it. Each
      // skip consumes one candidate, and exhaustion surfaces the in-player
      // failure instead of a terminal page.
      return tryEmitR3(
        {
          ...state,
          recoveredSourceKeys,
          unverifiedRecoveryAttempts,
          lastUnverifiedSwitchSourceKey:
            state.lastUnverifiedSwitchSourceKey === event.sourceKey
              ? null
              : state.lastUnverifiedSwitchSourceKey,
          recoveryInFlight: null,
          recoverableAutoSourceSwitch: null,
        },
        event.snapshot,
        event.nowMs,
        event.reason,
        { platform: 'hlsjs', hardFailure: true }
      );
    }

    case 'recovery.cancel': {
      const cancelled = cancelInFlightAdSkip(
        cancelRecoveryEpisode(state),
        'recovery-in-flight'
      );
      return {
        state: {
          ...cancelled.state,
          deferredSourceRecovery: null,
          // Explicit: bad points survive cancel.
          badPoints: state.badPoints,
          badPointsByScope: state.badPointsByScope,
        },
        effects: cancelled.effects,
      };
    }

    case 'recovery.progressHealthy': {
      if (state.deferredSourceRecovery)
        state = { ...state, deferredSourceRecovery: null };

      // Independently track 60s continuous healthy playback to decay episode
      // recovery budgets even when no Stall Episode or escape budget is active.
      const budgetDecay = applyRecoveryBudgetDecay(
        state,
        event.snapshot.currentTime,
        event.nowMs
      );
      state = budgetDecay.state;
      const decayEffects: PlaybackSessionEffect[] = budgetDecay.decayed
        ? [
            {
              type: 'emitDebugEvent',
              eventType: 'recovery.budget.decayed',
              message:
                'Sustained healthy playback reset episode recovery budget',
              details: {
                healthySeconds: RECOVERY_BUDGET_RESET_HEALTHY_SECONDS,
              },
            },
          ]
        : [];

      // Keep folding healthy ticks while a Stall Episode is active OR while an
      // escape budget is still charged — the latter lets a genuinely long
      // healthy run clear the carried budget after the episode already ended.
      if (
        !state.stallEpisodeActive &&
        state.recoveryStage === 'idle' &&
        state.escapeCount === 0 &&
        state.escapeForwardSpanSeconds === 0
      ) {
        return { state, effects: decayEffects };
      }

      // A Stall Episode ends only on *sustained* healthy progress. A brief
      // post-escape blip merely records the healthy anchor and keeps the
      // R1/R2 escalation budget, so a stuttering source cannot loop
      // same-source recovery forever (and skip-forward to the end).
      const healthy = applyHealthyProgress(
        state,
        event.snapshot.currentTime,
        event.nowMs
      );

      // D4-A: While exhausted, a short 3.5s healthy beat MUST NOT clear
      // exhausted to idle (stops 3.5s/10s recovery-exhausted thrash loops).
      // Only a full 30s continuous healthy run (`sustainedReset`) resets it.
      if (state.recoveryStage === 'exhausted' && !healthy.sustainedReset) {
        return { state: healthy.state, effects: decayEffects };
      }

      if (!healthy.episodeEnded) {
        return { state: healthy.state, effects: decayEffects };
      }

      // Episode was already idle (only kept alive to decay the escape budget):
      // just return the budget-adjusted state, no episode-ended effect.
      if (!state.stallEpisodeActive && state.recoveryStage === 'idle') {
        return { state: healthy.state, effects: decayEffects };
      }

      // A short healthy beat ends the episode but PRESERVES the escape budget
      // (cross-episode ratchet guard); a long run already cleared it above via
      // applyHealthyProgress → resetEscapeBudget.
      return {
        state: endStallEpisodePreservingBudget(
          setRecoveryResumeTime(
            {
              ...healthy.state,
              recoveryInFlight:
                state.recoveryInFlight === 'resume'
                  ? state.recoveryInFlight
                  : null,
            },
            state.recoveryInFlight === 'resume'
              ? state.recoveryResumeTime
              : null
          )
        ),
        effects: [
          ...decayEffects,
          {
            type: 'emitDebugEvent',
            eventType: 'recovery.stall-episode.ended',
            message: 'Sustained healthy progress ended stall episode',
            details: { previousStage: state.recoveryStage },
          },
        ],
      };
    }

    case 'recovery.effectSettled': {
      if (event.kind === 'resume') {
        return {
          state: {
            ...setRecoveryResumeTime(state, null),
            recoveryInFlight: null,
          },
          effects: [],
        };
      }

      if (
        state.recoveryInFlight !== event.kind &&
        state.recoveryInFlight !== null
      ) {
        return { state, effects: [] };
      }

      // R2 escape seek is already applied by the adapter before settle.
      // Clear in-flight so the soft-stall ladder can keep escalating, but keep
      // Recovery Resume Time: R3 seeds from it when the media element briefly
      // reports currentTime≈0 after same-source reload/remount.
      if (event.kind === 'R2') {
        return {
          state: {
            ...state,
            recoveryInFlight: null,
          },
          effects: [],
        };
      }

      return {
        state: {
          ...state,
          recoveryInFlight: null,
        },
        effects: [],
      };
    }

    case 'recovery.seekTimeout': {
      const inFlight = state.recoveryInFlight;
      if (
        (inFlight !== 'R1' && inFlight !== 'R2' && inFlight !== 'resume') ||
        (event.kind != null && event.kind !== inFlight)
      ) {
        return { state, effects: [] };
      }

      const timeoutDebug: PlaybackSessionEffect = {
        type: 'emitDebugEvent',
        eventType: 'recovery.seek-timeout',
        message: 'Recovery seek timed out; clearing in-flight guard',
        details: {
          kind: inFlight,
          stage: state.recoveryStage,
        },
      };

      if (inFlight === 'resume') {
        return {
          state: {
            ...setRecoveryResumeTime(state, null),
            recoveryInFlight: null,
          },
          effects: [timeoutDebug],
        };
      }

      const cleared: PlaybackSessionState = {
        ...state,
        recoveryInFlight: null,
      };
      const escalated = handleStallCandidate(
        cleared,
        event.snapshot,
        event.nowMs,
        inFlight === 'R2'
          ? {
              hardFailure: true,
              forceR3Evaluation: true,
              r3Reason: 'auto-recovery',
              evidence: {
                platform: 'hlsjs',
                hardFailure: true,
                stallCandidate: true,
                confirmedFault: false,
              },
            }
          : {
              hardFailure: false,
              r3Reason: 'auto-recovery',
              evidence: {
                platform: 'hlsjs',
                stallCandidate: true,
                confirmedFault: false,
              },
            }
      );
      return {
        state: escalated.state,
        effects: [timeoutDebug, ...escalated.effects],
      };
    }

    case 'recovery.runtimeEvidence': {
      return handleStallCandidate(state, event.snapshot, event.nowMs, {
        evidence: event.evidence,
        hardFailure: Boolean(
          event.evidence.hardFailure ||
            event.evidence.hls?.fatal ||
            event.evidence.terminalHttpDead
        ),
        starvationSwitch: isStarvationSwitch(event.evidence),
        r3Reason: 'auto-recovery',
      });
    }
    case 'video.timeupdate': {
      if (!allowsAutomaticEffect(state, 'ad-skip', event.nowMs)) {
        return { state, effects: [] };
      }

      if (isRecoveryInFlightBlockingAdSkip(state)) {
        return { state, effects: [] };
      }

      if (isResumePendingBlockingAdSkip(state)) {
        return { state, effects: [] };
      }

      // Resume planned but not yet settled (pending apply).
      if (
        state.recoveryResumeTime != null &&
        (state.recoveryInFlight === 'resume' ||
          state.recoveryInFlight === 'R3' ||
          state.recoveryStage === 'R3')
      ) {
        return { state, effects: [] };
      }

      const decision = getHlsAdSkipDecision({
        currentTimeSeconds: event.snapshot.currentTime,
        windows: state.adSkipWindows,
        lastSkippedWindowKey: state.lastAdSkipWindowKey,
        lastUserSeekAtMs: state.lastUserSeekAtMs,
        nowMs: event.nowMs,
        ...(state.seekSettledAdSkipGuardMs != null
          ? { manualSeekGraceMs: state.seekSettledAdSkipGuardMs }
          : {}),
      });

      if (!decision.shouldSkip || decision.targetTimeSeconds == null) {
        return { state, effects: [] };
      }

      const matchedWindow = decision.window;
      if (!matchedWindow) {
        return { state, effects: [] };
      }

      const windowKey = getHlsAdSkipWindowKey(matchedWindow);
      if (state.suppressedAdSkipWindowKeys.has(windowKey)) {
        return { state, effects: [] };
      }

      const restoreTimeSeconds = matchedWindow.startTimeSeconds;
      const trustTier = getEffectiveAdWindowTrustTier(matchedWindow);
      const isSilent = trustTier === 'silent';

      return {
        state: {
          ...state,
          lastAdSkipWindowKey: windowKey,
          adSkipInFlightWindowKey: windowKey,
          // Silent: no toast for this skip; keep any other window's undo state.
          recoverableAdSkip: isSilent
            ? state.recoverableAdSkip
            : {
                windowKey,
                restoreTimeSeconds,
                skippedAtMs: event.nowMs,
              },
        },
        effects: [
          {
            type: 'skipAdWindow',
            targetTime: decision.targetTimeSeconds,
            windowKey,
            reason: 'hls-ad-window',
            platform: event.platform || 'hlsjs',
          },
          ...(isSilent
            ? []
            : [
                {
                  type: 'showAdSkipUndo' as const,
                  windowKey,
                  restoreTimeSeconds,
                  dismissAfterMs: AD_SKIP_UNDO_DISMISS_MS,
                },
              ]),
          {
            type: 'emitDebugEvent',
            eventType: 'adSkip.emitted',
            message: 'Ad skip window emitted',
            details: {
              windowKey,
              targetTime: decision.targetTimeSeconds,
              restoreTimeSeconds,
              platform: event.platform || 'hlsjs',
              trustTier,
            },
          },
        ],
      };
    }

    case 'video.waiting':
    case 'video.stalled':
      return handleStallCandidate(state, event.snapshot, event.nowMs, {
        hardFailure: false,
        r3Reason: 'auto-recovery',
      });

    case 'video.error':
      return handleStallCandidate(state, event.snapshot, event.nowMs, {
        hardFailure: true,
        evidence: {
          platform: 'hlsjs',
          hardFailure: true,
          stallCandidate: true,
        },
        r3Reason: 'auto-recovery',
      });

    case 'timer.sourceChangeTimeout':
      if (
        state.startup?.status === 'active' &&
        (state.startup.sourceAttemptId !== event.attemptId ||
          state.startup.sourceKey !== event.sourceKey ||
          state.startup.sourceWaitMs < STARTUP_SOURCE_TIMEOUT_MS)
      ) {
        return { state, effects: [] };
      }
      if (
        shouldIgnoreSourceChangeTimeout({
          attemptId: event.attemptId,
          currentAttemptId: state.currentSourceChangeAttemptId,
          isVideoLoading: state.sourceChangeInFlight,
          timeoutSourceKey: event.sourceKey,
          currentSourceKey: state.sourceChangeSourceKey,
        })
      ) {
        return { state, effects: [] };
      }

      {
        state = recordStartupSourceFailure(state, event.sourceKey);
        const timedOut = handleStallCandidate(
          {
            ...state,
            sourceChangeInFlight: false,
            sourceChangeSourceKey: null,
          },
          event.snapshot,
          event.nowMs,
          {
            hardFailure: true,
            forceR3Evaluation: true,
            r3Reason: 'source-timeout',
          }
        );
        // The new line never became playable. If intent gates every automatic
        // step, the user would be left on a spinner; surface the failure panel
        // so they can retry or pick a line themselves.
        if (timedOut.effects.some((effect) => effect.type === 'switchSource')) {
          return timedOut;
        }
        if (timedOut.state.deferredSourceRecovery?.probe) return timedOut;
        if (timedOut.state.sourceDiscoveryPending) {
          return {
            state: timedOut.state.deferredSourceRecovery
              ? timedOut.state
              : deferSourceRecovery(
                  timedOut.state,
                  event.snapshot,
                  'source-timeout',
                  {
                    platform: 'hlsjs',
                    hardFailure: true,
                  }
                ),
            effects: timedOut.effects.filter(
              (effect) => effect.type !== 'showInPlayerFailure'
            ),
          };
        }
        const disclosed = timedOut.effects.some(
          (effect) => effect.type === 'showInPlayerFailure'
        );
        // If auto-switch was temporarily gated by `seek-settled` while viable
        // recovery candidates still exist, defer instead of falsely setting
        // `exhausted` + `showInPlayerFailure`.
        const autoSwitchGate = getAutomaticEffectGate(
          { ...state, sourceSwitchSettledUntilMs: null },
          'auto-source-switch',
          event.nowMs
        );
        const hasViableCandidate =
          Boolean(
            selectRecoveryCandidate({
              ...recoverySelection(state),
              allowUnverifiedFallback: true,
            })
          ) || Boolean(planRecoveryProbe(state, event.snapshot));
        if (
          !disclosed &&
          autoSwitchGate.deniedBy === 'seek-settled' &&
          hasViableCandidate
        ) {
          return {
            state: {
              ...timedOut.state,
              recoveryStage: 'idle',
              stallEpisodeActive: false,
              recoveryInFlight: null,
            },
            effects: [
              ...timedOut.effects,
              {
                type: 'emitDebugEvent',
                eventType: 'source-timeout.deferred',
                message: 'Source change timeout deferred during seek-settled',
                details: {
                  deniedBy: 'seek-settled',
                  sourceKey: event.sourceKey,
                },
              },
            ],
          };
        }
        return {
          state: {
            ...timedOut.state,
            recoveryStage: 'exhausted',
            stallEpisodeActive: false,
            recoveryInFlight: null,
          },
          effects: disclosed
            ? timedOut.effects
            : [
                ...timedOut.effects,
                {
                  type: 'showInPlayerFailure',
                  reason: 'recovery-exhausted',
                  actions: ['retry', 'switch-source', 'leave'],
                },
              ],
        };
      }
  }
}
