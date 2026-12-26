import {
  computeDecayedStabilityScore,
  DEFAULT_STABILITY_SCORE,
  scoreSource,
} from '@/lib/source-ranking/scoring';

describe('source ranking scoring', () => {
  it('matches the balanced scoring formula with graceful optional fallbacks', () => {
    // healthScore = 40*0.5 + 10*0.3 - 90*0.6 = -31
    // stabilityScore = 72 (prior fallback)
    // qualityScore = 40 (480p)
    // speedScore = 10 (500 / 50)
    // latencyScore = 50 (neutral fallback)
    // final = -31*0.20 + 72*0.25 + 40*0.25 + 10*0.22 + 50*0.08 = -6.2 + 18 + 10 + 2.2 + 4 = 28
    expect(
      scoreSource({
        successRate: 40,
        directRate: 10,
        unavailableRate: 90,
        avgSpeedKbps: 500,
        resolutionLabel: '480p',
      })
    ).toEqual({
      healthScore: -31,
      stabilityScore: DEFAULT_STABILITY_SCORE,
      speedScore: 10,
      qualityScore: 40,
      latencyScore: 50,
      finalScore: 28,
    });
  });

  it('prefers stable direct high-quality source over stuttering 4K or weak sources', () => {
    const stable1080p = scoreSource({
      successRate: 100,
      directRate: 100,
      unavailableRate: 0,
      avgSpeedKbps: 5000,
      resolutionLabel: '1080p',
      stabilityScore: 92,
      latencyMs: 250,
    });

    const stuttering4k = scoreSource({
      successRate: 100,
      directRate: 100,
      unavailableRate: 0,
      avgSpeedKbps: 3000,
      resolutionLabel: '4K',
      stabilityScore: 28,
      latencyMs: 1200,
    });

    const weak = scoreSource({
      successRate: 70,
      directRate: 40,
      unavailableRate: 30,
      avgSpeedKbps: 600,
      resolutionLabel: '720p',
      stabilityScore: 60,
      latencyMs: 2200,
    });

    expect(stable1080p.finalScore).toBeGreaterThan(stuttering4k.finalScore);
    expect(stable1080p.finalScore).toBeGreaterThan(weak.finalScore);
    expect(stable1080p.healthScore).toBeGreaterThan(weak.healthScore);
    expect(stable1080p.qualityScore).toBeGreaterThan(weak.qualityScore);
  });

  it('scores headroomRatio over raw speed when provided and handles latency bounds', () => {
    const tightHeadroom = scoreSource({
      successRate: 100,
      directRate: 100,
      unavailableRate: 0,
      avgSpeedKbps: 4000,
      headroomRatio: 0.8,
      resolutionLabel: '1080p',
      latencyMs: 3500,
    });

    const ampleHeadroom = scoreSource({
      successRate: 100,
      directRate: 100,
      unavailableRate: 0,
      avgSpeedKbps: 4000,
      headroomRatio: 3.0,
      resolutionLabel: '1080p',
      latencyMs: 150,
    });

    expect(tightHeadroom.speedScore).toBe(28);
    expect(tightHeadroom.latencyScore).toBe(0);
    expect(ampleHeadroom.speedScore).toBe(92);
    expect(ampleHeadroom.latencyScore).toBe(100);
    expect(ampleHeadroom.finalScore).toBeGreaterThan(tightHeadroom.finalScore);
  });

  it('falls back to baseline scores when speed or resolution is missing', () => {
    expect(
      scoreSource({
        successRate: 80,
        directRate: 50,
        unavailableRate: 10,
        avgSpeedKbps: null,
        resolutionLabel: null,
      })
    ).toMatchObject({
      stabilityScore: 72,
      speedScore: 35,
      qualityScore: 35,
      latencyScore: 50,
    });
  });

  describe('computeDecayedStabilityScore', () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const NOW = 1_800_000_000_000;

    it('returns the Bayesian prior (72) when there are no QoE samples', () => {
      expect(computeDecayedStabilityScore([], { now: NOW })).toBe(72);
    });

    it('weights clean, network_suspect, single, and source_fault attributions in strict order', () => {
      const makeBatch = (
        kind: 'clean' | 'network_suspect' | 'single' | 'source_fault'
      ) =>
        Array.from({ length: 4 }, () =>
          kind === 'clean'
            ? {
                uninterrupted: 1,
                recovered: 0,
                failed: 0,
                attribution: null,
                receivedAt: NOW,
              }
            : {
                uninterrupted: 0,
                recovered: 0,
                failed: 1,
                attribution: kind,
                receivedAt: NOW,
              }
        );

      const clean = computeDecayedStabilityScore(makeBatch('clean'), {
        now: NOW,
      });
      const networkSuspect = computeDecayedStabilityScore(
        makeBatch('network_suspect'),
        { now: NOW }
      );
      const single = computeDecayedStabilityScore(makeBatch('single'), {
        now: NOW,
      });
      const sourceFault = computeDecayedStabilityScore(
        makeBatch('source_fault'),
        { now: NOW }
      );

      expect(clean).toBeCloseTo(86, 2);
      expect(networkSuspect).toBeCloseTo(62.61, 2);
      expect(single).toBeCloseTo(46.45, 2);
      expect(sourceFault).toBeCloseTo(36, 2);
      expect(clean).toBeGreaterThan(72);
      expect(72).toBeGreaterThan(networkSuspect);
      expect(networkSuspect).toBeGreaterThan(single);
      expect(single).toBeGreaterThan(sourceFault);
    });

    it('applies exponential time decay with 3-day half-life', () => {
      const freshFault = computeDecayedStabilityScore(
        [
          {
            uninterrupted: 0,
            recovered: 0,
            failed: 1,
            attribution: 'source_fault',
            receivedAt: NOW,
          },
        ],
        { now: NOW }
      );
      const sixDayOldFault = computeDecayedStabilityScore(
        [
          {
            uninterrupted: 0,
            recovered: 0,
            failed: 1,
            attribution: 'source_fault',
            receivedAt: NOW - 6 * DAY_MS,
          },
        ],
        { now: NOW }
      );

      // Fresh fault: 2.88 / (4 + 1) = 57.6; 6-day-old fault (2 half-lives, 0.25 weight): 2.88 / 4.25 = 67.76
      expect(freshFault).toBeCloseTo(57.6, 2);
      expect(sixDayOldFault).toBeCloseTo(67.76, 2);
      expect(sixDayOldFault).toBeGreaterThan(freshFault);
    });
  });
});
