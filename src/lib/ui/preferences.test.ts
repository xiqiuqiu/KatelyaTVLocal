import {
  ALLOWED_PLAYBACK_RATES,
  applyThemeWithTransition,
  DEFAULT_PLAYBACK_RATE,
  DEFAULT_PLAYBACK_VOLUME,
  normalizePlaybackRate,
  normalizePlaybackVolume,
  PLAYBACK_RATE_STORAGE_KEY,
  PLAYBACK_VOLUME_STORAGE_KEY,
  playbackPreferences,
  readBooleanPreference,
  readPlaybackRatePreference,
  readPlaybackVolumePreference,
  writeBooleanPreference,
  writePlaybackRatePreference,
  writePlaybackVolumePreference,
} from '@/lib/ui/preferences';

describe('user preferences', () => {
  beforeEach(() => window.localStorage.clear());

  it('falls back to the definition default when nothing is stored', () => {
    expect(readBooleanPreference(playbackPreferences[0])).toBe(true);
    expect(readBooleanPreference(playbackPreferences[1])).toBe(true);
  });

  it('round-trips a boolean preference', () => {
    writeBooleanPreference(playbackPreferences[0], false);
    expect(window.localStorage.getItem('defaultAggregateSearch')).toBe('false');
    expect(readBooleanPreference(playbackPreferences[0])).toBe(false);
  });

  it('ignores malformed stored values', () => {
    window.localStorage.setItem(playbackPreferences[1].storageKey, 'not-json');
    expect(readBooleanPreference(playbackPreferences[1])).toBe(true);
  });

  it('skips View Transition when prefers-reduced-motion is enabled', () => {
    const startViewTransition = jest.fn((cb: () => void) => cb());
    const setTheme = jest.fn();
    const originalMatchMedia = window.matchMedia;
    (
      document as Document & {
        startViewTransition?: (cb: () => void) => void;
      }
    ).startViewTransition = startViewTransition;
    window.matchMedia = jest.fn().mockReturnValue({
      matches: true,
    }) as typeof window.matchMedia;

    try {
      applyThemeWithTransition(setTheme, 'light');
      expect(setTheme).toHaveBeenCalledWith('light');
      expect(startViewTransition).not.toHaveBeenCalled();
    } finally {
      delete (
        document as Document & {
          startViewTransition?: (cb: () => void) => void;
        }
      ).startViewTransition;
      window.matchMedia = originalMatchMedia;
    }
  });
});

describe('playback rate preferences', () => {
  beforeEach(() => window.localStorage.clear());

  it('exports the expected constants', () => {
    expect(ALLOWED_PLAYBACK_RATES).toEqual([0.5, 0.75, 1, 1.25, 1.5, 2]);
    expect(DEFAULT_PLAYBACK_RATE).toBe(1);
    expect(PLAYBACK_RATE_STORAGE_KEY).toBe('katelya_playback_rate');
  });

  it('normalizes exact and near-exact numeric/string rates within tolerance', () => {
    for (const rate of ALLOWED_PLAYBACK_RATES) {
      expect(normalizePlaybackRate(rate)).toBe(rate);
      expect(normalizePlaybackRate(String(rate))).toBe(rate);
      expect(normalizePlaybackRate(`  ${rate}  `)).toBe(rate);
    }

    expect(normalizePlaybackRate(1.25 + 5e-7)).toBe(1.25);
    expect(normalizePlaybackRate(1.5 - 1e-6)).toBe(1.5);
    expect(normalizePlaybackRate('0.7500004')).toBe(0.75);
  });

  it('falls back to DEFAULT_PLAYBACK_RATE for disallowed or invalid values', () => {
    const invalidValues: unknown[] = [
      1.25 + 1e-5,
      0,
      -1,
      0.25,
      1.33,
      2.5,
      NaN,
      Infinity,
      -Infinity,
      null,
      undefined,
      '',
      '   ',
      'fast',
      true,
      false,
      {},
      [1],
    ];

    for (const value of invalidValues) {
      expect(normalizePlaybackRate(value)).toBe(DEFAULT_PLAYBACK_RATE);
    }
  });

  it('reads default when unset or malformed and round-trips allowed rates', () => {
    expect(readPlaybackRatePreference()).toBe(DEFAULT_PLAYBACK_RATE);

    for (const rate of ALLOWED_PLAYBACK_RATES) {
      writePlaybackRatePreference(rate);
      expect(window.localStorage.getItem(PLAYBACK_RATE_STORAGE_KEY)).toBe(
        String(rate)
      );
      expect(readPlaybackRatePreference()).toBe(rate);
    }

    window.localStorage.setItem(PLAYBACK_RATE_STORAGE_KEY, 'not-a-rate');
    expect(readPlaybackRatePreference()).toBe(DEFAULT_PLAYBACK_RATE);
  });

  it('only writes valid allowed rates and preserves previous valid value on invalid writes', () => {
    writePlaybackRatePreference(1.5);
    expect(window.localStorage.getItem(PLAYBACK_RATE_STORAGE_KEY)).toBe('1.5');

    writePlaybackRatePreference(1.33);
    writePlaybackRatePreference(NaN);
    writePlaybackRatePreference(0);
    writePlaybackRatePreference(3);

    expect(window.localStorage.getItem(PLAYBACK_RATE_STORAGE_KEY)).toBe('1.5');
    expect(readPlaybackRatePreference()).toBe(1.5);

    writePlaybackRatePreference(1.25 + 1e-7);
    expect(window.localStorage.getItem(PLAYBACK_RATE_STORAGE_KEY)).toBe('1.25');
  });

  it('handles localStorage errors gracefully', () => {
    const getSpy = jest
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('storage disabled');
      });
    const setSpy = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('storage disabled');
      });

    try {
      expect(() => writePlaybackRatePreference(1.5)).not.toThrow();
      expect(readPlaybackRatePreference()).toBe(DEFAULT_PLAYBACK_RATE);
    } finally {
      getSpy.mockRestore();
      setSpy.mockRestore();
    }
  });
});

describe('playback volume preferences', () => {
  beforeEach(() => window.localStorage.clear());

  it('exports the expected constants', () => {
    expect(DEFAULT_PLAYBACK_VOLUME).toBe(0.7);
    expect(PLAYBACK_VOLUME_STORAGE_KEY).toBe('katelya_playback_volume');
  });

  it('normalizes volumes strictly in (0, 1] and clamps values > 1 to 1', () => {
    expect(normalizePlaybackVolume(0.01)).toBe(0.01);
    expect(normalizePlaybackVolume(0.5)).toBe(0.5);
    expect(normalizePlaybackVolume(1)).toBe(1);
    expect(normalizePlaybackVolume('0.85')).toBe(0.85);
    expect(normalizePlaybackVolume(' 0.42 ')).toBe(0.42);
    expect(normalizePlaybackVolume(1.5)).toBe(1);
    expect(normalizePlaybackVolume('2.25')).toBe(1);
  });

  it('falls back to DEFAULT_PLAYBACK_VOLUME for <= 0, non-finite, or invalid values', () => {
    const invalidValues: unknown[] = [
      0,
      '0',
      -0.1,
      '-1',
      NaN,
      Infinity,
      -Infinity,
      null,
      undefined,
      '',
      '   ',
      'loud',
      true,
      false,
      {},
      [0.5],
    ];

    for (const value of invalidValues) {
      expect(normalizePlaybackVolume(value)).toBe(DEFAULT_PLAYBACK_VOLUME);
    }
  });

  it('reads default when unset, malformed, or zero and round-trips valid volumes', () => {
    expect(readPlaybackVolumePreference()).toBe(DEFAULT_PLAYBACK_VOLUME);

    writePlaybackVolumePreference(0.85);
    expect(window.localStorage.getItem(PLAYBACK_VOLUME_STORAGE_KEY)).toBe(
      '0.85'
    );
    expect(readPlaybackVolumePreference()).toBe(0.85);

    window.localStorage.setItem(PLAYBACK_VOLUME_STORAGE_KEY, '0');
    expect(readPlaybackVolumePreference()).toBe(DEFAULT_PLAYBACK_VOLUME);

    window.localStorage.setItem(PLAYBACK_VOLUME_STORAGE_KEY, 'invalid');
    expect(readPlaybackVolumePreference()).toBe(DEFAULT_PLAYBACK_VOLUME);
  });

  it('clamps to (0, 1] and rounds to 3 decimal places when writing', () => {
    writePlaybackVolumePreference(0.8346);
    expect(window.localStorage.getItem(PLAYBACK_VOLUME_STORAGE_KEY)).toBe(
      '0.835'
    );
    expect(readPlaybackVolumePreference()).toBe(0.835);

    writePlaybackVolumePreference(1.75);
    expect(window.localStorage.getItem(PLAYBACK_VOLUME_STORAGE_KEY)).toBe('1');
    expect(readPlaybackVolumePreference()).toBe(1);

    writePlaybackVolumePreference(0.001);
    expect(window.localStorage.getItem(PLAYBACK_VOLUME_STORAGE_KEY)).toBe(
      '0.001'
    );
  });

  it('never writes or overwrites stored volume when muted, <= 0, non-finite, or rounding to 0', () => {
    writePlaybackVolumePreference(0.65);
    expect(window.localStorage.getItem(PLAYBACK_VOLUME_STORAGE_KEY)).toBe(
      '0.65'
    );

    writePlaybackVolumePreference(0.5, { muted: true });
    writePlaybackVolumePreference(0);
    writePlaybackVolumePreference(-0.3);
    writePlaybackVolumePreference(NaN);
    writePlaybackVolumePreference(Infinity);
    writePlaybackVolumePreference(0.0001);

    expect(window.localStorage.getItem(PLAYBACK_VOLUME_STORAGE_KEY)).toBe(
      '0.65'
    );
    expect(readPlaybackVolumePreference()).toBe(0.65);

    writePlaybackVolumePreference(0.4, { muted: false });
    expect(window.localStorage.getItem(PLAYBACK_VOLUME_STORAGE_KEY)).toBe(
      '0.4'
    );
  });

  it('handles localStorage errors gracefully', () => {
    const getSpy = jest
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('storage disabled');
      });
    const setSpy = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('storage disabled');
      });

    try {
      expect(() => writePlaybackVolumePreference(0.8)).not.toThrow();
      expect(readPlaybackVolumePreference()).toBe(DEFAULT_PLAYBACK_VOLUME);
    } finally {
      getSpy.mockRestore();
      setSpy.mockRestore();
    }
  });
});
