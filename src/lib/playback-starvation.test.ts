import {
  CHRONIC_STUTTER_NETWORK_SLOW_COOLDOWN_MS,
  CHRONIC_STUTTER_NETWORK_SLOW_MESSAGE,
  CHRONIC_STUTTER_WINDOW_MS,
  createPlaybackStarvationState,
  evaluateChronicStutterSwitchCandidate,
  getForwardBufferSeconds,
  resetPlaybackStarvationForR2Seek,
  resetPlaybackStarvationForVisibilityHidden,
  samplePlaybackStarvation,
  STARVATION_REBUFFER_THRESHOLD,
  STARVATION_SUSTAIN_MS,
  STARVATION_THROUGHPUT_DEFER_MAX_MS,
} from './playback-starvation';

describe('playback starvation', () => {
  it('does not switch on a single short buffer dip', () => {
    const first = samplePlaybackStarvation(createPlaybackStarvationState(), {
      nowMs: 1_000,
      currentTime: 120,
      forwardBufferSeconds: 0.4,
    });
    const recovered = samplePlaybackStarvation(first.state, {
      nowMs: 1_000 + STARVATION_SUSTAIN_MS - 1,
      currentTime: 122,
      forwardBufferSeconds: 8,
    });

    expect(first.starved).toBe(false);
    expect(recovered.starved).toBe(false);
    expect(recovered.state.runwayStarvingSinceMs).toBeNull();
  });

  it('switches when low buffer and slow progress persist through the sustain window', () => {
    let state = createPlaybackStarvationState();
    const start = 5_000;
    let starved = false;

    for (let elapsed = 0; elapsed <= STARVATION_SUSTAIN_MS; elapsed += 1_000) {
      const sample = samplePlaybackStarvation(state, {
        nowMs: start + elapsed,
        currentTime: 120 + elapsed / 10_000,
        forwardBufferSeconds: 0.5,
      });
      state = sample.state;
      starved = sample.starved;
    }

    expect(starved).toBe(true);
  });

  it('switches after repeated short rebuffers even if the playhead creeps', () => {
    let state = createPlaybackStarvationState();
    let starved = false;

    for (let index = 0; index < STARVATION_REBUFFER_THRESHOLD; index += 1) {
      const waiting = samplePlaybackStarvation(state, {
        nowMs: 10_000 + index * 4_000,
        currentTime: 30 + index,
        forwardBufferSeconds: 0,
      });
      const playing = samplePlaybackStarvation(waiting.state, {
        nowMs: 10_000 + index * 4_000 + 800,
        currentTime: 30.1 + index,
        forwardBufferSeconds: 6,
      });
      state = playing.state;
      starved = playing.starved;
    }

    expect(starved).toBe(true);
  });

  it('does not count a sub-notice wait or a pause as a rebuffer', () => {
    const waiting = samplePlaybackStarvation(createPlaybackStarvationState(), {
      nowMs: 1_000,
      currentTime: 40,
      forwardBufferSeconds: 0,
    });
    const blip = samplePlaybackStarvation(waiting.state, {
      nowMs: 1_200,
      currentTime: 40.1,
      forwardBufferSeconds: 5,
    });
    const paused = samplePlaybackStarvation(blip.state, {
      nowMs: 2_000,
      currentTime: 40.1,
      forwardBufferSeconds: 0,
      paused: true,
    });

    expect(blip.state.rebufferTimesMs).toEqual([]);
    expect(paused.starved).toBe(false);
    expect(paused.state.runwayStarvingSinceMs).toBeNull();
  });

  it('drops rebuffers that fall outside the window', () => {
    let state = createPlaybackStarvationState();

    for (let index = 0; index < 2; index += 1) {
      const waiting = samplePlaybackStarvation(state, {
        nowMs: index * 1_000,
        currentTime: index,
        forwardBufferSeconds: 0,
      });
      state = samplePlaybackStarvation(waiting.state, {
        nowMs: index * 1_000 + 500,
        currentTime: index + 0.1,
        forwardBufferSeconds: 4,
      }).state;
    }
    expect(state.rebufferTimesMs).toHaveLength(2);

    const later = samplePlaybackStarvation(state, {
      nowMs: 30_000,
      currentTime: 20,
      forwardBufferSeconds: 0,
    });
    const resumed = samplePlaybackStarvation(later.state, {
      nowMs: 30_800,
      currentTime: 20.1,
      forwardBufferSeconds: 4,
    });

    expect(resumed.starved).toBe(false);
  });

  it('measures only media buffered ahead of the playhead', () => {
    expect(
      getForwardBufferSeconds(10, [
        { start: 0, end: 9 },
        { start: 10, end: 13.5 },
      ])
    ).toBeCloseTo(3.5);
    expect(getForwardBufferSeconds(10, [{ start: 12, end: 14 }])).toBeCloseTo(
      0
    );
  });

  it('does not switch during smooth playback with repeated low-buffer dips', () => {
    let state = createPlaybackStarvationState();

    for (let elapsed = 0; elapsed <= 12_000; elapsed += 250) {
      const result = samplePlaybackStarvation(state, {
        nowMs: elapsed,
        currentTime: 100 + elapsed / 1000,
        forwardBufferSeconds: elapsed % 4000 < 1000 ? 1.5 : 4,
      });
      state = result.state;
      expect(result.starved).toBe(false);
    }
    expect(state.rebufferTimesMs).toEqual([]);
  });

  it('does not switch when a small buffer sustains realtime playback', () => {
    let state = createPlaybackStarvationState();

    for (let elapsed = 0; elapsed <= 12_000; elapsed += 250) {
      const result = samplePlaybackStarvation(state, {
        nowMs: elapsed,
        currentTime: 100 + elapsed / 1000,
        forwardBufferSeconds: 1.5,
      });
      state = result.state;
      expect(result.starved).toBe(false);
    }
  });

  it('does not count a future range beyond a buffer gap as playable runway', () => {
    expect(
      getForwardBufferSeconds(100, [
        { start: 90, end: 100.5 },
        { start: 110, end: 140 },
      ])
    ).toBe(0.5);
    expect(getForwardBufferSeconds(100, [{ start: 110, end: 140 }])).toBe(0);
    expect(getForwardBufferSeconds(100, [{ start: 90, end: 100 }])).toBe(0);
    expect(getForwardBufferSeconds(100, [])).toBe(0);
  });

  it.each([0.5, 2])('respects smooth playback at %sx speed', (playbackRate) => {
    let state = createPlaybackStarvationState();

    for (let elapsed = 0; elapsed <= 12_000; elapsed += 250) {
      const result = samplePlaybackStarvation(state, {
        nowMs: elapsed,
        currentTime: 100 + (elapsed / 1000) * playbackRate,
        forwardBufferSeconds: elapsed % 4000 < 1000 ? 1.5 : 4,
        playbackRate,
      });
      state = result.state;
      expect(result.starved).toBe(false);
    }
    expect(state.rebufferTimesMs).toEqual([]);
  });

  it('starts a fresh progress comparison when playback speed changes', () => {
    const slow = samplePlaybackStarvation(createPlaybackStarvationState(), {
      nowMs: 0,
      currentTime: 100,
      forwardBufferSeconds: 1.5,
      playbackRate: 0.5,
    });
    const changed = samplePlaybackStarvation(slow.state, {
      nowMs: 5000,
      currentTime: 102.5,
      forwardBufferSeconds: 1.5,
      playbackRate: 2,
    });
    const playing = samplePlaybackStarvation(changed.state, {
      nowMs: 11_000,
      currentTime: 114.5,
      forwardBufferSeconds: 1.5,
      playbackRate: 2,
    });
    expect(changed.starved).toBe(false);
    expect(playing.starved).toBe(false);
  });

  it.each(['paused', 'seeking', 'ended'] as const)(
    'discards previous waits and restarts the clock after %s',
    (flag) => {
      let state = createPlaybackStarvationState();
      for (let index = 0; index < 2; index += 1) {
        state = samplePlaybackStarvation(state, {
          nowMs: index * 2000,
          currentTime: 100 + index,
          forwardBufferSeconds: 0,
        }).state;
        state = samplePlaybackStarvation(state, {
          nowMs: index * 2000 + 800,
          currentTime: 100.1 + index,
          forwardBufferSeconds: 4,
        }).state;
      }
      expect(state.rebufferTimesMs).toHaveLength(2);

      const interrupted = samplePlaybackStarvation(state, {
        nowMs: 4000,
        currentTime: 101.1,
        forwardBufferSeconds: 0,
        [flag]: true,
      });
      const resumed = samplePlaybackStarvation(interrupted.state, {
        nowMs: 12_000,
        currentTime: 101.1,
        forwardBufferSeconds: 0,
      });
      const recovered = samplePlaybackStarvation(resumed.state, {
        nowMs: 12_800,
        currentTime: 101.2,
        forwardBufferSeconds: 4,
      });

      expect(interrupted.starved).toBe(false);
      expect(resumed.starved).toBe(false);
      expect(recovered.starved).toBe(false);
      expect(recovered.state.rebufferTimesMs).toHaveLength(1);
    }
  );

  describe('Exp 1B throughput-gated starvation', () => {
    it('defers low-buffer starvation past 6000ms up to upper cap for a single hung segment on a fast source', () => {
      let state = createPlaybackStarvationState();
      const gate = {
        recentFragmentBitrateBps: 4_000_000,
        videoBitrateBps: 2_000_000, // 2.0x >= 1.5x
        activeFragZeroBytes: true,
        r2AttemptedInEpisode: false,
      };

      // At 0ms -> start starving runway
      state = samplePlaybackStarvation(state, {
        nowMs: 10_000,
        currentTime: 60,
        forwardBufferSeconds: 0.1,
        throughputGate: gate,
      }).state;

      // At +7000ms (> 6000ms, < 12000ms cap) -> deferred so R2 can rescue
      const deferred = samplePlaybackStarvation(state, {
        nowMs: 17_000,
        currentTime: 60,
        forwardBufferSeconds: 0,
        throughputGate: gate,
      });
      expect(deferred.starved).toBe(false);
      expect(deferred.deferredByThroughputGate).toBe(true);

      // At +12000ms (upper cap reached) -> starves cleanly
      const capped = samplePlaybackStarvation(deferred.state, {
        nowMs: 10_000 + STARVATION_THROUGHPUT_DEFER_MAX_MS,
        currentTime: 60,
        forwardBufferSeconds: 0,
        throughputGate: gate,
      });
      expect(capped.starved).toBe(true);
      expect(capped.reason).toBe('low-buffer');
    });

    it('preserves 6000ms R3 on chronic slow sources (< 1.5x bitrate) or after R2 attempted or >1 rebuffer', () => {
      // Chronic slow source: throughput 1.0x < 1.5x
      const start = samplePlaybackStarvation(createPlaybackStarvationState(), {
        nowMs: 1_000,
        currentTime: 60,
        forwardBufferSeconds: 0.1,
        throughputGate: {
          recentFragmentBitrateBps: 2_000_000,
          videoBitrateBps: 2_000_000,
          activeFragZeroBytes: true,
          r2AttemptedInEpisode: false,
        },
      }).state;
      const slow = samplePlaybackStarvation(start, {
        nowMs: 1_000 + STARVATION_SUSTAIN_MS,
        currentTime: 60,
        forwardBufferSeconds: 0,
        throughputGate: {
          recentFragmentBitrateBps: 2_000_000,
          videoBitrateBps: 2_000_000,
          activeFragZeroBytes: true,
          r2AttemptedInEpisode: false,
        },
      });
      expect(slow.starved).toBe(true);
      expect(slow.reason).toBe('low-buffer');

      // Already attempted R2 -> does not defer
      const afterR2 = samplePlaybackStarvation(start, {
        nowMs: 1_000 + STARVATION_SUSTAIN_MS,
        currentTime: 60,
        forwardBufferSeconds: 0,
        throughputGate: {
          recentFragmentBitrateBps: 4_000_000,
          videoBitrateBps: 2_000_000,
          activeFragZeroBytes: true,
          r2AttemptedInEpisode: true,
        },
      });
      expect(afterR2.starved).toBe(true);

      // More than 1 prior rebuffer -> does not defer
      const multiRebuffer = samplePlaybackStarvation(
        {
          ...start,
          rebufferTimesMs: [500, 900],
        },
        {
          nowMs: 1_000 + STARVATION_SUSTAIN_MS,
          currentTime: 60,
          forwardBufferSeconds: 0,
          throughputGate: {
            recentFragmentBitrateBps: 4_000_000,
            videoBitrateBps: 2_000_000,
            activeFragZeroBytes: true,
            r2AttemptedInEpisode: false,
          },
        }
      );
      expect(multiRebuffer.starved).toBe(true);
    });

    it('provides a clean reset helper for R2 seek initiation', () => {
      const reset = resetPlaybackStarvationForR2Seek();
      expect(reset).toEqual(createPlaybackStarvationState());
    });
  });

  describe('P1 chronic sub-realtime stutter detection & Decision 1A gate', () => {
    it('detects real b5351051 5s-play / 3.3s-stall cadence via chronic-rebuffer-ratio even without bitrate metadata', () => {
      let state = createPlaybackStarvationState();
      const baseNowMs = 1_700_000_000_000;
      let playhead = 290;
      let firstTrigger: ReturnType<typeof samplePlaybackStarvation> | null =
        null;
      let firstTriggerElapsedSec: number | null = null;

      // Cycle: 5.0s play + 3.3s waiting stall (8.3s period).
      // Neither 6s low-buffer, 3/20s burst, nor 4/60s long-wait fires before chronic-rebuffer-ratio.
      const cycleMs = 8_300;
      const playMs = 5_000;
      for (let elapsedMs = 0; elapsedMs <= 60_000; elapsedMs += 250) {
        const posInCycle = elapsedMs % cycleMs;
        const isWaiting = posInCycle >= playMs;
        if (!isWaiting) playhead += 0.25;

        const res = samplePlaybackStarvation(state, {
          nowMs: baseNowMs + elapsedMs,
          currentTime: playhead,
          forwardBufferSeconds: isWaiting ? 0.1 : 2.6,
          isWaiting,
        });
        state = res.state;

        if (res.starved) {
          firstTrigger = res;
          firstTriggerElapsedSec = elapsedMs / 1000;
          break;
        }
      }

      expect(firstTrigger).not.toBeNull();
      expect(firstTrigger?.reason).toBe('chronic-rebuffer-ratio');
      expect(firstTrigger?.isChronicStutter).toBe(true);
      // 2 completed 3.3s stalls (6.6s) + ongoing 3rd stall (>=1.0s) = 7.6s / 45s = 16.9% >= 12% around ~22.6s
      expect(firstTriggerElapsedSec).toBeGreaterThanOrEqual(20);
      expect(firstTriggerElapsedSec).toBeLessThan(30);
    });

    it('detects steady 0.75x sub-realtime throttle via chronic-sub-realtime with EWMA throughput', () => {
      let state = createPlaybackStarvationState();
      const baseNowMs = 1_700_000_000_000;
      const videoBitrateBps = 2_890_000;
      // Realistic 6s HLS segments at 0.75x throughput (2.15 Mbps vs 2.89 Mbps):
      // each segment takes ~8.07s to download, causing ~2.07s stalls every ~8s
      // while resetting forwardBuffer > 2s on each segment completion so 6s
      // low-buffer, 3/20s burst, and 4/60s long-wait do not trigger first.
      const segDurSec = 6.0;
      const throughputMbps = 2.15;

      let playhead = 0;
      let bufferEnd = 12.0;
      let segInFlightRemBits = 0;
      let segInFlightStartMs = 0;
      let recentFragmentBitrateBps = videoBitrateBps * 1.5;
      let inWaiting = false;
      let triggered: ReturnType<typeof samplePlaybackStarvation> | null = null;

      for (let elapsedMs = 250; elapsedMs <= 180_000; elapsedMs += 250) {
        const fwdBuf = Math.max(0, bufferEnd - playhead);
        if (fwdBuf < 30) {
          if (segInFlightRemBits <= 0) {
            segInFlightRemBits = videoBitrateBps * segDurSec;
            segInFlightStartMs = elapsedMs;
          }
          segInFlightRemBits -= throughputMbps * 1e6 * 0.25;
          if (segInFlightRemBits <= 0) {
            bufferEnd += segDurSec;
            const dlSec = Math.max(
              0.05,
              (elapsedMs - segInFlightStartMs) / 1000
            );
            recentFragmentBitrateBps = (videoBitrateBps * segDurSec) / dlSec;
            segInFlightRemBits = 0;
          }
        }

        const curBuf = Math.max(0, bufferEnd - playhead);
        if (!inWaiting) {
          if (curBuf <= 0.05) inWaiting = true;
          else playhead += 0.25;
        } else if (curBuf >= 2.2) {
          inWaiting = false;
          playhead += 0.25;
        }

        const res = samplePlaybackStarvation(state, {
          nowMs: baseNowMs + elapsedMs,
          currentTime: playhead,
          forwardBufferSeconds: Math.max(0, bufferEnd - playhead),
          isWaiting: inWaiting,
          throughputGate: {
            recentFragmentBitrateBps,
            videoBitrateBps,
          },
        });
        state = res.state;

        if (res.starved) {
          triggered = res;
          break;
        }
      }

      expect(triggered).not.toBeNull();
      expect(triggered?.reason).toBe('chronic-sub-realtime');
      expect(triggered?.isChronicStutter).toBe(true);
      expect(triggered?.ewmaFragmentBitrateBps).not.toBeNull();
      expect(
        (triggered?.ewmaFragmentBitrateBps ?? Infinity) / videoBitrateBps
      ).toBeLessThan(0.92);
    });

    it('infers waiting from low buffer + hasRebuffered when isWaiting is omitted', () => {
      let state = createPlaybackStarvationState();
      const baseNowMs = 100_000;
      let playhead = 50;
      let triggered: ReturnType<typeof samplePlaybackStarvation> | null = null;

      // Two 2.5s stalls 12s apart with sub-realtime throughput and NO explicit isWaiting flag
      for (let elapsedMs = 0; elapsedMs <= 30_000; elapsedMs += 250) {
        const stalling =
          (elapsedMs >= 5_000 && elapsedMs < 7_500) ||
          (elapsedMs >= 19_500 && elapsedMs < 22_000);
        if (!stalling) playhead += 0.25;

        const res = samplePlaybackStarvation(state, {
          nowMs: baseNowMs + elapsedMs,
          currentTime: playhead,
          forwardBufferSeconds: stalling ? 0.1 : 3.5,
          throughputGate: {
            recentFragmentBitrateBps: 2_000_000,
            videoBitrateBps: 2_890_000,
          },
        });
        state = res.state;

        if (res.starved) {
          triggered = res;
          break;
        }
      }

      expect(triggered).not.toBeNull();
      expect(triggered?.reason).toBe('chronic-sub-realtime');
      expect(triggered?.isChronicStutter).toBe(true);
    });

    it('does not false-trigger on a healthy stream with 1 single-segment 3.5s glitch or 2 spaced 2.5s glitches', () => {
      const videoBitrateBps = 2_890_000;
      const healthyThroughputBps = 12_000_000;

      // Scenario A: 1 single 3.5s glitch
      let stateSingle = createPlaybackStarvationState();
      let playheadA = 0;
      for (let elapsedMs = 0; elapsedMs <= 120_000; elapsedMs += 250) {
        const isWaiting = elapsedMs >= 30_000 && elapsedMs < 33_500;
        if (!isWaiting) playheadA += 0.25;
        const res = samplePlaybackStarvation(stateSingle, {
          nowMs: 10_000 + elapsedMs,
          currentTime: playheadA,
          forwardBufferSeconds: isWaiting ? 0.1 : 12,
          isWaiting,
          throughputGate: {
            recentFragmentBitrateBps: healthyThroughputBps,
            videoBitrateBps,
          },
        });
        stateSingle = res.state;
        expect(res.starved).toBe(false);
      }

      // Scenario B: 2 spaced 2.5s glitches (90s apart)
      let stateSpaced = createPlaybackStarvationState();
      let playheadB = 0;
      for (let elapsedMs = 0; elapsedMs <= 180_000; elapsedMs += 250) {
        const isWaiting =
          (elapsedMs >= 30_000 && elapsedMs < 32_500) ||
          (elapsedMs >= 120_000 && elapsedMs < 122_500);
        if (!isWaiting) playheadB += 0.25;
        const res = samplePlaybackStarvation(stateSpaced, {
          nowMs: 10_000 + elapsedMs,
          currentTime: playheadB,
          forwardBufferSeconds: isWaiting ? 0.1 : 12,
          isWaiting,
          throughputGate: {
            recentFragmentBitrateBps: healthyThroughputBps,
            videoBitrateBps,
          },
        });
        stateSpaced = res.state;
        expect(res.starved).toBe(false);
      }
    });

    it('preserves rolling 120s chronic history and EWMA across resetPlaybackStarvationForVisibilityHidden', () => {
      let state = createPlaybackStarvationState();
      const t0 = 500_000;

      // Record an old stall at t0 + 5s..8s (will expire once we pass t0 + 130s)
      state = samplePlaybackStarvation(state, {
        nowMs: t0 + 5_000,
        currentTime: 10,
        forwardBufferSeconds: 0.1,
        isWaiting: true,
        throughputGate: {
          recentFragmentBitrateBps: 2_100_000,
          videoBitrateBps: 2_890_000,
        },
      }).state;
      state = samplePlaybackStarvation(state, {
        nowMs: t0 + 8_000,
        currentTime: 10.1,
        forwardBufferSeconds: 3,
        isWaiting: false,
        throughputGate: {
          recentFragmentBitrateBps: 2_100_000,
          videoBitrateBps: 2_890_000,
        },
      }).state;

      // Record a recent stall at t0 + 100s..103s and enter an active wait at t0 + 125s
      // (both stalls are still within 120s at t0 + 125s)
      state = samplePlaybackStarvation(state, {
        nowMs: t0 + 100_000,
        currentTime: 90,
        forwardBufferSeconds: 0.1,
        isWaiting: true,
        throughputGate: {
          recentFragmentBitrateBps: 2_000_000,
          videoBitrateBps: 2_890_000,
        },
      }).state;
      state = samplePlaybackStarvation(state, {
        nowMs: t0 + 103_000,
        currentTime: 90.1,
        forwardBufferSeconds: 3,
        isWaiting: false,
        throughputGate: {
          recentFragmentBitrateBps: 2_000_000,
          videoBitrateBps: 2_890_000,
        },
      }).state;
      state = samplePlaybackStarvation(state, {
        nowMs: t0 + 125_000,
        currentTime: 112,
        forwardBufferSeconds: 0.2,
        isWaiting: true,
        throughputGate: {
          recentFragmentBitrateBps: 2_000_000,
          videoBitrateBps: 2_890_000,
        },
      }).state;

      expect(state.runwayStarvingSinceMs).toBe(t0 + 125_000);
      expect(state.rebufferStartedAtMs).toBe(t0 + 125_000);
      expect(state.activeChronicWaitStartMs).toBe(t0 + 125_000);
      expect(state.chronicWaitIntervals).toHaveLength(2);
      const ewmaBeforeHidden = state.ewmaFragmentBitrateBps;
      expect(ewmaBeforeHidden).not.toBeNull();

      // Tab goes hidden at t0 + 135s (> 120s after the first stall ended at t0 + 8s)
      const hidden = resetPlaybackStarvationForVisibilityHidden(
        state,
        t0 + 135_000
      );

      // Active stall clocks cleared
      expect(hidden.runwayStarvingSinceMs).toBeNull();
      expect(hidden.rebufferStartedAtMs).toBeNull();
      expect(hidden.rebufferStartedAtTime).toBeNull();
      expect(hidden.activeChronicWaitStartMs).toBeNull();

      // Recent wait inside 120s window and EWMA preserved; expired wait pruned
      expect(hidden.chronicWaitIntervals).toEqual([
        { startMs: t0 + 100_000, endMs: t0 + 103_000, durMs: 3_000 },
      ]);
      expect(hidden.ewmaFragmentBitrateBps).toBe(ewmaBeforeHidden);
      expect(hidden.chronicWindowStartedAtMs).toBe(t0 + 5_000);
      expect(
        t0 + 135_000 - (hidden.chronicWaitIntervals?.[0]?.endMs ?? 0)
      ).toBeLessThanOrEqual(CHRONIC_STUTTER_WINDOW_MS);

      // After returning, one more >=1s stall triggers chronic-sub-realtime immediately
      // because prior stall + low EWMA survived the brief hidden glance.
      const waitResume = samplePlaybackStarvation(hidden, {
        nowMs: t0 + 140_000,
        currentTime: 118,
        forwardBufferSeconds: 0.1,
        isWaiting: true,
        throughputGate: {
          recentFragmentBitrateBps: 2_000_000,
          videoBitrateBps: 2_890_000,
        },
      });
      expect(waitResume.starved).toBe(false);

      const secondStallConfirmed = samplePlaybackStarvation(waitResume.state, {
        nowMs: t0 + 141_200,
        currentTime: 118,
        forwardBufferSeconds: 0.1,
        isWaiting: true,
        throughputGate: {
          recentFragmentBitrateBps: 2_000_000,
          videoBitrateBps: 2_890_000,
        },
      });
      expect(secondStallConfirmed.starved).toBe(true);
      expect(secondStallConfirmed.reason).toBe('chronic-sub-realtime');
      expect(secondStallConfirmed.isChronicStutter).toBe(true);
    });

    it('enforces Decision 1A candidate headroom gate against anti-ping-pong', () => {
      expect(CHRONIC_STUTTER_NETWORK_SLOW_COOLDOWN_MS).toBe(60_000);
      expect(CHRONIC_STUTTER_NETWORK_SLOW_MESSAGE).toBe(
        '当前网络较慢，已为你保持当前线路'
      );

      // All-sources-slow: 2.0 Mbps current vs 2.1 Mbps candidate -> rejected
      expect(
        evaluateChronicStutterSwitchCandidate({
          candidateThroughputBps: 2_100_000,
          currentThroughputBps: 2_000_000,
          videoBitrateBps: 2_890_000,
        })
      ).toEqual({ accepted: false, reason: 'all-sources-slow' });

      // Even without videoBitrateBps, 2.1 Mbps < 1.35 * 2.0 Mbps (2.7 Mbps) -> rejected
      expect(
        evaluateChronicStutterSwitchCandidate({
          candidateThroughputBps: 2_100_000,
          currentThroughputBps: 2_000_000,
          videoBitrateBps: null,
        })
      ).toEqual({ accepted: false, reason: 'all-sources-slow' });

      // Fast alternate: 2.0 Mbps current vs 15 Mbps candidate -> accepted
      expect(
        evaluateChronicStutterSwitchCandidate({
          candidateThroughputBps: 15_000_000,
          currentThroughputBps: 2_000_000,
          videoBitrateBps: 2_890_000,
        })
      ).toEqual({ accepted: true, reason: 'faster-candidate' });

      // Beats 1.35x current (2.7M) but below 1.3x video bitrate (3.757M) -> rejected
      expect(
        evaluateChronicStutterSwitchCandidate({
          candidateThroughputBps: 3_500_000,
          currentThroughputBps: 2_000_000,
          videoBitrateBps: 2_890_000,
        })
      ).toEqual({ accepted: false, reason: 'all-sources-slow' });

      // Beats 1.3x video bitrate (3.757M) but below 1.35x current (4.725M) -> rejected
      expect(
        evaluateChronicStutterSwitchCandidate({
          candidateThroughputBps: 4_000_000,
          currentThroughputBps: 3_500_000,
          videoBitrateBps: 2_890_000,
        })
      ).toEqual({ accepted: false, reason: 'all-sources-slow' });

      // Unknown / invalid candidate throughput -> unknown-throughput
      expect(
        evaluateChronicStutterSwitchCandidate({
          candidateThroughputBps: null,
          currentThroughputBps: 2_000_000,
          videoBitrateBps: 2_890_000,
        })
      ).toEqual({ accepted: false, reason: 'unknown-throughput' });
      expect(
        evaluateChronicStutterSwitchCandidate({
          candidateThroughputBps: 0,
          currentThroughputBps: 2_000_000,
          videoBitrateBps: 2_890_000,
        })
      ).toEqual({ accepted: false, reason: 'unknown-throughput' });
      expect(
        evaluateChronicStutterSwitchCandidate({
          candidateThroughputBps: Number.NaN,
          currentThroughputBps: 2_000_000,
          videoBitrateBps: 2_890_000,
        })
      ).toEqual({ accepted: false, reason: 'unknown-throughput' });

      // Valid positive candidate with no baseline bitrate/current throughput -> accepted
      expect(
        evaluateChronicStutterSwitchCandidate({
          candidateThroughputBps: 5_000_000,
          currentThroughputBps: null,
          videoBitrateBps: null,
        })
      ).toEqual({ accepted: true, reason: 'faster-candidate' });
    });
  });
});
