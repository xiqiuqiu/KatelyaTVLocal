import type {
  PlaybackQoeAttribution,
  PlaybackQoeRecord,
} from './playback-quality';

const WATCH_WINDOW_MS = 5 * 60_000;
const RECOVERY_LIMIT_MS = 30_000;
const RECOVERY_PROGRESS_MS = 3_000;
export const SOURCE_FAULT_CLEAN_WATCH_MS = 15_000;
export const PLAYBACK_INTERRUPTION_MS = 1_000;

export const playbackQoeMessages = {
  'qoe.uninterrupted': '前台连续观看达标',
  'qoe.interrupted': '观看期间发生中断',
  'qoe.recovered': '故障恢复成功',
  'qoe.recovery-failed': '故障恢复失败',
  'qoe.attributed': '切源归因已更新',
} as const;

type QoeEvent = keyof typeof playbackQoeMessages;

export interface PlaybackQoeStartInput {
  sessionId: string;
  testSession: boolean;
  sourceKey?: string | null;
}

interface PriorTroubledVisit {
  visit: number;
  seq: number;
  sourceKey: string;
  uninterrupted: boolean | null;
  recovered: number;
  failed: number;
}

function normalizeSourceKey(sourceKey?: string | null): string | null {
  if (typeof sourceKey !== 'string') return null;
  const trimmed = sourceKey.trim();
  return trimmed ? trimmed.slice(0, 512) : null;
}

/** Passive post-startup observations. The player still owns all recovery decisions. */
export function createPlaybackQoeObserver(
  publish: (record: PlaybackQoeRecord, event: QoeEvent) => void,
  now = () => performance.now()
) {
  let session: Pick<PlaybackQoeRecord, 'sessionId' | 'testSession'> | null =
    null;
  let onBannerWatched: (() => void) | undefined;
  let bannerWatchMs = 0;
  let visit = 0;
  let seq = 0;
  let watchedMs = 0;
  let uninterrupted: boolean | null = null;
  let recovered = 0;
  let failed = 0;
  let currentSourceKey: string | null = null;
  let currentAttribution: PlaybackQoeAttribution | null = null;
  let priorTroubledVisit: PriorTroubledVisit | null = null;
  let last: { at: number; position: number } | null = null;
  let recoveryProgressMs = 0;
  let deadline: ReturnType<typeof setTimeout> | null = null;
  let hasPlayed = false;

  const report = (event: QoeEvent) => {
    if (!session) return;
    publish(
      {
        ...session,
        rowKind: 'qoe',
        visit,
        seq: ++seq,
        uninterrupted,
        recovered,
        failed,
        ...(currentSourceKey ? { sourceKey: currentSourceKey } : {}),
        ...(currentAttribution ? { attribution: currentAttribution } : {}),
      },
      event
    );
  };

  const emitPriorAttribution = (
    prior: PriorTroubledVisit,
    attribution: Exclude<PlaybackQoeAttribution, 'single'>
  ) => {
    if (!session) return;
    publish(
      {
        ...session,
        rowKind: 'qoe',
        visit: prior.visit,
        seq: ++prior.seq,
        uninterrupted: prior.uninterrupted,
        recovered: prior.recovered,
        failed: prior.failed,
        sourceKey: prior.sourceKey,
        attribution,
      },
      'qoe.attributed'
    );
  };

  const resetProgress = () => {
    last = null;
    recoveryProgressMs = 0;
  };

  const settleRecovery = (success: boolean | null) => {
    if (deadline === null) return;
    clearTimeout(deadline);
    deadline = null;
    recoveryProgressMs = 0;
    if (success === null) return;
    if (success) recovered++;
    else {
      failed++;
      hasPlayed = false;
    }
    report(success ? 'qoe.recovered' : 'qoe.recovery-failed');
  };

  const boundary = () => {
    resetProgress();
    settleRecovery(false);
  };

  const resetVisitState = () => {
    visit++;
    seq = watchedMs = recovered = failed = 0;
    uninterrupted = null;
    currentAttribution = null;
    hasPlayed = false;
  };

  const nextEpisode = (sourceKey?: string | null) => {
    boundary();
    priorTroubledVisit = null;
    resetVisitState();
    if (sourceKey !== undefined) {
      currentSourceKey = normalizeSourceKey(sourceKey);
    }
  };

  const setSource = (sourceKey: string | null) => {
    const nextSourceKey = normalizeSourceKey(sourceKey);
    if (!session) {
      currentSourceKey = nextSourceKey;
      return;
    }
    if (nextSourceKey === currentSourceKey) return;
    if (currentSourceKey === null && seq === 0 && !hasPlayed) {
      currentSourceKey = nextSourceKey;
      return;
    }

    boundary();

    const wasTroubled = Boolean(
      currentSourceKey &&
        (uninterrupted === false || recovered > 0 || failed > 0)
    );
    if (
      wasTroubled &&
      currentSourceKey &&
      (currentAttribution === null || currentAttribution === 'single')
    ) {
      priorTroubledVisit = {
        visit,
        seq,
        sourceKey: currentSourceKey,
        uninterrupted,
        recovered,
        failed,
      };
    } else if (!wasTroubled) {
      priorTroubledVisit = null;
    }

    resetVisitState();
    currentSourceKey = nextSourceKey;
  };

  return {
    start(input: PlaybackQoeStartInput, onWatched?: () => void) {
      settleRecovery(false);
      session = {
        sessionId: input.sessionId,
        testSession: input.testSession,
      };
      onBannerWatched = onWatched;
      bannerWatchMs = 0;
      visit = 0;
      priorTroubledVisit = null;
      currentSourceKey = normalizeSourceKey(input.sourceKey);
      nextEpisode();
    },
    setSource,
    nextEpisode,
    boundary,
    resetProgress,
    suspend() {
      resetProgress();
      settleRecovery(null);
    },
    finish() {
      boundary();
      priorTroubledVisit = null;
      currentSourceKey = null;
      currentAttribution = null;
      session = null;
    },
    interrupt() {
      if (!session || !hasPlayed) return;
      resetProgress();
      if (deadline !== null) return;
      if (uninterrupted === null) uninterrupted = false;
      if (
        priorTroubledVisit &&
        currentSourceKey &&
        currentSourceKey !== priorTroubledVisit.sourceKey
      ) {
        const prior = priorTroubledVisit;
        priorTroubledVisit = null;
        emitPriorAttribution(prior, 'network_suspect');
        currentAttribution = 'network_suspect';
      } else if (currentAttribution === null && currentSourceKey) {
        currentAttribution = 'single';
      }
      report('qoe.interrupted');
      deadline = setTimeout(() => settleRecovery(false), RECOVERY_LIMIT_MS);
    },
    progress(position: number, rate: number) {
      if (!session || rate <= 0) return false;
      const at = now();
      const previous = last;
      if (previous && at <= previous.at) return false;
      last = { at, position };
      if (!previous) return false;
      const elapsed = at - previous.at;
      const advanced = ((position - previous.position) / rate) * 1000;
      if (elapsed > 2000 || advanced > elapsed + 500) {
        recoveryProgressMs = 0;
        return false;
      }
      if (advanced <= 0) return false;
      hasPlayed = true;
      const playedMs = Math.min(elapsed, advanced);
      if (onBannerWatched) {
        bannerWatchMs += playedMs;
        if (bannerWatchMs >= WATCH_WINDOW_MS) {
          onBannerWatched();
          onBannerWatched = undefined;
        }
      }
      if (uninterrupted === null) {
        watchedMs += playedMs;
        if (
          priorTroubledVisit &&
          currentSourceKey &&
          currentSourceKey !== priorTroubledVisit.sourceKey &&
          watchedMs >= SOURCE_FAULT_CLEAN_WATCH_MS
        ) {
          const prior = priorTroubledVisit;
          priorTroubledVisit = null;
          emitPriorAttribution(prior, 'source_fault');
        }
        if (watchedMs >= WATCH_WINDOW_MS) {
          uninterrupted = true;
          report('qoe.uninterrupted');
        }
      }
      if (deadline !== null) {
        recoveryProgressMs += playedMs;
        if (recoveryProgressMs >= RECOVERY_PROGRESS_MS) settleRecovery(true);
      }
      return true;
    },
  };
}
