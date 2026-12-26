import type { DirectInitialHlsResumeInput } from '@/lib/playback-resume-policy';
import {
  DIRECT_HLS_RESUME_PLATFORMS,
  shouldUseDirectInitialHlsResume,
} from '@/lib/playback-resume-policy';

function createValidInput(
  overrides: Partial<DirectInitialHlsResumeInput> = {}
): DirectInitialHlsResumeInput {
  return {
    platform: 'desktop-hlsjs',
    retry: false,
    selectedSource: false,
    fellBackFromHistory: false,
    historyEpisodeNumber: 3,
    restoredEpisodeIndex: 2,
    restoredResumeTime: 420.5,
    duration: 2400,
    url: 'https://cdn.example.com/ep3/index.m3u8',
    ...overrides,
  };
}

describe('playback-resume-policy', () => {
  const originalEnv = process.env.NEXT_PUBLIC_HLS_RESUME_START_ENABLED;

  beforeEach(() => {
    delete process.env.NEXT_PUBLIC_HLS_RESUME_START_ENABLED;
  });

  afterAll(() => {
    if (originalEnv === undefined) {
      delete process.env.NEXT_PUBLIC_HLS_RESUME_START_ENABLED;
    } else {
      process.env.NEXT_PUBLIC_HLS_RESUME_START_ENABLED = originalEnv;
    }
  });

  it('exposes desktop-hlsjs and android-hlsjs and excludes apple-hlsjs', () => {
    expect(DIRECT_HLS_RESUME_PLATFORMS).toEqual([
      'desktop-hlsjs',
      'android-hlsjs',
    ]);
    expect(DIRECT_HLS_RESUME_PLATFORMS).not.toContain('apple-hlsjs');
  });

  it('allows direct initial HLS resume on desktop-hlsjs and android-hlsjs without requiring directEntry', () => {
    expect(
      shouldUseDirectInitialHlsResume(
        createValidInput({ platform: 'desktop-hlsjs' })
      )
    ).toBe(true);
    expect(
      shouldUseDirectInitialHlsResume(
        createValidInput({ platform: 'android-hlsjs' })
      )
    ).toBe(true);
  });

  it('strictly rejects apple-hlsjs even when all other fields are valid', () => {
    expect(
      shouldUseDirectInitialHlsResume(
        createValidInput({ platform: 'apple-hlsjs', enabled: true })
      )
    ).toBe(false);
  });

  it('respects explicit enabled flag and NEXT_PUBLIC_HLS_RESUME_START_ENABLED default', () => {
    expect(shouldUseDirectInitialHlsResume(createValidInput())).toBe(true);

    process.env.NEXT_PUBLIC_HLS_RESUME_START_ENABLED = 'false';
    expect(shouldUseDirectInitialHlsResume(createValidInput())).toBe(false);
    expect(
      shouldUseDirectInitialHlsResume(createValidInput({ enabled: true }))
    ).toBe(true);

    process.env.NEXT_PUBLIC_HLS_RESUME_START_ENABLED = 'true';
    expect(shouldUseDirectInitialHlsResume(createValidInput())).toBe(true);
    expect(
      shouldUseDirectInitialHlsResume(createValidInput({ enabled: false }))
    ).toBe(false);
  });

  it('rejects retry, selectedSource, and fellBackFromHistory flows', () => {
    expect(
      shouldUseDirectInitialHlsResume(createValidInput({ retry: true }))
    ).toBe(false);
    expect(
      shouldUseDirectInitialHlsResume(
        createValidInput({ selectedSource: true })
      )
    ).toBe(false);
    expect(
      shouldUseDirectInitialHlsResume(
        createValidInput({ fellBackFromHistory: true })
      )
    ).toBe(false);
  });

  it('requires historyEpisodeNumber to match restoredEpisodeIndex + 1', () => {
    expect(
      shouldUseDirectInitialHlsResume(
        createValidInput({ historyEpisodeNumber: 1, restoredEpisodeIndex: 0 })
      )
    ).toBe(true);
    expect(
      shouldUseDirectInitialHlsResume(
        createValidInput({ historyEpisodeNumber: 2, restoredEpisodeIndex: 2 })
      )
    ).toBe(false);
    expect(
      shouldUseDirectInitialHlsResume(
        createValidInput({ historyEpisodeNumber: null })
      )
    ).toBe(false);
    expect(
      shouldUseDirectInitialHlsResume(
        createValidInput({ historyEpisodeNumber: undefined })
      )
    ).toBe(false);
    expect(
      shouldUseDirectInitialHlsResume(
        createValidInput({ historyEpisodeNumber: 0, restoredEpisodeIndex: -1 })
      )
    ).toBe(false);
  });

  it('rejects missing, non-finite, zero, or negative resume times and durations', () => {
    for (const restoredResumeTime of [null, undefined, 0, -5, NaN, Infinity]) {
      expect(
        shouldUseDirectInitialHlsResume(
          createValidInput({ restoredResumeTime })
        )
      ).toBe(false);
    }

    for (const duration of [null, undefined, 0, -100, NaN, Infinity]) {
      expect(
        shouldUseDirectInitialHlsResume(createValidInput({ duration }))
      ).toBe(false);
    }

    expect(
      shouldUseDirectInitialHlsResume(
        createValidInput({ restoredResumeTime: 2400, duration: 2400 })
      )
    ).toBe(false);
    expect(
      shouldUseDirectInitialHlsResume(
        createValidInput({ restoredResumeTime: 2500, duration: 2400 })
      )
    ).toBe(false);
  });

  it('rejects resume times that get clamped near the end of the episode', () => {
    expect(
      shouldUseDirectInitialHlsResume(
        createValidInput({ restoredResumeTime: 2397.9, duration: 2400 })
      )
    ).toBe(true);
    expect(
      shouldUseDirectInitialHlsResume(
        createValidInput({ restoredResumeTime: 2398, duration: 2400 })
      )
    ).toBe(false);
    expect(
      shouldUseDirectInitialHlsResume(
        createValidInput({ restoredResumeTime: 2399.5, duration: 2400 })
      )
    ).toBe(false);
  });

  it('honors an explicit clampedResumeTime override when provided', () => {
    expect(
      shouldUseDirectInitialHlsResume(
        createValidInput({
          restoredResumeTime: 420.5,
          clampedResumeTime: 420.5,
        })
      )
    ).toBe(true);
    expect(
      shouldUseDirectInitialHlsResume(
        createValidInput({
          restoredResumeTime: 420.5,
          clampedResumeTime: 415,
        })
      )
    ).toBe(false);
  });

  it('rejects missing or whitespace-only URLs', () => {
    for (const url of [null, undefined, '', '   ']) {
      expect(shouldUseDirectInitialHlsResume(createValidInput({ url }))).toBe(
        false
      );
    }
  });
});
