import {
  type SeriesIntroOutroConfig,
  clearSeriesIntroOutroConfig,
  computeEffectiveOutroStartSec,
  evaluateOutroSkipState,
  formatSkipSeconds,
  INTRO_OUTRO_STORAGE_KEY,
  isSeekBackIntoSuppressedZone,
  MAX_INTRO_OUTRO_SECONDS,
  MAX_STORED_SERIES_CONFIGS,
  MIN_CONTENT_BODY_SECONDS,
  normalizeSeriesIntroOutroConfig,
  OUTRO_COUNTDOWN_SECONDS,
  readSeriesIntroOutroConfig,
  shouldAutoSkipIntro,
  writeSeriesIntroOutroConfig,
} from './intro-outro-skip';
import {
  computeEffectiveRemainingSeconds,
  shouldStartNextEpisodePrewarm,
} from './next-episode-prewarm';

describe('intro-outro-skip', () => {
  beforeEach(() => {
    window.localStorage.clear();
    jest.restoreAllMocks();
  });

  describe('constants', () => {
    it('exports the expected protocol constants', () => {
      expect(INTRO_OUTRO_STORAGE_KEY).toBe('katelya_intro_outro_skip_v1');
      expect(MAX_INTRO_OUTRO_SECONDS).toBe(600);
      expect(MIN_CONTENT_BODY_SECONDS).toBe(60);
      expect(OUTRO_COUNTDOWN_SECONDS).toBe(5);
      expect(MAX_STORED_SERIES_CONFIGS).toBe(200);
    });
  });

  describe('formatSkipSeconds', () => {
    it('formats non-negative seconds as M:SS', () => {
      expect(formatSkipSeconds(0)).toBe('0:00');
      expect(formatSkipSeconds(5)).toBe('0:05');
      expect(formatSkipSeconds(59)).toBe('0:59');
      expect(formatSkipSeconds(60)).toBe('1:00');
      expect(formatSkipSeconds(90)).toBe('1:30');
      expect(formatSkipSeconds(125)).toBe('2:05');
      expect(formatSkipSeconds(600)).toBe('10:00');
    });

    it('handles negative, fractional, and non-finite inputs safely', () => {
      expect(formatSkipSeconds(-10)).toBe('0:00');
      expect(formatSkipSeconds(Number.NaN)).toBe('0:00');
      expect(formatSkipSeconds(Number.POSITIVE_INFINITY)).toBe('0:00');
      expect(formatSkipSeconds(89.6)).toBe('1:30');
      expect(formatSkipSeconds(89.4)).toBe('1:29');
    });
  });

  describe('normalizeSeriesIntroOutroConfig', () => {
    it('normalizes valid configs and clamps values to integer [0, 600]', () => {
      expect(
        normalizeSeriesIntroOutroConfig({
          enabled: true,
          introSec: 90.4,
          outroSec: 120.6,
          updatedAt: 1700000000.9,
        })
      ).toEqual({
        enabled: true,
        introSec: 90,
        outroSec: 121,
        updatedAt: 1700000000,
      });

      expect(
        normalizeSeriesIntroOutroConfig({
          enabled: false,
          introSec: -15,
          outroSec: 999,
          updatedAt: -5,
        })
      ).toEqual({
        enabled: false,
        introSec: 0,
        outroSec: MAX_INTRO_OUTRO_SECONDS,
        updatedAt: 0,
      });
    });

    it('rejects malformed or incomplete raw inputs', () => {
      expect(normalizeSeriesIntroOutroConfig(null)).toBeNull();
      expect(normalizeSeriesIntroOutroConfig(undefined)).toBeNull();
      expect(normalizeSeriesIntroOutroConfig('invalid')).toBeNull();
      expect(normalizeSeriesIntroOutroConfig([])).toBeNull();
      expect(
        normalizeSeriesIntroOutroConfig({
          enabled: 'true',
          introSec: 90,
          outroSec: 120,
        })
      ).toBeNull();
      expect(
        normalizeSeriesIntroOutroConfig({
          enabled: true,
          introSec: Number.NaN,
          outroSec: 120,
        })
      ).toBeNull();
      expect(
        normalizeSeriesIntroOutroConfig({
          enabled: true,
          introSec: 90,
          outroSec: Number.POSITIVE_INFINITY,
        })
      ).toBeNull();
    });
  });

  describe('localStorage helpers', () => {
    it('reads, writes, isolates by contentKey, and clears configs', () => {
      expect(readSeriesIntroOutroConfig('series-a')).toBeNull();

      const writtenA = writeSeriesIntroOutroConfig('series-a', {
        enabled: true,
        introSec: 90.3,
        outroSec: 125.7,
        updatedAt: 1000,
      });
      expect(writtenA).toEqual({
        enabled: true,
        introSec: 90,
        outroSec: 126,
        updatedAt: 1000,
      });

      writeSeriesIntroOutroConfig('series-b', {
        enabled: false,
        introSec: 45,
        outroSec: 0,
        updatedAt: 2000,
      });

      expect(readSeriesIntroOutroConfig('series-a')).toEqual(writtenA);
      expect(readSeriesIntroOutroConfig('series-b')).toEqual({
        enabled: false,
        introSec: 45,
        outroSec: 0,
        updatedAt: 2000,
      });

      clearSeriesIntroOutroConfig('series-a');
      expect(readSeriesIntroOutroConfig('series-a')).toBeNull();
      expect(readSeriesIntroOutroConfig('series-b')).not.toBeNull();

      clearSeriesIntroOutroConfig('series-b');
      expect(window.localStorage.getItem(INTRO_OUTRO_STORAGE_KEY)).toBeNull();
    });

    it('removes key cleanly when writing disabled zeroed config', () => {
      writeSeriesIntroOutroConfig('series-a', {
        enabled: true,
        introSec: 90,
        outroSec: 120,
        updatedAt: 1000,
      });

      const cleared = writeSeriesIntroOutroConfig('series-a', {
        enabled: false,
        introSec: 0,
        outroSec: 0,
        updatedAt: 2000,
      });

      expect(cleared).toBeNull();
      expect(readSeriesIntroOutroConfig('series-a')).toBeNull();
      expect(window.localStorage.getItem(INTRO_OUTRO_STORAGE_KEY)).toBeNull();
    });

    it('clamps out-of-range values and ignores empty contentKeys', () => {
      expect(
        writeSeriesIntroOutroConfig('   ', {
          enabled: true,
          introSec: 90,
          outroSec: 120,
        })
      ).toBeNull();
      expect(readSeriesIntroOutroConfig('')).toBeNull();
      clearSeriesIntroOutroConfig('');

      const clamped = writeSeriesIntroOutroConfig('series-clamp', {
        enabled: true,
        introSec: -20,
        outroSec: 1200,
        updatedAt: 5000,
      });
      expect(clamped).toEqual({
        enabled: true,
        introSec: 0,
        outroSec: MAX_INTRO_OUTRO_SECONDS,
        updatedAt: 5000,
      });
    });

    it('prunes stored configs with LRU eviction capped at MAX_STORED_SERIES_CONFIGS', () => {
      for (let i = 1; i <= MAX_STORED_SERIES_CONFIGS + 5; i += 1) {
        writeSeriesIntroOutroConfig(`series-${i}`, {
          enabled: true,
          introSec: 60,
          outroSec: 90,
          updatedAt: i * 100,
        });
      }

      const raw = JSON.parse(
        window.localStorage.getItem(INTRO_OUTRO_STORAGE_KEY) || '{}'
      ) as Record<string, SeriesIntroOutroConfig>;

      expect(Object.keys(raw)).toHaveLength(MAX_STORED_SERIES_CONFIGS);
      expect(readSeriesIntroOutroConfig('series-1')).toBeNull();
      expect(readSeriesIntroOutroConfig('series-5')).toBeNull();
      expect(readSeriesIntroOutroConfig('series-6')).not.toBeNull();
      expect(
        readSeriesIntroOutroConfig(`series-${MAX_STORED_SERIES_CONFIGS + 5}`)
      ).not.toBeNull();

      // Re-touching series-6 with a newer timestamp preserves it over series-7
      writeSeriesIntroOutroConfig('series-6', {
        enabled: true,
        introSec: 75,
        outroSec: 90,
        updatedAt: (MAX_STORED_SERIES_CONFIGS + 10) * 100,
      });
      writeSeriesIntroOutroConfig('series-newest', {
        enabled: true,
        introSec: 80,
        outroSec: 90,
        updatedAt: (MAX_STORED_SERIES_CONFIGS + 11) * 100,
      });

      expect(readSeriesIntroOutroConfig('series-6')?.introSec).toBe(75);
      expect(readSeriesIntroOutroConfig('series-7')).toBeNull();
      expect(readSeriesIntroOutroConfig('series-newest')).not.toBeNull();
    });

    it('handles corrupted JSON and storage exceptions gracefully', () => {
      window.localStorage.setItem(INTRO_OUTRO_STORAGE_KEY, '{bad-json');
      expect(readSeriesIntroOutroConfig('series-a')).toBeNull();

      window.localStorage.setItem(INTRO_OUTRO_STORAGE_KEY, '["not-an-object"]');
      expect(readSeriesIntroOutroConfig('series-a')).toBeNull();

      jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('QuotaExceededError');
      });
      expect(
        writeSeriesIntroOutroConfig('series-a', {
          enabled: true,
          introSec: 90,
          outroSec: 120,
          updatedAt: 1000,
        })
      ).toEqual({
        enabled: true,
        introSec: 90,
        outroSec: 120,
        updatedAt: 1000,
      });

      jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('SecurityError');
      });
      expect(readSeriesIntroOutroConfig('series-a')).toBeNull();
      expect(() => clearSeriesIntroOutroConfig('series-a')).not.toThrow();
    });
  });

  describe('computeEffectiveOutroStartSec', () => {
    const baseConfig: SeriesIntroOutroConfig = {
      enabled: true,
      introSec: 90,
      outroSec: 120,
      updatedAt: 1000,
    };

    it('computes duration - outroSec for standard episodes', () => {
      expect(computeEffectiveOutroStartSec(2400, baseConfig)).toBe(2280);
    });

    it('returns undefined when disabled, missing, zero outro, or invalid duration', () => {
      expect(computeEffectiveOutroStartSec(2400, null)).toBeUndefined();
      expect(computeEffectiveOutroStartSec(2400, undefined)).toBeUndefined();
      expect(
        computeEffectiveOutroStartSec(2400, { ...baseConfig, enabled: false })
      ).toBeUndefined();
      expect(
        computeEffectiveOutroStartSec(2400, { ...baseConfig, outroSec: 0 })
      ).toBeUndefined();
      expect(computeEffectiveOutroStartSec(0, baseConfig)).toBeUndefined();
      expect(computeEffectiveOutroStartSec(-100, baseConfig)).toBeUndefined();
      expect(
        computeEffectiveOutroStartSec(Number.NaN, baseConfig)
      ).toBeUndefined();
    });

    it('guards short clips so intro + body + outro never collapse', () => {
      // introSec (90) + MIN_CONTENT_BODY_SECONDS (60) = 150
      // duration 270 - outroSec 120 = 150 -> strictly <= 150 => undefined
      expect(computeEffectiveOutroStartSec(270, baseConfig)).toBeUndefined();
      expect(computeEffectiveOutroStartSec(271, baseConfig)).toBe(151);

      // Even with introSec = 0, body must exceed MIN_CONTENT_BODY_SECONDS (60)
      const outroOnly: SeriesIntroOutroConfig = {
        enabled: true,
        introSec: 0,
        outroSec: 40,
        updatedAt: 1000,
      };
      expect(computeEffectiveOutroStartSec(100, outroOnly)).toBeUndefined();
      expect(computeEffectiveOutroStartSec(101, outroOnly)).toBe(61);
    });

    it('feeds directly into next-episode prewarm trigger before outro starts', () => {
      const duration = 2400;
      const outroStartSec = computeEffectiveOutroStartSec(duration, baseConfig);
      expect(outroStartSec).toBe(2280);

      // At 2256s, there are 24s left before outroStartSec (2280s) -> within 25s lead!
      expect(
        computeEffectiveRemainingSeconds({
          currentTime: 2256,
          duration,
          outroStartSec,
        })
      ).toBe(24);
      expect(
        shouldStartNextEpisodePrewarm({
          currentTime: 2256,
          duration,
          forwardBufferSeconds: 20,
          outroStartSec,
          isPaused: false,
          isCriticalWindowActive: false,
          hasNextEpisode: true,
        })
      ).toBe(true);

      // Without outroStartSec, 144s remain until duration -> does not trigger yet
      expect(
        shouldStartNextEpisodePrewarm({
          currentTime: 2256,
          duration,
          forwardBufferSeconds: 20,
          outroStartSec: undefined,
          isPaused: false,
          isCriticalWindowActive: false,
          hasNextEpisode: true,
        })
      ).toBe(false);
    });
  });

  describe('shouldAutoSkipIntro', () => {
    const config: SeriesIntroOutroConfig = {
      enabled: true,
      introSec: 90,
      outroSec: 120,
      updatedAt: 1000,
    };

    const baseParams = {
      isMultiEpisode: true,
      config,
      currentTime: 1.5,
      duration: 2400,
      initialResumeTime: 0,
      alreadyHandledForEpisode: false,
      userSuppressedForEpisode: false,
      isPaused: false,
      isSeeking: false,
    };

    it('triggers skip once near episode start for multi-episode series', () => {
      expect(shouldAutoSkipIntro(baseParams)).toEqual({
        shouldSkip: true,
        targetTime: 90,
      });
      expect(
        shouldAutoSkipIntro({ ...baseParams, initialResumeTime: null })
      ).toEqual({
        shouldSkip: true,
        targetTime: 90,
      });
      expect(
        shouldAutoSkipIntro({ ...baseParams, initialResumeTime: 3 })
      ).toEqual({
        shouldSkip: true,
        targetTime: 90,
      });
      expect(shouldAutoSkipIntro({ ...baseParams, currentTime: 88.9 })).toEqual(
        {
          shouldSkip: true,
          targetTime: 90,
        }
      );
    });

    it('blocks skip when disabled, movie, already handled, suppressed, paused, or seeking', () => {
      expect(
        shouldAutoSkipIntro({ ...baseParams, isMultiEpisode: false })
      ).toEqual({ shouldSkip: false, targetTime: null });
      expect(
        shouldAutoSkipIntro({
          ...baseParams,
          config: { ...config, enabled: false },
        })
      ).toEqual({ shouldSkip: false, targetTime: null });
      expect(
        shouldAutoSkipIntro({
          ...baseParams,
          config: { ...config, introSec: 0 },
        })
      ).toEqual({ shouldSkip: false, targetTime: null });
      expect(
        shouldAutoSkipIntro({ ...baseParams, alreadyHandledForEpisode: true })
      ).toEqual({ shouldSkip: false, targetTime: null });
      expect(
        shouldAutoSkipIntro({ ...baseParams, userSuppressedForEpisode: true })
      ).toEqual({ shouldSkip: false, targetTime: null });
      expect(shouldAutoSkipIntro({ ...baseParams, isPaused: true })).toEqual({
        shouldSkip: false,
        targetTime: null,
      });
      expect(shouldAutoSkipIntro({ ...baseParams, isSeeking: true })).toEqual({
        shouldSkip: false,
        targetTime: null,
      });
    });

    it('blocks skip on mid-episode resume, short duration, or near/past intro boundary', () => {
      expect(
        shouldAutoSkipIntro({ ...baseParams, initialResumeTime: 3.1 })
      ).toEqual({ shouldSkip: false, targetTime: null });
      expect(
        shouldAutoSkipIntro({ ...baseParams, initialResumeTime: 45 })
      ).toEqual({ shouldSkip: false, targetTime: null });
      expect(shouldAutoSkipIntro({ ...baseParams, duration: 150 })).toEqual({
        shouldSkip: false,
        targetTime: null,
      });
      expect(shouldAutoSkipIntro({ ...baseParams, duration: 0 })).toEqual({
        shouldSkip: false,
        targetTime: null,
      });
      expect(shouldAutoSkipIntro({ ...baseParams, currentTime: 89 })).toEqual({
        shouldSkip: false,
        targetTime: null,
      });
      expect(shouldAutoSkipIntro({ ...baseParams, currentTime: 95 })).toEqual({
        shouldSkip: false,
        targetTime: null,
      });
      expect(shouldAutoSkipIntro({ ...baseParams, currentTime: -1 })).toEqual({
        shouldSkip: false,
        targetTime: null,
      });
    });
  });

  describe('evaluateOutroSkipState', () => {
    const baseParams = {
      hasNextEpisode: true,
      outroStartSec: 2280,
      currentTime: 2280,
      duration: 2400,
      isPaused: false,
      isSeeking: false,
      userCancelledForEpisode: false,
      countdownStartedAtMs: null as number | null,
      nowMs: 10_000,
    };

    it('stays inactive on last episode, before outro, cancelled, or invalid inputs', () => {
      expect(
        evaluateOutroSkipState({ ...baseParams, hasNextEpisode: false })
      ).toEqual({
        status: 'inactive',
        remainingSeconds: 0,
        countdownStartedAtMs: null,
      });
      expect(
        evaluateOutroSkipState({ ...baseParams, outroStartSec: undefined })
      ).toEqual({
        status: 'inactive',
        remainingSeconds: 0,
        countdownStartedAtMs: null,
      });
      expect(
        evaluateOutroSkipState({
          ...baseParams,
          userCancelledForEpisode: true,
        })
      ).toEqual({
        status: 'inactive',
        remainingSeconds: 0,
        countdownStartedAtMs: null,
      });
      expect(
        evaluateOutroSkipState({ ...baseParams, currentTime: 2279.9 })
      ).toEqual({
        status: 'inactive',
        remainingSeconds: 0,
        countdownStartedAtMs: null,
      });
      expect(evaluateOutroSkipState({ ...baseParams, duration: 0 })).toEqual({
        status: 'inactive',
        remainingSeconds: 0,
        countdownStartedAtMs: null,
      });
    });

    it('runs a 5-second countdown and advances at 0', () => {
      const start = evaluateOutroSkipState(baseParams);
      expect(start).toEqual({
        status: 'counting',
        remainingSeconds: 5,
        countdownStartedAtMs: 10_000,
      });

      const tick1 = evaluateOutroSkipState({
        ...baseParams,
        currentTime: 2281.1,
        countdownStartedAtMs: start.countdownStartedAtMs,
        nowMs: 11_100,
      });
      expect(tick1).toEqual({
        status: 'counting',
        remainingSeconds: 4,
        countdownStartedAtMs: 10_000,
      });

      const tickLast = evaluateOutroSkipState({
        ...baseParams,
        currentTime: 2284.9,
        countdownStartedAtMs: start.countdownStartedAtMs,
        nowMs: 14_900,
      });
      expect(tickLast).toEqual({
        status: 'counting',
        remainingSeconds: 1,
        countdownStartedAtMs: 10_000,
      });

      const done = evaluateOutroSkipState({
        ...baseParams,
        currentTime: 2285.0,
        countdownStartedAtMs: start.countdownStartedAtMs,
        nowMs: 15_000,
      });
      expect(done).toEqual({
        status: 'advance',
        remainingSeconds: 0,
        countdownStartedAtMs: null,
      });
    });

    it('pauses and resets countdownStartedAtMs so resume restarts a clean 5s countdown', () => {
      const paused = evaluateOutroSkipState({
        ...baseParams,
        currentTime: 2282,
        isPaused: true,
        countdownStartedAtMs: 10_000,
        nowMs: 12_000,
      });
      expect(paused).toEqual({
        status: 'paused',
        remainingSeconds: 5,
        countdownStartedAtMs: null,
      });

      const seeking = evaluateOutroSkipState({
        ...baseParams,
        currentTime: 2282,
        isSeeking: true,
        countdownStartedAtMs: 10_000,
        nowMs: 12_000,
      });
      expect(seeking).toEqual({
        status: 'paused',
        remainingSeconds: 5,
        countdownStartedAtMs: null,
      });

      // Resuming 30 seconds later with null countdownStartedAtMs starts fresh at 5s
      const resumed = evaluateOutroSkipState({
        ...baseParams,
        currentTime: 2282,
        isPaused: false,
        countdownStartedAtMs: paused.countdownStartedAtMs,
        nowMs: 42_000,
      });
      expect(resumed).toEqual({
        status: 'counting',
        remainingSeconds: 5,
        countdownStartedAtMs: 42_000,
      });
    });

    it('advances immediately when reaching within 0.5s of episode duration', () => {
      expect(
        evaluateOutroSkipState({
          ...baseParams,
          currentTime: 2399.5,
          countdownStartedAtMs: null,
          nowMs: 10_000,
        })
      ).toEqual({
        status: 'advance',
        remainingSeconds: 0,
        countdownStartedAtMs: null,
      });
    });

    it('supports custom countdownSeconds and guards negative clock skew', () => {
      expect(
        evaluateOutroSkipState({
          ...baseParams,
          countdownStartedAtMs: 12_000,
          nowMs: 10_000,
          countdownSeconds: 3,
        })
      ).toEqual({
        status: 'counting',
        remainingSeconds: 3,
        countdownStartedAtMs: 12_000,
      });
    });
  });

  describe('isSeekBackIntoSuppressedZone', () => {
    it('suppresses intro when manually seeking into [0, introSec)', () => {
      expect(
        isSeekBackIntoSuppressedZone({
          targetTime: 0,
          introSec: 90,
          outroStartSec: 2280,
        })
      ).toEqual({ suppressIntro: true, suppressOutro: false });

      expect(
        isSeekBackIntoSuppressedZone({
          targetTime: 89.9,
          introSec: 90,
          outroStartSec: 2280,
        })
      ).toEqual({ suppressIntro: true, suppressOutro: false });

      expect(
        isSeekBackIntoSuppressedZone({
          targetTime: 90,
          introSec: 90,
          outroStartSec: 2280,
        })
      ).toEqual({ suppressIntro: false, suppressOutro: false });
    });

    it('suppresses outro when seeking directly into outro region or within 2s before it', () => {
      expect(
        isSeekBackIntoSuppressedZone({
          targetTime: 2277.9,
          introSec: 90,
          outroStartSec: 2280,
        })
      ).toEqual({ suppressIntro: false, suppressOutro: false });

      expect(
        isSeekBackIntoSuppressedZone({
          targetTime: 2278,
          introSec: 90,
          outroStartSec: 2280,
        })
      ).toEqual({ suppressIntro: false, suppressOutro: true });

      expect(
        isSeekBackIntoSuppressedZone({
          targetTime: 2310,
          introSec: 90,
          outroStartSec: 2280,
        })
      ).toEqual({ suppressIntro: false, suppressOutro: true });
    });

    it('suppresses outro when seeking backward out of an active outro or countdown', () => {
      expect(
        isSeekBackIntoSuppressedZone({
          targetTime: 2200,
          introSec: 90,
          outroStartSec: 2280,
          wasOutroCountdownActive: true,
        })
      ).toEqual({ suppressIntro: false, suppressOutro: true });

      expect(
        isSeekBackIntoSuppressedZone({
          targetTime: 2200,
          introSec: 90,
          outroStartSec: 2280,
          previousTime: 2285,
        })
      ).toEqual({ suppressIntro: false, suppressOutro: true });

      // Seeking from active outro all the way back into intro suppresses both
      expect(
        isSeekBackIntoSuppressedZone({
          targetTime: 15,
          introSec: 90,
          outroStartSec: 2280,
          wasOutroCountdownActive: true,
        })
      ).toEqual({ suppressIntro: true, suppressOutro: true });
    });

    it('does not suppress outro during normal mid-episode seeks or when outro is unset', () => {
      expect(
        isSeekBackIntoSuppressedZone({
          targetTime: 600,
          introSec: 90,
          outroStartSec: 2280,
          previousTime: 300,
        })
      ).toEqual({ suppressIntro: false, suppressOutro: false });

      expect(
        isSeekBackIntoSuppressedZone({
          targetTime: 2300,
          introSec: 90,
          outroStartSec: undefined,
          wasOutroCountdownActive: true,
        })
      ).toEqual({ suppressIntro: false, suppressOutro: false });

      expect(
        isSeekBackIntoSuppressedZone({
          targetTime: -5,
          introSec: 90,
          outroStartSec: 2280,
        })
      ).toEqual({ suppressIntro: false, suppressOutro: false });
    });
  });
});
