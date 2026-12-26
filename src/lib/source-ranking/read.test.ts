import {
  DOMAIN_DEAD_LINK_MIN_RATE,
  DOMAIN_DEAD_LINK_MIN_SAMPLES,
  DOMAIN_DEAD_LINK_RANK_PENALTY,
  getDomainDeadLinkPenalty,
  readLatestSourceRanks,
} from '@/lib/source-ranking/read';
import { SOURCE_CORS_BLOCKED_REASON } from '@/lib/types';

describe('source ranking read', () => {
  it('omits legacy probe rows and keeps a CORS block even before a snapshot exists', async () => {
    const now = 1710000400000;
    const all = jest
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'legacy-with-rank',
            directRate: 100,
            proxyRate: 0,
            unavailableRate: 0,
          },
        ],
      })
      .mockResolvedValueOnce({
        results: [
          { sourceKey: 'legacy-with-rank', kind: 'proxy', measuredAt: now },
          { sourceKey: 'legacy-feedback-only', kind: 'proxy', measuredAt: now },
          {
            sourceKey: 'blocked',
            kind: 'unavailable',
            reason: SOURCE_CORS_BLOCKED_REASON,
            measuredAt: now,
          },
        ],
      })
      .mockResolvedValueOnce({
        results: ['legacy-with-rank', 'legacy-feedback-only', 'blocked'].map(
          (sourceKey) => ({ sourceKey, startupSuccess: 1, recordedAt: now - 1 })
        ),
      });
    const prepare = jest.fn().mockReturnValue({ bind: () => ({ all }) });

    await expect(
      readLatestSourceRanks(
        { DB: { prepare } },
        ['legacy-with-rank', 'legacy-feedback-only', 'blocked'],
        '24h',
        now
      )
    ).resolves.toEqual([
      expect.objectContaining({
        sourceKey: 'blocked',
        kind: 'unavailable',
        reason: SOURCE_CORS_BLOCKED_REASON,
      }),
    ]);
  });

  it('reads requested 7-day snapshot rows and merges latest probe plus feedback details', async () => {
    const all = jest
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'alpha',
            playbackDomain: 'rank.alpha.example',
            finalScore: 91.5,
            successRate: 96,
            directRate: 70,
            proxyRate: 20,
            unavailableRate: 4,
            updatedAt: 1710000000000,
          },
          {
            sourceKey: 'beta',
            playbackDomain: 'rank.beta.example',
            finalScore: 80.2,
            successRate: 72,
            directRate: 20,
            proxyRate: 45,
            unavailableRate: 10,
            updatedAt: 1710000100000,
          },
        ],
      })
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'alpha',
            domain: 'probe.alpha.example',
            kind: 'direct',
            reason: '已确认直连',
            probeTimeMs: 340,
            resolutionLabel: '1080p',
            firstSegmentLatencyMs: 280,
            firstSegmentSpeedKbps: 2450,
            measuredAt: 1710000200000,
          },
        ],
      })
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'alpha',
            playbackDomain: 'feedback.alpha.example',
            startupSuccess: 1,
            startupTimeMs: 1200,
            browserQuality: '4K',
            browserPingMs: 88,
            browserSpeedLabel: '2.4 MB/s',
            sessionError: null,
            recordedAt: 1710000300000,
          },
          {
            sourceKey: 'beta',
            playbackDomain: 'feedback.beta.example',
            startupSuccess: 0,
            startupTimeMs: 6200,
            browserQuality: null,
            browserPingMs: null,
            browserSpeedLabel: null,
            sessionError: 'startup failed',
            recordedAt: 1710000350000,
          },
        ],
      });
    const bind = jest.fn().mockReturnValue({ all });
    const prepare = jest.fn().mockReturnValue({ bind });

    const results = await readLatestSourceRanks(
      { DB: { prepare } },
      ['alpha', 'beta', 'missing'],
      '24h',
      1710000400000
    );

    expect(prepare).toHaveBeenCalledTimes(5);
    expect(prepare).toHaveBeenNthCalledWith(
      3,
      expect.stringMatching(
        /playback_mode = 'direct'\s+AND switched_to_proxy = 0/
      )
    );
    expect(prepare).toHaveBeenNthCalledWith(
      4,
      expect.stringContaining('FROM playback_qoe')
    );
    expect(prepare).toHaveBeenNthCalledWith(
      5,
      expect.stringMatching(
        /FROM source_probe_results[\s\S]*GROUP BY LOWER\(TRIM\(playback_domain\)\)/
      )
    );
    expect(prepare).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('updated_at >= ?')
    );
    expect(prepare).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining(
        'source_rank_snapshots.updated_at BETWEEN run.started_at AND run.finished_at'
      )
    );
    expect(bind).toHaveBeenNthCalledWith(
      1,
      '24h',
      1709395600000,
      'alpha',
      'beta',
      'missing'
    );
    expect(bind).toHaveBeenNthCalledWith(
      2,
      'alpha',
      'beta',
      'missing',
      1709395600000
    );
    expect(bind).toHaveBeenNthCalledWith(
      3,
      'alpha',
      'beta',
      'missing',
      1709395600000
    );
    expect(bind).toHaveBeenNthCalledWith(
      5,
      1709395600000,
      'probe.alpha.example'
    );
    expect(results).toEqual([
      {
        sourceKey: 'alpha',
        kind: 'direct',
        reason: '已确认直连',
        domain: 'probe.alpha.example',
        probeTimeMs: 340,
        qualityLabel: '4K',
        speedLabel: '299.1 KB/s',
        speedSource: 'backend',
        speedUpdatedAt: 1710000200000,
        speedPending: false,
        pingTimeMs: 88,
        latencyMs: 280,
        speedKbps: 2450,
        updatedAt: 1710000300000,
        rankingSource: 'd1',
        rankScore: 107.5,
        rankScoreWithoutCron: 66,
      },
    ]);
  });

  it('returns recent playback feedback even when no snapshot exists for a source', async () => {
    const all = jest
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'snap',
            playbackDomain: 'rank.snap.example',
            finalScore: 70,
            successRate: 90,
            directRate: 90,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: 1710000000000,
          },
        ],
      })
      .mockResolvedValueOnce({
        results: [],
      })
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'feedback-fast',
            playbackDomain: 'fast.example',
            startupSuccess: 1,
            startupTimeMs: 1800,
            browserQuality: null,
            browserPingMs: null,
            browserSpeedLabel: null,
            sessionError: null,
            recordedAt: 1710000300000,
          },
          {
            sourceKey: 'feedback-bad',
            playbackDomain: 'bad.example',
            startupSuccess: 0,
            startupTimeMs: 9000,
            browserQuality: null,
            browserPingMs: null,
            browserSpeedLabel: null,
            sessionError: 'ios-native-stall',
            recordedAt: 1710000200000,
          },
        ],
      });
    const bind = jest.fn().mockReturnValue({ all });
    const prepare = jest.fn().mockReturnValue({ bind });

    const results = await readLatestSourceRanks(
      { DB: { prepare } },
      ['snap', 'feedback-fast', 'feedback-bad'],
      '24h',
      1710000400000
    );

    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceKey: 'feedback-fast',
          kind: 'direct',
          reason: '近期本机播放成功，优先直连',
          domain: 'fast.example',
          pingTimeMs: null,
          speedLabel: null,
          rankingSource: 'd1',
        }),
        expect.objectContaining({
          sourceKey: 'feedback-bad',
          kind: 'unavailable',
          reason: 'ios-native-stall',
          domain: 'bad.example',
          rankingSource: 'd1',
        }),
      ])
    );
    const fastRankScore = results.find(
      (result) => result.sourceKey === 'feedback-fast'
    )?.rankScore;
    const badRankScore = results.find(
      (result) => result.sourceKey === 'feedback-bad'
    )?.rankScore;
    expect(fastRankScore).toBeGreaterThan(
      badRankScore ?? Number.POSITIVE_INFINITY
    );
  });

  it('falls back to backend probe speed and latency when browser feedback has no speed metrics', async () => {
    const all = jest
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'probe-only',
            playbackDomain: 'rank.example',
            finalScore: 84,
            successRate: 92,
            directRate: 92,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: 1710000000000,
          },
        ],
      })
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'probe-only',
            domain: 'probe.example',
            kind: 'direct',
            reason: '后端首段探测通过',
            probeTimeMs: 510,
            resolutionLabel: '1080p',
            firstSegmentLatencyMs: 360,
            firstSegmentSpeedKbps: 1536,
            measuredAt: 1710000200000,
          },
        ],
      })
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'probe-only',
            playbackDomain: 'feedback.example',
            startupSuccess: 1,
            startupTimeMs: 3200,
            browserQuality: null,
            browserPingMs: null,
            browserSpeedLabel: null,
            sessionError: null,
            recordedAt: 1710000300000,
          },
        ],
      });
    const bind = jest.fn().mockReturnValue({ all });
    const prepare = jest.fn().mockReturnValue({ bind });

    const results = await readLatestSourceRanks(
      { DB: { prepare } },
      ['probe-only'],
      '24h',
      1710000400000
    );

    expect(results).toEqual([
      expect.objectContaining({
        sourceKey: 'probe-only',
        qualityLabel: '1080p',
        speedLabel: '187.5 KB/s',
        pingTimeMs: 360,
        latencyMs: 360,
        speedKbps: 1536,
      }),
    ]);
  });

  it('bounds repeated feedback influence on a source rank', async () => {
    const repeatedFailures = Array.from({ length: 100 }, (_, index) => ({
      sourceKey: 'alpha',
      playbackDomain: 'feedback.example',
      startupSuccess: 0,
      startupTimeMs: 9000,
      browserQuality: null,
      browserPingMs: null,
      browserSpeedLabel: null,
      sessionError: 'startup failed',
      recordedAt: 1710000300000 - index,
    }));
    const repeatedSuccesses = Array.from({ length: 100 }, (_, index) => ({
      sourceKey: 'beta',
      playbackDomain: 'feedback.example',
      startupSuccess: 1,
      startupTimeMs: 1000,
      browserQuality: null,
      browserPingMs: null,
      browserSpeedLabel: null,
      sessionError: null,
      recordedAt: 1710000300000 - index,
    }));
    const all = jest
      .fn()
      .mockResolvedValueOnce({
        results: ['alpha', 'beta'].map((sourceKey) => ({
          sourceKey,
          playbackDomain: 'rank.example',
          finalScore: 80,
          successRate: 90,
          directRate: 90,
          proxyRate: 0,
          unavailableRate: 0,
          updatedAt: 1710000000000,
        })),
      })
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce({
        results: [...repeatedFailures, ...repeatedSuccesses],
      });
    const bind = jest.fn().mockReturnValue({ all });
    const prepare = jest.fn().mockReturnValue({ bind });

    const results = await readLatestSourceRanks(
      { DB: { prepare } },
      ['alpha', 'beta'],
      '24h',
      1710000400000
    );

    expect(
      results.find((result) => result.sourceKey === 'alpha')?.rankScore
    ).toBe(40);
    expect(
      results.find((result) => result.sourceKey === 'beta')?.rankScore
    ).toBe(100);
  });

  it('dispatches all three independent D1 queries concurrently via Promise.all', async () => {
    const resolvers: Array<(value: { results: unknown[] }) => void> = [];
    const all = jest.fn(
      () =>
        new Promise<{ results: unknown[] }>((resolve) => {
          resolvers.push(resolve);
        })
    );
    const bind = jest.fn().mockReturnValue({ all });
    const prepare = jest.fn().mockReturnValue({ bind });

    const pending = readLatestSourceRanks(
      { DB: { prepare } },
      ['alpha'],
      '24h',
      1710000400000
    );

    // All four queries must be issued before the first one resolves.
    expect(prepare).toHaveBeenCalledTimes(4);
    expect(all).toHaveBeenCalledTimes(4);
    expect(resolvers).toHaveLength(4);

    resolvers[0]({
      results: [
        {
          sourceKey: 'alpha',
          playbackDomain: 'alpha.example',
          finalScore: 88,
          successRate: 95,
          directRate: 95,
          proxyRate: 0,
          unavailableRate: 0,
          updatedAt: 1710000000000,
        },
      ],
    });
    resolvers[1]({ results: [] });
    resolvers[2]({ results: [] });
    resolvers[3]({ results: [] });

    // Once the initial 4 queries settle, the 5th query aggregates dead-link stats
    // for the candidate domains discovered in those results.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(resolvers).toHaveLength(5);
    resolvers[4]({ results: [] });

    await expect(pending).resolves.toEqual([
      expect.objectContaining({
        sourceKey: 'alpha',
        kind: 'direct',
        rankScore: 88,
      }),
    ]);
  });

  it('computes decayed attributed stabilityScore from playback_qoe, demotes chronic-stall sources, and scores browserQuality', async () => {
    const now = 1710000400000;
    const all = jest
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'stable-1080p',
            playbackDomain: 'stable.example',
            finalScore: 80,
            stabilityScore: 72,
            successRate: 100,
            directRate: 100,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: now - 1000,
          },
          {
            sourceKey: 'stalling-480p',
            playbackDomain: 'stall.example',
            finalScore: 80,
            stabilityScore: 72,
            successRate: 100,
            directRate: 100,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: now - 1000,
          },
        ],
      })
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'stable-1080p',
            playbackDomain: 'stable.example',
            startupSuccess: 1,
            startupTimeMs: 3000,
            browserQuality: '1080p',
            browserPingMs: null,
            browserSpeedLabel: null,
            sessionError: null,
            recordedAt: now - 500,
          },
          {
            sourceKey: 'stalling-480p',
            playbackDomain: 'stall.example',
            startupSuccess: 1,
            startupTimeMs: 3000,
            browserQuality: '480p',
            browserPingMs: null,
            browserSpeedLabel: null,
            sessionError: null,
            recordedAt: now - 500,
          },
        ],
      })
      .mockResolvedValueOnce({
        results: [
          ...Array.from({ length: 4 }, () => ({
            sourceKey: 'stable-1080p',
            uninterrupted: 1,
            recovered: 0,
            failed: 0,
            attribution: null,
            receivedAt: now - 1000,
          })),
          ...Array.from({ length: 4 }, () => ({
            sourceKey: 'stalling-480p',
            uninterrupted: 0,
            recovered: 0,
            failed: 1,
            attribution: 'source_fault',
            receivedAt: now - 1000,
          })),
        ],
      });
    const prepare = jest.fn().mockReturnValue({ bind: () => ({ all }) });

    const results = await readLatestSourceRanks(
      { DB: { prepare } },
      ['stable-1080p', 'stalling-480p'],
      '24h',
      now
    );

    const stable = results.find((r) => r.sourceKey === 'stable-1080p');
    const stalling = results.find((r) => r.sourceKey === 'stalling-480p');
    expect(stable?.stabilityScore).toBeCloseTo(86, 2);
    expect(stalling?.stabilityScore).toBeCloseTo(36, 2);
    expect(stable?.rankScore).toBeGreaterThan(
      (stalling?.rankScore ?? Number.POSITIVE_INFINITY) + 20
    );
  });

  it('gracefully falls back when playback_qoe lacks source_key/attribution columns', async () => {
    const now = 1710000400000;
    const all = jest
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'alpha',
            playbackDomain: 'alpha.example',
            finalScore: 82,
            successRate: 95,
            directRate: 95,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: now - 1000,
          },
        ],
      })
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce({ results: [] })
      .mockRejectedValueOnce(new Error('no such column: source_key'));
    const prepare = jest.fn().mockReturnValue({ bind: () => ({ all }) });

    const results = await readLatestSourceRanks(
      { DB: { prepare } },
      ['alpha'],
      '24h',
      now
    );

    expect(results).toEqual([
      expect.objectContaining({
        sourceKey: 'alpha',
        kind: 'direct',
        rankScore: 82,
      }),
    ]);
  });

  it('computes domain dead-link penalty only when sampleCount >= 3 and deadRate >= 0.75', () => {
    expect(DOMAIN_DEAD_LINK_MIN_SAMPLES).toBe(3);
    expect(DOMAIN_DEAD_LINK_MIN_RATE).toBe(0.75);
    expect(DOMAIN_DEAD_LINK_RANK_PENALTY).toBe(45);

    expect(getDomainDeadLinkPenalty(null)).toBe(0);
    expect(getDomainDeadLinkPenalty(undefined)).toBe(0);
    expect(getDomainDeadLinkPenalty({ sampleCount: 0, deadCount: 0 })).toBe(0);
    expect(getDomainDeadLinkPenalty({ sampleCount: 2, deadCount: 2 })).toBe(0);
    expect(getDomainDeadLinkPenalty({ sampleCount: 3, deadCount: 2 })).toBe(0);
    expect(getDomainDeadLinkPenalty({ sampleCount: 4, deadCount: 2 })).toBe(0);
    expect(getDomainDeadLinkPenalty({ sampleCount: 4, deadCount: 3 })).toBe(
      -45
    );
    expect(getDomainDeadLinkPenalty({ sampleCount: 3, deadCount: 3 })).toBe(
      -45
    );
    expect(getDomainDeadLinkPenalty({ sampleCount: 10, deadCount: 8 })).toBe(
      -45
    );
    expect(
      getDomainDeadLinkPenalty({ sampleCount: Number.NaN, deadCount: 3 })
    ).toBe(0);
  });

  it('demotes dead-link domains in rankScore and rankScoreWithoutCron without hiding them', async () => {
    const now = 1710000400000;
    const all = jest
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'dead-cdn-source',
            playbackDomain: 'V.Fengbao15.com',
            finalScore: 90,
            successRate: 95,
            directRate: 95,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: now - 1000,
          },
          {
            sourceKey: 'healthy-cdn-source',
            playbackDomain: 'healthy.example.com',
            finalScore: 78,
            successRate: 92,
            directRate: 92,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: now - 1000,
          },
          {
            sourceKey: 'borderline-cdn-source',
            playbackDomain: 'borderline.example.com',
            finalScore: 76,
            successRate: 88,
            directRate: 88,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: now - 1000,
          },
        ],
      })
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'dead-cdn-source',
            playbackDomain: 'v.fengbao15.com',
            startupSuccess: 1,
            startupTimeMs: 2000,
            browserQuality: null,
            browserPingMs: null,
            browserSpeedLabel: null,
            sessionError: null,
            recordedAt: now - 500,
          },
          {
            sourceKey: 'feedback-dead-cdn',
            playbackDomain: 'play.dyttzyv.com',
            startupSuccess: 1,
            startupTimeMs: 2000,
            browserQuality: null,
            browserPingMs: null,
            browserSpeedLabel: null,
            sessionError: null,
            recordedAt: now - 500,
          },
        ],
      })
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce({
        results: [
          {
            playbackDomain: 'v.fengbao15.com',
            sampleCount: 4,
            deadCount: 3,
          },
          {
            playbackDomain: 'play.dyttzyv.com',
            sampleCount: 3,
            deadCount: 3,
          },
          {
            playbackDomain: 'healthy.example.com',
            sampleCount: 10,
            deadCount: 1,
          },
          {
            playbackDomain: 'borderline.example.com',
            sampleCount: 2,
            deadCount: 2,
          },
        ],
      });
    const prepare = jest.fn().mockReturnValue({ bind: () => ({ all }) });

    const results = await readLatestSourceRanks(
      { DB: { prepare } },
      [
        'dead-cdn-source',
        'healthy-cdn-source',
        'borderline-cdn-source',
        'feedback-dead-cdn',
      ],
      '24h',
      now
    );

    const deadCdn = results.find((r) => r.sourceKey === 'dead-cdn-source');
    const healthyCdn = results.find(
      (r) => r.sourceKey === 'healthy-cdn-source'
    );
    const borderlineCdn = results.find(
      (r) => r.sourceKey === 'borderline-cdn-source'
    );
    const feedbackDeadCdn = results.find(
      (r) => r.sourceKey === 'feedback-dead-cdn'
    );

    // Dead-link domains remain present with kind intact (never hidden from manual selection),
    // while their rankScore and rankScoreWithoutCron are demoted by 45 points.
    expect(deadCdn).toEqual(
      expect.objectContaining({
        sourceKey: 'dead-cdn-source',
        kind: 'direct',
        rankScore: 53, // 90 + 8 (feedback) - 45 (dead-domain penalty)
        rankScoreWithoutCron: 13, // 50 + 8 (feedback) - 45 (dead-domain penalty)
      })
    );
    expect(feedbackDeadCdn).toEqual(
      expect.objectContaining({
        sourceKey: 'feedback-dead-cdn',
        kind: 'direct',
        rankScore: 13, // 50 + 8 (feedback) - 45 (dead-domain penalty)
      })
    );
    expect(healthyCdn?.rankScore).toBe(78);
    expect(borderlineCdn?.rankScore).toBe(76);
    expect(healthyCdn?.rankScore).toBeGreaterThan(deadCdn?.rankScore ?? 999);
  });

  it('gracefully tolerates failures in domain dead-link aggregation queries', async () => {
    const now = 1710000400000;
    const all = jest
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'alpha',
            playbackDomain: 'v.fengbao15.com',
            finalScore: 85,
            successRate: 95,
            directRate: 95,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: now - 1000,
          },
        ],
      })
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce({ results: [] })
      .mockRejectedValueOnce(new Error('no such column: upstream_status'));
    const prepare = jest.fn().mockReturnValue({ bind: () => ({ all }) });

    const results = await readLatestSourceRanks(
      { DB: { prepare } },
      ['alpha'],
      '24h',
      now
    );

    expect(results).toEqual([
      expect.objectContaining({
        sourceKey: 'alpha',
        kind: 'direct',
        rankScore: 85,
        rankScoreWithoutCron: 0,
      }),
    ]);
  });
});
