import {
  buildSourceSelectionScores,
  calculateMeasuredSourceScore,
  sortSourcesBySelectionScore,
} from '@/lib/source-selection';
import { SearchResult, SourceStatus, SourceVideoInfo } from '@/lib/types';

function createSource(
  source: string,
  id: string,
  episodes: string[] = ['https://example.com/1.m3u8']
): SearchResult {
  return {
    id,
    source,
    title: `${source}-${id}`,
    year: '2026',
    poster: '',
    episodes,
    source_name: source,
  };
}

describe('calculateMeasuredSourceScore', () => {
  it('applies balanced clarity, headroom, and latency weighting (25 / 22 / 8)', () => {
    expect(
      calculateMeasuredSourceScore(
        {
          quality: '1080p',
          loadSpeed: '2.0 MB/s',
          pingTime: 80,
        },
        80,
        480
      )
    ).toBe(88.64);
  });
  it('caps bandwidth for the current variant and does not score old feedback speed', () => {
    const variant = {
      quality: '1080p',
      pingTime: 80,
      playbackBitrateBps: 4_000_000,
    };
    const score = (loadSpeed: string) =>
      calculateMeasuredSourceScore({ ...variant, loadSpeed }, 80, 480);
    expect(score('800 KB/s')).toBe(score('290.9 MB/s'));
    expect(score('400 KB/s')).toBeLessThan(score('800 KB/s'));
    expect(
      calculateMeasuredSourceScore(
        { ...variant, loadSpeed: '290.9 MB/s', speedSource: 'feedback' },
        80,
        480
      )
    ).toBe(score('速度未测得'));
  });

  it('penalizes sub-realtime headroomRatio (< 1.0) and scores headroomRatio >= 1.5 high', () => {
    const scoreWithHeadroom = (quality: string, headroomRatio: number) =>
      calculateMeasuredSourceScore(
        {
          quality,
          loadSpeed: '速度未测得',
          pingTime: 100,
          headroomRatio,
        },
        100,
        500
      );

    // Saturates high at >= 1.5
    expect(scoreWithHeadroom('1080p', 1.5)).toBe(
      scoreWithHeadroom('1080p', 3.0)
    );
    expect(scoreWithHeadroom('1080p', 1.5)).toBe(88.64);

    // Monotonic increase across < 1.0 -> [1.0, 1.5) -> >= 1.5 with steep sub-1.0 penalty
    const subRealtime = scoreWithHeadroom('1080p', 0.9);
    const marginal = scoreWithHeadroom('1080p', 1.0);
    const comfortable = scoreWithHeadroom('1080p', 1.5);
    expect(subRealtime).toBeLessThan(marginal);
    expect(marginal - subRealtime).toBeGreaterThan(10);
    expect(marginal).toBeLessThan(comfortable);

    // A smooth 720p stream beats a stalling 1080p stream
    expect(scoreWithHeadroom('720p', 1.6)).toBeGreaterThan(
      scoreWithHeadroom('1080p', 0.7)
    );
  });
});

describe('buildSourceSelectionScores', () => {
  it('only removes the historical rank contribution in the control group', () => {
    const sources = [
      createSource('original', '1'),
      createSource('ranked', '2'),
    ];
    const input = {
      sources,
      statuses: new Map<string, SourceStatus>([
        ['original-1', { kind: 'direct', reason: 'direct', rankScore: 20 }],
        [
          'ranked-2',
          {
            kind: 'direct',
            reason: 'direct',
            rankScore: 90,
            rankScoreWithoutCron: 0,
          },
        ],
      ]),
      currentEpisodeIndex: 0,
    };
    const ranked = buildSourceSelectionScores(input);
    const control = buildSourceSelectionScores({
      ...input,
      includeHistoricalRank: false,
    });
    expect(sortSourcesBySelectionScore(sources, ranked)[0]).toBe(sources[1]);
    expect(sortSourcesBySelectionScore(sources, control)[0]).toBe(sources[0]);
    expect(control.get('ranked-2')).toMatchObject({
      score: 80,
      statusKind: 'direct',
    });
    expect(control.get('original-1')?.score).toBe(
      ranked.get('original-1')?.score
    );
  });

  it('combines D1 rank status and measured quality for first-play selection', () => {
    const sources = [createSource('slow', '1'), createSource('fast', '2')];
    const statuses = new Map<string, SourceStatus>([
      [
        'slow-1',
        {
          kind: 'direct',
          reason: 'ranked but slow',
          rankScore: 95,
        },
      ],
      [
        'fast-2',
        {
          kind: 'direct',
          reason: 'ranked and measured',
          rankScore: 70,
        },
      ],
    ]);
    const measured = new Map([
      [
        'fast-2',
        {
          quality: '4K',
          loadSpeed: '4.0 MB/s',
          pingTime: 40,
        },
      ],
    ]);

    const scores = buildSourceSelectionScores({
      sources,
      statuses,
      measured,
      currentEpisodeIndex: 0,
    });

    expect(scores.get('fast-2')?.score).toBeGreaterThan(
      scores.get('slow-1')?.score || 0
    );
    expect(sortSourcesBySelectionScore(sources, scores)[0]).toBe(sources[1]);
  });

  it('prioritizes local successful playback memory over global D1 rank for first-play selection', () => {
    const sources = [createSource('global', '1'), createSource('local', '2')];
    const statuses = new Map<string, SourceStatus>([
      [
        'global-1',
        {
          kind: 'direct',
          reason: 'global rank only',
          rankScore: 95,
        },
      ],
      [
        'local-2',
        {
          kind: 'direct',
          reason: 'local success',
          fromMemory: true,
        },
      ],
    ]);

    const scores = buildSourceSelectionScores({
      sources,
      statuses,
      currentEpisodeIndex: 0,
    });

    expect(scores.get('local-2')?.score).toBeGreaterThan(
      scores.get('global-1')?.score || 0
    );
    expect(sortSourcesBySelectionScore(sources, scores)[0]).toBe(sources[1]);
  });

  it('keeps other line scores independent from an outlying download', () => {
    const sources = [createSource('steady', '1'), createSource('outlier', '2')];
    const measured = new Map([
      ['steady-1', { quality: '720p', loadSpeed: '650 KB/s', pingTime: 80 }],
      ['outlier-2', { quality: '720p', loadSpeed: '291 MB/s', pingTime: 80 }],
    ]);
    const score = () =>
      buildSourceSelectionScores({ sources, measured, currentEpisodeIndex: 0 });
    const withOutlier = score();
    measured.set('outlier-2', {
      quality: '720p',
      loadSpeed: '650 KB/s',
      pingTime: 80,
    });
    expect(score().get('steady-1')?.score).toBe(
      withOutlier.get('steady-1')?.score
    );
    expect(score().get('outlier-2')?.score).toBe(
      withOutlier.get('outlier-2')?.score
    );
  });

  it('keeps missing-score sources in original order after scored sources', () => {
    const sources = [
      createSource('a', '1'),
      createSource('b', '2'),
      createSource('c', '3'),
    ];
    const scores = buildSourceSelectionScores({
      sources: [sources[1]],
      currentEpisodeIndex: 0,
    });

    expect(sortSourcesBySelectionScore(sources, scores)).toEqual([
      sources[1],
      sources[0],
      sources[2],
    ]);
  });

  it('pins the current source before higher-scored sources when requested', () => {
    const sources = [
      createSource('current', '1'),
      createSource('fast', '2'),
      createSource('steady', '3'),
    ];
    const scores = buildSourceSelectionScores({
      sources,
      statuses: new Map<string, SourceStatus>([
        ['current-1', { kind: 'playable', reason: 'current but lower score' }],
        ['fast-2', { kind: 'direct', reason: 'fast source', rankScore: 90 }],
        [
          'steady-3',
          { kind: 'direct', reason: 'steady source', rankScore: 50 },
        ],
      ]),
      currentEpisodeIndex: 0,
    });

    const sorted = sortSourcesBySelectionScore(
      sources,
      scores,
      undefined,
      'current-1'
    );

    expect(sorted).toEqual([sources[0], sources[1], sources[2]]);
  });

  it('keeps scored ordering for non-current sources after pinning current source', () => {
    const sources = [
      createSource('current', '1'),
      createSource('middle', '2'),
      createSource('best', '3'),
    ];
    const scores = buildSourceSelectionScores({
      sources,
      statuses: new Map<string, SourceStatus>([
        ['current-1', { kind: 'playable', reason: 'current' }],
        ['middle-2', { kind: 'direct', reason: 'middle', rankScore: 30 }],
        ['best-3', { kind: 'direct', reason: 'best', rankScore: 80 }],
      ]),
      currentEpisodeIndex: 0,
    });

    const sorted = sortSourcesBySelectionScore(
      sources,
      scores,
      undefined,
      'current-1'
    );

    expect(sorted).toEqual([sources[0], sources[2], sources[1]]);
  });

  it('falls back to normal scored ordering when the current source key is missing', () => {
    const sources = [
      createSource('current', '1'),
      createSource('fast', '2'),
      createSource('steady', '3'),
    ];
    const scores = buildSourceSelectionScores({
      sources,
      statuses: new Map<string, SourceStatus>([
        ['current-1', { kind: 'playable', reason: 'current but lower score' }],
        ['fast-2', { kind: 'direct', reason: 'fast source', rankScore: 90 }],
        [
          'steady-3',
          { kind: 'direct', reason: 'steady source', rankScore: 50 },
        ],
      ]),
      currentEpisodeIndex: 0,
    });

    expect(
      sortSourcesBySelectionScore(sources, scores, undefined, 'missing-9')
    ).toEqual([sources[1], sources[2], sources[0]]);
  });

  it('penalizes sources that do not contain the current episode', () => {
    const [short, complete] = [
      createSource('short', '1', ['a']),
      createSource('complete', '2', ['a', 'b', 'c']),
    ];

    const scores = buildSourceSelectionScores({
      sources: [short, complete],
      currentEpisodeIndex: 2,
    });

    expect(scores.get('complete-2')?.score).toBeGreaterThan(
      scores.get('short-1')?.score || 0
    );
  });

  it('treats sparse empty or whitespace-only episode URLs as missing', () => {
    const [sparse, valid] = [
      createSource('sparse', '1', ['https://example.com/1.m3u8', '   ', '']),
      createSource('valid', '2', [
        'https://example.com/1.m3u8',
        'https://example.com/2.m3u8',
      ]),
    ];

    const scores = buildSourceSelectionScores({
      sources: [sparse, valid],
      currentEpisodeIndex: 1,
    });

    expect(scores.get('sparse-1')?.reason).toBe('不包含当前集');
    expect(scores.get('valid-2')?.score).toBeGreaterThan(
      scores.get('sparse-1')?.score || 0
    );
  });

  it('incorporates stabilityScore so chronic stallers rank below unknown and proven stable sources', () => {
    const sources = [
      createSource('staller', '1'),
      createSource('unknown', '2'),
      createSource('stable', '3'),
    ];
    const statuses = new Map<string, SourceStatus>([
      ['staller-1', { kind: 'direct', stabilityScore: 20 }],
      ['unknown-2', { kind: 'direct' }],
      ['stable-3', { kind: 'direct', stabilityScore: 95 }],
    ]);
    const measured = new Map<string, SourceVideoInfo>([
      [
        'staller-1',
        {
          quality: '1080p',
          loadSpeed: '2.0 MB/s',
          pingTime: 80,
          headroomRatio: 1.8,
        },
      ],
      [
        'unknown-2',
        {
          quality: '1080p',
          loadSpeed: '2.0 MB/s',
          pingTime: 80,
          headroomRatio: 1.8,
        },
      ],
      [
        'stable-3',
        {
          quality: '720p',
          loadSpeed: '2.0 MB/s',
          pingTime: 80,
          headroomRatio: 1.8,
        },
      ],
    ]);

    const scores = buildSourceSelectionScores({
      sources,
      statuses,
      measured,
      currentEpisodeIndex: 0,
    });

    // Stable 720p beats chronically stalling 1080p
    expect(scores.get('stable-3')?.score).toBeGreaterThan(
      scores.get('staller-1')?.score || 0
    );
    // Unknown stability (neutral prior) still beats a known chronic staller
    expect(scores.get('unknown-2')?.score).toBeGreaterThan(
      scores.get('staller-1')?.score || 0
    );
  });
});

it('does not reward a metadata-only browser probe or skew other ping scores', () => {
  const sources = [createSource('a', '1'), createSource('b', '2')];
  const measured = new Map<string, SourceVideoInfo>([
    [
      'a-1',
      {
        quality: '720p',
        pingTime: 250,
        loadSpeed: '2 MB/s',
        speedSource: 'browser',
      },
    ],
  ]);
  const scores = () =>
    Array.from(
      buildSourceSelectionScores({
        sources,
        measured,
        currentEpisodeIndex: 0,
      }).values()
    ).map((item) => item.score);
  const before = scores();
  measured.set('b-2', {
    quality: '1080p',
    loadSpeed: '速度未测得',
    pingTime: 1,
    speedSource: 'none',
    browserSpeedUnmeasured: true,
  });
  expect(scores()).toEqual(before);
});
