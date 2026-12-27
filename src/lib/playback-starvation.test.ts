import {
  CHRONIC_STUTTER_NETWORK_SLOW_COOLDOWN_MS,
  CHRONIC_STUTTER_NETWORK_SLOW_MESSAGE,
  CHRONIC_STUTTER_WINDOW_MS,
  createEmpiricalVideoBitrateState,
  createPlaybackStarvationState,
  EMPIRICAL_BITRATE_MAX_BPS,
  EMPIRICAL_BITRATE_MIN_BPS,
  EMPIRICAL_BITRATE_MIN_BYTES,
  EMPIRICAL_BITRATE_MIN_DURATION_SECONDS,
  EMPIRICAL_BITRATE_MIN_SAMPLES,
  EMPIRICAL_BITRATE_WINDOW_SIZE,
  evaluateChronicStutterSwitchCandidate,
  getEmpiricalVideoBitrateBps,
  getForwardBufferSeconds,
  recordEmpiricalVideoBitrateSample,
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

    it('does not snap back from 12s to 6s when activeFragZeroBytes flips false while activeFragInFlight stays true', () => {
      let state = createPlaybackStarvationState();
      const baseGate = {
        recentFragmentBitrateBps: 4_500_000,
        videoBitrateBps: 2_500_000, // 1.8x >= 1.5x
        r2AttemptedInEpisode: false,
      };

      // t = 0s: runway enters starvation while waiting on slow TTFB (0 bytes received)
      state = samplePlaybackStarvation(state, {
        nowMs: 10_000,
        currentTime: 60,
        forwardBufferSeconds: 0.1,
        throughputGate: {
          ...baseGate,
          activeFragZeroBytes: true,
          activeFragInFlight: true,
        },
      }).state;

      // t = 6.5s: TTFB resolves and body begins streaming -> activeFragZeroBytes flips false,
      // while activeFragInFlight remains true. Must stay deferred instead of snapping back to 6s.
      const streamingAt6500 = samplePlaybackStarvation(state, {
        nowMs: 16_500,
        currentTime: 60,
        forwardBufferSeconds: 0,
        throughputGate: {
          ...baseGate,
          activeFragZeroBytes: false,
          activeFragInFlight: true,
        },
      });
      expect(streamingAt6500.starved).toBe(false);
      expect(streamingAt6500.deferredByThroughputGate).toBe(true);

      // t = 7.0s: still streaming body -> still deferred
      const streamingAt7000 = samplePlaybackStarvation(streamingAt6500.state, {
        nowMs: 17_000,
        currentTime: 60,
        forwardBufferSeconds: 0,
        throughputGate: {
          ...baseGate,
          activeFragZeroBytes: false,
          activeFragInFlight: true,
        },
      });
      expect(streamingAt7000.starved).toBe(false);
      expect(streamingAt7000.deferredByThroughputGate).toBe(true);

      // t = 8.5s: segment completes and rebuilds forward buffer -> no premature starvation-switch
      const completedAt8500 = samplePlaybackStarvation(streamingAt7000.state, {
        nowMs: 18_500,
        currentTime: 60.2,
        forwardBufferSeconds: 6.0,
        throughputGate: {
          ...baseGate,
          activeFragZeroBytes: false,
          activeFragInFlight: false,
        },
      });
      expect(completedAt8500.starved).toBe(false);
      expect(completedAt8500.reason).toBeNull();
      expect(completedAt8500.state.runwayStarvingSinceMs).toBeNull();
    });

    it('still fires low-buffer at 12.0s cap if an in-flight streaming segment never completes', () => {
      let state = createPlaybackStarvationState();
      const baseGate = {
        recentFragmentBitrateBps: 4_500_000,
        videoBitrateBps: 2_500_000,
        r2AttemptedInEpisode: false,
        maxDeferMs: 20_000, // must still remain capped at 12,000ms
      };

      state = samplePlaybackStarvation(state, {
        nowMs: 20_000,
        currentTime: 120,
        forwardBufferSeconds: 0.1,
        throughputGate: {
          ...baseGate,
          activeFragZeroBytes: true,
          activeFragInFlight: true,
        },
      }).state;

      // Body starts streaming at +6.5s, stays in flight past 11.5s
      const at11500 = samplePlaybackStarvation(state, {
        nowMs: 31_500,
        currentTime: 120,
        forwardBufferSeconds: 0,
        throughputGate: {
          ...baseGate,
          activeFragZeroBytes: false,
          activeFragInFlight: true,
        },
      });
      expect(at11500.starved).toBe(false);
      expect(at11500.deferredByThroughputGate).toBe(true);

      // At +12.0s cap -> starves with low-buffer even though fragment is still in flight
      const at12000 = samplePlaybackStarvation(at11500.state, {
        nowMs: 20_000 + STARVATION_THROUGHPUT_DEFER_MAX_MS,
        currentTime: 120,
        forwardBufferSeconds: 0,
        throughputGate: {
          ...baseGate,
          activeFragZeroBytes: false,
          activeFragInFlight: true,
        },
      });
      expect(at12000.starved).toBe(true);
      expect(at12000.reason).toBe('low-buffer');
    });

    it('still enforces 6000ms R3 when activeFragInFlight is false/omitted or R2 attempted or >1 rebuffer', () => {
      const start = samplePlaybackStarvation(createPlaybackStarvationState(), {
        nowMs: 1_000,
        currentTime: 60,
        forwardBufferSeconds: 0.1,
        throughputGate: {
          recentFragmentBitrateBps: 4_500_000,
          videoBitrateBps: 2_500_000,
          activeFragZeroBytes: false,
          activeFragInFlight: false,
          r2AttemptedInEpisode: false,
        },
      }).state;

      const noInFlight = samplePlaybackStarvation(start, {
        nowMs: 1_000 + STARVATION_SUSTAIN_MS,
        currentTime: 60,
        forwardBufferSeconds: 0,
        throughputGate: {
          recentFragmentBitrateBps: 4_500_000,
          videoBitrateBps: 2_500_000,
          activeFragZeroBytes: false,
          activeFragInFlight: false,
          r2AttemptedInEpisode: false,
        },
      });
      expect(noInFlight.starved).toBe(true);
      expect(noInFlight.reason).toBe('low-buffer');

      const afterR2 = samplePlaybackStarvation(start, {
        nowMs: 1_000 + STARVATION_SUSTAIN_MS,
        currentTime: 60,
        forwardBufferSeconds: 0,
        throughputGate: {
          recentFragmentBitrateBps: 4_500_000,
          videoBitrateBps: 2_500_000,
          activeFragZeroBytes: false,
          activeFragInFlight: true,
          r2AttemptedInEpisode: true,
        },
      });
      expect(afterR2.starved).toBe(true);

      const multiRebuffer = samplePlaybackStarvation(
        { ...start, rebufferTimesMs: [500, 900] },
        {
          nowMs: 1_000 + STARVATION_SUSTAIN_MS,
          currentTime: 60,
          forwardBufferSeconds: 0,
          throughputGate: {
            recentFragmentBitrateBps: 4_500_000,
            videoBitrateBps: 2_500_000,
            activeFragZeroBytes: false,
            activeFragInFlight: true,
            r2AttemptedInEpisode: false,
          },
        }
      );
      expect(multiRebuffer.starved).toBe(true);
    });
  });

  describe('empirical video bitrate estimator for single-variant playlists', () => {
    it('exports expected constants and requires at least 2 valid samples', () => {
      expect(EMPIRICAL_BITRATE_WINDOW_SIZE).toBe(5);
      expect(EMPIRICAL_BITRATE_MIN_SAMPLES).toBe(2);
      expect(EMPIRICAL_BITRATE_MIN_DURATION_SECONDS).toBe(1);
      expect(EMPIRICAL_BITRATE_MIN_BYTES).toBe(16 * 1024);
      expect(EMPIRICAL_BITRATE_MIN_BPS).toBe(200_000);
      expect(EMPIRICAL_BITRATE_MAX_BPS).toBe(25_000_000);

      const initial = createEmpiricalVideoBitrateState();
      expect(initial.samplesBps).toEqual([]);
      expect(getEmpiricalVideoBitrateBps(initial)).toBeNull();

      const afterOne = recordEmpiricalVideoBitrateSample(initial, {
        loadedBytes: 1_500_000, // 2.0 Mbps over 6s
        durationSeconds: 6,
      });
      expect(initial.samplesBps).toEqual([]); // pure / immutable
      expect(afterOne.samplesBps).toEqual([2_000_000]);
      expect(getEmpiricalVideoBitrateBps(afterOne)).toBeNull();

      const afterTwo = recordEmpiricalVideoBitrateSample(afterOne, {
        loadedBytes: 2_250_000, // 3.0 Mbps over 6s
        durationSeconds: 6,
      });
      expect(afterTwo.samplesBps).toEqual([2_000_000, 3_000_000]);
      expect(getEmpiricalVideoBitrateBps(afterTwo)).toBe(2_500_000);
    });

    it('ignores short splice/tail segments (<1s or <16KB) and non-finite inputs', () => {
      let state = createEmpiricalVideoBitrateState();
      const invalidSamples = [
        { loadedBytes: 500_000, durationSeconds: 0.45 }, // IDR splice < 1s
        { loadedBytes: 500_000, durationSeconds: 0.99 },
        { loadedBytes: 500_000, durationSeconds: 0 },
        { loadedBytes: 500_000, durationSeconds: -2 },
        { loadedBytes: 16 * 1024 - 1, durationSeconds: 4 }, // tiny tail < 16KB
        { loadedBytes: 0, durationSeconds: 4 },
        { loadedBytes: -100_000, durationSeconds: 4 },
        { loadedBytes: Number.NaN, durationSeconds: 6 },
        { loadedBytes: 1_500_000, durationSeconds: Number.NaN },
        { loadedBytes: Number.POSITIVE_INFINITY, durationSeconds: 6 },
        { loadedBytes: 1_500_000, durationSeconds: Number.POSITIVE_INFINITY },
      ];

      for (const sample of invalidSamples) {
        state = recordEmpiricalVideoBitrateSample(state, sample);
      }

      expect(state.samplesBps).toEqual([]);
      expect(getEmpiricalVideoBitrateBps(state)).toBeNull();
    });

    it('clamps extreme bitrates to [200_000, 25_000_000] and retains a rolling window of 5', () => {
      let state = createEmpiricalVideoBitrateState();

      // Low extreme: 16KB over 10s = 13,107.2 bps -> clamped to 200,000
      state = recordEmpiricalVideoBitrateSample(state, {
        loadedBytes: 16 * 1024,
        durationSeconds: 10,
      });
      // High extreme: 40MB over 1s = 320,000,000 bps -> clamped to 25,000,000
      state = recordEmpiricalVideoBitrateSample(state, {
        loadedBytes: 40_000_000,
        durationSeconds: 1,
      });
      expect(state.samplesBps).toEqual([200_000, 25_000_000]);
      expect(getEmpiricalVideoBitrateBps(state)).toBe(12_600_000);

      // Push 5 normal 3 Mbps samples so both extremes are evicted from the 5-sample window
      for (let i = 0; i < 5; i += 1) {
        state = recordEmpiricalVideoBitrateSample(state, {
          loadedBytes: 2_250_000,
          durationSeconds: 6,
        });
      }
      expect(state.samplesBps).toHaveLength(5);
      expect(getEmpiricalVideoBitrateBps(state)).toBe(3_000_000);
    });

    it('stays within ~5% on VBR quiet->action bursts with a 0.45s IDR splice', () => {
      const nominalBps = 3_000_000;
      let state = createEmpiricalVideoBitrateState();

      const segments: Array<{ loadedBytes: number; durationSeconds: number }> =
        [
          // Quiet intro segments (~2.85–3.00 Mbps)
          { loadedBytes: (2_850_000 * 6) / 8, durationSeconds: 6 },
          { loadedBytes: (2_950_000 * 6) / 8, durationSeconds: 6 },
          // 0.45s IDR splice (huge instantaneous 12 Mbps bitrate) -> must be ignored
          { loadedBytes: (12_000_000 * 0.45) / 8, durationSeconds: 0.45 },
          // Nominal segment (3.00 Mbps)
          { loadedBytes: (3_000_000 * 6) / 8, durationSeconds: 6 },
          // Action burst segments (4.60 Mbps, 4.90 Mbps)
          { loadedBytes: (4_600_000 * 6) / 8, durationSeconds: 6 },
          { loadedBytes: (4_900_000 * 6) / 8, durationSeconds: 6 },
          // Returns to near nominal (3.10 Mbps) -> window holds [2.95M, 3.00M, 4.60M, 4.90M, 3.10M]
          { loadedBytes: (3_100_000 * 6) / 8, durationSeconds: 6 },
        ];

      for (const seg of segments) {
        state = recordEmpiricalVideoBitrateSample(state, seg);
      }

      const estimated = getEmpiricalVideoBitrateBps(state);
      expect(estimated).not.toBeNull();
      // Sorted window: [2.95M, 3.00M, 3.10M, 4.60M, 4.90M] -> median 3.10M (+3.33%)
      expect(Math.abs((estimated ?? 0) - nominalBps) / nominalBps).toBeLessThan(
        0.05
      );
    });

    it('detects chronic-sub-realtime on a single-variant 0.65x slow CDN using empirical bitrate', () => {
      let starvationState = createPlaybackStarvationState();
      let empiricalState = createEmpiricalVideoBitrateState();
      const baseNowMs = 1_700_000_000_000;

      // Single-variant playlist: manifest/level video bitrate is missing (0/null),
      // actual stream is ~3.0 Mbps VBR 6s segments, CDN serves at 0.65x (1.95 Mbps).
      const segmentBitratesBps = [
        2_950_000, 3_050_000, 2_900_000, 3_100_000, 3_000_000,
      ];
      const segDurSec = 6.0;
      const cdnThroughputBps = 1_950_000; // 0.65x of 3.0 Mbps

      let segIndex = 0;
      let playhead = 0;
      let bufferEnd = 12.0; // 2 segments buffered at startup
      // Seed startup completed segments into empirical estimator (as real FRAG_LOADED does)
      for (let i = 0; i < 2; i += 1) {
        const bps = segmentBitratesBps[segIndex % segmentBitratesBps.length];
        segIndex += 1;
        empiricalState = recordEmpiricalVideoBitrateSample(empiricalState, {
          loadedBytes: (bps * segDurSec) / 8,
          durationSeconds: segDurSec,
        });
      }

      let segInFlightRemBits = 0;
      let segInFlightTotalBytes = 0;
      let segInFlightStartMs = 0;
      let recentFragmentBitrateBps: number | null = cdnThroughputBps;
      let inWaiting = false;
      let triggered: ReturnType<typeof samplePlaybackStarvation> | null = null;

      for (let elapsedMs = 250; elapsedMs <= 120_000; elapsedMs += 250) {
        const fwdBuf = Math.max(0, bufferEnd - playhead);
        if (fwdBuf < 30) {
          if (segInFlightRemBits <= 0) {
            const segBps =
              segmentBitratesBps[segIndex % segmentBitratesBps.length];
            segIndex += 1;
            segInFlightRemBits = segBps * segDurSec;
            segInFlightTotalBytes = segInFlightRemBits / 8;
            segInFlightStartMs = elapsedMs;
          }
          segInFlightRemBits -= cdnThroughputBps * 0.25;
          if (segInFlightRemBits <= 0) {
            bufferEnd += segDurSec;
            const dlSec = Math.max(
              0.05,
              (elapsedMs - segInFlightStartMs) / 1000
            );
            recentFragmentBitrateBps = (segInFlightTotalBytes * 8) / dlSec;
            empiricalState = recordEmpiricalVideoBitrateSample(empiricalState, {
              loadedBytes: segInFlightTotalBytes,
              durationSeconds: segDurSec,
            });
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

        const empiricalVideoBitrateBps =
          getEmpiricalVideoBitrateBps(empiricalState);
        const res = samplePlaybackStarvation(starvationState, {
          nowMs: baseNowMs + elapsedMs,
          currentTime: playhead,
          forwardBufferSeconds: Math.max(0, bufferEnd - playhead),
          isWaiting: inWaiting,
          throughputGate: {
            recentFragmentBitrateBps,
            videoBitrateBps: empiricalVideoBitrateBps,
          },
        });
        starvationState = res.state;

        if (res.starved) {
          triggered = res;
          break;
        }
      }

      expect(triggered).not.toBeNull();
      expect(triggered?.reason).toBe('chronic-sub-realtime');
      expect(triggered?.isChronicStutter).toBe(true);
      const finalEmpiricalBps = getEmpiricalVideoBitrateBps(empiricalState);
      expect(finalEmpiricalBps).not.toBeNull();
      expect(
        (triggered?.ewmaFragmentBitrateBps ?? Infinity) /
          (finalEmpiricalBps ?? 1)
      ).toBeLessThan(0.92);
    });

    it('produces 0 false alarms on a healthy single-variant 1.6x VBR CDN', () => {
      let starvationState = createPlaybackStarvationState();
      let empiricalState = createEmpiricalVideoBitrateState();
      const baseNowMs = 1_700_000_000_000;

      // VBR 3.0 Mbps average with quiet scenes, action bursts, and an occasional 0.45s IDR splice
      const vbrSegments: Array<{ bps: number; durSec: number }> = [
        { bps: 2_600_000, durSec: 6.0 },
        { bps: 2_900_000, durSec: 6.0 },
        { bps: 11_000_000, durSec: 0.45 }, // short splice ignored
        { bps: 4_500_000, durSec: 6.0 }, // action burst
        { bps: 3_100_000, durSec: 6.0 },
        { bps: 2_800_000, durSec: 6.0 },
        { bps: 4_200_000, durSec: 6.0 },
        { bps: 3_000_000, durSec: 6.0 },
      ];
      const cdnThroughputBps = 4_800_000; // 1.6x of 3.0 Mbps nominal

      let segIndex = 0;
      let playhead = 0;
      let bufferEnd = 12.0;
      let segInFlightRemBits = 0;
      let segInFlightTotalBytes = 0;
      let segInFlightDurSec = 0;
      let segInFlightStartMs = 0;
      let recentFragmentBitrateBps: number | null = cdnThroughputBps;
      let inWaiting = false;

      for (let elapsedMs = 250; elapsedMs <= 180_000; elapsedMs += 250) {
        const fwdBuf = Math.max(0, bufferEnd - playhead);
        if (fwdBuf < 30) {
          if (segInFlightRemBits <= 0) {
            const seg = vbrSegments[segIndex % vbrSegments.length];
            segIndex += 1;
            segInFlightDurSec = seg.durSec;
            segInFlightRemBits = seg.bps * seg.durSec;
            segInFlightTotalBytes = segInFlightRemBits / 8;
            segInFlightStartMs = elapsedMs;
          }
          segInFlightRemBits -= cdnThroughputBps * 0.25;
          if (segInFlightRemBits <= 0) {
            bufferEnd += segInFlightDurSec;
            const dlSec = Math.max(
              0.05,
              (elapsedMs - segInFlightStartMs) / 1000
            );
            recentFragmentBitrateBps = (segInFlightTotalBytes * 8) / dlSec;
            empiricalState = recordEmpiricalVideoBitrateSample(empiricalState, {
              loadedBytes: segInFlightTotalBytes,
              durationSeconds: segInFlightDurSec,
            });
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

        const res = samplePlaybackStarvation(starvationState, {
          nowMs: baseNowMs + elapsedMs,
          currentTime: playhead,
          forwardBufferSeconds: Math.max(0, bufferEnd - playhead),
          isWaiting: inWaiting,
          throughputGate: {
            recentFragmentBitrateBps,
            videoBitrateBps: getEmpiricalVideoBitrateBps(empiricalState),
          },
        });
        starvationState = res.state;
        expect(res.starved).toBe(false);
      }

      expect(getEmpiricalVideoBitrateBps(empiricalState)).not.toBeNull();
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
