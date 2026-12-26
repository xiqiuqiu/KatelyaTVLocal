import type { ApiSite } from '@/lib/config';
import {
  aggregateSiteScoresFromSnapshotRows,
  invalidateSiteTierCache,
  matchSiteKeyFromSourceKey,
  partitionSitesForTieredSearch,
  readSiteTierScores,
} from '@/lib/source-ranking/site-tier';

function makeSite(key: string): ApiSite {
  return {
    key,
    name: `Site ${key}`,
    api: `https://${key}.example/api.php`,
  };
}

describe('site-tier ranking and partitioning', () => {
  beforeEach(() => {
    invalidateSiteTierCache();
    jest.clearAllMocks();
  });

  it('safely matches hyphenated and overlapping site keys against source_key prefixes', () => {
    const knownDesc = ['dytt-hd-vip', 'my-cool-site', 'dytt-hd', 'dytt'];

    expect(matchSiteKeyFromSourceKey('my-cool-site-98765', knownDesc)).toBe(
      'my-cool-site'
    );
    expect(matchSiteKeyFromSourceKey('dytt-hd-12345', knownDesc)).toBe(
      'dytt-hd'
    );
    expect(matchSiteKeyFromSourceKey('dytt-hd-vip-42', knownDesc)).toBe(
      'dytt-hd-vip'
    );
    expect(matchSiteKeyFromSourceKey('dytt-777', knownDesc)).toBe('dytt');
    expect(matchSiteKeyFromSourceKey('dytt', knownDesc)).toBe('dytt');
    expect(matchSiteKeyFromSourceKey('dytt2-777', knownDesc)).toBeNull();
    expect(matchSiteKeyFromSourceKey('unknown-123', knownDesc)).toBeNull();
  });

  it('aggregates weighted scores across multiple snapshot rows per site', () => {
    const sites = [makeSite('my-site'), makeSite('fast-cdn')];
    const scores = aggregateSiteScoresFromSnapshotRows(sites, [
      {
        sourceKey: 'my-site-101',
        finalScore: 90,
        successRate: 95,
        unavailableRate: 5,
        sampleCount: 3,
        updatedAt: 1000,
      },
      {
        sourceKey: 'my-site-202',
        finalScore: 60,
        successRate: 60,
        unavailableRate: 20,
        sampleCount: 1,
        updatedAt: 2000,
      },
      {
        sourceKey: 'fast-cdn-999',
        finalScore: 96,
        successRate: 100,
        unavailableRate: 0,
        sampleCount: 5,
        updatedAt: 1500,
      },
    ]);

    expect(scores.get('my-site')).toEqual({
      siteKey: 'my-site',
      score: 82.5,
      sampleCount: 4,
      unavailableRate: 8.75,
      updatedAt: 2000,
    });
    expect(scores.get('fast-cdn')).toEqual({
      siteKey: 'fast-cdn',
      score: 96,
      sampleCount: 5,
      unavailableRate: 0,
      updatedAt: 1500,
    });
  });

  it('queries D1 source_rank_snapshots (window_key=24h), caches for 5 minutes, and falls back gracefully', async () => {
    const sites = [makeSite('alpha-one'), makeSite('beta')];
    let nowMs = 1_000_000;

    const all = jest.fn().mockResolvedValue({
      results: [
        {
          sourceKey: 'alpha-one-55',
          finalScore: 88,
          successRate: 92,
          unavailableRate: 0,
          sampleCount: 4,
          updatedAt: nowMs - 1000,
        },
      ],
    });
    const bind = jest.fn().mockReturnValue({ all });
    const prepare = jest.fn().mockReturnValue({ bind });
    const env = { DB: { prepare } };

    // First call hits D1
    const first = await readSiteTierScores(sites, { env, now: () => nowMs });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare.mock.calls[0][0]).toContain('FROM source_rank_snapshots');
    expect(bind.mock.calls[0][0]).toBe('24h');
    expect(first.get('alpha-one')?.score).toBe(88);

    // Within 5 minutes -> isolate cache hit (0 extra D1 queries)
    nowMs += 4 * 60 * 1000;
    const cached = await readSiteTierScores(sites, { env, now: () => nowMs });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(cached.get('alpha-one')?.score).toBe(88);

    // After 5 minutes -> refreshes from D1
    nowMs += 2 * 60 * 1000;
    await readSiteTierScores(sites, { env, now: () => nowMs });
    expect(prepare).toHaveBeenCalledTimes(2);

    // Graceful fallback when D1 is unavailable
    const noDbScores = await readSiteTierScores(sites, { env: {} });
    expect(noDbScores.size).toBe(0);

    // Graceful fallback when D1 query throws
    const brokenEnv = {
      DB: {
        prepare: () => ({
          bind: () => ({
            all: () => Promise.reject(new Error('D1 error')),
          }),
        }),
      },
    };
    const errorScores = await readSiteTierScores(sites, { env: brokenEnv });
    expect(errorScores.size).toBe(0);
  });

  it('partitions sites with healthy ranked first, unranked in config order, and 100% unavailable last', () => {
    const sites = [
      makeSite('config-1'),
      makeSite('dead-site'),
      makeSite('config-2'),
      makeSite('top-site'),
      makeSite('mid-site'),
      makeSite('config-3'),
    ];

    const scores = new Map([
      [
        'dead-site',
        {
          siteKey: 'dead-site',
          score: 10,
          sampleCount: 3,
          unavailableRate: 100,
          updatedAt: 1000,
        },
      ],
      [
        'top-site',
        {
          siteKey: 'top-site',
          score: 95,
          sampleCount: 5,
          unavailableRate: 0,
          updatedAt: 1000,
        },
      ],
      [
        'mid-site',
        {
          siteKey: 'mid-site',
          score: 75,
          sampleCount: 2,
          unavailableRate: 10,
          updatedAt: 1000,
        },
      ],
    ]);

    const { tier1, tier2Chunks } = partitionSitesForTieredSearch(
      sites,
      scores,
      {
        tier1Limit: 3,
        tier2ChunkSize: 2,
      }
    );

    expect(tier1.map((s) => s.key)).toEqual([
      'top-site',
      'mid-site',
      'config-1',
    ]);
    expect(tier2Chunks.map((chunk) => chunk.map((s) => s.key))).toEqual([
      ['config-2', 'config-3'],
      ['dead-site'],
    ]);
  });

  it('preserves config order when scores are empty and caps tier2 chunk size <= 18', () => {
    const sites = Array.from({ length: 42 }, (_, idx) =>
      makeSite(`site-${idx + 1}`)
    );

    const { tier1, tier2Chunks } = partitionSitesForTieredSearch(
      sites,
      new Map(),
      {
        tier1Limit: 5,
        tier2ChunkSize: 50, // intentionally over cap
      }
    );

    expect(tier1.map((s) => s.key)).toEqual([
      'site-1',
      'site-2',
      'site-3',
      'site-4',
      'site-5',
    ]);
    expect(tier2Chunks.length).toBe(3); // 37 remaining -> 18 + 18 + 1
    expect(tier2Chunks.every((chunk) => chunk.length <= 18)).toBe(true);
    expect(tier2Chunks.map((c) => c.length)).toEqual([18, 18, 1]);
  });

  it('applies Bayesian shrinkage to 1-2 sample flukes so they are not permanently classified as 100% unavailable', () => {
    const sites = [
      makeSite('fluke-1'),
      makeSite('fluke-2'),
      makeSite('confirmed-dead'),
      makeSite('healthy-a'),
    ];
    const scores = aggregateSiteScoresFromSnapshotRows(sites, [
      {
        sourceKey: 'fluke-1-101',
        finalScore: -7.8,
        successRate: 0,
        unavailableRate: 100,
        sampleCount: 1,
        updatedAt: 1000,
      },
      {
        sourceKey: 'fluke-2-202',
        finalScore: -7.8,
        successRate: 0,
        unavailableRate: 100,
        sampleCount: 2,
        updatedAt: 1000,
      },
      {
        sourceKey: 'confirmed-dead-303',
        finalScore: -7.8,
        successRate: 0,
        unavailableRate: 100,
        sampleCount: 3,
        updatedAt: 1000,
      },
      {
        sourceKey: 'healthy-a-404',
        finalScore: 90,
        successRate: 100,
        unavailableRate: 0,
        sampleCount: 4,
        updatedAt: 1000,
      },
    ]);

    expect(scores.get('fluke-1')?.unavailableRate).toBe(50);
    expect(scores.get('fluke-2')?.unavailableRate).toBe(62.5);
    expect(scores.get('confirmed-dead')?.unavailableRate).toBe(100);

    const { tier1, tier2Chunks } = partitionSitesForTieredSearch(
      sites,
      scores,
      { tier1Limit: 3, tier2ChunkSize: 2 }
    );
    expect(tier1.map((s) => s.key)).toEqual([
      'healthy-a',
      'fluke-1',
      'fluke-2',
    ]);
    expect(tier2Chunks.map((chunk) => chunk.map((s) => s.key))).toEqual([
      ['confirmed-dead'],
    ]);
  });

  it('rotates 1 bounded Tier-2 exploration slot deterministically when tier1Limit >= 4 without picking dead sites', () => {
    const sites = [
      makeSite('proven-1'),
      makeSite('proven-2'),
      makeSite('proven-3'),
      makeSite('proven-4'),
      makeSite('ranked-5'),
      makeSite('unranked-a'),
      makeSite('unranked-b'),
      makeSite('dead-site'),
    ];
    const scores = new Map([
      [
        'proven-1',
        {
          siteKey: 'proven-1',
          score: 95,
          sampleCount: 5,
          unavailableRate: 0,
          updatedAt: 1000,
        },
      ],
      [
        'proven-2',
        {
          siteKey: 'proven-2',
          score: 90,
          sampleCount: 5,
          unavailableRate: 0,
          updatedAt: 1000,
        },
      ],
      [
        'proven-3',
        {
          siteKey: 'proven-3',
          score: 85,
          sampleCount: 5,
          unavailableRate: 0,
          updatedAt: 1000,
        },
      ],
      [
        'proven-4',
        {
          siteKey: 'proven-4',
          score: 80,
          sampleCount: 5,
          unavailableRate: 0,
          updatedAt: 1000,
        },
      ],
      [
        'ranked-5',
        {
          siteKey: 'ranked-5',
          score: 75,
          sampleCount: 4,
          unavailableRate: 0,
          updatedAt: 1000,
        },
      ],
      [
        'dead-site',
        {
          siteKey: 'dead-site',
          score: 5,
          sampleCount: 4,
          unavailableRate: 100,
          updatedAt: 1000,
        },
      ],
    ]);

    const bucket0 = partitionSitesForTieredSearch(sites, scores, {
      tier1Limit: 5,
      explorationBucket: 0,
    });
    const bucket1 = partitionSitesForTieredSearch(sites, scores, {
      tier1Limit: 5,
      explorationBucket: 1,
    });
    const bucket2 = partitionSitesForTieredSearch(sites, scores, {
      tier1Limit: 5,
      explorationBucket: 2,
    });
    const hourly = partitionSitesForTieredSearch(sites, scores, {
      tier1Limit: 5,
      now: 2 * 3_600_000 + 1234,
    });

    expect(bucket0.tier1.map((s) => s.key)).toEqual([
      'proven-1',
      'proven-2',
      'proven-3',
      'proven-4',
      'ranked-5',
    ]);
    expect(bucket1.tier1.map((s) => s.key)).toEqual([
      'proven-1',
      'proven-2',
      'proven-3',
      'proven-4',
      'unranked-a',
    ]);
    expect(bucket2.tier1.map((s) => s.key)).toEqual([
      'proven-1',
      'proven-2',
      'proven-3',
      'proven-4',
      'unranked-b',
    ]);
    expect(hourly.tier1.map((s) => s.key)).toEqual(
      bucket2.tier1.map((s) => s.key)
    );

    // Every partition keeps all 8 sites unique and never explores dead-site into Tier-1.
    for (const part of [bucket0, bucket1, bucket2]) {
      expect(part.tier1).toHaveLength(5);
      expect(part.tier1.map((s) => s.key)).not.toContain('dead-site');
      const allKeys = [...part.tier1, ...part.tier2Chunks.flat()].map(
        (s) => s.key
      );
      expect(new Set(allKeys).size).toBe(sites.length);
      expect(part.tier2Chunks.every((chunk) => chunk.length <= 18)).toBe(true);
    }
  });
});
