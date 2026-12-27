import type { HlsAdSkipWindow } from '@/lib/hls-ad-skip';
import type { PlayRecordSaveReason } from '@/lib/play-record-save-policy';
import type { PlaybackBadPoint } from '@/lib/playback-stuck-escape';
import type { SearchResult, SourceStatus, SourceVideoInfo } from '@/lib/types';

import type { StartupBudgetEvent, StartupBudgetState } from './startup-budget';

export type PlaybackIntent =
  | 'playing'
  | 'user-paused'
  | 'seeking'
  | 'seek-settled';

export type AutomaticEffectKind =
  | 'ad-skip'
  | 'same-source-recovery'
  | 'auto-source-switch';

export type PlaybackRecoveryStage =
  | 'idle'
  | 'R0'
  | 'R1'
  | 'R2'
  | 'R3'
  | 'exhausted';

export type RecoveryInFlightKind = 'R1' | 'R2' | 'R3' | 'resume' | null;

export type SameSourceRecoverAction =
  | 'nudge-playback'
  | 'restart-load'
  | 'recover-media'
  | 'resume-playback'
  | 'escape-bad-point';

export interface PlaybackIntentGateResult {
  allowed: boolean;
  deniedBy?:
    | 'user-paused'
    | 'seeking'
    | 'seek-settled'
    | 'source-switch-settle'
    | 'recovery-in-flight'
    | 'resume-pending'
    | 'startup';
}

export interface VideoSnapshot {
  currentTime: number;
  duration?: number | null;
  readyState?: number | null;
  networkState?: number | null;
  paused?: boolean | null;
  ended?: boolean | null;
  playbackUrl?: string | null;
  /**
   * Nearby playlist media segment duration (`#EXTINF`) for Segment-Scaled
   * Escape. When missing, recovery uses the mid-segment fallback and marks
   * telemetry `scale: 'fallback'` (ADR 0007).
   */
  nearbySegmentDurationSeconds?: number | null;
}

export interface PlaybackSessionSourceScore {
  score: number;
}

export interface BadPointScope {
  contentKey: string;
  episodeIndex: number;
}

/** Adapter-only media/runtime summaries — never carry private escalation plans. */
export interface RecoveryRuntimeEvidence {
  platform: 'apple-hlsjs' | 'hlsjs';
  stallCandidate?: boolean;
  /** Hard failure may shorten R0/R1; still requires Intent for R3. */
  hardFailure?: boolean;
  /**
   * Fatal error isolated to a single media segment (e.g. mid-play 404/timeout
   * on one fragment). Allows one silent R2 Segment-Scaled Escape before R3
   * (Decision 1A).
   */
  singleSegmentFault?: boolean;
  /**
   * Known end timestamp (seconds) of the failing single media fragment when
   * available (e.g. deferred prefetch 404). Ensures R2 forward escape clears
   * the entire broken fragment instead of landing inside it when triggered
   * slightly before the gap.
   */
  faultFragmentEndSeconds?: number | null;
  /**
   * Error classification for error-typed R1 recovery (Decision 1A / Exp 1A).
   * Prevents blind -1.5s rewinds or MediaSource detaches on pure network stalls.
   */
  errorClass?: 'network' | 'media' | 'buffer-stall' | 'unknown';
  /**
   * Transient network/load timeout (e.g. startup or episode-start stall) that
   * should receive 1 fast in-place R1 `restart-load` retry before escalating
   * to R3, unless `terminalHttpDead` is true.
   */
  transientTimeout?: boolean;
  /**
   * Terminal HTTP failure (e.g. 404/410/403/5xx dead manifest/source) that
   * must skip same-source recovery immediately and escalate to R3.
   */
  terminalHttpDead?: boolean;
  /**
   * Current source cannot sustain realtime playback (empty runway or repeated
   * short rebuffers). Switches immediately and may try one unverified source.
   * Distinct from a single hard stall, which still climbs the R ladder.
   */
  starved?: boolean;
  /**
   * Decision 3A: Explicitly indicates whether this stall/fault is a confirmed
   * content/segment defect eligible to record a Bad Point. When `false` (e.g.
   * slow TTFB, waiting timeout, recovery seekTimeout), R2 escape will NOT
   * poison Bad Points.
   */
  confirmedFault?: boolean;
  /**
   * Decision 1A: Adapter detected likely local/client network slowdown rather
   * than a broken CDN source. Soft starvation / soft R3 holds the current slow
   * source (`recovery.network-suspect-hold`) instead of switching blindly,
   * while hard/terminal source failures still switch immediately.
   */
  networkSuspect?: boolean;
  hls?: {
    stallCount: number;
    /** 30s window counter from the HLS adapter; max(stallCount, this) drives R3. */
    stallWindowCount?: number;
    fatal?: boolean;
    errorType?: string | null;
  };
}

export interface PlaybackSessionState {
  startup: StartupBudgetState | null;
  sources: SearchResult[];
  currentSourceKey: string | null;
  currentEpisodeIndex: number;
  contentKey: string | null;
  sourceStatuses: Map<string, SourceStatus>;
  sourceScores: Map<string, PlaybackSessionSourceScore>;
  measuredVideoInfo: Map<string, SourceVideoInfo>;
  recoveredSourceKeys: Set<string>;
  sourceDiscoveryPending: boolean;
  sourceDiscoveryId: number | null;
  recoveryProbeBatches: number;
  probedRecoverySourceKeys: Set<string>;
  /**
   * Candidates whose recovery probe timed out (slow CDN rather than dead).
   * Demoted to a lower retry tier instead of permanently excluded for the
   * episode, and cleared after 60s of continuous healthy playback.
   */
  timedOutRecoverySourceKeys?: Set<string>;
  /**
   * Session-level known-dead CDN hostnames demoted behind healthy domains in
   * automatic selection and recovery probing while remaining manually selectable.
   */
  demotedDomains?: Set<string>;
  deferredSourceRecovery: {
    probe?: RecoveryProbe;
    reason: 'auto-recovery' | 'source-timeout';
    evidence: RecoveryRuntimeEvidence | null;
    sourceKey: string | null;
    attemptId: number;
    episodeIndex: number;
    contentKey: string | null;
    snapshot: VideoSnapshot;
  } | null;
  /**
   * Blind (unverified) recovery switches spent in this episode scope. Capped
   * so a cold title cannot chain through every untested line.
   */
  unverifiedRecoveryAttempts: number;
  /** Bad points visible for the active Bad Point Scope only. */
  badPoints: PlaybackBadPoint[];
  /** Scoped storage: `${contentKey}::${episodeIndex}` → points. */
  badPointsByScope: Map<string, PlaybackBadPoint[]>;
  adSkipWindows: HlsAdSkipWindow[];
  lastAdSkipWindowKey: string | null;
  adSkipInFlightWindowKey: string | null;
  /**
   * Session-local suppress for windows the user undid (Ad Window Confirmation =
   * "wrong"). Distinct from `lastAdSkipWindowKey` (already-skipped after a
   * successful skip) so undo can land back inside the window without looping.
   */
  suppressedAdSkipWindowKeys: Set<string>;
  /** Active recoverable auto-skip while the undo toast is visible (cleared on dismiss/undo). */
  recoverableAdSkip: {
    windowKey: string;
    restoreTimeSeconds: number;
    skippedAtMs: number;
  } | null;
  /**
   * Active recoverable automatic source switch (R3) while the disclosure bar
   * is visible — same recoverable short-bar language as Ad Skip undo, but
   * heavier / longer-lived (ADR 0007).
   */
  recoverableAutoSourceSwitch: {
    previousSourceKey: string;
    currentSourceKey: string;
    switchedAtMs: number;
  } | null;
  /** Recovery Resume Time — sole Session authority for planned playhead. */
  recoveryResumeTime: number | null;
  /** @deprecated Alias of recoveryResumeTime during M3 migration. */
  pendingResumeTime: number | null;
  recoveryStage: PlaybackRecoveryStage;
  stallEpisodeActive: boolean;
  r0EnteredAtMs: number | null;
  r1AttemptCount: number;
  r2AttemptCount: number;
  recoveryInFlight: RecoveryInFlightKind;
  /**
   * Wall-clock / playhead anchor for the current continuous healthy run.
   * A Stall Episode ends only once progress is *sustained* from this anchor,
   * so a brief post-escape blip cannot reset the R1/R2 escalation budget.
   * Reset to null whenever continuity breaks (stall candidate, seek, escape).
   */
  healthyProgressAnchorMs: number | null;
  healthyProgressAnchorTime: number | null;
  /**
   * Dedicated continuous healthy playback anchor for the 60s episode recovery
   * budget decay (independent of the 30s escape-budget anchor).
   */
  recoveryBudgetHealthyAnchorMs?: number | null;
  recoveryBudgetHealthyAnchorTime?: number | null;
  /**
   * Bad-point skip-forward escape budget. Persists across the momentary
   * healthy blips of a stuttering source and is only cleared on sustained
   * recovery, a user seek, or a Bad Point Scope change. Guards against the
   * playhead being ratcheted to the end of the video.
   */
  escapeForwardSpanSeconds: number;
  escapeCount: number;
  playbackIntent: PlaybackIntent;
  resumeIntentAfterSeek: 'playing' | 'user-paused' | null;
  lastUserSeekAtMs: number | null;
  seekSettledAtMs: number | null;
  /**
   * Source key of the most recent unverified R3 switch, used to refund
   * `unverifiedRecoveryAttempts` if `recovery.switchSkipped` fires before
   * actual media load.
   */
  lastUnverifiedSwitchSourceKey?: string | null;
  /**
   * Dedicated short post-seek guard for Ad Skip Window re-entry (Decision 2A /
   * Exp 3B: 0.9s), distinct from the 4s/10s recovery `seek-settled` guards.
   * When omitted, falls back to `seekSettledShortGuardMs` for backward
   * compatibility with legacy callers/tests.
   */
  seekSettledAdSkipGuardMs?: number;
  seekSettledShortGuardMs: number;
  seekSettledLongGuardMs: number;
  sourceChangeInFlight: boolean;
  currentSourceChangeAttemptId: number;
  sourceChangeSourceKey: string | null;
  sourceSwitchSettledUntilMs: number | null;
  manualSeekGraceMs: number;
}

export interface RecoveryProbe {
  candidates: { sourceKey: string; url: string }[];
  position: number;
}

export type PlaybackSessionEvent =
  | {
      type: 'recovery.probeFinished';
      probe: RecoveryProbe;
      winner: string | null;
      nowMs: number;
      deadSourceKeys?: string[];
      timedOutSourceKeys?: string[];
    }
  | StartupBudgetEvent
  | { type: 'sources.discoveryStarted'; discoveryId: number }
  | {
      type: 'sources.discoveryFinished';
      discoveryId: number;
      snapshot: VideoSnapshot;
      nowMs: number;
    }
  | {
      type: 'sources.loaded';
      sources: SearchResult[];
      currentSourceKey: string | null;
      currentEpisodeIndex: number;
      contentKey?: string | null;
      sourceStatuses?: Map<string, SourceStatus>;
      sourceScores?: Map<string, PlaybackSessionSourceScore>;
      measuredVideoInfo?: Map<string, SourceVideoInfo>;
      recoveredSourceKeys?: Set<string>;
      demotedDomains?: Set<string>;
    }
  | { type: 'user.play' }
  | { type: 'user.pause' }
  | {
      type: 'user.seekStarted';
      nowMs: number;
      /**
       * When false, the adapter classified the browser seeking event as
       * ambiguous (iOS buffer repair) — do not stamp seeking Intent or clear
       * the escape budget. Omitted/true keeps legacy confirmed-user behavior.
       */
      confirmedUserGesture?: boolean;
    }
  | { type: 'user.seekSettled'; nowMs: number }
  | {
      type: 'user.switchSource';
      sourceKey: string;
      nowMs: number;
      /**
       * Optional planned resume position for a manual source switch; preserved
       * as `recoveryResumeTime` with `recoveryInFlight: 'resume'`.
       */
      resumeTime?: number | null;
    }
  | {
      type: 'user.switchEpisode';
      episodeIndex: number;
      nowMs: number;
    }
  | {
      type: 'video.ended';
      nextEpisodeIndex: number;
      nowMs: number;
    }
  | { type: 'adSkipWindows.loaded'; windows: HlsAdSkipWindow[] }
  | { type: 'adSkip.settled'; windowKey?: string }
  | {
      type: 'badPoints.purgeOverlap';
      startTimeSeconds: number;
      endTimeSeconds: number;
      sourceKey?: string | null;
      matchWindowSeconds?: number;
    }
  | {
      type: 'badPoints.remember';
      timeSeconds: number;
      sourceKey?: string | null;
      nowMs: number;
      escapeEndSeconds?: number;
    }
  | {
      type: 'episode.syncScope';
      episodeIndex: number;
      resetRecoveredSources?: boolean;
    }
  | { type: 'recoveredSources.reset' }
  | {
      type: 'user.markAdSkip';
      window: HlsAdSkipWindow;
      nowMs: number;
      platform?: 'apple-hlsjs' | 'hlsjs';
    }
  | {
      type: 'user.undoAdSkip';
      windowKey: string;
      nowMs: number;
    }
  | { type: 'adSkipUndo.dismissed'; windowKey: string }
  | {
      type: 'user.undoAutoSourceSwitch';
      previousSourceKey: string;
      nowMs: number;
    }
  | {
      type: 'autoSourceSwitchUndo.dismissed';
      previousSourceKey: string;
    }
  | { type: 'progressSave.requested'; reason: PlayRecordSaveReason }
  | { type: 'sourceChange.started'; attemptId: number; sourceKey: string }
  | {
      type: 'sourceChange.completed';
      attemptId: number;
      sourceKey: string;
      nowMs: number;
      automatic: boolean;
    }
  | { type: 'recovery.switchFailed'; sourceKey: string }
  | {
      /**
       * The R3 target turned out to be known-unusable before loading (e.g. a
       * local failure record). Keep it excluded and pick the next candidate.
       */
      type: 'recovery.switchSkipped';
      sourceKey: string;
      reason: 'auto-recovery' | 'source-timeout';
      nowMs: number;
      snapshot: VideoSnapshot;
    }
  | {
      type: 'recovery.runtimeEvidence';
      snapshot: VideoSnapshot;
      nowMs: number;
      evidence: RecoveryRuntimeEvidence;
    }
  | {
      type: 'recovery.progressHealthy';
      snapshot: VideoSnapshot;
      nowMs: number;
    }
  | { type: 'recovery.cancel' }
  | {
      type: 'recovery.effectSettled';
      kind: 'R1' | 'R2' | 'resume';
      nowMs: number;
    }
  | {
      /**
       * Bounded recovery-seek timeout (Decision 1A / Exp 1A): clears stuck
       * `recoveryInFlight` ('R1'|'R2'|'resume') and escalates cleanly instead
       * of deadlocking forever on a hung seek.
       */
      type: 'recovery.seekTimeout';
      kind?: 'R1' | 'R2' | 'resume';
      snapshot: VideoSnapshot;
      nowMs: number;
    }
  | { type: 'video.waiting'; snapshot: VideoSnapshot; nowMs: number }
  | {
      type: 'video.timeupdate';
      snapshot: VideoSnapshot;
      nowMs: number;
      platform?: 'apple-hlsjs' | 'hlsjs';
    }
  | { type: 'video.stalled'; snapshot: VideoSnapshot; nowMs: number }
  | {
      type: 'video.error';
      snapshot: VideoSnapshot;
      nowMs: number;
      errorCode?: number;
    }
  | {
      type: 'timer.sourceChangeTimeout';
      attemptId: number;
      sourceKey: string;
      snapshot: VideoSnapshot;
      nowMs: number;
    };

export type PlaybackSessionEffect =
  | { type: 'probeRecoverySources'; probe: RecoveryProbe }
  | {
      type: 'startupBudgetExhausted';
      sourceKey: string | null;
      attemptId: number | null;
    }
  | { type: 'startupSourceTimeout'; sourceKey: string; attemptId: number }
  | {
      type: 'switchSource';
      sourceKey: string;
      source: SearchResult;
      episodeIndex: number;
      resumeTime: number | null;
      reason: 'auto-recovery' | 'source-timeout';
    }
  | {
      type: 'sameSourceRecover';
      stage: 'R1' | 'R2';
      action: SameSourceRecoverAction;
      targetTime: number | null;
      reason: string;
    }
  | {
      type: 'applyRecoveryResume';
      resumeTime: number;
    }
  | {
      type: 'skipAdWindow';
      targetTime: number;
      windowKey: string;
      reason: 'hls-ad-window';
      platform: 'apple-hlsjs' | 'hlsjs';
    }
  | {
      type: 'showAdSkipUndo';
      windowKey: string;
      restoreTimeSeconds: number;
      dismissAfterMs: number;
    }
  | {
      type: 'showAutoSourceSwitchUndo';
      previousSourceKey: string;
      currentSourceKey: string;
      dismissAfterMs: number;
    }
  | {
      type: 'restoreAutoSourceSwitch';
      sourceKey: string;
      resumeTime: number | null;
    }
  | {
      type: 'showInPlayerFailure';
      reason: 'recovery-exhausted' | 'source-unavailable-paused';
      actions: Array<'retry' | 'switch-source' | 'leave'>;
    }
  | {
      type: 'restoreAdSkipWindow';
      targetTime: number;
      windowKey: string;
    }
  | {
      type: 'cancelAdSkip';
      windowKey: string;
      reason:
        | 'user-paused'
        | 'seeking'
        | 'user-switch'
        | 'recovery-in-flight'
        | 'resume-pending';
    }
  | {
      type: 'saveProgress';
      reason: PlayRecordSaveReason;
      /** Episode to seal when saving before an advance; omit = current. */
      episodeIndex?: number;
      /** Ended→next completion semantics for the sealed episode. */
      completed?: boolean;
    }
  | {
      type: 'emitDebugEvent';
      eventType: string;
      message: string;
      details?: Record<string, unknown>;
    };

export interface PlaybackSessionResult {
  state: PlaybackSessionState;
  effects: PlaybackSessionEffect[];
}
