import {
  applyThemeWithTransition,
  playbackPreferences,
  readBooleanPreference,
  writeBooleanPreference,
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
