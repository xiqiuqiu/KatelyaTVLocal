import {
  type AutoQualityUpgradeCandidate,
  type AutoQualityUpgradeInput,
  AUTO_QUALITY_UPGRADE_EARLY_WINDOW_MS,
  evaluateAutoQualityUpgrade,
  getQualityTierRank,
  parseSpeedLabelToBps,
  resolveVideoQualityLabel,
} from './playback-quality-upgrade';

function makeCandidate(
  overrides: Partial<AutoQualityUpgradeCandidate> = {}
): AutoQualityUpgradeCandidate {
  return {
    sourceKey: 'hd-source-1',
    kind: 'direct',
    hasCurrentEpisode: true,
    quality: '1080p',
    stabilityScore: 84,
    headroomRatio: 2.2,
    speedBps: 12_000_000,
    ...overrides,
  };
}

function makeInput(
  overrides: Partial<AutoQualityUpgradeInput> = {}
): AutoQualityUpgradeInput {
  return {
    currentSourceKey: 'base-source-1',
    currentQuality: '720p',
    currentEpisodeIndex: 0,
    userManuallyPinnedSource: false,
    alreadyUpgradedThisEpisode: false,
    upgradeInFlight: false,
    elapsedPlaybackMs: 12_000,
    isPaused: false,
    isSeeking: false,
    isEnded: false,
    isDocumentHidden: false,
    isRecoveryActive: false,
    isVideoLoading: false,
    failedUpgradeKeys: new Set<string>(),
    candidates: [makeCandidate()],
    ...overrides,
  };
}

describe('playback-quality-upgrade', () => {
  describe('getQualityTierRank', () => {
    it('maps standard resolution labels in strict ascending order', () => {
      expect(getQualityTierRank('4K')).toBe(5);
      expect(getQualityTierRank('2K')).toBe(4);
      expect(getQualityTierRank('1080p')).toBe(3);
      expect(getQualityTierRank('720p')).toBe(2);
      expect(getQualityTierRank('480p')).toBe(1);
      expect(getQualityTierRank('SD')).toBe(0);
    });

    it('handles case-insensitivity and unknown/empty values', () => {
      expect(getQualityTierRank('4k')).toBe(5);
      expect(getQualityTierRank(' 1080P ')).toBe(3);
      expect(getQualityTierRank('未知')).toBe(-1);
      expect(getQualityTierRank('')).toBe(-1);
      expect(getQualityTierRank(null)).toBe(-1);
      expect(getQualityTierRank(undefined)).toBe(-1);
    });
  });

  describe('resolveVideoQualityLabel', () => {
    it('classifies widescreen aspect ratios accurately without downgrading', () => {
      expect(resolveVideoQualityLabel(1608, 3840)).toBe('4K');
      expect(resolveVideoQualityLabel(1080, 2560)).toBe('2K');
      expect(resolveVideoQualityLabel(816, 1920)).toBe('1080p');
      expect(resolveVideoQualityLabel(1072, 1920)).toBe('1080p');
      expect(resolveVideoQualityLabel(536, 1280)).toBe('720p');
      expect(resolveVideoQualityLabel(360, 854)).toBe('480p');
      expect(resolveVideoQualityLabel(360, 640)).toBe('SD');
      expect(resolveVideoQualityLabel(0, 1920)).toBeNull();
    });
  });

  describe('parseSpeedLabelToBps', () => {
    it('parses MB/s, KB/s, Mbps, and kbps labels', () => {
      expect(parseSpeedLabelToBps('2.5 MB/s')).toBe(2.5 * 1024 * 8192);
      expect(parseSpeedLabelToBps('800 KB/s')).toBe(800 * 8192);
      expect(parseSpeedLabelToBps('10 Mbps')).toBe(10_000_000);
      expect(parseSpeedLabelToBps('未知')).toBeNull();
      expect(parseSpeedLabelToBps(null)).toBeNull();
    });
  });

  describe('evaluateAutoQualityUpgrade', () => {
    it('upgrades from 720p to a verified smooth direct 1080p candidate inside the early window', () => {
      const decision = evaluateAutoQualityUpgrade(makeInput());
      expect(decision).toEqual({
        shouldUpgrade: true,
        targetSourceKey: 'hd-source-1',
        targetQuality: '1080p',
        reason: 'higher-quality-direct-candidate',
      });
    });

    it('blocks upgrade when user manually pinned a source (ADR 0009)', () => {
      const decision = evaluateAutoQualityUpgrade(
        makeInput({ userManuallyPinnedSource: true })
      );
      expect(decision).toEqual({
        shouldUpgrade: false,
        reason: 'manual-source-pinned',
      });
    });

    it('enforces max 1 auto-upgrade per episode and blocks concurrent in-flight upgrades', () => {
      expect(
        evaluateAutoQualityUpgrade(
          makeInput({ alreadyUpgradedThisEpisode: true })
        )
      ).toEqual({
        shouldUpgrade: false,
        reason: 'already-upgraded-episode',
      });

      expect(
        evaluateAutoQualityUpgrade(makeInput({ upgradeInFlight: true }))
      ).toEqual({
        shouldUpgrade: false,
        reason: 'upgrade-in-flight',
      });
    });

    it('blocks upgrade outside the 45s early grace window', () => {
      expect(
        evaluateAutoQualityUpgrade(
          makeInput({
            elapsedPlaybackMs: AUTO_QUALITY_UPGRADE_EARLY_WINDOW_MS + 1,
          })
        )
      ).toEqual({
        shouldUpgrade: false,
        reason: 'outside-early-window',
      });

      expect(
        evaluateAutoQualityUpgrade(
          makeInput({ elapsedPlaybackMs: AUTO_QUALITY_UPGRADE_EARLY_WINDOW_MS })
        ).shouldUpgrade
      ).toBe(true);
    });

    it('blocks upgrade when paused, seeking, ended, hidden, loading, or in recovery', () => {
      expect(
        evaluateAutoQualityUpgrade(makeInput({ isPaused: true })).reason
      ).toBe('playback-paused');
      expect(
        evaluateAutoQualityUpgrade(makeInput({ isSeeking: true })).reason
      ).toBe('playback-seeking');
      expect(
        evaluateAutoQualityUpgrade(makeInput({ isEnded: true })).reason
      ).toBe('playback-ended');
      expect(
        evaluateAutoQualityUpgrade(makeInput({ isDocumentHidden: true })).reason
      ).toBe('document-hidden');
      expect(
        evaluateAutoQualityUpgrade(makeInput({ isRecoveryActive: true })).reason
      ).toBe('recovery-active');
      expect(
        evaluateAutoQualityUpgrade(makeInput({ isVideoLoading: true })).reason
      ).toBe('video-loading');
    });

    it('does not upgrade blindly when current playback quality is unknown', () => {
      expect(
        evaluateAutoQualityUpgrade(makeInput({ currentQuality: '未知' }))
      ).toEqual({
        shouldUpgrade: false,
        reason: 'current-quality-unknown',
      });
    });

    it('rejects candidates that are not direct, lack current episode, or are equal/lower quality', () => {
      const decision = evaluateAutoQualityUpgrade(
        makeInput({
          candidates: [
            makeCandidate({ sourceKey: 'playable-hd', kind: 'playable' }),
            makeCandidate({ sourceKey: 'unknown-hd', kind: 'unknown' }),
            makeCandidate({
              sourceKey: 'missing-ep',
              hasCurrentEpisode: false,
            }),
            makeCandidate({ sourceKey: 'same-tier', quality: '720p' }),
            makeCandidate({ sourceKey: 'lower-tier', quality: '480p' }),
            makeCandidate({ sourceKey: 'base-source-1', quality: '4K' }),
          ],
        })
      );
      expect(decision).toEqual({
        shouldUpgrade: false,
        reason: 'no-eligible-candidate',
      });
    });

    it('rejects low-stability (<65) or low-headroom (<1.5) candidates even if speed looks high', () => {
      const decision = evaluateAutoQualityUpgrade(
        makeInput({
          candidates: [
            makeCandidate({
              sourceKey: 'unstable-1080p',
              stabilityScore: 58,
              headroomRatio: 2.5,
            }),
            makeCandidate({
              sourceKey: 'tight-headroom-1080p',
              stabilityScore: 90,
              headroomRatio: 1.2,
              speedBps: 20_000_000,
            }),
          ],
        })
      );
      expect(decision).toEqual({
        shouldUpgrade: false,
        reason: 'no-eligible-candidate',
      });
    });

    it('accepts a smooth candidate when stabilityScore is unknown and speed or derived headroom is sufficient', () => {
      const bySpeed = evaluateAutoQualityUpgrade(
        makeInput({
          candidates: [
            makeCandidate({
              sourceKey: 'fresh-probed-1080p',
              stabilityScore: undefined,
              headroomRatio: undefined,
              speedBps: undefined,
              loadSpeed: '1.8 MB/s',
            }),
          ],
        })
      );
      expect(bySpeed.shouldUpgrade).toBe(true);
      expect(bySpeed.targetSourceKey).toBe('fresh-probed-1080p');

      const byDerivedHeadroom = evaluateAutoQualityUpgrade(
        makeInput({
          candidates: [
            makeCandidate({
              sourceKey: 'derived-headroom-1080p',
              stabilityScore: null,
              headroomRatio: null,
              speedBps: 4_500_000,
              playbackBitrateBps: 2_500_000, // 1.8x headroom
            }),
          ],
        })
      );
      expect(byDerivedHeadroom.shouldUpgrade).toBe(true);

      const insufficientSpeed = evaluateAutoQualityUpgrade(
        makeInput({
          candidates: [
            makeCandidate({
              sourceKey: 'slow-1080p',
              stabilityScore: null,
              headroomRatio: null,
              speedBps: 3_000_000,
            }),
          ],
        })
      );
      expect(insufficientSpeed.shouldUpgrade).toBe(false);
    });

    it('excludes candidates in failedUpgradeKeys and selects the highest quality & stability winner', () => {
      const decision = evaluateAutoQualityUpgrade(
        makeInput({
          failedUpgradeKeys: new Set(['broken-4k']),
          candidates: [
            makeCandidate({
              sourceKey: 'broken-4k',
              quality: '4K',
              stabilityScore: 95,
              headroomRatio: 3.0,
            }),
            makeCandidate({
              sourceKey: 'good-1080p',
              quality: '1080p',
              stabilityScore: 78,
              headroomRatio: 2.0,
            }),
            makeCandidate({
              sourceKey: 'better-2k',
              quality: '2K',
              stabilityScore: 88,
              headroomRatio: 2.1,
            }),
          ],
        })
      );
      expect(decision).toEqual({
        shouldUpgrade: true,
        targetSourceKey: 'better-2k',
        targetQuality: '2K',
        reason: 'higher-quality-direct-candidate',
      });
    });
  });
});
