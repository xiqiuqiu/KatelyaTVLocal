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

  it('excludes CF 403/444 from domain dead-link SQL while counting 404/410/451 and >= 500', async () => {
    const now = 1710000400000;
    const all = jest
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'ffzy-1',
            playbackDomain: 'cdn.ffzy-ting.com',
            finalScore: 70,
            successRate: 90,
            directRate: 90,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: now - 1000,
          },
          {
            sourceKey: 'dead-404',
            playbackDomain: 'dead.example.com',
            finalScore: 70,
            successRate: 90,
            directRate: 90,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: now - 1000,
          },
        ],
      })
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce({
        results: [
          {
            playbackDomain: 'cdn.ffzy-ting.com',
            sampleCount: 5,
            deadCount: 0, // 403/444 rows are excluded from deadCount
          },
          {
            playbackDomain: 'dead.example.com',
            sampleCount: 4,
            deadCount: 4, // 404/410/451 rows are counted as dead
          },
        ],
      });
    const prepare = jest.fn().mockReturnValue({ bind: () => ({ all }) });

    const results = await readLatestSourceRanks(
      { DB: { prepare } },
      ['ffzy-1', 'dead-404'],
      '24h',
      now
    );

    const domainDeadLinkSql = prepare.mock.calls[4][0] as string;
    expect(domainDeadLinkSql).toContain('upstream_status IN (404, 410, 451)');
    expect(domainDeadLinkSql).toContain('upstream_status >= 500');
    expect(domainDeadLinkSql).not.toContain('403');
    expect(domainDeadLinkSql).not.toContain('444');
    expect(domainDeadLinkSql).not.toContain("probe_kind = 'unavailable'");

    expect(results.find((r) => r.sourceKey === 'ffzy-1')?.rankScore).toBe(70);
    expect(results.find((r) => r.sourceKey === 'dead-404')?.rankScore).toBe(25);
  });

  it('S1 CN cold start: neutralizes CF 403/444 probes and boosts CN route profiles over global sources', async () => {
    const now = 1710000400000;
    const all = jest
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'zy360-1',
            playbackDomain: 'cdn.maowushi.com',
            finalScore: 55,
            successRate: 90,
            directRate: 90,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: now - 1000,
          },
          {
            sourceKey: 'jinyingzy-1',
            playbackDomain: 'play.kuktxu.com',
            finalScore: 55,
            successRate: 90,
            directRate: 90,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: now - 1000,
          },
          {
            sourceKey: 'ffzy-1',
            playbackDomain: 'cdn.ffzy-ting.com',
            finalScore: 12,
            successRate: 0,
            directRate: 0,
            proxyRate: 0,
            unavailableRate: 100,
            updatedAt: now - 1000,
          },
          {
            sourceKey: 'global-us-1',
            playbackDomain: 'cdn.global-us.example',
            finalScore: 58,
            successRate: 95,
            directRate: 95,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: now - 1000,
          },
        ],
      })
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'ffzy-1',
            domain: 'cdn.ffzy-ting.com',
            kind: 'unavailable',
            reason: 'HTTP 403',
            upstreamStatus: 403,
            probeTimeMs: 120,
            resolutionLabel: null,
            firstSegmentLatencyMs: null,
            firstSegmentSpeedKbps: null,
            measuredAt: now - 500,
          },
        ],
      })
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce({ results: [] });
    const prepare = jest.fn().mockReturnValue({ bind: () => ({ all }) });

    const results = await readLatestSourceRanks(
      { DB: { prepare } },
      ['zy360-1', 'jinyingzy-1', 'ffzy-1', 'global-us-1'],
      '24h',
      now,
      { networkRegion: 'cn' }
    );

    const feedbackSql = prepare.mock.calls[2][0] as string;
    expect(feedbackSql).toContain(
      "AND (network_region = 'cn' OR network_region IS NULL)"
    );

    const byKey = new Map(results.map((r) => [r.sourceKey, r]));
    expect(byKey.get('zy360-1')).toMatchObject({
      kind: 'direct',
      routeProfile: 'cn-direct',
      rankScore: 73, // 55 + 18
    });
    expect(byKey.get('jinyingzy-1')).toMatchObject({
      kind: 'direct',
      routeProfile: 'cn-hybrid',
      rankScore: 66, // 55 + 11
    });
    expect(byKey.get('ffzy-1')).toMatchObject({
      kind: 'unknown',
      reason: '服务端节点受限，待本机验证',
      routeProfile: 'cn-geofenced',
      rankScore: 60, // neutralized 50 + 10
    });
    expect(byKey.get('global-us-1')).toMatchObject({
      kind: 'direct',
      routeProfile: 'global',
      rankScore: 58, // 58 + 0
    });
  });

  it('S2 CN bucket isolation: promotes CF-403 CN source on real browser successes, compresses CF RTT score, and ignores placeholder speeds', async () => {
    const now = 1710000400000;
    const all = jest
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'ffzy-1',
            playbackDomain: 'cdn.ffzy-bofang.com',
            finalScore: 10,
            successRate: 0,
            directRate: 0,
            proxyRate: 0,
            unavailableRate: 100,
            updatedAt: now - 1000,
          },
          {
            sourceKey: 'global-us-1',
            playbackDomain: 'cdn.global-us.example',
            finalScore: 90,
            successRate: 100,
            directRate: 100,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: now - 1000,
          },
        ],
      })
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'ffzy-1',
            domain: 'cdn.ffzy-bofang.com',
            kind: 'unavailable',
            reason: 'HTTP 444',
            upstreamStatus: 444,
            probeTimeMs: 110,
            resolutionLabel: null,
            firstSegmentLatencyMs: null,
            firstSegmentSpeedKbps: null,
            measuredAt: now - 500,
          },
        ],
      })
      .mockResolvedValueOnce({
        results: [
          // 4 fast CN successes for ffzy-1 (including one placeholder speed that must be ignored)
          {
            sourceKey: 'ffzy-1',
            playbackDomain: 'cdn.ffzy-bofang.com',
            startupSuccess: 1,
            startupTimeMs: 900,
            browserQuality: '1080p',
            browserPingMs: 95,
            browserSpeedLabel: '待检测，可尝试',
            sessionError: null,
            recordedAt: now - 100,
          },
          {
            sourceKey: 'ffzy-1',
            playbackDomain: 'cdn.ffzy-bofang.com',
            startupSuccess: 1,
            startupTimeMs: 1100,
            browserQuality: '1080p',
            browserPingMs: 105,
            browserSpeedLabel: '2.4 MB/s',
            sessionError: null,
            recordedAt: now - 200,
          },
          {
            sourceKey: 'ffzy-1',
            playbackDomain: 'cdn.ffzy-bofang.com',
            startupSuccess: 1,
            startupTimeMs: 1200,
            browserQuality: '1080p',
            browserPingMs: 110,
            browserSpeedLabel: '2.1 MB/s',
            sessionError: null,
            recordedAt: now - 300,
          },
          // 3 slow/failing CN samples for global-us-1 (despite CF finalScore=90)
          {
            sourceKey: 'global-us-1',
            playbackDomain: 'cdn.global-us.example',
            startupSuccess: 0,
            startupTimeMs: 7000,
            browserQuality: null,
            browserPingMs: null,
            browserSpeedLabel: '待检测，可尝试',
            sessionError: 'timeout',
            recordedAt: now - 150,
          },
          {
            sourceKey: 'global-us-1',
            playbackDomain: 'cdn.global-us.example',
            startupSuccess: 1,
            startupTimeMs: 6500,
            browserQuality: '720p',
            browserPingMs: 1800,
            browserSpeedLabel: '120 KB/s',
            sessionError: null,
            recordedAt: now - 250,
          },
          {
            sourceKey: 'global-us-1',
            playbackDomain: 'cdn.global-us.example',
            startupSuccess: 0,
            startupTimeMs: 8000,
            browserQuality: null,
            browserPingMs: null,
            browserSpeedLabel: null,
            sessionError: 'timeout',
            recordedAt: now - 350,
          },
        ],
      })
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce({ results: [] });
    const prepare = jest.fn().mockReturnValue({ bind: () => ({ all }) });

    const results = await readLatestSourceRanks(
      { DB: { prepare } },
      ['ffzy-1', 'global-us-1'],
      '24h',
      now,
      { networkRegion: 'cn' }
    );

    const ffzy = results.find((r) => r.sourceKey === 'ffzy-1');
    const globalUs = results.find((r) => r.sourceKey === 'global-us-1');

    expect(ffzy).toMatchObject({
      kind: 'direct',
      reason: '近期本机播放成功，优先直连',
      routeProfile: 'cn-geofenced',
      speedLabel: '2.4 MB/s', // skipped '待检测，可尝试'
      speedSource: 'feedback',
    });
    // Compressed CF score: 50 + (90 - 50) * 0.2 = 58; minus feedback penalty -> far below ffzy
    expect(globalUs?.rankScore).toBeLessThan(30);
    expect(ffzy?.rankScore).toBeGreaterThan(80);
  });

  it('S4/S5 overseas bucket isolation & real-user 3x-fail true-403 eviction: evicts failing sources with -55 penalty and zero CN prior', async () => {
    const now = 1710000400000;
    const all = jest
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'ffzy-1',
            playbackDomain: 'cdn.ffzy-ting.com',
            finalScore: 20,
            successRate: 0,
            directRate: 0,
            proxyRate: 0,
            unavailableRate: 100,
            updatedAt: now - 1000,
          },
          {
            sourceKey: 'true-403-dead',
            playbackDomain: 'dead403.example.com',
            finalScore: 70,
            successRate: 80,
            directRate: 80,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: now - 1000,
          },
          {
            sourceKey: 'global-us-1',
            playbackDomain: 'cdn.global-us.example',
            finalScore: 80,
            successRate: 95,
            directRate: 95,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: now - 1000,
          },
        ],
      })
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'ffzy-1',
            domain: 'cdn.ffzy-ting.com',
            kind: 'unavailable',
            reason: 'HTTP 403',
            upstreamStatus: 403,
            probeTimeMs: 100,
            resolutionLabel: null,
            firstSegmentLatencyMs: null,
            firstSegmentSpeedKbps: null,
            measuredAt: now - 500,
          },
          {
            sourceKey: 'true-403-dead',
            domain: 'dead403.example.com',
            kind: 'unavailable',
            reason: 'HTTP 403',
            upstreamStatus: 403,
            probeTimeMs: 100,
            resolutionLabel: null,
            firstSegmentLatencyMs: null,
            firstSegmentSpeedKbps: null,
            measuredAt: now - 500,
          },
        ],
      })
      .mockResolvedValueOnce({
        results: [
          // Overseas users get 3x failures on ffzy-1 and true-403-dead
          ...Array.from({ length: 3 }, (_, idx) => ({
            sourceKey: 'ffzy-1',
            playbackDomain: 'cdn.ffzy-ting.com',
            startupSuccess: 0,
            startupTimeMs: 3000,
            browserQuality: null,
            browserPingMs: null,
            browserSpeedLabel: null,
            sessionError: 'HTTP 403',
            recordedAt: now - 100 * (idx + 1),
          })),
          ...Array.from({ length: 3 }, (_, idx) => ({
            sourceKey: 'true-403-dead',
            playbackDomain: 'dead403.example.com',
            startupSuccess: 0,
            startupTimeMs: 2500,
            browserQuality: null,
            browserPingMs: null,
            browserSpeedLabel: null,
            sessionError: 'HTTP 403',
            recordedAt: now - 100 * (idx + 1),
          })),
          // Overseas users succeed on global-us-1
          ...Array.from({ length: 3 }, (_, idx) => ({
            sourceKey: 'global-us-1',
            playbackDomain: 'cdn.global-us.example',
            startupSuccess: 1,
            startupTimeMs: 900,
            browserQuality: '1080p',
            browserPingMs: 70,
            browserSpeedLabel: '3.0 MB/s',
            sessionError: null,
            recordedAt: now - 100 * (idx + 1),
          })),
        ],
      })
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce({ results: [] });
    const prepare = jest.fn().mockReturnValue({ bind: () => ({ all }) });

    const results = await readLatestSourceRanks(
      { DB: { prepare } },
      ['ffzy-1', 'true-403-dead', 'global-us-1'],
      '24h',
      now,
      { networkRegion: 'overseas' }
    );

    const feedbackSql = prepare.mock.calls[2][0] as string;
    expect(feedbackSql).toContain("AND network_region = 'overseas'");
    expect(feedbackSql).not.toContain('network_region IS NULL');

    const ffzy = results.find((r) => r.sourceKey === 'ffzy-1');
    const trueDead = results.find((r) => r.sourceKey === 'true-403-dead');
    const globalUs = results.find((r) => r.sourceKey === 'global-us-1');

    expect(ffzy).toMatchObject({
      kind: 'unavailable',
      routeProfile: 'cn-geofenced',
    });
    expect(trueDead).toMatchObject({
      kind: 'unavailable',
      routeProfile: 'global',
    });
    // Both received -55 real-bucket dead penalty plus negative feedback adjustment
    expect(ffzy?.rankScore).toBeLessThan(-30);
    expect(trueDead?.rankScore).toBeLessThan(-30);
    expect(globalUs).toMatchObject({
      kind: 'direct',
      routeProfile: 'global',
    });
    expect(globalUs?.rankScore).toBeGreaterThan(80);
  });

  it('gracefully falls back to legacy feedback query when unmigrated DB lacks network_region column', async () => {
    const now = 1710000400000;
    const all = jest
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'zy360-1',
            playbackDomain: 'cdn.maowushi.com',
            finalScore: 60,
            successRate: 95,
            directRate: 95,
            proxyRate: 0,
            unavailableRate: 0,
            updatedAt: now - 1000,
          },
        ],
      })
      .mockResolvedValueOnce({ results: [] })
      // Regional feedback query fails on unmigrated DB
      .mockRejectedValueOnce(new Error('no such column: network_region'))
      // QoE query
      .mockResolvedValueOnce({ results: [] })
      // Legacy feedback fallback query succeeds
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'zy360-1',
            playbackDomain: 'cdn.maowushi.com',
            startupSuccess: 1,
            startupTimeMs: 1000,
            browserQuality: '1080p',
            browserPingMs: 80,
            browserSpeedLabel: '2.0 MB/s',
            sessionError: null,
            recordedAt: now - 500,
          },
        ],
      })
      // Domain dead-link stats query
      .mockResolvedValueOnce({ results: [] });
    const prepare = jest.fn().mockReturnValue({ bind: () => ({ all }) });

    const results = await readLatestSourceRanks(
      { DB: { prepare } },
      ['zy360-1'],
      '24h',
      now,
      { networkRegion: 'cn' }
    );

    expect(results).toEqual([
      expect.objectContaining({
        sourceKey: 'zy360-1',
        kind: 'direct',
        routeProfile: 'cn-direct',
        speedLabel: '2.0 MB/s',
      }),
    ]);
  });

  it('evicts a source with 3 consecutive latest failures even after an older success in the 7-day window', async () => {
    const now = 1_700_000_000_000;
    const all = jest
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'ffzy-1',
            playbackDomain: 'cdn.ffzy-ting.com',
            finalScore: 50,
            successRate: 50,
            directRate: 50,
            proxyRate: 0,
            unavailableRate: 50,
            updatedAt: now - 1000,
          },
        ],
      })
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'ffzy-1',
            domain: 'cdn.ffzy-ting.com',
            kind: 'unavailable',
            reason: 'HTTP 403',
            upstreamStatus: 403,
            probeTimeMs: 100,
            resolutionLabel: null,
            firstSegmentLatencyMs: null,
            firstSegmentSpeedKbps: null,
            measuredAt: now - 500,
          },
        ],
      })
      .mockResolvedValueOnce({
        results: [
          // Latest 3 consecutive failures (recorded_at DESC), followed by 1 older success
          {
            sourceKey: 'ffzy-1',
            playbackDomain: 'cdn.ffzy-ting.com',
            startupSuccess: 0,
            startupTimeMs: 4000,
            browserQuality: null,
            browserPingMs: null,
            browserSpeedLabel: null,
            sessionError: 'HTTP 403',
            recordedAt: now - 100,
          },
          {
            sourceKey: 'ffzy-1',
            playbackDomain: 'cdn.ffzy-ting.com',
            startupSuccess: 0,
            startupTimeMs: 4000,
            browserQuality: null,
            browserPingMs: null,
            browserSpeedLabel: null,
            sessionError: 'HTTP 403',
            recordedAt: now - 200,
          },
          {
            sourceKey: 'ffzy-1',
            playbackDomain: 'cdn.ffzy-ting.com',
            startupSuccess: 0,
            startupTimeMs: 4000,
            browserQuality: null,
            browserPingMs: null,
            browserSpeedLabel: null,
            sessionError: 'HTTP 403',
            recordedAt: now - 300,
          },
          {
            sourceKey: 'ffzy-1',
            playbackDomain: 'cdn.ffzy-ting.com',
            startupSuccess: 1,
            startupTimeMs: 1200,
            browserQuality: '1080p',
            browserPingMs: 120,
            browserSpeedLabel: '2.0 MB/s',
            sessionError: null,
            recordedAt: now - 5 * 24 * 60 * 60 * 1000,
          },
        ],
      })
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce({ results: [] });

    const prepare = jest.fn().mockReturnValue({ bind: () => ({ all }) });
    const results = await readLatestSourceRanks(
      { DB: { prepare } },
      ['ffzy-1'],
      '24h',
      now,
      { networkRegion: 'cn' }
    );

    expect(results[0]).toMatchObject({
      sourceKey: 'ffzy-1',
      kind: 'unavailable',
    });
    expect(results[0].rankScore).toBeLessThan(0);
  });

  it('does not leak legacy CN feedback rows into overseas bucket on unmigrated DBs', async () => {
    const now = 1_700_000_000_000;
    const all = jest
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            sourceKey: 'zy360-1',
            playbackDomain: 'cdn.maowushi.com',
            finalScore: 55,
            successRate: 80,
            directRate: 80,
            proxyRate: 0,
            unavailableRate: 20,
            updatedAt: now - 1000,
          },
        ],
      })
      .mockResolvedValueOnce({ results: [] })
      .mockRejectedValueOnce(new Error('no such column: network_region'))
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce({ results: [] });

    const prepare = jest.fn().mockReturnValue({ bind: () => ({ all }) });
    const results = await readLatestSourceRanks(
      { DB: { prepare } },
      ['zy360-1'],
      '24h',
      now,
      { networkRegion: 'overseas' }
    );

    // Only 5 queries: snapshot, probe, failed regional feedback (no legacy fallback for overseas), qoe, dead-link
    expect(all).toHaveBeenCalledTimes(5);
    expect(results[0]).toMatchObject({
      sourceKey: 'zy360-1',
      speedLabel: null,
    });
  });
});
