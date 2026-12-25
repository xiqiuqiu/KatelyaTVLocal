import type {
  PlaybackSessionEffect,
  PlaybackSessionState,
  VideoSnapshot,
} from './types';

export const STARTUP_BUDGET_MS = 30_000;
/**
 * Per-source startup timeout tuned to 8s so up to 2 blind switches (0->8->16s)
 * plus a 3rd source timeout (24s) still leaves ~6s inside the 30s startup
 * budget for `probeRecoverySources` to validate and switch to a working line.
 */
export const STARTUP_SOURCE_TIMEOUT_MS = 8_000;
const RESUME_FRAGMENT_PROGRESS_FRESH_MS = 1200;
const RESUME_FRAGMENT_STARTUP_GRACE_MS = 2000;

export interface StartupResumeProgress {
  attemptId: number;
  sourceKey: string;
  lastProgressAtMs: number;
  /** 预览构建可覆盖已发布的两秒上限。 */
  extraWaitMs?: number;
}

export interface StartupBudgetState {
  status:
    | 'active'
    | 'waiting-choice'
    | 'selecting-source'
    | 'succeeded'
    | 'cancelled';
  mode: 'play' | 'sources-only';
  activeWaitMs: number;
  lastTickMs: number;
  hidden: boolean;
  paused: boolean;
  autoplayBlocked: boolean;
  sourceWaitMs: number;
  sourceAttemptId: number | null;
  sourceKey: string | null;
  sourceClockRunning: boolean;
  failedSourceKeys: Set<string>;
  interruptedSourceKey: string | null;
}

export type StartupBudgetEvent =
  | {
      type: 'startup.started';
      nowMs: number;
      startedAtMs?: number;
      hidden?: boolean;
    }
  | {
      type: 'startup.activity';
      nowMs: number;
      hidden?: boolean;
      paused?: boolean;
      autoplayBlocked?: boolean;
    }
  | { type: 'startup.tick'; nowMs: number; snapshot?: VideoSnapshot }
  | { type: 'startup.frame'; nowMs: number; attemptId: number }
  | { type: 'startup.retry'; nowMs: number; mode?: StartupBudgetState['mode'] }
  | { type: 'startup.chooseSource'; nowMs: number }
  | { type: 'startup.sourcesReady'; nowMs: number }
  | { type: 'startup.cancel'; nowMs: number }
  | {
      type: 'startup.sourceFailed';
      attemptId: number;
      sourceKey: string;
      nowMs?: number;
    };

export function isStartupWorkAllowed(
  state: Pick<PlaybackSessionState, 'startup'>
): boolean {
  const startup = state.startup;
  return (
    !startup ||
    startup.status === 'succeeded' ||
    (startup.status === 'active' &&
      startup.mode === 'play' &&
      !startup.hidden &&
      !startup.paused &&
      !startup.autoplayBlocked &&
      startup.activeWaitMs < STARTUP_BUDGET_MS)
  );
}

function advanceClock(
  startup: StartupBudgetState,
  nowMs: number
): StartupBudgetState {
  const elapsed = Math.max(0, nowMs - startup.lastTickMs);
  const runs =
    startup.status === 'active' &&
    !startup.hidden &&
    !startup.paused &&
    !startup.autoplayBlocked;
  return {
    ...startup,
    lastTickMs: Math.max(startup.lastTickMs, nowMs),
    activeWaitMs: startup.activeWaitMs + (runs ? elapsed : 0),
    sourceWaitMs:
      startup.sourceWaitMs + (runs && startup.sourceClockRunning ? elapsed : 0),
  };
}

function newRound(
  nowMs: number,
  hidden: boolean,
  mode: StartupBudgetState['mode'],
  failedSourceKeys = new Set<string>()
): StartupBudgetState {
  return {
    status: 'active',
    mode,
    activeWaitMs: 0,
    lastTickMs: nowMs,
    hidden,
    paused: false,
    autoplayBlocked: false,
    sourceWaitMs: 0,
    sourceAttemptId: null,
    sourceKey: null,
    sourceClockRunning: false,
    failedSourceKeys,
    interruptedSourceKey: null,
  };
}

export function getStartupSourceTimeoutMs(
  startup: StartupBudgetState,
  resumeProgress?: StartupResumeProgress
): number {
  if (
    startup.status !== 'active' ||
    !startup.sourceClockRunning ||
    startup.hidden ||
    startup.paused ||
    startup.autoplayBlocked ||
    startup.sourceWaitMs < STARTUP_SOURCE_TIMEOUT_MS ||
    !resumeProgress ||
    resumeProgress.attemptId !== startup.sourceAttemptId ||
    resumeProgress.sourceKey !== startup.sourceKey
  )
    return STARTUP_SOURCE_TIMEOUT_MS;

  const freshnessRemaining =
    resumeProgress.lastProgressAtMs +
    RESUME_FRAGMENT_PROGRESS_FRESH_MS -
    startup.lastTickMs;
  if (freshnessRemaining <= 0) return STARTUP_SOURCE_TIMEOUT_MS;

  return Math.min(
    STARTUP_SOURCE_TIMEOUT_MS +
      (resumeProgress.extraWaitMs ?? RESUME_FRAGMENT_STARTUP_GRACE_MS),
    startup.sourceWaitMs + freshnessRemaining
  );
}

function expire(
  startup: StartupBudgetState,
  resumeProgress?: StartupResumeProgress
): {
  startup: StartupBudgetState;
  effects: PlaybackSessionEffect[];
} {
  if (startup.status !== 'active') return { startup, effects: [] };
  if (startup.activeWaitMs >= STARTUP_BUDGET_MS) {
    const interruptedSourceKey =
      startup.sourceKey && !startup.failedSourceKeys.has(startup.sourceKey)
        ? startup.sourceKey
        : null;
    return {
      startup: {
        ...startup,
        status: 'waiting-choice',
        activeWaitMs: STARTUP_BUDGET_MS,
        sourceClockRunning: false,
        interruptedSourceKey,
      },
      effects: [
        {
          type: 'startupBudgetExhausted',
          sourceKey: interruptedSourceKey,
          attemptId: startup.sourceAttemptId,
        },
      ],
    };
  }
  const sourceTimeoutMs = getStartupSourceTimeoutMs(startup, resumeProgress);
  if (
    startup.sourceClockRunning &&
    startup.sourceWaitMs >= sourceTimeoutMs &&
    startup.sourceAttemptId !== null &&
    startup.sourceKey
  ) {
    return {
      startup: {
        ...startup,
        sourceClockRunning: false,
        sourceWaitMs: sourceTimeoutMs,
      },
      effects: [
        {
          type: 'startupSourceTimeout',
          attemptId: startup.sourceAttemptId,
          sourceKey: startup.sourceKey,
        },
      ],
    };
  }
  return { startup, effects: [] };
}

/** All nowMs values here use the same monotonic clock; recovery keeps its wall clock. */
export function reduceStartupBudget(
  current: StartupBudgetState | null,
  event: StartupBudgetEvent,
  resumeProgress?: StartupResumeProgress
): { startup: StartupBudgetState | null; effects: PlaybackSessionEffect[] } {
  if (event.type === 'startup.started') {
    const startup = newRound(event.nowMs, Boolean(event.hidden), 'play');
    startup.activeWaitMs = event.hidden
      ? 0
      : Math.max(0, event.nowMs - (event.startedAtMs ?? event.nowMs));
    return expire(startup);
  }
  if (!current) return { startup: current, effects: [] };
  if (event.type === 'startup.retry') {
    return {
      startup: newRound(
        event.nowMs,
        current.hidden,
        event.mode || 'play',
        current.failedSourceKeys
      ),
      effects: [],
    };
  }
  let startup =
    event.nowMs === undefined ? current : advanceClock(current, event.nowMs);
  switch (event.type) {
    case 'startup.cancel':
      return {
        startup: { ...startup, status: 'cancelled', sourceClockRunning: false },
        effects: [],
      };
    case 'startup.chooseSource':
      return {
        startup: {
          ...startup,
          status: 'selecting-source',
          sourceClockRunning: false,
        },
        effects: [],
      };
    case 'startup.sourcesReady':
      if (startup.activeWaitMs >= STARTUP_BUDGET_MS) return expire(startup);
      if (startup.status === 'active' && startup.mode === 'sources-only') {
        return {
          startup: {
            ...startup,
            status: 'selecting-source',
            sourceClockRunning: false,
          },
          effects: [],
        };
      }
      return { startup, effects: [] };
    case 'startup.frame':
      if (
        current.status !== 'active' ||
        current.mode !== 'play' ||
        current.hidden ||
        current.paused ||
        current.autoplayBlocked ||
        current.sourceAttemptId !== event.attemptId
      ) {
        return expire(startup, resumeProgress);
      }
      if (startup.activeWaitMs <= STARTUP_BUDGET_MS) {
        return {
          startup: {
            ...startup,
            status: 'succeeded',
            sourceClockRunning: false,
            failedSourceKeys: new Set(
              Array.from(startup.failedSourceKeys).filter(
                (key) => key !== startup.sourceKey
              )
            ),
          },
          effects: [],
        };
      }
      return expire(startup, resumeProgress);
    case 'startup.sourceFailed':
      if (startup.activeWaitMs >= STARTUP_BUDGET_MS) return expire(startup);
      if (
        startup.status === 'active' &&
        startup.sourceAttemptId === event.attemptId &&
        startup.sourceKey === event.sourceKey
      ) {
        startup = {
          ...startup,
          sourceClockRunning: false,
          failedSourceKeys: new Set(
            Array.from(startup.failedSourceKeys).concat(event.sourceKey)
          ),
        };
      }
      return expire(startup);
    case 'startup.activity': {
      const expired = expire(startup, resumeProgress);
      return {
        startup: {
          ...expired.startup,
          hidden: event.hidden ?? startup.hidden,
          paused: event.paused ?? startup.paused,
          autoplayBlocked: event.autoplayBlocked ?? startup.autoplayBlocked,
        },
        effects: expired.effects,
      };
    }
    case 'startup.tick':
      return expire(startup, resumeProgress);
  }
}
