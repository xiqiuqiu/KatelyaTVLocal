/**
 * "Fed too slowly" is not a hard stall. The playhead may still creep, which
 * resets the waiting timer, while forward buffer never rebuilds. This tracker
 * turns that pattern into one immediate source-switch signal.
 *
 * Hard stalls, fatal HLS errors, and startup timeouts stay on the R ladder.
 */

/** Forward buffer at or below this counts as an empty runway. */
export const STARVATION_RUNWAY_SECONDS = 2;
/**
 * Runway must stay empty this long before a switch. One buffer dip during a
 * seek or a quality change is not enough.
 */
export const STARVATION_SUSTAIN_MS = 6000;
/** Rebuffers inside one window. A single waiting blip does not switch. */
export const STARVATION_REBUFFER_THRESHOLD = 3;
export const STARVATION_REBUFFER_WINDOW_MS = 20000;
/** Ignore sub-notice waits so ad-skip and gap nudges are not rebuffers. */
export const STARVATION_MIN_REBUFFER_MS = 400;
/**
 * Exp 1B throughput-gated starvation: when recent fragment throughput is at
 * least 1.5x the video bitrate, an active main-track fragment XHR is in flight
 * (either waiting for TTFB with 0 bytes received or actively streaming its
 * body), R2 has not been tried yet, and rebuffer count <= 1, defer low-buffer
 * starvation past 6000ms up to this cap so R2 or the completing download can
 * rescue the single hung/slow-TTFB segment instead of firing a premature R3
 * switch.
 */
export const STARVATION_THROUGHPUT_GATE_MIN_RATIO = 1.5;
export const STARVATION_THROUGHPUT_DEFER_MAX_MS = 12_000;
export const STARVATION_THROUGHPUT_MAX_REBUFFERS = 1;

/**
 * Rolling empirical video bitrate estimator for single-variant HLS playlists
 * where manifest/level `bitrate` metadata is 0/null (e.g. Apple CMS V10).
 * Filters out tiny tail/IDR-splice segments and takes the rolling median to
 * stay robust against VBR quiet->action bursts.
 */
export const EMPIRICAL_BITRATE_WINDOW_SIZE = 5;
export const EMPIRICAL_BITRATE_MIN_SAMPLES = 2;
export const EMPIRICAL_BITRATE_MIN_DURATION_SECONDS = 1;
export const EMPIRICAL_BITRATE_MIN_BYTES = 16 * 1024;
export const EMPIRICAL_BITRATE_MIN_BPS = 200_000;
export const EMPIRICAL_BITRATE_MAX_BPS = 25_000_000;

export interface EmpiricalVideoBitrateState {
  samplesBps: number[];
}

export interface EmpiricalVideoBitrateSampleInput {
  loadedBytes: number;
  durationSeconds: number;
}

export function createEmpiricalVideoBitrateState(): EmpiricalVideoBitrateState {
  return {
    samplesBps: [],
  };
}

export function recordEmpiricalVideoBitrateSample(
  state: EmpiricalVideoBitrateState,
  input: EmpiricalVideoBitrateSampleInput
): EmpiricalVideoBitrateState {
  const { loadedBytes, durationSeconds } = input;
  if (
    !Number.isFinite(loadedBytes) ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds < EMPIRICAL_BITRATE_MIN_DURATION_SECONDS ||
    loadedBytes < EMPIRICAL_BITRATE_MIN_BYTES
  ) {
    return state;
  }

  const rawBps = (loadedBytes * 8) / durationSeconds;
  if (!Number.isFinite(rawBps)) {
    return state;
  }

  const clampedBps = Math.min(
    EMPIRICAL_BITRATE_MAX_BPS,
    Math.max(EMPIRICAL_BITRATE_MIN_BPS, rawBps)
  );
  const samplesBps = [...state.samplesBps, clampedBps].slice(
    -EMPIRICAL_BITRATE_WINDOW_SIZE
  );

  return { samplesBps };
}

export function getEmpiricalVideoBitrateBps(
  state: EmpiricalVideoBitrateState
): number | null {
  if (state.samplesBps.length < EMPIRICAL_BITRATE_MIN_SAMPLES) {
    return null;
  }

  const sorted = [...state.samplesBps].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Longer gaps evade the burst window. Count only substantial waits here.
const LONG_WAIT_MS = 1_000;
const LONG_WAIT_WINDOW_MS = 60_000;
const LONG_WAIT_THRESHOLD = 4;

/**
 * Chronic sub-realtime stutter detection (P1): catches slow sources whose
 * throughput sits below video bitrate (e.g. 0.75x–0.90x), producing a steady
 * play-5s / stall-3s cadence that evades the 6s runway, 3/20s burst, and
 * 4/60s long-wait detectors.
 */
export const CHRONIC_STUTTER_WINDOW_MS = 120_000;
export const CHRONIC_STUTTER_MIN_OBS_WINDOW_MS = 45_000;
export const CHRONIC_STUTTER_MIN_WAIT_MS = 800;
export const CHRONIC_STUTTER_ONGOING_WAIT_MIN_MS = 1_000;
export const CHRONIC_STUTTER_REBUFFER_MIN_STALLS = 3;
export const CHRONIC_STUTTER_REBUFFER_RATIO_THRESHOLD = 0.12;
export const CHRONIC_STUTTER_SUB_REALTIME_MIN_STALLS = 2;
export const CHRONIC_STUTTER_SUB_REALTIME_MIN_WAIT_MS = 3_000;
export const CHRONIC_STUTTER_SUB_REALTIME_HEADROOM_THRESHOLD = 0.92;
export const CHRONIC_STUTTER_EWMA_ALPHA = 0.25;

/** Decision 1A anti-ping-pong cooldown when all probed sources are also slow. */
export const CHRONIC_STUTTER_NETWORK_SLOW_COOLDOWN_MS = 60_000;
export const CHRONIC_STUTTER_NETWORK_SLOW_MESSAGE =
  '当前网络较慢，已为你保持当前线路';
const CHRONIC_STUTTER_CANDIDATE_VIDEO_BITRATE_RATIO = 1.3;
const CHRONIC_STUTTER_CANDIDATE_CURRENT_THROUGHPUT_RATIO = 1.35;

export interface ChronicWaitInterval {
  startMs: number;
  endMs: number;
  durMs: number;
}

export interface ChronicStutterSwitchCandidateInput {
  candidateThroughputBps?: number | null;
  currentThroughputBps?: number | null;
  videoBitrateBps?: number | null;
}

export interface ChronicStutterSwitchCandidateResult {
  accepted: boolean;
  reason: 'faster-candidate' | 'all-sources-slow' | 'unknown-throughput';
}

export interface StarvationThroughputGateInput {
  /** Recent completed fragment throughput in bits/sec (from `frag.stats`). */
  recentFragmentBitrateBps?: number | null;
  /** Current rendition / video bitrate in bits/sec. */
  videoBitrateBps?: number | null;
  /** True when an active fragment request is in flight with 0 bytes received. */
  activeFragZeroBytes?: boolean;
  /**
   * True while an active main-track fragment XHR is in flight (either waiting
   * for TTFB or actively streaming its body).
   */
  activeFragInFlight?: boolean;
  /** True once R2 forward escape has been attempted in this Stall Episode. */
  r2AttemptedInEpisode?: boolean;
  /** Optional upper cap (ms) while deferring for a hung segment. Capped at 12000ms. */
  maxDeferMs?: number;
}

export interface StarvationSampleInput {
  nowMs: number;
  currentTime: number;
  playbackRate?: number;
  /** Seconds of media buffered ahead of the playhead. */
  forwardBufferSeconds: number;
  paused?: boolean;
  seeking?: boolean;
  ended?: boolean;
  /**
   * Explicit waiting/buffering flag from the media element. When omitted,
   * inferred from `forwardBufferSeconds <= STARVATION_RUNWAY_SECONDS && hasRebuffered`.
   */
  isWaiting?: boolean;
  /** Optional Exp 1B throughput-gating signal to avoid premature R3 on hung segments. */
  throughputGate?: StarvationThroughputGateInput;
}

export interface PlaybackStarvationState {
  runwayStarvingSinceMs: number | null;
  rebufferStartedAtMs: number | null;
  rebufferStartedAtTime: number | null;
  playbackRate: number | null;
  rebufferTimesMs: number[];
  longWaitTimesMs: number[];
  /** Rolling 120s completed wait intervals (>= 800ms) for chronic stutter detection. */
  chronicWaitIntervals?: ChronicWaitInterval[];
  /** Start timestamp of an in-progress chronic wait interval, if waiting. */
  activeChronicWaitStartMs?: number | null;
  /** Timestamp when chronic observation started on the current source attempt. */
  chronicWindowStartedAtMs?: number | null;
  /** EWMA (alpha 0.25) of recent completed fragment throughput in bits/sec. */
  ewmaFragmentBitrateBps?: number | null;
}

export function createPlaybackStarvationState(): PlaybackStarvationState {
  return {
    runwayStarvingSinceMs: null,
    rebufferStartedAtMs: null,
    rebufferStartedAtTime: null,
    playbackRate: null,
    rebufferTimesMs: [],
    longWaitTimesMs: [],
    chronicWaitIntervals: [],
    activeChronicWaitStartMs: null,
    chronicWindowStartedAtMs: null,
    ewmaFragmentBitrateBps: null,
  };
}

/**
 * Reset starvation clock cleanly when initiating an R2 escape seek so stale
 * pre-R2 `runwayStarvingSinceMs` cannot trip R3 during post-R2 buffer refill
 * (Exp 1B Caveat #3).
 */
export function resetPlaybackStarvationForR2Seek(): PlaybackStarvationState {
  return createPlaybackStarvationState();
}

/**
 * Reset active stall/wait timers on `visibilitychange` (tab hidden) while
 * preserving rolling 120s chronic wait history and EWMA fragment throughput so
 * brief tab or notification glances cannot erase chronic stutter evidence.
 */
export function resetPlaybackStarvationForVisibilityHidden(
  state: PlaybackStarvationState,
  nowMs: number
): PlaybackStarvationState {
  const chronicWaitIntervals = (state.chronicWaitIntervals ?? []).filter(
    (interval) => nowMs - interval.endMs <= CHRONIC_STUTTER_WINDOW_MS
  );
  const rebufferTimesMs = state.rebufferTimesMs.filter(
    (time) => nowMs - time <= STARVATION_REBUFFER_WINDOW_MS
  );
  const longWaitTimesMs = state.longWaitTimesMs.filter(
    (time) => nowMs - time <= LONG_WAIT_WINDOW_MS
  );
  return {
    runwayStarvingSinceMs: null,
    rebufferStartedAtMs: null,
    rebufferStartedAtTime: null,
    playbackRate: state.playbackRate,
    rebufferTimesMs,
    longWaitTimesMs,
    chronicWaitIntervals,
    activeChronicWaitStartMs: null,
    chronicWindowStartedAtMs: state.chronicWindowStartedAtMs ?? null,
    ewmaFragmentBitrateBps: state.ewmaFragmentBitrateBps ?? null,
  };
}

/**
 * Decision 1A pre-switch headroom gate: before switching away due to chronic
 * stutter, verify the probed candidate actually beats both 1.3x video bitrate
 * and 1.35x current EWMA throughput. Rejecting equally slow candidates prevents
 * ping-ponging under user-side network congestion.
 */
export function evaluateChronicStutterSwitchCandidate(
  input: ChronicStutterSwitchCandidateInput
): ChronicStutterSwitchCandidateResult {
  const { candidateThroughputBps, currentThroughputBps, videoBitrateBps } =
    input;
  if (
    candidateThroughputBps == null ||
    !Number.isFinite(candidateThroughputBps) ||
    candidateThroughputBps <= 0
  ) {
    return { accepted: false, reason: 'unknown-throughput' };
  }

  const videoFloor =
    videoBitrateBps != null &&
    Number.isFinite(videoBitrateBps) &&
    videoBitrateBps > 0
      ? videoBitrateBps * CHRONIC_STUTTER_CANDIDATE_VIDEO_BITRATE_RATIO
      : 0;
  const currentFloor =
    currentThroughputBps != null &&
    Number.isFinite(currentThroughputBps) &&
    currentThroughputBps > 0
      ? currentThroughputBps *
        CHRONIC_STUTTER_CANDIDATE_CURRENT_THROUGHPUT_RATIO
      : 0;
  const minNeeded = Math.max(videoFloor, currentFloor);

  if (minNeeded <= 0) {
    return { accepted: true, reason: 'faster-candidate' };
  }

  return candidateThroughputBps >= minNeeded
    ? { accepted: true, reason: 'faster-candidate' }
    : { accepted: false, reason: 'all-sources-slow' };
}

export interface StarvationSampleResult {
  state: PlaybackStarvationState;
  /** Current source cannot keep realtime playback; switch immediately. */
  starved: boolean;
  reason:
    | 'low-buffer'
    | 'burst'
    | 'repeated-long-waits'
    | 'chronic-rebuffer-ratio'
    | 'chronic-sub-realtime'
    | null;
  /** True when low-buffer starvation past 6000ms was deferred by throughput gate. */
  deferredByThroughputGate?: boolean;
  /** True when starvation was triggered by a chronic stutter detector. */
  isChronicStutter?: boolean;
  /** Current EWMA fragment throughput estimate in bits/sec, if available. */
  ewmaFragmentBitrateBps?: number | null;
}

export function samplePlaybackStarvation(
  state: PlaybackStarvationState,
  input: StarvationSampleInput
): StarvationSampleResult {
  const playbackRate = input.playbackRate ?? 1;
  if (input.paused || input.seeking || input.ended || playbackRate <= 0) {
    return {
      state: createPlaybackStarvationState(),
      starved: false,
      reason: null,
      isChronicStutter: false,
      ewmaFragmentBitrateBps: null,
    };
  }
  if (state.playbackRate != null && state.playbackRate !== playbackRate) {
    state = createPlaybackStarvationState();
  }

  const rebufferTimesMs = state.rebufferTimesMs.filter(
    (time) => input.nowMs - time <= STARVATION_REBUFFER_WINDOW_MS
  );
  const longWaitTimesMs = state.longWaitTimesMs.filter(
    (time) => input.nowMs - time <= LONG_WAIT_WINDOW_MS
  );
  const chronicWaitIntervals = (state.chronicWaitIntervals ?? []).filter(
    (interval) => input.nowMs - interval.endMs <= CHRONIC_STUTTER_WINDOW_MS
  );
  const chronicWindowStartedAtMs =
    state.chronicWindowStartedAtMs ?? input.nowMs;

  let rebufferStartedAtMs = state.rebufferStartedAtMs;
  let rebufferStartedAtTime = state.rebufferStartedAtTime;
  // Low buffer alone is healthy if the playhead keeps up at the chosen speed.
  const rebufferDelayMs =
    rebufferStartedAtMs != null && rebufferStartedAtTime != null
      ? input.nowMs -
        rebufferStartedAtMs -
        ((input.currentTime - rebufferStartedAtTime) / playbackRate) * 1000
      : 0;
  const hasRebuffered =
    Math.round(rebufferDelayMs) >= STARVATION_MIN_REBUFFER_MS;

  if (input.forwardBufferSeconds <= STARVATION_RUNWAY_SECONDS) {
    if (rebufferStartedAtMs == null) {
      rebufferStartedAtMs = input.nowMs;
      rebufferStartedAtTime = input.currentTime;
    }
  } else if (rebufferStartedAtMs != null) {
    if (
      hasRebuffered &&
      input.nowMs - rebufferStartedAtMs <= STARVATION_REBUFFER_WINDOW_MS
    ) {
      rebufferTimesMs.push(rebufferStartedAtMs);
    }
    if (
      Math.round(rebufferDelayMs) >= LONG_WAIT_MS &&
      input.nowMs - rebufferStartedAtMs <= LONG_WAIT_WINDOW_MS
    ) {
      longWaitTimesMs.push(rebufferStartedAtMs);
    }
    rebufferStartedAtMs = null;
    rebufferStartedAtTime = null;
  }

  const isWaiting =
    input.isWaiting !== undefined
      ? input.isWaiting
      : input.forwardBufferSeconds <= STARVATION_RUNWAY_SECONDS &&
        hasRebuffered;

  let activeChronicWaitStartMs = state.activeChronicWaitStartMs ?? null;
  if (isWaiting) {
    if (activeChronicWaitStartMs == null) {
      activeChronicWaitStartMs = input.nowMs;
    }
  } else if (activeChronicWaitStartMs != null) {
    const durMs = Math.max(0, input.nowMs - activeChronicWaitStartMs);
    if (durMs >= CHRONIC_STUTTER_MIN_WAIT_MS) {
      chronicWaitIntervals.push({
        startMs: activeChronicWaitStartMs,
        endMs: input.nowMs,
        durMs,
      });
    }
    activeChronicWaitStartMs = null;
  }

  const runwayStarvingSinceMs =
    input.forwardBufferSeconds <= STARVATION_RUNWAY_SECONDS
      ? state.runwayStarvingSinceMs ?? input.nowMs
      : null;
  const elapsedRunwayMs =
    runwayStarvingSinceMs != null ? input.nowMs - runwayStarvingSinceMs : 0;

  const gate = input.throughputGate;
  const recentBitrate = gate?.recentFragmentBitrateBps ?? null;
  const videoBitrate = gate?.videoBitrateBps ?? null;

  let ewmaFragmentBitrateBps = state.ewmaFragmentBitrateBps ?? null;
  if (
    recentBitrate != null &&
    Number.isFinite(recentBitrate) &&
    recentBitrate > 0
  ) {
    ewmaFragmentBitrateBps =
      ewmaFragmentBitrateBps == null
        ? recentBitrate
        : (1 - CHRONIC_STUTTER_EWMA_ALPHA) * ewmaFragmentBitrateBps +
          CHRONIC_STUTTER_EWMA_ALPHA * recentBitrate;
  }

  const hasHealthyPriorThroughput =
    recentBitrate != null &&
    videoBitrate != null &&
    Number.isFinite(recentBitrate) &&
    Number.isFinite(videoBitrate) &&
    videoBitrate > 0 &&
    recentBitrate >= videoBitrate * STARVATION_THROUGHPUT_GATE_MIN_RATIO;
  const maxDeferMs =
    gate?.maxDeferMs != null && Number.isFinite(gate.maxDeferMs)
      ? Math.min(
          STARVATION_THROUGHPUT_DEFER_MAX_MS,
          Math.max(STARVATION_SUSTAIN_MS, gate.maxDeferMs)
        )
      : STARVATION_THROUGHPUT_DEFER_MAX_MS;
  const canDeferHungSegment =
    Boolean(gate) &&
    hasHealthyPriorThroughput &&
    Boolean(gate?.activeFragZeroBytes || gate?.activeFragInFlight) &&
    !gate?.r2AttemptedInEpisode &&
    rebufferTimesMs.length <= STARVATION_THROUGHPUT_MAX_REBUFFERS;
  const effectiveSustainMs = canDeferHungSegment
    ? maxDeferMs
    : STARVATION_SUSTAIN_MS;
  const deferredByThroughputGate =
    canDeferHungSegment &&
    runwayStarvingSinceMs != null &&
    hasRebuffered &&
    elapsedRunwayMs >= STARVATION_SUSTAIN_MS &&
    elapsedRunwayMs < effectiveSustainMs;

  const runwayStarved =
    runwayStarvingSinceMs != null &&
    elapsedRunwayMs >= effectiveSustainMs &&
    hasRebuffered;

  const ongoingWaitMs =
    activeChronicWaitStartMs != null
      ? Math.max(0, input.nowMs - activeChronicWaitStartMs)
      : 0;
  const countOngoingWait = ongoingWaitMs >= CHRONIC_STUTTER_ONGOING_WAIT_MIN_MS;
  const totalChronicWaitMs =
    chronicWaitIntervals.reduce((acc, interval) => acc + interval.durMs, 0) +
    (countOngoingWait ? ongoingWaitMs : 0);
  const chronicStallCount =
    chronicWaitIntervals.length + (countOngoingWait ? 1 : 0);
  const chronicObsWindowMs = Math.max(
    CHRONIC_STUTTER_MIN_OBS_WINDOW_MS,
    Math.min(
      CHRONIC_STUTTER_WINDOW_MS,
      Math.max(0, input.nowMs - chronicWindowStartedAtMs)
    )
  );
  const chronicRebufferRatio = totalChronicWaitMs / chronicObsWindowMs;
  const isChronicRebufferRatio =
    chronicStallCount >= CHRONIC_STUTTER_REBUFFER_MIN_STALLS &&
    chronicRebufferRatio >= CHRONIC_STUTTER_REBUFFER_RATIO_THRESHOLD;
  const isChronicSubRealtime =
    chronicStallCount >= CHRONIC_STUTTER_SUB_REALTIME_MIN_STALLS &&
    totalChronicWaitMs >= CHRONIC_STUTTER_SUB_REALTIME_MIN_WAIT_MS &&
    videoBitrate != null &&
    Number.isFinite(videoBitrate) &&
    videoBitrate > 0 &&
    ewmaFragmentBitrateBps != null &&
    ewmaFragmentBitrateBps / videoBitrate <
      CHRONIC_STUTTER_SUB_REALTIME_HEADROOM_THRESHOLD;

  let reason: StarvationSampleResult['reason'] = null;
  if (runwayStarved) reason = 'low-buffer';
  else if (rebufferTimesMs.length >= STARVATION_REBUFFER_THRESHOLD)
    reason = 'burst';
  else if (longWaitTimesMs.length >= LONG_WAIT_THRESHOLD)
    reason = 'repeated-long-waits';
  else if (isChronicRebufferRatio) reason = 'chronic-rebuffer-ratio';
  else if (isChronicSubRealtime) reason = 'chronic-sub-realtime';

  const isChronicStutter =
    reason === 'chronic-rebuffer-ratio' || reason === 'chronic-sub-realtime';

  return {
    state: {
      runwayStarvingSinceMs,
      rebufferStartedAtMs,
      rebufferStartedAtTime,
      playbackRate,
      rebufferTimesMs,
      longWaitTimesMs,
      chronicWaitIntervals,
      activeChronicWaitStartMs,
      chronicWindowStartedAtMs,
      ewmaFragmentBitrateBps,
    },
    starved: reason !== null,
    reason,
    isChronicStutter,
    ewmaFragmentBitrateBps,
    ...(deferredByThroughputGate ? { deferredByThroughputGate: true } : {}),
  };
}

/** Continuous playable buffer from the playhead, without crossing a gap. */
export function getForwardBufferSeconds(
  currentTime: number,
  ranges: Array<{ start: number; end: number }>
): number {
  const range = ranges.find(
    ({ start, end }) => start <= currentTime && currentTime < end
  );
  return range ? range.end - currentTime : 0;
}
