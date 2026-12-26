import {
  clampSourceSwitchResumeTime,
  getAutoRecoveryResumeTime,
  getNextRecoverySourceCandidate,
  getSourceSwitchResumePlan,
  getSourceSwitchTargetEpisodeIndex,
  hasValidEpisodeUrl,
  resolveAutoSourceSwitchSeedTime,
  resolveSourceSwitchTargetEpisode,
  shouldApplyQueuedResumeTime,
  shouldDeferQueuedResumeUntilDurationReady,
  shouldIgnoreSourceChangeTimeout,
} from '@/lib/playback-source-switch';

describe('resolveAutoSourceSwitchSeedTime', () => {
  it('prefers planned Recovery Resume Time over a collapsed live playhead', () => {
    expect(
      resolveAutoSourceSwitchSeedTime({
        recoveryResumeTime: 118.5,
        snapshotCurrentTime: 0,
        badPoints: [
          {
            sourceKey: 'old',
            timeSeconds: 120,
            hitCount: 1,
            updatedAtMs: 1,
          },
        ],
      })
    ).toBe(118.5);
  });

  it('falls back to the newest Bad Point when live and planned seeds collapsed', () => {
    expect(
      resolveAutoSourceSwitchSeedTime({
        recoveryResumeTime: null,
        snapshotCurrentTime: 0,
        badPoints: [
          {
            sourceKey: 'old',
            timeSeconds: 90,
            hitCount: 1,
            updatedAtMs: 1,
          },
          {
            sourceKey: 'old',
            timeSeconds: 120,
            hitCount: 2,
            updatedAtMs: 2,
          },
        ],
      })
    ).toBe(120);
  });

  it('uses the live playhead when it still looks like mid-playback', () => {
    expect(
      resolveAutoSourceSwitchSeedTime({
        recoveryResumeTime: null,
        snapshotCurrentTime: 240,
        badPoints: [],
      })
    ).toBe(240);
  });
});

describe('getSourceSwitchResumePlan', () => {
  it('keeps the current time for same-episode source switches and saves once after playback is ready', () => {
    expect(
      getSourceSwitchResumePlan({
        currentEpisodeIndex: 2,
        targetEpisodeIndex: 2,
        currentPlayTime: 438.6,
        existingResumeTime: null,
      })
    ).toEqual({
      resumeTime: 437.1,
      saveAfterCanPlay: true,
      action: 'rewind',
      recordBadPointAt: 438.6,
    });
  });

  it('does not save a replacement record when switching to a different episode', () => {
    expect(
      getSourceSwitchResumePlan({
        currentEpisodeIndex: 2,
        targetEpisodeIndex: 0,
        currentPlayTime: 438.6,
        existingResumeTime: null,
      })
    ).toEqual({
      resumeTime: 0,
      saveAfterCanPlay: false,
    });
  });

  it('keeps an already queued resume target without double-rewinding it', () => {
    expect(
      getSourceSwitchResumePlan({
        currentEpisodeIndex: 2,
        targetEpisodeIndex: 2,
        currentPlayTime: 12,
        existingResumeTime: 120,
      })
    ).toEqual({
      resumeTime: 120,
      saveAfterCanPlay: true,
      action: 'none',
      recordBadPointAt: null,
    });
  });

  it('prefers a later playhead when the queued resume target is stale', () => {
    expect(
      getSourceSwitchResumePlan({
        currentEpisodeIndex: 2,
        targetEpisodeIndex: 2,
        currentPlayTime: 438.6,
        existingResumeTime: 120,
      })
    ).toMatchObject({
      resumeTime: 437.1,
      saveAfterCanPlay: true,
      action: 'rewind',
    });
  });

  it('does not persist a resume point when the current playback time has not meaningfully started', () => {
    expect(
      getSourceSwitchResumePlan({
        currentEpisodeIndex: 1,
        targetEpisodeIndex: 1,
        currentPlayTime: 0.8,
        existingResumeTime: null,
      })
    ).toEqual({
      resumeTime: null,
      saveAfterCanPlay: false,
    });
  });

  it('falls back to zero instead of saving null when a queued resume target is still near the start', () => {
    expect(
      getSourceSwitchResumePlan({
        currentEpisodeIndex: 1,
        targetEpisodeIndex: 1,
        currentPlayTime: 12,
        existingResumeTime: 0.8,
      })
    ).toEqual({
      resumeTime: 0,
      saveAfterCanPlay: true,
      action: 'none',
      recordBadPointAt: null,
    });
  });

  it('drops a queued resume target when the user manually changes to a different episode', () => {
    expect(
      getSourceSwitchResumePlan({
        currentEpisodeIndex: 5,
        targetEpisodeIndex: 0,
        currentPlayTime: 300,
        existingResumeTime: 303,
      })
    ).toEqual({
      resumeTime: 0,
      saveAfterCanPlay: false,
    });
  });

  it('normalizes a sub-second queued resume target to zero', () => {
    expect(
      getSourceSwitchResumePlan({
        currentEpisodeIndex: 1,
        targetEpisodeIndex: 1,
        currentPlayTime: 12,
        existingResumeTime: 0.5,
      })
    ).toEqual({
      resumeTime: 0,
      saveAfterCanPlay: true,
      action: 'none',
      recordBadPointAt: null,
    });
  });
});

describe('getSourceSwitchTargetEpisodeIndex', () => {
  it('keeps the current episode when the target source has the same index', () => {
    expect(
      getSourceSwitchTargetEpisodeIndex({
        currentEpisodeIndex: 6,
        episodeCount: 12,
      })
    ).toBe(6);
  });

  it('does not silently fall back to episode 0 when the same index is missing unless explicitly requested (Decision 5A)', () => {
    expect(
      getSourceSwitchTargetEpisodeIndex({
        currentEpisodeIndex: 6,
        episodeCount: 3,
      })
    ).toBeNull();

    expect(
      resolveSourceSwitchTargetEpisode({
        currentEpisodeIndex: 6,
        episodeCount: 3,
      })
    ).toEqual({
      targetEpisodeIndex: null,
      missingCurrentEpisode: true,
      fallbackAvailable: true,
    });

    expect(
      getSourceSwitchTargetEpisodeIndex({
        currentEpisodeIndex: 6,
        episodeCount: 3,
        allowFallbackToFirstEpisode: true,
      })
    ).toBe(0);
  });

  it('distinguishes sparse empty-string episode entries as missing', () => {
    const sparse = ['https://cdn.example/ep1.m3u8', '   ', ''];
    expect(hasValidEpisodeUrl(sparse, 0)).toBe(true);
    expect(hasValidEpisodeUrl(sparse, 1)).toBe(false);
    expect(hasValidEpisodeUrl(sparse, 2)).toBe(false);

    expect(
      resolveSourceSwitchTargetEpisode({
        currentEpisodeIndex: 1,
        episodeCount: sparse.length,
        episodes: sparse,
      })
    ).toEqual({
      targetEpisodeIndex: null,
      missingCurrentEpisode: true,
      fallbackAvailable: true,
    });
  });

  it('does not let automatic recovery source changes fall back to the first episode', () => {
    expect(
      getSourceSwitchTargetEpisodeIndex({
        currentEpisodeIndex: 6,
        episodeCount: 3,
        requireCurrentEpisode: true,
      })
    ).toBeNull();
  });

  it('returns null for empty target sources', () => {
    expect(
      getSourceSwitchTargetEpisodeIndex({
        currentEpisodeIndex: 0,
        episodeCount: 0,
      })
    ).toBeNull();
  });

  it('normalizes invalid negative episode indexes to the first episode', () => {
    expect(
      getSourceSwitchTargetEpisodeIndex({
        currentEpisodeIndex: -1,
        episodeCount: 10,
        requireCurrentEpisode: true,
      })
    ).toBe(0);
  });

  it('aligns index-shifted episodes when currentEpisodeTitles and targetEpisodeTitles are provided', () => {
    const zy360Titles = ['第1集', '第2集', '第2集', '第3集'];
    const ruyiTitles = ['第1集', '第2集', '第3集'];
    const ruyiUrls = [
      'https://ruyi.test/1.m3u8',
      'https://ruyi.test/2.m3u8',
      'https://ruyi.test/3.m3u8',
    ];

    expect(
      resolveSourceSwitchTargetEpisode({
        currentEpisodeIndex: 3, // "第3集"
        episodeCount: ruyiUrls.length,
        episodes: ruyiUrls,
        currentEpisodeTitles: zy360Titles,
        targetEpisodeTitles: ruyiTitles,
      })
    ).toEqual({
      targetEpisodeIndex: 2,
      missingCurrentEpisode: false,
      fallbackAvailable: false,
    });
  });

  it('rejects switching a special episode onto a main episode at the same index', () => {
    const mdzyTitles = ['第1集', '总集篇上', '第2集'];
    const ruyiTitles = ['第1集', '第2集', '第3集'];
    const ruyiUrls = [
      'https://ruyi.test/1.m3u8',
      'https://ruyi.test/2.m3u8',
      'https://ruyi.test/3.m3u8',
    ];

    expect(
      resolveSourceSwitchTargetEpisode({
        currentEpisodeIndex: 1, // "总集篇上"
        episodeCount: ruyiUrls.length,
        episodes: ruyiUrls,
        currentEpisodeTitles: mdzyTitles,
        targetEpisodeTitles: ruyiTitles,
      })
    ).toEqual({
      targetEpisodeIndex: null,
      missingCurrentEpisode: true,
      fallbackAvailable: true,
    });

    expect(
      resolveSourceSwitchTargetEpisode({
        currentEpisodeIndex: 1,
        episodeCount: ruyiUrls.length,
        episodes: ruyiUrls,
        currentEpisodeTitles: mdzyTitles,
        targetEpisodeTitles: ruyiTitles,
        allowFallbackToFirstEpisode: true,
      })
    ).toEqual({
      targetEpisodeIndex: 0,
      missingCurrentEpisode: true,
      fallbackAvailable: true,
    });
  });
});

describe('getAutoRecoveryResumeTime', () => {
  it('moves automatic recovery before the same bad segment boundary', () => {
    expect(getAutoRecoveryResumeTime(438.123)).toBe(436.62);
  });

  it('does not queue a recovery resume point before playback has meaningfully started', () => {
    expect(getAutoRecoveryResumeTime(0)).toBeNull();
    expect(getAutoRecoveryResumeTime(0.5)).toBeNull();
  });
});

describe('shouldIgnoreSourceChangeTimeout', () => {
  it('ignores stale timeout callbacks from an older source change attempt', () => {
    expect(
      shouldIgnoreSourceChangeTimeout({
        attemptId: 1,
        currentAttemptId: 2,
        isVideoLoading: true,
        timeoutSourceKey: 'same-source',
        currentSourceKey: 'same-source',
      })
    ).toBe(true);
  });

  it('allows the current still-loading source change attempt to time out', () => {
    expect(
      shouldIgnoreSourceChangeTimeout({
        attemptId: 2,
        currentAttemptId: 2,
        isVideoLoading: true,
        timeoutSourceKey: 'same-source',
        currentSourceKey: 'same-source',
      })
    ).toBe(false);
  });
});

describe('shouldDeferQueuedResumeUntilDurationReady', () => {
  it('defers when MANIFEST_PARSED fires before duration is known (prod 4619b870)', () => {
    expect(
      shouldDeferQueuedResumeUntilDurationReady({
        resumeTime: 1897.16,
        duration: 0,
      })
    ).toBe(true);
  });

  it('applies once the target source duration is available', () => {
    expect(
      shouldDeferQueuedResumeUntilDurationReady({
        resumeTime: 1897.16,
        duration: 3026.52,
      })
    ).toBe(false);
  });

  /**
   * Prod: 金特务：本色回归 (apple-hlsjs).
   * Manifest finalize had duration≈4151 but readyState=0; seek to 2431 was
   * applied then lost, queue cleared, later canplay stayed at 0. Defer until
   * the element can honor the seek (HAVE_CURRENT_DATA), not only until
   * duration is known.
   */
  it('defers mid-episode resume when duration is known but timeline is not yet seekable (金特务 prod)', () => {
    expect(
      shouldDeferQueuedResumeUntilDurationReady({
        resumeTime: 2431.34,
        duration: 4151.64,
        readyState: 0,
      })
    ).toBe(true);
  });

  it('applies once duration is known and readyState can honor the seek', () => {
    expect(
      shouldDeferQueuedResumeUntilDurationReady({
        resumeTime: 2431.34,
        duration: 4151.64,
        readyState: 2,
      })
    ).toBe(false);
  });
});

describe('clampSourceSwitchResumeTime', () => {
  it('keeps the planned resume time when the duration is unknown', () => {
    expect(
      clampSourceSwitchResumeTime({
        resumeTime: 180,
        duration: 0,
      })
    ).toBe(180);
  });

  it('moves the resume point back when it is too close to the video end', () => {
    expect(
      clampSourceSwitchResumeTime({
        resumeTime: 598,
        duration: 600,
      })
    ).toBe(595);
  });

  it('never returns a negative resume time for very short videos', () => {
    expect(
      clampSourceSwitchResumeTime({
        resumeTime: 8,
        duration: 4,
      })
    ).toBe(0);
  });
});

describe('shouldApplyQueuedResumeTime', () => {
  it('applies a resume at or ahead of the current playhead', () => {
    expect(
      shouldApplyQueuedResumeTime({
        queuedResumeTime: 2241,
        currentPlayTime: 2241,
      })
    ).toBe(true);
    expect(
      shouldApplyQueuedResumeTime({
        queuedResumeTime: 2300,
        currentPlayTime: 2241,
      })
    ).toBe(true);
  });

  it('rejects a stale resume that would rewind past the live playhead (prod 8bd17d7d)', () => {
    expect(
      shouldApplyQueuedResumeTime({
        queuedResumeTime: 2241.31,
        currentPlayTime: 2287.65,
      })
    ).toBe(false);
  });

  it('still allows a small intentional rewind within the resume tolerance', () => {
    expect(
      shouldApplyQueuedResumeTime({
        queuedResumeTime: 2240,
        currentPlayTime: 2244,
        maxBehindSeconds: 5,
      })
    ).toBe(true);
  });
});

describe('getNextRecoverySourceCandidate', () => {
  const candidates = [
    {
      source: 'current',
      id: '1',
      episodes: ['a', 'b', 'c'],
      statusKind: 'direct' as const,
    },
    {
      source: 'short',
      id: '2',
      episodes: ['a'],
      statusKind: 'direct' as const,
    },
    {
      source: 'bad',
      id: '3',
      episodes: ['a', 'b', 'c'],
      statusKind: 'unavailable' as const,
    },
    {
      source: 'spare',
      id: '4',
      episodes: ['a', 'b', 'c'],
      statusKind: 'unavailable' as const,
    },
    {
      source: 'direct',
      id: '5',
      episodes: ['direct/a', 'direct/b', 'direct/c'],
      statusKind: 'direct' as const,
    },
  ];

  it('chooses a same-episode direct source over unavailable candidates', () => {
    expect(
      getNextRecoverySourceCandidate({
        candidates,
        currentSourceKey: 'current-1',
        recoveredSourceKeys: new Set<string>(),
        currentEpisodeIndex: 2,
      })
    ).toEqual(candidates[4]);
  });

  it('skips candidates that do not contain the current episode', () => {
    expect(
      getNextRecoverySourceCandidate({
        candidates: candidates.slice(0, 2),
        currentSourceKey: 'current-1',
        recoveredSourceKeys: new Set<string>(),
        currentEpisodeIndex: 2,
      })
    ).toBeUndefined();
  });

  it('skips sources already tried during the current recovery chain', () => {
    expect(
      getNextRecoverySourceCandidate({
        candidates,
        currentSourceKey: 'current-1',
        recoveredSourceKeys: new Set<string>(['direct-5']),
        currentEpisodeIndex: 2,
      })
    ).toBeUndefined();
  });

  it('does not use unavailable, unknown, or probing sources for automatic recovery', () => {
    const unknownCandidates = [
      {
        source: 'spare',
        id: '1',
        episodes: ['a', 'b'],
        statusKind: 'unavailable' as const,
      },
      {
        source: 'unknown',
        id: '2',
        episodes: ['a', 'b'],
      },
      {
        source: 'probing',
        id: '3',
        episodes: ['a', 'b'],
        statusKind: 'probing' as const,
      },
    ];

    expect(
      getNextRecoverySourceCandidate({
        candidates: unknownCandidates,
        currentSourceKey: 'current-0',
        recoveredSourceKeys: new Set<string>(),
        currentEpisodeIndex: 1,
      })
    ).toBeUndefined();
  });

  it('prefers the highest scored usable recovery source', () => {
    expect(
      getNextRecoverySourceCandidate({
        candidates,
        currentSourceKey: 'current-1',
        recoveredSourceKeys: new Set<string>(),
        currentEpisodeIndex: 2,
        getCandidateScore: (candidate) => {
          if (candidate.source === 'spare') return 99;
          if (candidate.source === 'direct') return 10;
          return 0;
        },
      })
    ).toEqual(candidates[4]);
  });

  it('preserves playback progress when switching across index-shifted sameLogicalEpisode', () => {
    const plan = getSourceSwitchResumePlan({
      currentEpisodeIndex: 223,
      targetEpisodeIndex: 218,
      sameLogicalEpisode: true,
      currentPlayTime: 312.5,
      existingResumeTime: null,
      currentSourceKey: 'zy360-26134',
      targetSourceKey: 'ruyi-20803',
    });

    expect(plan.resumeTime).toBeGreaterThan(300);
    expect(plan.saveAfterCanPlay).toBe(true);
  });

  it('selects an index-shifted recovery candidate when episode_titles align', () => {
    const shiftedCandidates = [
      {
        source: 'zy360',
        id: '1',
        episodes: ['u1', 'u2', 'u2-dup', 'u3'],
        episode_titles: ['第1集', '第2集', '第2集', '第3集'],
        statusKind: 'direct' as const,
      },
      {
        source: 'ruyi',
        id: '2',
        episodes: ['r1', 'r2', 'r3'],
        episode_titles: ['第1集', '第2集', '第3集'],
        statusKind: 'direct' as const,
      },
    ];

    expect(
      getNextRecoverySourceCandidate({
        candidates: shiftedCandidates,
        currentSourceKey: 'zy360-1',
        recoveredSourceKeys: new Set<string>(),
        currentEpisodeIndex: 3, // "第3集"
      })
    ).toEqual(shiftedCandidates[1]);
  });
});
