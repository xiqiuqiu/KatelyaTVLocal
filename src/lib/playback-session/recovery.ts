import { isCollapsedMediaTimeline } from '@/lib/hls-recovery';
import {
  findNearbyPlaybackBadPoint,
  planStallEscapeResume,
  rememberPlaybackBadPoint,
} from '@/lib/playback-stuck-escape';

import type {
  PlaybackRecoveryStage,
  PlaybackSessionEffect,
  PlaybackSessionState,
  RecoveryInFlightKind,
  RecoveryRuntimeEvidence,
  SameSourceRecoverAction,
  VideoSnapshot,
} from './types';

/** R0 soft observe window (~2–3s per #18). */
export const RECOVERY_R0_SOFT_OBSERVE_MS = 2500;
/** R1 attempts per Stall Episode / episode. */
export const RECOVERY_R1_MAX_ATTEMPTS = 3;
/**
 * Total R2 attempts (edge rewind + forward escapes) before evaluating R3.
 * Safety valve only — the primary ladder is one forward Segment-Scaled Escape
 * per Stall Episode ({@link STALL_EPISODE_MAX_FORWARD_ESCAPES}).
 */
export const RECOVERY_R2_MAX_ATTEMPTS = 3;
/**
 * Forward Segment-Scaled Escapes allowed inside one Stall Episode before
 * automatic source switch (ADR 0007). Edge rewind does not consume this.
 */
export const STALL_EPISODE_MAX_FORWARD_ESCAPES = 1;

/**
 * A Stall Episode ends (and R1/R2 counters reset) only once healthy playback
 * has been *sustained* for this many seconds. A stuttering source that plays
 * for less than this between stalls keeps one Stall Episode alive, so the
 * ladder can escalate to R3 instead of looping same-source recovery forever.
 *
 * Must outlast {@link RECOVERY_R0_SOFT_OBSERVE_MS}: prod 209f363a (家业/iOS)
 * showed ~1.5s healthy gaps ending R0 before the 2.5s observe window could
 * escalate to R1, so the ladder thrashed at R0 forever.
 */
export const HEALTHY_SUSTAINED_SECONDS = RECOVERY_R0_SOFT_OBSERVE_MS / 1000 + 1;
/**
 * A short healthy beat (HEALTHY_SUSTAINED_SECONDS) ends the Stall Episode but
 * must NOT clear the carried escape budget: a stuttering source that recovers
 * briefly between stalls would otherwise reset the ratchet guard every cycle
 * and skip forward to the end. Only a genuinely long, continuous healthy run
 * clears the budget (the playhead is really progressing again on this source).
 */
export const ESCAPE_BUDGET_RESET_HEALTHY_SECONDS = 30;
/**
 * Continuous healthy playback required to decay episode-level recovery budgets
 * (`unverifiedRecoveryAttempts`, `recoveryProbeBatches`,
 * `timedOutRecoverySourceKeys`). Kept separate from the 30s escape-budget reset
 * so long episodes recover their stall budget after sustained healthy playback.
 */
export const RECOVERY_BUDGET_RESET_HEALTHY_SECONDS = 60;
/**
 * Playhead progress may legitimately exceed wall-clock slightly (timeupdate
 * batching). Anything beyond this is treated as an instant seek/escape jump,
 * not real playback, and does not count toward sustained recovery.
 */
export const HEALTHY_PROGRESS_JUMP_TOLERANCE_SECONDS = 2;
/** Hard cap on cumulative forward skip-forward distance before escalating. */
export const MAX_ESCAPE_FORWARD_SPAN_SECONDS = 60;
/** Hard cap on skip-forward escapes before escalating (belt-and-suspenders). */
export const MAX_ESCAPE_COUNT = 3;
export function resetEscapeBudget(
  state: PlaybackSessionState
): PlaybackSessionState {
  if (
    state.escapeForwardSpanSeconds === 0 &&
    state.escapeCount === 0 &&
    state.healthyProgressAnchorMs === null &&
    state.healthyProgressAnchorTime === null
  ) {
    return state;
  }
  return {
    ...state,
    escapeForwardSpanSeconds: 0,
    escapeCount: 0,
    healthyProgressAnchorMs: null,
    healthyProgressAnchorTime: null,
  };
}

export function breakHealthyProgressContinuity(
  state: PlaybackSessionState
): PlaybackSessionState {
  if (
    state.healthyProgressAnchorMs === null &&
    state.healthyProgressAnchorTime === null &&
    state.recoveryBudgetHealthyAnchorMs == null &&
    state.recoveryBudgetHealthyAnchorTime == null
  ) {
    return state;
  }
  return {
    ...state,
    healthyProgressAnchorMs: null,
    healthyProgressAnchorTime: null,
    recoveryBudgetHealthyAnchorMs: null,
    recoveryBudgetHealthyAnchorTime: null,
  };
}

export function hasRecoveryBudgetUsed(state: PlaybackSessionState): boolean {
  return (
    state.unverifiedRecoveryAttempts > 0 ||
    state.recoveryProbeBatches > 0 ||
    (state.timedOutRecoverySourceKeys?.size ?? 0) > 0
  );
}

export function breakRecoveryBudgetHealthyContinuity(
  state: PlaybackSessionState
): PlaybackSessionState {
  if (
    state.recoveryBudgetHealthyAnchorMs == null &&
    state.recoveryBudgetHealthyAnchorTime == null
  ) {
    return state;
  }
  return {
    ...state,
    recoveryBudgetHealthyAnchorMs: null,
    recoveryBudgetHealthyAnchorTime: null,
  };
}

export function resetRecoveryBudget(
  state: PlaybackSessionState
): PlaybackSessionState {
  if (
    !hasRecoveryBudgetUsed(state) &&
    state.recoveryBudgetHealthyAnchorMs == null &&
    state.recoveryBudgetHealthyAnchorTime == null
  ) {
    return state;
  }
  return {
    ...state,
    unverifiedRecoveryAttempts: 0,
    recoveryProbeBatches: 0,
    timedOutRecoverySourceKeys: new Set(),
    lastUnverifiedSwitchSourceKey: null,
    recoveryBudgetHealthyAnchorMs: null,
    recoveryBudgetHealthyAnchorTime: null,
  };
}

export interface RecoveryBudgetDecayResult {
  state: PlaybackSessionState;
  /** True when 60s continuous healthy playback reset the recovery budgets. */
  decayed: boolean;
}

/**
 * Fold a healthy-progress tick into the 60s recovery-budget decay anchor.
 * Tracked independently of `applyHealthyProgress` so the 30s escape-budget
 * reset cannot prematurely wipe the anchor before reaching 60s.
 */
export function applyRecoveryBudgetDecay(
  state: PlaybackSessionState,
  currentTime: number,
  nowMs: number
): RecoveryBudgetDecayResult {
  if (!hasRecoveryBudgetUsed(state)) {
    return {
      state: breakRecoveryBudgetHealthyContinuity(state),
      decayed: false,
    };
  }

  const anchorMs = state.recoveryBudgetHealthyAnchorMs ?? null;
  const anchorTime = state.recoveryBudgetHealthyAnchorTime ?? null;
  const wallElapsedSeconds = anchorMs != null ? (nowMs - anchorMs) / 1000 : 0;
  const advanced = anchorTime != null ? currentTime - anchorTime : 0;
  const continuous =
    anchorMs != null &&
    anchorTime != null &&
    advanced >= 0 &&
    advanced <= wallElapsedSeconds + HEALTHY_PROGRESS_JUMP_TOLERANCE_SECONDS;

  if (!continuous) {
    return {
      state: {
        ...state,
        recoveryBudgetHealthyAnchorMs: nowMs,
        recoveryBudgetHealthyAnchorTime: currentTime,
      },
      decayed: false,
    };
  }

  if (advanced >= RECOVERY_BUDGET_RESET_HEALTHY_SECONDS) {
    return {
      state: resetRecoveryBudget(state),
      decayed: true,
    };
  }

  return { state, decayed: false };
}

export interface HealthyProgressResult {
  state: PlaybackSessionState;
  /** True when healthy playback has been sustained enough to end the episode. */
  episodeEnded: boolean;
  /**
   * True when continuous healthy playback reached
   * {@link ESCAPE_BUDGET_RESET_HEALTHY_SECONDS} (30s), clearing both the
   * carried escape budget and sticky `exhausted` recovery stage (D4-A).
   */
  sustainedReset: boolean;
}

/**
 * Fold a healthy-progress tick into the continuous healthy run.
 * - A long continuous run (ESCAPE_BUDGET_RESET_HEALTHY_SECONDS) ends the episode
 *   AND clears the escape budget (the source is truly progressing again).
 * - A short beat (HEALTHY_SUSTAINED_SECONDS) ends the episode but PRESERVES the
 *   escape budget + healthy anchor, so a stuttering source cannot reset the
 *   cross-episode ratchet guard every cycle and skip forward forever.
 * - A brief post-escape blip only records the anchor.
 */
export function applyHealthyProgress(
  state: PlaybackSessionState,
  currentTime: number,
  nowMs: number
): HealthyProgressResult {
  const anchorMs = state.healthyProgressAnchorMs;
  const anchorTime = state.healthyProgressAnchorTime;

  const wallElapsedSeconds = anchorMs != null ? (nowMs - anchorMs) / 1000 : 0;
  const advanced = anchorTime != null ? currentTime - anchorTime : 0;
  const continuous =
    anchorMs != null &&
    anchorTime != null &&
    advanced >= 0 &&
    advanced <= wallElapsedSeconds + HEALTHY_PROGRESS_JUMP_TOLERANCE_SECONDS;

  if (!continuous) {
    // Start (or restart) a fresh healthy run from here.
    return {
      state: {
        ...state,
        healthyProgressAnchorMs: nowMs,
        healthyProgressAnchorTime: currentTime,
      },
      episodeEnded: false,
      sustainedReset: false,
    };
  }

  if (advanced >= ESCAPE_BUDGET_RESET_HEALTHY_SECONDS) {
    return {
      state: resetEscapeBudget(state),
      episodeEnded: true,
      sustainedReset: true,
    };
  }

  if (advanced >= HEALTHY_SUSTAINED_SECONDS) {
    // End the episode, but keep the escape budget + anchor: the anchor lets a
    // longer uninterrupted run eventually clear the budget above.
    return { state, episodeEnded: true, sustainedReset: false };
  }

  return { state, episodeEnded: false, sustainedReset: false };
}

export function badPointScopeKey(
  contentKey: string | null,
  episodeIndex: number
): string | null {
  if (!contentKey) {
    return null;
  }
  return `${contentKey}::${episodeIndex}`;
}

export function loadBadPointsForScope(
  badPointsByScope: Map<string, PlaybackSessionState['badPoints']>,
  contentKey: string | null,
  episodeIndex: number
): PlaybackSessionState['badPoints'] {
  const key = badPointScopeKey(contentKey, episodeIndex);
  if (!key) {
    return [];
  }
  return badPointsByScope.get(key) || [];
}

export function persistBadPointsForScope(
  badPointsByScope: Map<string, PlaybackSessionState['badPoints']>,
  contentKey: string | null,
  episodeIndex: number,
  badPoints: PlaybackSessionState['badPoints']
): Map<string, PlaybackSessionState['badPoints']> {
  const key = badPointScopeKey(contentKey, episodeIndex);
  if (!key) {
    return badPointsByScope;
  }
  const next = new Map(badPointsByScope);
  next.set(key, badPoints);
  return next;
}

export function isRecoveryInFlightBlockingAdSkip(
  state: PlaybackSessionState
): boolean {
  return (
    state.recoveryInFlight === 'R1' ||
    state.recoveryInFlight === 'R2' ||
    state.recoveryInFlight === 'R3' ||
    state.recoveryInFlight === 'resume'
  );
}

export function isResumePendingBlockingAdSkip(
  state: PlaybackSessionState
): boolean {
  return (
    state.recoveryResumeTime != null && state.recoveryInFlight === 'resume'
  );
}

export function clearStallEpisode(
  state: PlaybackSessionState
): PlaybackSessionState {
  return {
    ...state,
    recoveryStage: 'idle',
    stallEpisodeActive: false,
    r0EnteredAtMs: null,
    r1AttemptCount: 0,
    r2AttemptCount: 0,
    recoveryInFlight: null,
    escapeForwardSpanSeconds: 0,
    escapeCount: 0,
    healthyProgressAnchorMs: null,
    healthyProgressAnchorTime: null,
  };
}

/**
 * End the Stall Episode on a short healthy beat WITHOUT wiping the escape
 * budget or the healthy anchor. The budget must survive rapidly recurring
 * episodes (the cross-episode ratchet guard); only a genuinely long healthy run
 * (applyHealthyProgress) or a fresh start (user seek / source or episode change)
 * clears it.
 */
export function endStallEpisodePreservingBudget(
  state: PlaybackSessionState
): PlaybackSessionState {
  return {
    ...state,
    recoveryStage: 'idle',
    stallEpisodeActive: false,
    r0EnteredAtMs: null,
    r1AttemptCount: 0,
    r2AttemptCount: 0,
    recoveryInFlight: null,
  };
}

export function cancelRecoveryEpisode(
  state: PlaybackSessionState
): PlaybackSessionState {
  // Cancel clears R counters / in-flight / stall episode — never erases bad points.
  // Also drops R3 undo disclosure: Playback Intent has taken over (ADR 0007).
  return {
    ...clearStallEpisode(state),
    recoverableAutoSourceSwitch: null,
    // Keep recoveryResumeTime if already planned? Spec: cancel aborts in-flight
    // S2/S3; planned resume for a cancelled switch should clear.
    recoveryResumeTime:
      state.recoveryInFlight === 'R3' ? null : state.recoveryResumeTime,
    pendingResumeTime:
      state.recoveryInFlight === 'R3' ? null : state.pendingResumeTime,
  };
}

function setResumeTime(
  state: PlaybackSessionState,
  resumeTime: number | null
): PlaybackSessionState {
  return {
    ...state,
    recoveryResumeTime: resumeTime,
    pendingResumeTime: resumeTime,
  };
}

function withStage(
  state: PlaybackSessionState,
  stage: PlaybackRecoveryStage,
  inFlight: RecoveryInFlightKind = state.recoveryInFlight
): PlaybackSessionState {
  return {
    ...state,
    recoveryStage: stage,
    stallEpisodeActive: stage !== 'idle' && stage !== 'exhausted',
    recoveryInFlight: inFlight,
  };
}

export interface RecoveryLadderResult {
  state: PlaybackSessionState;
  effects: PlaybackSessionEffect[];
}

function resolveR1ErrorClass(
  evidence: RecoveryRuntimeEvidence | null
): 'network' | 'media' | 'buffer-stall' | 'unknown' {
  if (evidence?.errorClass) {
    return evidence.errorClass;
  }
  const errorType = evidence?.hls?.errorType;
  if (errorType === 'networkError') {
    return 'network';
  }
  if (errorType === 'mediaError') {
    return 'media';
  }
  return 'unknown';
}

function pickR1Action(
  evidence: RecoveryRuntimeEvidence | null,
  attempt: number,
  snapshot?: VideoSnapshot
): SameSourceRecoverAction {
  // Nudge/seek cannot restore a detached timeline (readyState 0 / duration null).
  // Jump straight to restart-load at the remembered playhead instead.
  if (
    snapshot &&
    isCollapsedMediaTimeline({
      readyState: snapshot.readyState,
      duration: snapshot.duration,
    })
  ) {
    return 'restart-load';
  }

  const errorClass = resolveR1ErrorClass(evidence);
  if (errorClass === 'network') {
    // Pure network / empty-buffer stall (Decision 1A / Exp 1A Arm C):
    // Do NOT call recoverMediaError() (detaching MediaSource) and do NOT
    // blind-rewind -1.5s or abort an active fragment retry on attempt 1.
    return attempt <= 1 ? 'resume-playback' : 'restart-load';
  }

  if (errorClass === 'media') {
    if (attempt <= 1) {
      return 'nudge-playback';
    }
    if (attempt === 2) {
      return 'recover-media';
    }
    return 'restart-load';
  }

  if (errorClass === 'buffer-stall') {
    return attempt <= 1 ? 'nudge-playback' : 'restart-load';
  }

  if (attempt <= 1) {
    return 'nudge-playback';
  }
  if (attempt === 2) {
    return 'restart-load';
  }
  return 'recover-media';
}

/**
 * Decision 1A: A mid-play single-segment fatal or fatal BUFFER_STALLED_ERROR
 * gets one silent R2 Segment-Scaled Escape before escalating to R3.
 */
export function isSingleSegmentRecoverableFault(
  state: PlaybackSessionState,
  snapshot: VideoSnapshot,
  evidence: RecoveryRuntimeEvidence | null | undefined
): boolean {
  if (!evidence || evidence.terminalHttpDead) {
    return false;
  }
  const isSingleSegOrFatalBufferStall =
    Boolean(evidence.singleSegmentFault) ||
    (evidence.errorClass === 'buffer-stall' &&
      Boolean(evidence.hardFailure || evidence.hls?.fatal));
  if (!isSingleSegOrFatalBufferStall) {
    return false;
  }
  if (!Number.isFinite(snapshot.currentTime) || snapshot.currentTime < 1) {
    return false;
  }
  if (
    isCollapsedMediaTimeline({
      readyState: snapshot.readyState,
      duration: snapshot.duration,
    })
  ) {
    return false;
  }
  return (
    state.escapeCount < STALL_EPISODE_MAX_FORWARD_ESCAPES &&
    state.escapeCount < MAX_ESCAPE_COUNT &&
    state.escapeForwardSpanSeconds < MAX_ESCAPE_FORWARD_SPAN_SECONDS
  );
}

function shouldAccelerateToR3(
  evidence: RecoveryRuntimeEvidence | null,
  hardFailure: boolean
): boolean {
  if (hardFailure) {
    return true;
  }
  if (!evidence) {
    return false;
  }
  if (evidence.hardFailure || evidence.terminalHttpDead) {
    return true;
  }
  if (evidence.hls?.fatal) {
    return true;
  }
  return false;
}

/**
 * Decision 3A: Gate Bad Point recording to confirmed content/segment faults so
 * slow TTFB / transient network stalls do not poison Bad Points. Legacy paths
 * that omit runtime evidence (raw video.waiting) preserve existing behavior.
 */
export function isConfirmedBadPointFault(
  evidence: RecoveryRuntimeEvidence | null | undefined
): boolean {
  if (!evidence) {
    return true;
  }
  if (evidence.confirmedFault === false) {
    return false;
  }
  if (evidence.confirmedFault === true) {
    return true;
  }
  if (evidence.transientTimeout === true) {
    return false;
  }
  if (evidence.singleSegmentFault) {
    return true;
  }
  if (
    evidence.errorClass === 'media' ||
    evidence.hls?.errorType === 'mediaError'
  ) {
    return true;
  }
  if (evidence.hls?.fatal) {
    return true;
  }
  if (
    resolveR1ErrorClass(evidence) === 'network' &&
    !evidence.hardFailure &&
    !evidence.hls?.fatal &&
    !evidence.singleSegmentFault
  ) {
    return false;
  }
  return true;
}

/** Sustained under-feeding switches now; it does not spend same-source retries. */
export function isStarvationSwitch(
  evidence: RecoveryRuntimeEvidence | null | undefined
): boolean {
  return (
    Boolean(evidence?.starved) &&
    !evidence?.hardFailure &&
    !evidence?.hls?.fatal &&
    !evidence?.terminalHttpDead
  );
}

function planR2Escape(
  state: PlaybackSessionState,
  snapshot: VideoSnapshot,
  nowMs: number,
  options: {
    forceForwardEscape?: boolean;
    faultFragmentEndSeconds?: number | null;
    recordBadPoint?: boolean;
  } = {}
): {
  state: PlaybackSessionState;
  targetTime: number;
  badPoints: PlaybackSessionState['badPoints'];
  action: 'rewind' | 'skip-forward';
  escapeScale: 'playlist' | 'fallback' | null;
  escapeSpanSeconds: number | null;
} | null {
  const seedBadPoints =
    options.forceForwardEscape &&
    !findNearbyPlaybackBadPoint(state.badPoints, {
      timeSeconds: snapshot.currentTime,
      sourceKey: state.currentSourceKey,
      mode: 'same-source',
    })
      ? rememberPlaybackBadPoint(state.badPoints, {
          sourceKey: state.currentSourceKey,
          timeSeconds: snapshot.currentTime,
          nowMs,
        })
      : state.badPoints;

  const escape = planStallEscapeResume({
    currentPlayTime: snapshot.currentTime,
    badPoints: seedBadPoints,
    sourceKey: state.currentSourceKey,
    mode: 'same-source',
    nearbySegmentDurationSeconds: snapshot.nearbySegmentDurationSeconds,
  });
  if (
    escape.resumeTime == null ||
    escape.action === 'none' ||
    (escape.action !== 'rewind' && escape.action !== 'skip-forward')
  ) {
    return null;
  }

  // When a deferred prefetch fault triggers R2 slightly before the gap
  // (e.g. fragStart - 1.0s), a default segment-length jump from currentTime can
  // still land inside the broken fragment. Guarantee clearance past fragEnd.
  const rawMinClearTarget =
    escape.action === 'skip-forward' &&
    typeof options.faultFragmentEndSeconds === 'number' &&
    Number.isFinite(options.faultFragmentEndSeconds) &&
    options.faultFragmentEndSeconds > snapshot.currentTime &&
    options.faultFragmentEndSeconds - snapshot.currentTime <=
      MAX_ESCAPE_FORWARD_SPAN_SECONDS
      ? options.faultFragmentEndSeconds + 0.5
      : null;
  const boundedMinClearTarget =
    rawMinClearTarget != null &&
    typeof snapshot.duration === 'number' &&
    Number.isFinite(snapshot.duration) &&
    snapshot.duration > 0
      ? Math.min(
          rawMinClearTarget,
          Math.max(escape.resumeTime, snapshot.duration - 0.5)
        )
      : rawMinClearTarget;
  const targetTime =
    boundedMinClearTarget != null && boundedMinClearTarget > escape.resumeTime
      ? Number(boundedMinClearTarget.toFixed(2))
      : escape.resumeTime;
  const escapeSpanSeconds =
    escape.action === 'skip-forward' && targetTime > escape.resumeTime
      ? Number((targetTime - snapshot.currentTime).toFixed(2))
      : escape.escapeSpanSeconds;

  const recordBadPoint = options.recordBadPoint !== false;
  const badPoints =
    recordBadPoint && escape.recordBadPointAt != null
      ? rememberPlaybackBadPoint(state.badPoints, {
          sourceKey: state.currentSourceKey,
          timeSeconds: escape.recordBadPointAt,
          nowMs,
          escapeEndSeconds:
            escape.action === 'skip-forward' ? targetTime : undefined,
        })
      : state.badPoints;

  return {
    state: setResumeTime(
      {
        ...state,
        badPoints,
        badPointsByScope: persistBadPointsForScope(
          state.badPointsByScope,
          state.contentKey,
          state.currentEpisodeIndex,
          badPoints
        ),
      },
      targetTime
    ),
    targetTime,
    badPoints,
    action: escape.action,
    escapeScale: escape.escapeScale,
    escapeSpanSeconds,
  };
}

function isPlayheadInKnownFault(
  state: PlaybackSessionState,
  snapshot: VideoSnapshot
): boolean {
  return Boolean(
    findNearbyPlaybackBadPoint(state.badPoints, {
      timeSeconds: snapshot.currentTime,
      sourceKey: state.currentSourceKey,
      mode: 'same-source',
    })
  );
}

/**
 * Advance the shared R0–R3 ladder from a stall candidate / runtime evidence.
 * Adapters feed summaries only; this owns escalation.
 */
export function advanceRecoveryLadder(
  state: PlaybackSessionState,
  input: {
    snapshot: VideoSnapshot;
    nowMs: number;
    evidence?: RecoveryRuntimeEvidence | null;
    hardFailure?: boolean;
    /** When true, evaluate R3 directly after Intent (source timeout path). */
    forceR3Evaluation?: boolean;
    /**
     * True during the post-seek grace: the user just chose this position, so
     * do not yank the playhead forward off a *pre-existing* Bad Point. Give
     * in-place buffering (R0 observe + R1 reload) a real chance first.
     */
    suppressSkipForward?: boolean;
    /**
     * Decision 1A: mid-play single-segment fatal / BUFFER_STALLED_ERROR(fatal)
     * routes to 1 silent R2 Segment-Scaled Escape before R3.
     */
    singleSegmentR2?: boolean;
  }
): RecoveryLadderResult {
  // D4-A: `exhausted` is strictly sticky until explicit reset or 30s sustained
  // healthy playback. Must run above `!state.stallEpisodeActive` because
  // `tryEmitR3` leaves `stallEpisodeActive: false` with `recoveryStage: 'exhausted'`.
  if (state.recoveryStage === 'exhausted') {
    return { state, effects: [] };
  }

  const evidence = input.evidence || null;
  const hardFailure = Boolean(
    input.hardFailure || evidence?.hardFailure || evidence?.terminalHttpDead
  );
  const accelerate = shouldAccelerateToR3(evidence, hardFailure);
  const suppressSkipForward =
    Boolean(input.suppressSkipForward) && !hardFailure;
  const singleSegmentR2 =
    Boolean(input.singleSegmentR2) && !input.forceR3Evaluation;

  // D1-C: Fatal failure while an R2 escape seek is in flight means the R2
  // target segment itself failed fatally (e.g. 404/403/444/fatal timeout).
  // Clear recoveryInFlight immediately and evaluate R3 instead of waiting for
  // recovery.seekTimeout.
  if (
    state.recoveryInFlight === 'R2' &&
    (hardFailure ||
      Boolean(evidence?.hls?.fatal) ||
      Boolean(evidence?.terminalHttpDead))
  ) {
    return {
      state: withStage(state, 'R2', null),
      effects: [
        {
          type: 'emitDebugEvent',
          eventType: 'recovery.stage.exhausted-same-source',
          message: 'Fatal failure during in-flight R2; short-circuiting to R3',
          details: {
            r1AttemptCount: state.r1AttemptCount,
            r2AttemptCount: state.r2AttemptCount,
            terminalHttpDead: Boolean(evidence?.terminalHttpDead),
            fatal: Boolean(evidence?.hls?.fatal),
          },
        },
      ],
    };
  }

  // Enter / keep Stall Episode at R0 when Intent-eligible stall arrives.
  if (!state.stallEpisodeActive || state.recoveryStage === 'idle') {
    const next: PlaybackSessionState = {
      ...state,
      recoveryStage: 'R0',
      stallEpisodeActive: true,
      r0EnteredAtMs: input.nowMs,
      r1AttemptCount: 0,
      r2AttemptCount: 0,
      recoveryInFlight: null,
    };

    if (!accelerate && !input.forceR3Evaluation && !singleSegmentR2) {
      return {
        state: next,
        effects: [
          {
            type: 'emitDebugEvent',
            eventType: 'recovery.stage.entered',
            message: 'Entered R0 observe',
            details: { stage: 'R0' },
          },
        ],
      };
    }

    // Hard failure / jitter preference continues from R0 on same tick.
    return advanceFromR0(
      next,
      input.snapshot,
      input.nowMs,
      evidence,
      accelerate,
      input.forceR3Evaluation,
      suppressSkipForward,
      singleSegmentR2
    );
  }

  if (state.recoveryInFlight === 'R1' || state.recoveryInFlight === 'R2') {
    // Wait for effectSettled before escalating further.
    return { state, effects: [] };
  }

  if (state.recoveryInFlight === 'R3' || state.recoveryInFlight === 'resume') {
    return { state, effects: [] };
  }

  if (state.recoveryStage === 'R0') {
    return advanceFromR0(
      state,
      input.snapshot,
      input.nowMs,
      evidence,
      accelerate,
      input.forceR3Evaluation,
      suppressSkipForward,
      singleSegmentR2
    );
  }

  if (state.recoveryStage === 'R1') {
    return advanceFromR1(
      state,
      input.snapshot,
      input.nowMs,
      evidence,
      accelerate,
      suppressSkipForward,
      singleSegmentR2
    );
  }

  if (state.recoveryStage === 'R2') {
    return advanceFromR2(
      state,
      input.snapshot,
      input.nowMs,
      evidence,
      accelerate || Boolean(input.forceR3Evaluation),
      singleSegmentR2
    );
  }

  return { state, effects: [] };
}

function advanceFromR0(
  state: PlaybackSessionState,
  snapshot: VideoSnapshot,
  nowMs: number,
  evidence: RecoveryRuntimeEvidence | null,
  accelerate: boolean,
  forceR3?: boolean,
  suppressSkipForward?: boolean,
  singleSegmentR2?: boolean
): RecoveryLadderResult {
  const elapsed = state.r0EnteredAtMs != null ? nowMs - state.r0EnteredAtMs : 0;
  const observeDone =
    accelerate ||
    forceR3 ||
    singleSegmentR2 ||
    elapsed >= RECOVERY_R0_SOFT_OBSERVE_MS;

  if (!observeDone) {
    return { state, effects: [] };
  }

  if (evidence?.terminalHttpDead) {
    return {
      state: withStage(state, 'R2', null),
      effects: [
        {
          type: 'emitDebugEvent',
          eventType: 'recovery.stage.entered',
          message: 'Terminal HTTP failure skipped same-source recovery',
          details: { stage: 'R2', accelerate: true, terminalHttpDead: true },
        },
      ],
    };
  }

  if (singleSegmentR2 && !forceR3) {
    return emitR2(state, snapshot, nowMs, 'single-segment-fatal-r2', {
      forceForwardEscape: true,
      faultFragmentEndSeconds: evidence?.faultFragmentEndSeconds,
      recordBadPoint: isConfirmedBadPointFault(evidence),
    });
  }

  if (
    accelerate &&
    evidence?.transientTimeout === true &&
    !evidence?.terminalHttpDead &&
    state.r1AttemptCount === 0 &&
    !forceR3
  ) {
    return emitR1(
      state,
      snapshot,
      evidence,
      'transient-timeout-r1-retry',
      nowMs,
      true
    );
  }

  if (
    forceR3 ||
    (accelerate && state.r1AttemptCount >= RECOVERY_R1_MAX_ATTEMPTS)
  ) {
    return { state, effects: [] }; // caller handles R3 via Intent + Availability
  }

  // Post-seek grace: do not jump to a forward escape off a pre-existing Bad
  // Point at the user's freshly chosen position — buffer + reload in place.
  const faultShortcut =
    !suppressSkipForward && isPlayheadInKnownFault(state, snapshot);

  if (faultShortcut || (accelerate && !forceR3)) {
    // Hard failure shortens R0/R1 to the R2 boundary before R3 evaluation.
    if (accelerate && !faultShortcut) {
      // Skip soft R1 catalog — go evaluate R3 at caller.
      return {
        state: withStage(state, 'R2', null),
        effects: [
          {
            type: 'emitDebugEvent',
            eventType: 'recovery.stage.entered',
            message: 'Hard failure shortened to R2 boundary',
            details: { stage: 'R2', accelerate: true },
          },
        ],
      };
    }
    return emitR2(state, snapshot, nowMs, 'r0-to-r2', {
      recordBadPoint: isConfirmedBadPointFault(evidence),
    });
  }

  return emitR1(
    state,
    snapshot,
    evidence,
    'r0-observe-elapsed',
    nowMs,
    suppressSkipForward
  );
}

function advanceFromR1(
  state: PlaybackSessionState,
  snapshot: VideoSnapshot,
  nowMs: number,
  evidence: RecoveryRuntimeEvidence | null,
  accelerate: boolean,
  suppressSkipForward?: boolean,
  singleSegmentR2?: boolean
): RecoveryLadderResult {
  if (
    evidence?.terminalHttpDead ||
    (accelerate &&
      evidence?.transientTimeout === true &&
      state.r1AttemptCount >= 1)
  ) {
    return {
      state: withStage(state, 'R2', null),
      effects: [
        {
          type: 'emitDebugEvent',
          eventType: 'recovery.stage.exhausted-same-source',
          message: evidence?.terminalHttpDead
            ? 'Terminal HTTP failure skipped same-source recovery'
            : 'Transient timeout R1 retry exhausted; evaluate R3',
          details: {
            r1AttemptCount: state.r1AttemptCount,
            terminalHttpDead: Boolean(evidence?.terminalHttpDead),
            transientTimeout: Boolean(evidence?.transientTimeout),
          },
        },
      ],
    };
  }

  if (singleSegmentR2) {
    return emitR2(state, snapshot, nowMs, 'single-segment-fatal-r2', {
      forceForwardEscape: true,
      faultFragmentEndSeconds: evidence?.faultFragmentEndSeconds,
      recordBadPoint: isConfirmedBadPointFault(evidence),
    });
  }

  const faultShortcut =
    !suppressSkipForward && isPlayheadInKnownFault(state, snapshot);

  if (
    faultShortcut ||
    state.r1AttemptCount >= RECOVERY_R1_MAX_ATTEMPTS ||
    accelerate
  ) {
    return emitR2(state, snapshot, nowMs, 'r1-exhausted-or-fault', {
      recordBadPoint: isConfirmedBadPointFault(evidence),
    });
  }

  return emitR1(
    state,
    snapshot,
    evidence,
    'r1-retry',
    nowMs,
    suppressSkipForward
  );
}

function advanceFromR2(
  state: PlaybackSessionState,
  snapshot: VideoSnapshot,
  nowMs: number,
  evidence: RecoveryRuntimeEvidence | null,
  accelerate: boolean,
  singleSegmentR2?: boolean
): RecoveryLadderResult {
  if (singleSegmentR2) {
    return emitR2(state, snapshot, nowMs, 'single-segment-fatal-r2', {
      forceForwardEscape: true,
      faultFragmentEndSeconds: evidence?.faultFragmentEndSeconds,
      recordBadPoint: isConfirmedBadPointFault(evidence),
    });
  }

  if (state.r2AttemptCount >= RECOVERY_R2_MAX_ATTEMPTS || accelerate) {
    // Signal exhaustion of same-source — caller evaluates R3.
    return {
      state: withStage(state, 'R2', null),
      effects: [
        {
          type: 'emitDebugEvent',
          eventType: 'recovery.stage.exhausted-same-source',
          message: 'Same-source recovery exhausted; evaluate R3',
          details: {
            r1AttemptCount: state.r1AttemptCount,
            r2AttemptCount: state.r2AttemptCount,
          },
        },
      ],
    };
  }

  return emitR2(state, snapshot, nowMs, 'r2-retry', {
    recordBadPoint: isConfirmedBadPointFault(evidence),
  });
}

function emitR1(
  state: PlaybackSessionState,
  snapshot: VideoSnapshot,
  evidence: RecoveryRuntimeEvidence | null,
  reason: string,
  nowMs: number,
  suppressSkipForward?: boolean
): RecoveryLadderResult {
  const attempt = state.r1AttemptCount + 1;

  // Post-seek grace: reload the buffer in place instead of nudging the playhead
  // (a nudge near a Bad Point would skip forward off the user's chosen spot).
  if (suppressSkipForward) {
    return {
      state: withStage({ ...state, r1AttemptCount: attempt }, 'R1', 'R1'),
      effects: [
        {
          type: 'sameSourceRecover',
          stage: 'R1',
          action: 'restart-load',
          targetTime: snapshot.currentTime,
          reason: `${reason}-in-place`,
        },
      ],
    };
  }

  const action = pickR1Action(evidence, attempt, snapshot);
  // Never blind-rewind -1.5s at R1 (Decision 1A / Exp 1A Arm C): avoids wiping
  // starvation state on network stalls and double-rewinding before R2.
  const escape = planStallEscapeResume({
    currentPlayTime: snapshot.currentTime,
    badPoints: state.badPoints,
    sourceKey: state.currentSourceKey,
    mode: 'same-source',
    preferExistingWithoutRewind: true,
    nearbySegmentDurationSeconds: snapshot.nearbySegmentDurationSeconds,
  });

  // A forward skip off a Bad Point can also happen at R1 — HLS.js via the
  // nudge target. Charge it against the SAME forward-escape quota as R2 so it
  // cannot ratchet the playhead across recurring Stall Episodes.
  if (escape.action === 'skip-forward' && escape.resumeTime != null) {
    if (
      state.escapeCount >= STALL_EPISODE_MAX_FORWARD_ESCAPES ||
      state.escapeCount >= MAX_ESCAPE_COUNT ||
      state.escapeForwardSpanSeconds >= MAX_ESCAPE_FORWARD_SPAN_SECONDS
    ) {
      // Budget exhausted — stop skipping forward; let the caller evaluate R3.
      return {
        state: withStage({ ...state, r1AttemptCount: attempt }, 'R2', null),
        effects: [
          {
            type: 'emitDebugEvent',
            eventType: 'recovery.stage.exhausted-same-source',
            message: 'Escape budget exhausted at R1; evaluate R3',
            details: {
              reason,
              stage: 'R1',
              escapeCount: state.escapeCount,
              escapeForwardSpanSeconds: Number(
                state.escapeForwardSpanSeconds.toFixed(2)
              ),
            },
          },
        ],
      };
    }

    const badPoints =
      isConfirmedBadPointFault(evidence) && escape.recordBadPointAt != null
        ? rememberPlaybackBadPoint(state.badPoints, {
            sourceKey: state.currentSourceKey,
            timeSeconds: escape.recordBadPointAt,
            nowMs,
            escapeEndSeconds: escape.resumeTime,
          })
        : state.badPoints;
    const forwardSpan = Math.max(0, escape.resumeTime - snapshot.currentTime);

    return {
      state: withStage(
        {
          ...state,
          r1AttemptCount: attempt,
          badPoints,
          badPointsByScope: persistBadPointsForScope(
            state.badPointsByScope,
            state.contentKey,
            state.currentEpisodeIndex,
            badPoints
          ),
          escapeCount: state.escapeCount + 1,
          escapeForwardSpanSeconds:
            state.escapeForwardSpanSeconds + forwardSpan,
          // Break the healthy run so a post-escape blip cannot look sustained.
          healthyProgressAnchorMs: null,
          healthyProgressAnchorTime: null,
        },
        'R1',
        'R1'
      ),
      effects: [
        {
          type: 'sameSourceRecover',
          stage: 'R1',
          action,
          targetTime: escape.resumeTime,
          reason,
        },
        {
          type: 'emitDebugEvent',
          eventType: 'recovery.escape.scaled',
          message: 'Segment-Scaled Escape applied at R1',
          details: {
            scale: escape.escapeScale,
            segmentDurationSeconds: escape.escapeSpanSeconds,
            stage: 'R1',
          },
        },
      ],
    };
  }

  return {
    state: withStage(
      {
        ...state,
        r1AttemptCount: attempt,
      },
      'R1',
      'R1'
    ),
    effects: [
      {
        type: 'sameSourceRecover',
        stage: 'R1',
        action,
        // R1 never blind-rewinds -1.5s; nudge-playback passes null so the
        // adapter nudges forward in buffered media. restart-load carries the
        // remembered playhead so startLoad does not resume from 0 after a
        // collapsed media element (readyState 0).
        targetTime: action === 'restart-load' ? snapshot.currentTime : null,
        reason,
      },
    ],
  };
}

function emitR2(
  state: PlaybackSessionState,
  snapshot: VideoSnapshot,
  nowMs: number,
  reason: string,
  options: {
    forceForwardEscape?: boolean;
    faultFragmentEndSeconds?: number | null;
    recordBadPoint?: boolean;
  } = {}
): RecoveryLadderResult {
  // Primary ladder (ADR 0007): one forward Segment-Scaled Escape per Stall
  // Episode, then R3. Safety-valve caps remain as a backstop across episodes.
  if (
    state.escapeCount >= STALL_EPISODE_MAX_FORWARD_ESCAPES ||
    state.escapeCount >= MAX_ESCAPE_COUNT ||
    state.escapeForwardSpanSeconds >= MAX_ESCAPE_FORWARD_SPAN_SECONDS
  ) {
    return {
      state: withStage(
        { ...state, r2AttemptCount: state.r2AttemptCount + 1 },
        'R2',
        null
      ),
      effects: [
        {
          type: 'emitDebugEvent',
          eventType: 'recovery.stage.exhausted-same-source',
          message: 'Escape budget exhausted; evaluate R3',
          details: {
            reason,
            escapeCount: state.escapeCount,
            escapeForwardSpanSeconds: Number(
              state.escapeForwardSpanSeconds.toFixed(2)
            ),
          },
        },
      ],
    };
  }

  const planned = planR2Escape(state, snapshot, nowMs, options);
  if (!planned) {
    return {
      state: withStage(
        {
          ...state,
          r2AttemptCount: state.r2AttemptCount + 1,
        },
        'R2',
        null
      ),
      effects: [
        {
          type: 'emitDebugEvent',
          eventType: 'recovery.stage.exhausted-same-source',
          message: 'R2 escape unavailable; evaluate R3',
          details: { reason },
        },
      ],
    };
  }

  // Forward quota already used — do not emit another same-source jump.
  if (
    planned.action === 'skip-forward' &&
    state.escapeCount >= STALL_EPISODE_MAX_FORWARD_ESCAPES
  ) {
    return {
      state: withStage(
        { ...state, r2AttemptCount: state.r2AttemptCount + 1 },
        'R2',
        null
      ),
      effects: [
        {
          type: 'emitDebugEvent',
          eventType: 'recovery.stage.exhausted-same-source',
          message: 'Forward Segment-Scaled Escape already used; evaluate R3',
          details: { reason, escapeCount: state.escapeCount },
        },
      ],
    };
  }

  const attempt = state.r2AttemptCount + 1;
  const rememberedBadPoint =
    planned.badPoints !== state.badPoints && planned.badPoints.length > 0
      ? planned.badPoints[planned.badPoints.length - 1]
      : null;

  // Charge only forward Segment-Scaled Escapes against the quota. Edge rewind
  // clears a segment boundary without consuming the one-forward-escape slot.
  const isForward = planned.action === 'skip-forward';
  const forwardSpan = isForward
    ? Math.max(0, planned.targetTime - snapshot.currentTime)
    : 0;

  return {
    state: withStage(
      {
        ...planned.state,
        r2AttemptCount: attempt,
        escapeCount: isForward
          ? planned.state.escapeCount + 1
          : planned.state.escapeCount,
        escapeForwardSpanSeconds:
          planned.state.escapeForwardSpanSeconds + forwardSpan,
        healthyProgressAnchorMs: null,
        healthyProgressAnchorTime: null,
      },
      'R2',
      'R2'
    ),
    effects: [
      {
        type: 'sameSourceRecover',
        stage: 'R2',
        action: 'escape-bad-point',
        targetTime: planned.targetTime,
        reason,
      },
      ...(isForward && planned.escapeScale
        ? [
            {
              type: 'emitDebugEvent' as const,
              eventType: 'recovery.escape.scaled',
              message: 'Segment-Scaled Escape applied at R2',
              details: {
                scale: planned.escapeScale,
                segmentDurationSeconds: planned.escapeSpanSeconds,
                stage: 'R2',
              },
            },
          ]
        : []),
      ...(rememberedBadPoint
        ? [
            {
              type: 'emitDebugEvent' as const,
              eventType: 'badPoint.remembered',
              message: 'Bad point remembered during R2 escape',
              details: {
                sourceKey: rememberedBadPoint.sourceKey,
                anchorTimeSeconds: rememberedBadPoint.timeSeconds,
              },
            },
          ]
        : []),
      ...(planned.targetTime != null
        ? [
            {
              type: 'emitDebugEvent' as const,
              eventType: 'resume.planned',
              message: 'Recovery resume time planned',
              details: { resumeTime: planned.targetTime, stage: 'R2' },
            },
          ]
        : []),
    ],
  };
}

export function shouldEvaluateR3AfterLadder(
  result: RecoveryLadderResult,
  input: { hardFailure?: boolean; forceR3Evaluation?: boolean }
): boolean {
  if (input.forceR3Evaluation || input.hardFailure) {
    return true;
  }

  const exhaustedSameSource = result.effects.some(
    (effect) =>
      effect.type === 'emitDebugEvent' &&
      effect.eventType === 'recovery.stage.exhausted-same-source'
  );
  if (exhaustedSameSource) {
    return true;
  }

  if (
    result.state.recoveryStage === 'R2' &&
    result.state.recoveryInFlight == null &&
    result.state.r2AttemptCount >= RECOVERY_R2_MAX_ATTEMPTS
  ) {
    return true;
  }

  return false;
}
