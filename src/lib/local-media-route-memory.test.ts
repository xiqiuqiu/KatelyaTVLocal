import {
  applyLocalDomainPreferenceOrdering,
  classifyLocalSourceRouteProfile,
  clearLocalMediaRouteMemory,
  getLocalDomainAdjustment,
  inferLocalMediaNetworkRegion,
  LOCAL_MEDIA_ROUTE_STORAGE_KEY,
  LOCAL_MEDIA_ROUTE_TTL_MS,
  recordLocalDomainOutcome,
} from './local-media-route-memory';

describe('local-media-route-memory', () => {
  beforeEach(() => {
    clearLocalMediaRouteMemory();
    jest.restoreAllMocks();
  });

  afterEach(() => {
    clearLocalMediaRouteMemory();
    jest.restoreAllMocks();
  });

  describe('classifyLocalSourceRouteProfile', () => {
    it('classifies cn-direct site keys and domains', () => {
      expect(classifyLocalSourceRouteProfile('zy360', null)).toBe('cn-direct');
      expect(classifyLocalSourceRouteProfile('zy360-12345', null)).toBe(
        'cn-direct'
      );
      expect(classifyLocalSourceRouteProfile('aqy-9', null)).toBe('cn-direct');
      expect(
        classifyLocalSourceRouteProfile(
          'unknown-1',
          'https://v.maowushi.com/a.m3u8'
        )
      ).toBe('cn-direct');
      expect(classifyLocalSourceRouteProfile(null, 'cdn.ly166.com')).toBe(
        'cn-direct'
      );
    });

    it('classifies cn-hybrid site keys and domains', () => {
      expect(classifyLocalSourceRouteProfile('jinyingzy-1', null)).toBe(
        'cn-hybrid'
      );
      expect(classifyLocalSourceRouteProfile('jyzyapi_provide-88', null)).toBe(
        'cn-hybrid'
      );
      expect(classifyLocalSourceRouteProfile('hongniuzy2-7', null)).toBe(
        'cn-hybrid'
      );
      expect(classifyLocalSourceRouteProfile('hongniuzy3', null)).toBe(
        'cn-hybrid'
      );
      expect(classifyLocalSourceRouteProfile(null, 'play.kuktxu.com')).toBe(
        'cn-hybrid'
      );
      expect(classifyLocalSourceRouteProfile(null, 'edge.bfvvs.com')).toBe(
        'cn-hybrid'
      );
    });

    it('classifies cn-geofenced site keys and domains', () => {
      for (const siteKey of [
        'subo-1',
        'subocaiji-2',
        'dyttzy-3',
        'ffzy-4',
        'ffzyapi-5',
        'ffzynew-6',
        'jisu-7',
        'ukuzy-8',
        'xinlang-9',
        'wujin-10',
        'zuid-11',
        'huyaapi-12',
        'hhzyapi-13',
        'guangsuapi-14',
      ]) {
        expect(classifyLocalSourceRouteProfile(siteKey, null)).toBe(
          'cn-geofenced'
        );
      }

      for (const domain of [
        'cdn.xluuss.com',
        'play.dyttzyv.com',
        'v.ffzy-ting.com',
        'v.ffzy-bofang.com',
        'v.ffzy-online2.com',
        'v.jisuzyv.com',
        'v.ukubf3.com',
        'v.gghhij.com',
        'v.zuidazym3u8.com',
        'v.huyall.com',
        'v.hhuus.com',
      ]) {
        expect(classifyLocalSourceRouteProfile('other-1', domain)).toBe(
          'cn-geofenced'
        );
      }
    });

    it('falls back to global and avoids partial suffix false matches', () => {
      expect(
        classifyLocalSourceRouteProfile('custom-1', 'cdn.example.com')
      ).toBe('global');
      expect(classifyLocalSourceRouteProfile(null, 'notmaowushi.com')).toBe(
        'global'
      );
      expect(classifyLocalSourceRouteProfile(null, null)).toBe('global');
    });
  });

  describe('recordLocalDomainOutcome & getLocalDomainAdjustment', () => {
    const baseNow = 1_750_000_000_000;

    it('normalizes full URLs and ignores calls with neither valid domain nor sourceKey', () => {
      recordLocalDomainOutcome({
        domain: '   ',
        sourceKey: '  ',
        ok: true,
        now: baseNow,
      });
      expect(localStorage.getItem(LOCAL_MEDIA_ROUTE_STORAGE_KEY)).toBeNull();

      recordLocalDomainOutcome({
        domain: 'https://CDN.Xluuss.COM:8443/live/ep1.m3u8?token=abc',
        sourceKey: 'subo-1',
        ok: true,
        startupTimeMs: 1500,
        speedKbps: 3000,
        now: baseNow,
      });

      const adj = getLocalDomainAdjustment('cdn.xluuss.com', baseNow);
      expect(adj.okCount).toBe(1);
      expect(adj.failCount).toBe(0);
      expect(adj.forceUnavailable).toBe(false);
      expect(adj.avgStartupMs).toBe(1500);
      expect(adj.routeProfile).toBe('cn-geofenced');
      // startupDelta = clamp(((4500 - 1500) / 3000) * 20, -10, 22) = 20, plus speed bonus (up to +4)
      expect(adj.scoreDelta).toBeGreaterThan(20);
      expect(adj.scoreDelta).toBeLessThanOrEqual(24);
    });

    it('demotes single non-403 failure softly and forces unavailable on 2 failures or single 403/444', () => {
      recordLocalDomainOutcome({
        domain: 'slow.example.com',
        ok: false,
        httpStatus: 504,
        now: baseNow,
      });
      expect(getLocalDomainAdjustment('slow.example.com', baseNow)).toEqual({
        scoreDelta: -25,
        forceUnavailable: false,
        okCount: 0,
        failCount: 1,
        avgStartupMs: null,
        routeProfile: 'global',
      });

      recordLocalDomainOutcome({
        domain: 'slow.example.com',
        ok: false,
        httpStatus: 504,
        now: baseNow + 1000,
      });
      expect(
        getLocalDomainAdjustment('slow.example.com', baseNow + 1000)
      ).toEqual({
        scoreDelta: -55,
        forceUnavailable: true,
        okCount: 0,
        failCount: 2,
        avgStartupMs: null,
        routeProfile: 'global',
      });

      // Single local 403 or 444 immediately marks forceUnavailable with -55
      recordLocalDomainOutcome({
        domain: 'v.xluuss.com',
        sourceKey: 'subo-9',
        ok: false,
        httpStatus: 403,
        now: baseNow,
      });
      expect(getLocalDomainAdjustment('v.xluuss.com', baseNow)).toEqual({
        scoreDelta: -55,
        forceUnavailable: true,
        okCount: 0,
        failCount: 1,
        avgStartupMs: null,
        routeProfile: 'cn-geofenced',
      });

      recordLocalDomainOutcome({
        domain: 'v.ffzy-ting.com',
        sourceKey: 'ffzy-2',
        ok: false,
        httpStatus: 444,
        now: baseNow,
      });
      expect(getLocalDomainAdjustment('v.ffzy-ting.com', baseNow)).toEqual({
        scoreDelta: -55,
        forceUnavailable: true,
        okCount: 0,
        failCount: 1,
        avgStartupMs: null,
        routeProfile: 'cn-geofenced',
      });
    });

    it('uses default 3500ms startup for scoreDelta when ok samples omit startupTimeMs while returning avgStartupMs null', () => {
      recordLocalDomainOutcome({
        domain: 'v.maowushi.com',
        sourceKey: 'zy360-1',
        ok: true,
        now: baseNow,
      });

      const adj = getLocalDomainAdjustment('v.maowushi.com', baseNow);
      expect(adj.avgStartupMs).toBeNull();
      expect(adj.forceUnavailable).toBe(false);
      // ((4500 - 3500) / 3000) * 20 = 6.67
      expect(adj.scoreDelta).toBeCloseTo(6.67, 1);
    });

    it('clamps startup scoreDelta to [-10, 22] and caps speed bonus at +4 when speedKbps >= 1500', () => {
      // Very slow startup, below-threshold speed => -10 + 0 = -10
      recordLocalDomainOutcome({
        domain: 'very-slow.example.com',
        ok: true,
        startupTimeMs: 12_000,
        speedKbps: 1499,
        now: baseNow,
      });
      expect(
        getLocalDomainAdjustment('very-slow.example.com', baseNow).scoreDelta
      ).toBe(-10);

      // Instant startup, high speed => 22 + 4 = 26
      recordLocalDomainOutcome({
        domain: 'very-fast.example.com',
        ok: true,
        startupTimeMs: 0,
        speedKbps: 8000,
        now: baseNow,
      });
      expect(
        getLocalDomainAdjustment('very-fast.example.com', baseNow).scoreDelta
      ).toBe(26);
    });

    it('retains only the latest 6 samples per domain and caps stored domains at 64', () => {
      for (let i = 0; i < 8; i += 1) {
        recordLocalDomainOutcome({
          domain: 'cap.example.com',
          ok: true,
          startupTimeMs: 1000 + i * 100,
          now: baseNow + i * 1000,
        });
      }

      const adj = getLocalDomainAdjustment('cap.example.com', baseNow + 10_000);
      expect(adj.okCount).toBe(6);
      // Latest 6 samples: 1200, 1300, 1400, 1500, 1600, 1700 => avg 1450
      expect(adj.avgStartupMs).toBe(1450);

      clearLocalMediaRouteMemory();
      for (let i = 0; i < 70; i += 1) {
        recordLocalDomainOutcome({
          domain: `d${i}.example.com`,
          ok: true,
          startupTimeMs: 1200,
          now: baseNow + i * 1000,
        });
      }

      const raw = JSON.parse(
        localStorage.getItem(LOCAL_MEDIA_ROUTE_STORAGE_KEY) || '{}'
      ) as { domains?: Record<string, unknown> };
      expect(Object.keys(raw.domains || {})).toHaveLength(64);
      // Oldest 6 domains evicted, newest 64 retained
      expect(
        getLocalDomainAdjustment('d0.example.com', baseNow + 100_000).okCount
      ).toBe(0);
      expect(
        getLocalDomainAdjustment('d69.example.com', baseNow + 100_000).okCount
      ).toBe(1);
    });

    it('prunes samples older than 72 hours TTL', () => {
      recordLocalDomainOutcome({
        domain: 'v.xluuss.com',
        sourceKey: 'subo-1',
        ok: true,
        startupTimeMs: 1100,
        now: baseNow,
      });

      // Exactly at 72h: still fresh
      expect(
        getLocalDomainAdjustment(
          'v.xluuss.com',
          baseNow + LOCAL_MEDIA_ROUTE_TTL_MS
        ).okCount
      ).toBe(1);
      expect(
        inferLocalMediaNetworkRegion(baseNow + LOCAL_MEDIA_ROUTE_TTL_MS)
      ).toBe('cn');

      // Past 72h: expired
      expect(
        getLocalDomainAdjustment(
          'v.xluuss.com',
          baseNow + LOCAL_MEDIA_ROUTE_TTL_MS + 1
        )
      ).toEqual({
        scoreDelta: 0,
        forceUnavailable: false,
        okCount: 0,
        failCount: 0,
        avgStartupMs: null,
        routeProfile: null,
      });
      expect(
        inferLocalMediaNetworkRegion(baseNow + LOCAL_MEDIA_ROUTE_TTL_MS + 1)
      ).toBeNull();
    });
  });

  describe('inferLocalMediaNetworkRegion', () => {
    const baseNow = 1_750_000_000_000;

    it('returns null on cold start', () => {
      expect(inferLocalMediaNetworkRegion(baseNow)).toBeNull();
    });

    it('infers cn for S3 rule-split user as soon as 1 cn-direct or cn-geofenced domain succeeds fast', () => {
      recordLocalDomainOutcome({
        domain: 'v.xluuss.com',
        sourceKey: 'subo-10',
        ok: true,
        startupTimeMs: 1400,
        now: baseNow,
      });
      expect(inferLocalMediaNetworkRegion(baseNow + 500)).toBe('cn');

      clearLocalMediaRouteMemory();
      recordLocalDomainOutcome({
        sourceKey: 'zy360-7',
        ok: true,
        now: baseNow,
      });
      expect(inferLocalMediaNetworkRegion(baseNow + 500)).toBe('cn');
    });

    it('does not infer cn when cn-geofenced startup is >= 4500ms or failCount > okCount', () => {
      recordLocalDomainOutcome({
        domain: 'v.xluuss.com',
        sourceKey: 'subo-1',
        ok: true,
        startupTimeMs: 5200,
        now: baseNow,
      });
      expect(inferLocalMediaNetworkRegion(baseNow)).toBeNull();

      clearLocalMediaRouteMemory();
      recordLocalDomainOutcome({
        domain: 'v.xluuss.com',
        sourceKey: 'subo-1',
        ok: true,
        startupTimeMs: 1200,
        now: baseNow,
      });
      recordLocalDomainOutcome({
        domain: 'v.xluuss.com',
        sourceKey: 'subo-1',
        ok: false,
        httpStatus: 403,
        now: baseNow + 1000,
      });
      recordLocalDomainOutcome({
        domain: 'v.xluuss.com',
        sourceKey: 'subo-1',
        ok: false,
        httpStatus: 403,
        now: baseNow + 2000,
      });
      expect(inferLocalMediaNetworkRegion(baseNow + 3000)).toBeNull();
    });

    it('infers overseas for global US-proxy user when >=2 CN-direct/geofenced failures (0 ok) and >=1 global ok', () => {
      recordLocalDomainOutcome({
        domain: 'v.xluuss.com',
        sourceKey: 'subo-1',
        ok: false,
        httpStatus: 403,
        now: baseNow,
      });
      recordLocalDomainOutcome({
        domain: 'v.ffzy-ting.com',
        sourceKey: 'ffzy-2',
        ok: false,
        httpStatus: 444,
        now: baseNow + 1000,
      });
      // No global success yet => still null (could be offline)
      expect(inferLocalMediaNetworkRegion(baseNow + 2000)).toBeNull();

      recordLocalDomainOutcome({
        domain: 'cdn.global-ok.com',
        sourceKey: 'global-1',
        ok: true,
        startupTimeMs: 1800,
        now: baseNow + 3000,
      });
      expect(inferLocalMediaNetworkRegion(baseNow + 4000)).toBe('overseas');
    });
  });

  describe('applyLocalDomainPreferenceOrdering', () => {
    const baseNow = 1_750_000_000_000;

    it('does not mutate inputs and demotes forceUnavailable domains to the end', () => {
      recordLocalDomainOutcome({
        domain: 'v.xluuss.com',
        sourceKey: 'subo-1',
        ok: false,
        httpStatus: 403,
        now: baseNow,
      });

      const inputs = [
        {
          sourceKey: 'subo-1',
          kind: 'direct' as const,
          domain: 'v.xluuss.com',
          rankScore: 95,
        },
        {
          sourceKey: 'global-2',
          kind: 'direct' as const,
          domain: 'cdn.global.com',
          rankScore: 60,
        },
        {
          sourceKey: 'unknown-3',
          kind: 'unknown' as const,
          domain: 'cdn.other.com',
          rankScore: 55,
        },
      ];
      const snapshot = inputs.map((item) => ({ ...item }));

      const ordered = applyLocalDomainPreferenceOrdering(inputs, {
        now: baseNow + 1000,
        networkRegion: 'overseas',
      });

      expect(inputs).toEqual(snapshot);
      expect(ordered.map((item) => item.sourceKey)).toEqual([
        'global-2',
        'unknown-3',
        'subo-1',
      ]);
    });

    it('promotes locally-proven unknown domains out of unknown priority and lets CN unknown compete on score with direct', () => {
      recordLocalDomainOutcome({
        domain: 'v.maowushi.com',
        sourceKey: 'zy360-1',
        ok: true,
        startupTimeMs: 900,
        speedKbps: 4000,
        now: baseNow,
      });

      const items = [
        {
          sourceKey: 'us-direct',
          kind: 'direct' as const,
          domain: 'us.example.com',
          rankScore: 62,
        },
        {
          sourceKey: 'zy360-1',
          kind: 'unknown' as const,
          domain: 'v.maowushi.com',
          rankScore: 55,
        },
        {
          sourceKey: 'ffzy-2',
          kind: 'unknown' as const,
          domain: 'v.ffzy-ting.com',
          rankScore: 70,
        },
      ];

      // In CN mode: all non-unavailable compete on effective score:
      // zy360-1 (55 + ~25.5 = 80.5) > ffzy-2 (70) > us-direct (62)
      const cnOrdered = applyLocalDomainPreferenceOrdering(items, {
        now: baseNow + 1000,
        networkRegion: 'cn',
      });
      expect(cnOrdered.map((item) => item.sourceKey)).toEqual([
        'zy360-1',
        'ffzy-2',
        'us-direct',
      ]);

      // In overseas mode: zy360-1 was locally proven so it is promoted to priority 0,
      // while unproven unknown ffzy-2 stays priority 1 behind us-direct.
      const overseasOrdered = applyLocalDomainPreferenceOrdering(items, {
        now: baseNow + 1000,
        networkRegion: 'overseas',
      });
      expect(overseasOrdered.map((item) => item.sourceKey)).toEqual([
        'zy360-1',
        'us-direct',
        'ffzy-2',
      ]);
    });

    it('prefers direct over unknown on exact score ties in cn region', () => {
      const items = [
        {
          sourceKey: 'a-unknown',
          kind: 'unknown' as const,
          domain: 'a.xluuss.com',
          rankScore: 70,
          pingTimeMs: 50,
        },
        {
          sourceKey: 'z-direct',
          kind: 'direct' as const,
          domain: 'z.example.com',
          rankScore: 70,
          pingTimeMs: 200,
        },
      ];

      const ordered = applyLocalDomainPreferenceOrdering(items, {
        now: baseNow,
        networkRegion: 'cn',
      });
      expect(ordered.map((item) => item.sourceKey)).toEqual([
        'z-direct',
        'a-unknown',
      ]);
    });

    it('orders unranked items with single local failure behind neutral unranked items', () => {
      recordLocalDomainOutcome({
        domain: 'flaky.example.com',
        ok: false,
        httpStatus: 504,
        now: baseNow,
      });
      recordLocalDomainOutcome({
        domain: 'proven.example.com',
        ok: true,
        startupTimeMs: 1800,
        now: baseNow,
      });

      const items = [
        {
          sourceKey: 'a-flaky',
          kind: 'direct' as const,
          domain: 'flaky.example.com',
          probeTimeMs: 50,
        },
        {
          sourceKey: 'b-neutral',
          kind: 'direct' as const,
          domain: 'neutral.example.com',
          probeTimeMs: 200,
        },
        {
          sourceKey: 'c-proven',
          kind: 'direct' as const,
          domain: 'proven.example.com',
          probeTimeMs: 300,
        },
      ];

      const ordered = applyLocalDomainPreferenceOrdering(items, {
        now: baseNow + 1000,
        networkRegion: 'overseas',
      });
      expect(ordered.map((item) => item.sourceKey)).toEqual([
        'c-proven',
        'b-neutral',
        'a-flaky',
      ]);
    });
  });

  describe('SSR & broken localStorage resilience', () => {
    it('safely handles SecurityError and QuotaExceededError from localStorage', () => {
      const getItemSpy = jest
        .spyOn(Storage.prototype, 'getItem')
        .mockImplementation(() => {
          throw new DOMException('Blocked', 'SecurityError');
        });
      const setItemSpy = jest
        .spyOn(Storage.prototype, 'setItem')
        .mockImplementation(() => {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        });

      expect(() =>
        recordLocalDomainOutcome({
          domain: 'v.xluuss.com',
          sourceKey: 'subo-1',
          ok: true,
        })
      ).not.toThrow();
      expect(getLocalDomainAdjustment('v.xluuss.com')).toEqual({
        scoreDelta: 0,
        forceUnavailable: false,
        okCount: 0,
        failCount: 0,
        avgStartupMs: null,
        routeProfile: null,
      });
      expect(inferLocalMediaNetworkRegion()).toBeNull();
      expect(() => clearLocalMediaRouteMemory()).not.toThrow();

      getItemSpy.mockRestore();
      setItemSpy.mockRestore();
    });

    it('recovers cleanly from corrupt JSON in localStorage', () => {
      localStorage.setItem(LOCAL_MEDIA_ROUTE_STORAGE_KEY, '{corrupt-json');
      expect(inferLocalMediaNetworkRegion()).toBeNull();
      expect(getLocalDomainAdjustment('v.xluuss.com').okCount).toBe(0);

      recordLocalDomainOutcome({
        domain: 'v.xluuss.com',
        sourceKey: 'subo-1',
        ok: true,
        startupTimeMs: 1200,
      });
      expect(inferLocalMediaNetworkRegion()).toBe('cn');
    });

    it('is SSR-safe when window is undefined', () => {
      const originalWindow = globalThis.window;
      // @ts-expect-error simulating SSR environment
      delete globalThis.window;
      try {
        expect(() =>
          recordLocalDomainOutcome({
            domain: 'v.xluuss.com',
            sourceKey: 'subo-1',
            ok: true,
          })
        ).not.toThrow();
        expect(inferLocalMediaNetworkRegion()).toBeNull();
        expect(getLocalDomainAdjustment('v.xluuss.com').okCount).toBe(0);
        expect(() => clearLocalMediaRouteMemory()).not.toThrow();
      } finally {
        globalThis.window = originalWindow;
      }
    });
  });

  describe('verifier regression edge cases', () => {
    it('demotes a previously working domain when trailing samples fail (proxy switch or CDN death)', () => {
      const t0 = 1_700_000_000_000;
      recordLocalDomainOutcome({
        domain: 'v.xluuss.com',
        sourceKey: 'subo-1',
        ok: true,
        startupTimeMs: 900,
        now: t0,
      });
      // Latest sample hits 403 -> immediate forceUnavailable despite prior ok
      recordLocalDomainOutcome({
        domain: 'v.xluuss.com',
        sourceKey: 'subo-1',
        ok: false,
        httpStatus: 403,
        now: t0 + 1000,
      });
      const after403 = getLocalDomainAdjustment('v.xluuss.com', t0 + 2000);
      expect(after403.forceUnavailable).toBe(true);
      expect(after403.scoreDelta).toBe(-55);

      // Non-403 trailing 2 failures after a prior ok also forceUnavailable
      recordLocalDomainOutcome({
        domain: 'cdn.example.net',
        sourceKey: 'g-1',
        ok: true,
        startupTimeMs: 1000,
        now: t0,
      });
      recordLocalDomainOutcome({
        domain: 'cdn.example.net',
        sourceKey: 'g-1',
        ok: false,
        now: t0 + 1000,
      });
      expect(
        getLocalDomainAdjustment('cdn.example.net', t0 + 1500).scoreDelta
      ).toBe(-25);
      recordLocalDomainOutcome({
        domain: 'cdn.example.net',
        sourceKey: 'g-1',
        ok: false,
        now: t0 + 2000,
      });
      expect(
        getLocalDomainAdjustment('cdn.example.net', t0 + 2500)
      ).toMatchObject({
        forceUnavailable: true,
        scoreDelta: -55,
      });
    });

    it('projects local adjustments onto returned items, supports siteKey fallback, and handles empty domain strings', () => {
      const t0 = 1_700_000_000_000;
      recordLocalDomainOutcome({
        domain: null,
        sourceKey: 'subo-12',
        ok: false,
        httpStatus: 403,
        now: t0,
      });
      recordLocalDomainOutcome({
        domain: 'fast.example.net',
        sourceKey: 'ikun-1',
        ok: true,
        startupTimeMs: 800,
        now: t0,
      });

      const ordered = applyLocalDomainPreferenceOrdering(
        [
          {
            sourceKey: 'subo-12',
            kind: 'unknown' as const,
            domain: '',
            rankScore: 70,
          },
          {
            sourceKey: 'ikun-1',
            kind: 'unknown' as const,
            domain: '',
            rankScore: 60,
          },
          {
            sourceKey: 'live-direct',
            kind: 'direct' as const,
            domain: 'other.example.net',
            rankScore: undefined,
          },
          {
            sourceKey: 'neg-unknown',
            kind: 'unknown' as const,
            domain: 'neg.example.net',
            rankScore: -35,
          },
        ],
        {
          now: t0 + 1000,
          networkRegion: 'cn',
          resolveDomain: (item) =>
            item.sourceKey === 'ikun-1' ? 'fast.example.net' : null,
        }
      );

      expect(ordered.map((x) => x.sourceKey)).toEqual([
        'ikun-1',
        'live-direct',
        'neg-unknown',
        'subo-12',
      ]);
      // Server D1 rankScore stays unmodified while local forceUnavailable projects kind='unavailable'
      expect(ordered[0].rankScore).toBe(60);
      expect(ordered[3].kind).toBe('unavailable');
      expect(ordered[3].rankScore).toBe(70);
    });
  });
});
