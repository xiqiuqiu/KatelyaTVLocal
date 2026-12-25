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
 * least 1.5x the video bitrate, active fragment XHR has 0 bytes received
 * (hung segment TTFB), R2 has not been tried yet, and rebuffer count <= 1,
 * defer low-buffer starvation past 6000ms up to this cap so R2 can rescue the
 * single hung segment instead of firing a premature R3 switch.
 */
export const STARVATION_THROUGHPUT_GATE_MIN_RATIO = 1.5;
export const STARVATION_THROUGHPUT_DEFER_MAX_MS = 12_000;
export const STARVATION_THROUGHPUT_MAX_REBUFFERS = 1;

// Longer gaps evade the burst window. Count only substantial waits here.
const LONG_WAIT_MS = 1_000;
const LONG_WAIT_WINDOW_MS = 60_000;
const LONG_WAIT_THRESHOLD = 4;

export interface StarvationThroughputGateInput {
  /** Recent completed fragment throughput in bits/sec (from `frag.stats`). */
  recentFragmentBitrateBps?: number | null;
  /** Current rendition / video bitrate in bits/sec. */
  videoBitrateBps?: number | null;
  /** True when an active fragment request is in flight with 0 bytes received. */
  activeFragZeroBytes?: boolean;
  /** True once R2 forward escape has been attempted in this Stall Episode. */
  r2AttemptedInEpisode?: boolean;
  /** Optional upper cap (ms) while deferring for a hung segment. Defaults to 12000ms. */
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
}

export function createPlaybackStarvationState(): PlaybackStarvationState {
  return {
    runwayStarvingSinceMs: null,
    rebufferStartedAtMs: null,
    rebufferStartedAtTime: null,
    playbackRate: null,
    rebufferTimesMs: [],
    longWaitTimesMs: [],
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

export interface StarvationSampleResult {
  state: PlaybackStarvationState;
  /** Current source cannot keep realtime playback; switch immediately. */
  starved: boolean;
  reason: 'low-buffer' | 'burst' | 'repeated-long-waits' | null;
  /** True when low-buffer starvation past 6000ms was deferred by throughput gate. */
  deferredByThroughputGate?: boolean;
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

  const runwayStarvingSinceMs =
    input.forwardBufferSeconds <= STARVATION_RUNWAY_SECONDS
      ? state.runwayStarvingSinceMs ?? input.nowMs
      : null;
  const elapsedRunwayMs =
    runwayStarvingSinceMs != null ? input.nowMs - runwayStarvingSinceMs : 0;

  const gate = input.throughputGate;
  const recentBitrate = gate?.recentFragmentBitrateBps ?? null;
  const videoBitrate = gate?.videoBitrateBps ?? null;
  const hasHealthyPriorThroughput =
    recentBitrate != null &&
    videoBitrate != null &&
    Number.isFinite(recentBitrate) &&
    Number.isFinite(videoBitrate) &&
    videoBitrate > 0 &&
    recentBitrate >= videoBitrate * STARVATION_THROUGHPUT_GATE_MIN_RATIO;
  const maxDeferMs =
    gate?.maxDeferMs != null && Number.isFinite(gate.maxDeferMs)
      ? Math.max(STARVATION_SUSTAIN_MS, gate.maxDeferMs)
      : STARVATION_THROUGHPUT_DEFER_MAX_MS;
  const canDeferHungSegment =
    Boolean(gate) &&
    hasHealthyPriorThroughput &&
    Boolean(gate?.activeFragZeroBytes) &&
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
  let reason: StarvationSampleResult['reason'] = null;
  if (runwayStarved) reason = 'low-buffer';
  else if (rebufferTimesMs.length >= STARVATION_REBUFFER_THRESHOLD)
    reason = 'burst';
  else if (longWaitTimesMs.length >= LONG_WAIT_THRESHOLD)
    reason = 'repeated-long-waits';

  return {
    state: {
      runwayStarvingSinceMs,
      rebufferStartedAtMs,
      rebufferStartedAtTime,
      playbackRate,
      rebufferTimesMs,
      longWaitTimesMs,
    },
    starved: reason !== null,
    reason,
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
