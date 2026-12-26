import {
  AD_WINDOW_CONFIRM_SILENT_THRESHOLD,
  AD_WINDOW_UNDO_DEMOTE_THRESHOLD,
  getHlsAdSkipWindowKey,
  HlsAdSkipWindow,
} from './hls-ad-skip';
import {
  DEAD_AD_WINDOW_SKIP_PADDING_SECONDS,
  DEAD_DISCONTINUITY_DISCLOSURE_MIN_SECONDS,
  DEAD_DISCONTINUITY_ESCAPE_PADDING_SECONDS,
  MAX_DEAD_DISCONTINUITY_ESCAPE_SECONDS,
  parsePlaylistDiscontinuityBlocks,
  resolveDeadDiscontinuityEscape,
} from './hls-dead-discontinuity';

const ZY360_MEDIA_URL =
  'https://vod1.maowushi.com/20261114/cAs3rRd4/2894kb/hls/index.m3u8';

/**
 * Realistic zy360 ep 224 manifest fixture:
 * - Main content on vod1.maowushi.com (majority host)
 * - 4-segment dead ad block on vod.360zyx.vip (5 + 5 + 5 + 2.567 = 17.567s)
 *   spanning 12.000s -> 29.567s between #EXT-X-DISCONTINUITY boundaries
 */
function buildZy360Ep224Manifest(): string {
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:5',
    '#EXTINF:3.0,',
    '/20261114/cAs3rRd4/2894kb/hls/seg001.ts',
    '#EXTINF:3.0,',
    '/20261114/cAs3rRd4/2894kb/hls/seg002.ts',
    '#EXTINF:3.88,',
    '/20261114/cAs3rRd4/2894kb/hls/seg003.ts',
    '#EXTINF:2.12,',
    '/20261114/cAs3rRd4/2894kb/hls/oOYWRJrs.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXT-X-KEY:METHOD=NONE',
    '#EXTINF:5,',
    'https://vod.360zyx.vip/20261216/6QMSajwo/hls/jubNruHZ.ts',
    '#EXTINF:5,',
    'https://vod.360zyx.vip/20261216/6QMSajwo/hls/K999lVtY.ts',
    '#EXTINF:5,',
    'https://vod.360zyx.vip/20261216/6QMSajwo/hls/0DU2bUSO.ts',
    '#EXTINF:2.567,',
    'https://vod.360zyx.vip/20261216/6QMSajwo/hls/ecD9Rdm6.ts',
    '#EXT-X-DISCONTINUITY',
    '#EXTINF:1.48,',
    '/20261114/cAs3rRd4/2894kb/hls/Q8sHyZ44.ts',
    '#EXTINF:4.0,',
    '/20261114/cAs3rRd4/2894kb/hls/seg005.ts',
    '#EXTINF:4.0,',
    '/20261114/cAs3rRd4/2894kb/hls/seg006.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');
}

/**
 * Ruyi-style stream with 60+ legitimate same-host discontinuities.
 */
function buildRuyiMultiDiscontinuityManifest(blockCount = 64): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4'];
  for (let i = 0; i < blockCount; i += 1) {
    if (i > 0) {
      lines.push('#EXT-X-DISCONTINUITY');
    }
    lines.push('#EXTINF:4,');
    lines.push(`/ep1/block${i}_a.ts`);
    lines.push('#EXTINF:4,');
    lines.push(`/ep1/block${i}_b.ts`);
  }
  lines.push('#EXT-X-ENDLIST');
  return lines.join('\n');
}

function buildAltHostManifestWithBlockDuration(
  altSegmentDurations: number[]
): string {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6'];
  // Majority segments on primary host
  for (let i = 0; i < Math.max(altSegmentDurations.length + 4, 8); i += 1) {
    lines.push('#EXTINF:4,');
    lines.push(`/main/pre_${i}.ts`);
  }
  lines.push('#EXT-X-DISCONTINUITY');
  altSegmentDurations.forEach((dur, idx) => {
    lines.push(`#EXTINF:${dur},`);
    lines.push(`https://dead-ad.example.net/ad/seg_${idx}.ts`);
  });
  lines.push('#EXT-X-DISCONTINUITY');
  for (let i = 0; i < 4; i += 1) {
    lines.push('#EXTINF:4,');
    lines.push(`/main/post_${i}.ts`);
  }
  lines.push('#EXT-X-ENDLIST');
  return lines.join('\n');
}

describe('hls-dead-discontinuity constants', () => {
  it('exports the expected ADR 0004 / ADR 0007 / Decision 2A constants', () => {
    expect(MAX_DEAD_DISCONTINUITY_ESCAPE_SECONDS).toBe(60);
    expect(DEAD_DISCONTINUITY_DISCLOSURE_MIN_SECONDS).toBe(15);
    expect(DEAD_AD_WINDOW_SKIP_PADDING_SECONDS).toBe(0.35);
    expect(DEAD_DISCONTINUITY_ESCAPE_PADDING_SECONDS).toBe(0.5);
  });
});

describe('parsePlaylistDiscontinuityBlocks', () => {
  it('parses zy360 ep 224 manifest and identifies the vod.360zyx.vip alternate-host block', () => {
    const parsed = parsePlaylistDiscontinuityBlocks(
      buildZy360Ep224Manifest(),
      ZY360_MEDIA_URL
    );

    expect(parsed.primaryHost).toBe('vod1.maowushi.com');
    expect(parsed.segmentCount).toBe(11);
    expect(parsed.totalDurationSeconds).toBe(39.047);
    expect(parsed.blocks).toEqual([
      {
        blockId: 0,
        startTimeSeconds: 0,
        endTimeSeconds: 12,
        durationSeconds: 12,
        segmentCount: 4,
        hosts: ['vod1.maowushi.com'],
        isAlternateHost: false,
      },
      {
        blockId: 1,
        startTimeSeconds: 12,
        endTimeSeconds: 29.567,
        durationSeconds: 17.567,
        segmentCount: 4,
        hosts: ['vod.360zyx.vip'],
        isAlternateHost: true,
      },
      {
        blockId: 2,
        startTimeSeconds: 29.567,
        endTimeSeconds: 39.047,
        durationSeconds: 9.48,
        segmentCount: 3,
        hosts: ['vod1.maowushi.com'],
        isAlternateHost: false,
      },
    ]);
  });

  it('marks all 64 ruyi-style same-host discontinuity blocks as isAlternateHost=false', () => {
    const parsed = parsePlaylistDiscontinuityBlocks(
      buildRuyiMultiDiscontinuityManifest(64),
      'https://cdn.ryplay12.com/ep1/index.m3u8'
    );

    expect(parsed.primaryHost).toBe('cdn.ryplay12.com');
    expect(parsed.blocks).toHaveLength(64);
    expect(parsed.blocks.every((b) => !b.isAlternateHost)).toBe(true);
  });

  it('requires EVERY host in a block to differ from primaryHost for isAlternateHost=true', () => {
    const mixedBlockManifest = [
      '#EXTM3U',
      '#EXTINF:4,',
      '/main1.ts',
      '#EXTINF:4,',
      '/main2.ts',
      '#EXTINF:4,',
      '/main3.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:4,',
      'https://alt.example.net/ad1.ts',
      '#EXTINF:4,',
      '/main4.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:4,',
      '/main5.ts',
    ].join('\n');

    const parsed = parsePlaylistDiscontinuityBlocks(
      mixedBlockManifest,
      'https://main.example.com/hls/index.m3u8'
    );

    expect(parsed.primaryHost).toBe('main.example.com');
    expect(parsed.blocks[1]).toMatchObject({
      hosts: ['alt.example.net', 'main.example.com'],
      isAlternateHost: false,
    });
  });

  it('returns empty result for master playlists', () => {
    const masterPlaylist = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=2894000,RESOLUTION=1920x1080',
      '2894kb/hls/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720',
      'https://alt-cdn.example.net/1200kb/hls/index.m3u8',
    ].join('\n');

    expect(
      parsePlaylistDiscontinuityBlocks(masterPlaylist, ZY360_MEDIA_URL)
    ).toEqual({
      primaryHost: '',
      totalDurationSeconds: 0,
      segmentCount: 0,
      blocks: [],
    });
  });
});

describe('resolveDeadDiscontinuityEscape', () => {
  const zy360Manifest = buildZy360Ep224Manifest();
  const zy360FirstDeadUrl =
    'https://vod.360zyx.vip/20261216/6QMSajwo/hls/jubNruHZ.ts';

  const baseZy360AdWindow: HlsAdSkipWindow = {
    startTimeSeconds: 12,
    endTimeSeconds: 29.567,
    ruleId: 'alternate-host',
    confidence: 'high',
    action: 'filter',
    origin: 'analyzer',
    trustTier: 'recoverable',
  };

  describe('Priority 1: ad-skip-window (zy360 prefetch-fault race & trust tiers)', () => {
    it('escapes the full zy360 dead ad block via recoverable adSkipWindow without burning R2 quota', () => {
      const plan = resolveDeadDiscontinuityEscape({
        failedFragStartSeconds: 12,
        failedFragEndSeconds: 17,
        failedFragUrl: zy360FirstDeadUrl,
        playlistContent: zy360Manifest,
        playlistUrl: ZY360_MEDIA_URL,
        activeAdSkipWindows: [baseZy360AdWindow],
      });

      expect(plan).toEqual({
        kind: 'ad-skip-window',
        blockStartSeconds: 12,
        blockEndSeconds: 29.567,
        targetTimeSeconds: 29.92,
        consumeR2Quota: false,
        shouldDiscloseUndo: true,
        disclosureKind: 'ad-skip',
        matchedAdSkipWindow: baseZy360AdWindow,
        matchedAdSkipWindowKey: getHlsAdSkipWindowKey(baseZy360AdWindow),
        hosts: ['vod.360zyx.vip'],
      });
    });

    it('catches the exact zy360 race when deferredPrefetchFault fires 1.0s before adSkipWindow start', () => {
      const plan = resolveDeadDiscontinuityEscape({
        failedFragStartSeconds: 11.0,
        failedFragEndSeconds: 12.0,
        failedFragUrl: zy360FirstDeadUrl,
        playlistContent: zy360Manifest,
        playlistUrl: ZY360_MEDIA_URL,
        activeAdSkipWindows: [baseZy360AdWindow],
      });

      expect(plan).toMatchObject({
        kind: 'ad-skip-window',
        blockStartSeconds: 12,
        blockEndSeconds: 29.567,
        targetTimeSeconds: 29.92,
        consumeR2Quota: false,
        shouldDiscloseUndo: true,
        disclosureKind: 'ad-skip',
      });
    });

    it('keeps silent-tier adSkipWindow silent (both explicit trustTier and confirmCount-derived)', () => {
      const explicitSilentWindow: HlsAdSkipWindow = {
        ...baseZy360AdWindow,
        trustTier: 'silent',
      };
      const countDerivedSilentWindow: HlsAdSkipWindow = {
        startTimeSeconds: 12,
        endTimeSeconds: 29.567,
        ruleId: 'alternate-host',
        confidence: 'high',
        action: 'filter',
        origin: 'persisted',
        confirmCount: AD_WINDOW_CONFIRM_SILENT_THRESHOLD,
        undoCount: 0,
      };

      for (const adWindow of [explicitSilentWindow, countDerivedSilentWindow]) {
        const plan = resolveDeadDiscontinuityEscape({
          failedFragStartSeconds: 12,
          failedFragUrl: zy360FirstDeadUrl,
          activeAdSkipWindows: [adWindow],
        });

        expect(plan).toMatchObject({
          kind: 'ad-skip-window',
          targetTimeSeconds: 29.92,
          consumeR2Quota: false,
          shouldDiscloseUndo: false,
          disclosureKind: 'silent',
          matchedAdSkipWindow: adWindow,
          matchedAdSkipWindowKey: getHlsAdSkipWindowKey(adWindow),
        });
      }
    });

    it('skips observe-tier adSkipWindow in Priority 1 and falls through to Priority 2 for alternate-host block', () => {
      const explicitObserveWindow: HlsAdSkipWindow = {
        ...baseZy360AdWindow,
        trustTier: 'observe',
      };
      const undoDemotedObserveWindow: HlsAdSkipWindow = {
        startTimeSeconds: 12,
        endTimeSeconds: 29.567,
        ruleId: 'alternate-host',
        confidence: 'high',
        action: 'filter',
        origin: 'persisted',
        confirmCount: 5,
        undoCount: AD_WINDOW_UNDO_DEMOTE_THRESHOLD,
      };

      for (const adWindow of [
        explicitObserveWindow,
        undoDemotedObserveWindow,
      ]) {
        const plan = resolveDeadDiscontinuityEscape({
          failedFragStartSeconds: 12,
          failedFragEndSeconds: 17,
          failedFragUrl: zy360FirstDeadUrl,
          playlistContent: zy360Manifest,
          playlistUrl: ZY360_MEDIA_URL,
          activeAdSkipWindows: [adWindow],
        });

        expect(plan).toEqual({
          kind: 'alt-host-discontinuity',
          blockStartSeconds: 12,
          blockEndSeconds: 29.567,
          targetTimeSeconds: 30.07,
          consumeR2Quota: true,
          shouldDiscloseUndo: true,
          disclosureKind: 'dead-segment',
          hosts: ['vod.360zyx.vip'],
        });
      }
    });

    it('returns null when an observe-tier adSkipWindow covers a same-host failure', () => {
      const ruyiManifest = buildRuyiMultiDiscontinuityManifest(10);
      const observeWindow: HlsAdSkipWindow = {
        startTimeSeconds: 8,
        endTimeSeconds: 16,
        ruleId: 'user-mark',
        confidence: 'high',
        action: 'filter',
        trustTier: 'observe',
      };

      const plan = resolveDeadDiscontinuityEscape({
        failedFragStartSeconds: 8,
        failedFragEndSeconds: 12,
        failedFragUrl: 'https://cdn.ryplay12.com/ep1/block1_a.ts',
        playlistContent: ruyiManifest,
        playlistUrl: 'https://cdn.ryplay12.com/ep1/index.m3u8',
        activeAdSkipWindows: [observeWindow],
      });

      expect(plan).toBeNull();
    });
  });

  describe('Priority 2: alt-host-discontinuity & Decision 2A disclosure', () => {
    it('escapes the full zy360 17.567s dead block without adSkipWindows and discloses dead-segment (> 15s)', () => {
      const plan = resolveDeadDiscontinuityEscape({
        failedFragStartSeconds: 12,
        failedFragEndSeconds: 17,
        failedFragUrl: zy360FirstDeadUrl,
        playlistContent: zy360Manifest,
        playlistUrl: ZY360_MEDIA_URL,
        activeAdSkipWindows: [],
      });

      expect(plan).toEqual({
        kind: 'alt-host-discontinuity',
        blockStartSeconds: 12,
        blockEndSeconds: 29.567,
        targetTimeSeconds: 30.07,
        consumeR2Quota: true,
        shouldDiscloseUndo: true,
        disclosureKind: 'dead-segment',
        hosts: ['vod.360zyx.vip'],
      });
    });

    it('tolerates up to 0.5s start drift when matching an alternate-host discontinuity block', () => {
      const plan = resolveDeadDiscontinuityEscape({
        failedFragStartSeconds: 11.5,
        failedFragUrl: zy360FirstDeadUrl,
        playlistContent: zy360Manifest,
        playlistUrl: ZY360_MEDIA_URL,
      });

      expect(plan).toMatchObject({
        kind: 'alt-host-discontinuity',
        blockStartSeconds: 12,
        blockEndSeconds: 29.567,
        targetTimeSeconds: 30.07,
      });

      const tooEarly = resolveDeadDiscontinuityEscape({
        failedFragStartSeconds: 11.49,
        failedFragUrl: zy360FirstDeadUrl,
        playlistContent: zy360Manifest,
        playlistUrl: ZY360_MEDIA_URL,
      });
      expect(tooEarly).toBeNull();
    });

    it('keeps Decision 2A silent when skipped span is <= 15s (exact boundary and shorter)', () => {
      // Exact 15.0s block: pre = 8 * 4s = 32s, alt = 3 * 5s = 15s (32 -> 47)
      const exact15sManifest = buildAltHostManifestWithBlockDuration([5, 5, 5]);
      const exact15Plan = resolveDeadDiscontinuityEscape({
        failedFragStartSeconds: 32,
        failedFragEndSeconds: 37,
        failedFragUrl: 'https://dead-ad.example.net/ad/seg_0.ts',
        playlistContent: exact15sManifest,
        playlistUrl: 'https://main.example.com/hls/index.m3u8',
      });

      expect(exact15Plan).toEqual({
        kind: 'alt-host-discontinuity',
        blockStartSeconds: 32,
        blockEndSeconds: 47,
        targetTimeSeconds: 47.5,
        consumeR2Quota: true,
        shouldDiscloseUndo: false,
        disclosureKind: 'silent',
        hosts: ['dead-ad.example.net'],
      });

      // Failing mid-block on zy360 seg #2 (17s -> 29.567s = 12.567s <= 15s) -> silent
      const midBlockPlan = resolveDeadDiscontinuityEscape({
        failedFragStartSeconds: 17,
        failedFragEndSeconds: 22,
        failedFragUrl:
          'https://vod.360zyx.vip/20261216/6QMSajwo/hls/K999lVtY.ts',
        playlistContent: zy360Manifest,
        playlistUrl: ZY360_MEDIA_URL,
      });

      expect(midBlockPlan).toMatchObject({
        kind: 'alt-host-discontinuity',
        blockStartSeconds: 12,
        blockEndSeconds: 29.567,
        targetTimeSeconds: 30.07,
        consumeR2Quota: true,
        shouldDiscloseUndo: false,
        disclosureKind: 'silent',
      });
    });

    it('discloses dead-segment when skipped span is strictly > 15s (Decision 2A)', () => {
      // 15.1s block: pre = 8 * 4s = 32s, alt = 5 + 5 + 5.1 = 15.1s (32 -> 47.1)
      const over15sManifest = buildAltHostManifestWithBlockDuration([
        5, 5, 5.1,
      ]);
      const plan = resolveDeadDiscontinuityEscape({
        failedFragStartSeconds: 32,
        failedFragEndSeconds: 37,
        failedFragUrl: 'https://dead-ad.example.net/ad/seg_0.ts',
        playlistContent: over15sManifest,
        playlistUrl: 'https://main.example.com/hls/index.m3u8',
      });

      expect(plan).toEqual({
        kind: 'alt-host-discontinuity',
        blockStartSeconds: 32,
        blockEndSeconds: 47.1,
        targetTimeSeconds: 47.6,
        consumeR2Quota: true,
        shouldDiscloseUndo: true,
        disclosureKind: 'dead-segment',
        hosts: ['dead-ad.example.net'],
      });
    });
  });

  describe('Zero-false-positive guarantees', () => {
    it('always returns null for ruyi-style 60+ same-host discontinuity failures', () => {
      const ruyiManifest = buildRuyiMultiDiscontinuityManifest(64);

      for (const blockIndex of [0, 1, 25, 63]) {
        const failedStart = blockIndex * 8;
        const plan = resolveDeadDiscontinuityEscape({
          failedFragStartSeconds: failedStart,
          failedFragEndSeconds: failedStart + 4,
          failedFragUrl: `https://cdn.ryplay12.com/ep1/block${blockIndex}_a.ts`,
          playlistContent: ruyiManifest,
          playlistUrl: 'https://cdn.ryplay12.com/ep1/index.m3u8',
          activeAdSkipWindows: [],
        });
        expect(plan).toBeNull();
      }
    });

    it('always rejects blocks exceeding maxBlockSpanSeconds (> 60s) in both Priority 1 and Priority 2', () => {
      // 65s alternate-host block (13 * 5s)
      const oversizedManifest = buildAltHostManifestWithBlockDuration(
        Array.from({ length: 13 }, () => 5)
      );
      // pre has 17 * 4s = 68s; alt block spans 68 -> 133 (65s > 60s)
      const oversizedAdWindow: HlsAdSkipWindow = {
        startTimeSeconds: 68,
        endTimeSeconds: 133,
        ruleId: 'alternate-host',
        confidence: 'high',
        action: 'filter',
        trustTier: 'recoverable',
      };

      expect(
        resolveDeadDiscontinuityEscape({
          failedFragStartSeconds: 68,
          failedFragEndSeconds: 73,
          failedFragUrl: 'https://dead-ad.example.net/ad/seg_0.ts',
          playlistContent: oversizedManifest,
          playlistUrl: 'https://main.example.com/hls/index.m3u8',
          activeAdSkipWindows: [oversizedAdWindow],
        })
      ).toBeNull();

      // Exact 60s boundary is still allowed
      const exact60sManifest = buildAltHostManifestWithBlockDuration(
        Array.from({ length: 12 }, () => 5)
      );
      // pre has 16 * 4s = 64s; alt block spans 64 -> 124 (60s === 60s)
      expect(
        resolveDeadDiscontinuityEscape({
          failedFragStartSeconds: 64,
          failedFragEndSeconds: 69,
          failedFragUrl: 'https://dead-ad.example.net/ad/seg_0.ts',
          playlistContent: exact60sManifest,
          playlistUrl: 'https://main.example.com/hls/index.m3u8',
        })
      ).toMatchObject({
        kind: 'alt-host-discontinuity',
        blockStartSeconds: 64,
        blockEndSeconds: 124,
        targetTimeSeconds: 124.5,
      });
    });

    it('returns null for invalid/non-finite timestamps and master playlists', () => {
      const masterPlaylist = [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=2894000',
        '2894kb/hls/index.m3u8',
      ].join('\n');

      expect(
        resolveDeadDiscontinuityEscape({
          failedFragStartSeconds: Number.NaN,
          failedFragUrl: zy360FirstDeadUrl,
          playlistContent: zy360Manifest,
          playlistUrl: ZY360_MEDIA_URL,
          activeAdSkipWindows: [baseZy360AdWindow],
        })
      ).toBeNull();

      expect(
        resolveDeadDiscontinuityEscape({
          failedFragStartSeconds: Number.POSITIVE_INFINITY,
          failedFragUrl: zy360FirstDeadUrl,
          activeAdSkipWindows: [baseZy360AdWindow],
        })
      ).toBeNull();

      expect(
        resolveDeadDiscontinuityEscape({
          failedFragStartSeconds: -1,
          failedFragUrl: zy360FirstDeadUrl,
          activeAdSkipWindows: [baseZy360AdWindow],
        })
      ).toBeNull();

      expect(
        resolveDeadDiscontinuityEscape({
          failedFragStartSeconds: 12,
          failedFragEndSeconds: Number.NaN,
          failedFragUrl: zy360FirstDeadUrl,
          activeAdSkipWindows: [baseZy360AdWindow],
        })
      ).toBeNull();

      expect(
        resolveDeadDiscontinuityEscape({
          failedFragStartSeconds: 12,
          failedFragUrl: zy360FirstDeadUrl,
          playlistContent: masterPlaylist,
          playlistUrl: ZY360_MEDIA_URL,
        })
      ).toBeNull();
    });
  });
});
