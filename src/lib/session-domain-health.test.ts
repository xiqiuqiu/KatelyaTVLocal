import {
  clearSessionDeadDomain,
  extractNormalizedPlaybackHost,
  getActiveSessionDeadDomains,
  isSessionDeadDomain,
  recordSessionDeadDomain,
  resetSessionDeadDomainsForTests,
  SESSION_BAD_DOMAIN_TTL_MS,
} from './session-domain-health';

describe('session-domain-health', () => {
  beforeEach(() => {
    resetSessionDeadDomainsForTests();
  });

  afterEach(() => {
    resetSessionDeadDomainsForTests();
  });

  it('uses a 10-minute session TTL', () => {
    expect(SESSION_BAD_DOMAIN_TTL_MS).toBe(10 * 60 * 1000);
  });

  describe('extractNormalizedPlaybackHost', () => {
    it('extracts lowercase hostnames from full URLs and strips ports', () => {
      expect(
        extractNormalizedPlaybackHost(
          'https://V.Fengbao15.com:8443/2026/ep01/index.m3u8?token=abc'
        )
      ).toBe('v.fengbao15.com');
      expect(
        extractNormalizedPlaybackHost(
          'http://Play.Dyttzyv.com/stream/index.m3u8'
        )
      ).toBe('play.dyttzyv.com');
      expect(
        extractNormalizedPlaybackHost('//VV.Jisuzyv.com:443/live/index.m3u8')
      ).toBe('vv.jisuzyv.com');
    });

    it('normalizes bare hostnames with whitespace, case, ports, or trailing dots', () => {
      expect(extractNormalizedPlaybackHost('  PLAY.XLUUSS.COM  ')).toBe(
        'play.xluuss.com'
      );
      expect(extractNormalizedPlaybackHost('play.xluuss.com:8080')).toBe(
        'play.xluuss.com'
      );
      expect(
        extractNormalizedPlaybackHost('play.xluuss.com:8080/ep2/index.m3u8')
      ).toBe('play.xluuss.com');
      expect(extractNormalizedPlaybackHost('v.fengbao15.com.')).toBe(
        'v.fengbao15.com'
      );
    });

    it('returns null for empty, relative, non-http, or invalid inputs', () => {
      for (const invalid of [
        null,
        undefined,
        '',
        '   ',
        '/api/proxy?url=test',
        './segment01.ts',
        '../index.m3u8',
        'javascript:alert(1)',
        'data:text/plain,hello',
        'ftp://cdn.example.com/index.m3u8',
        'bad host.example.com',
        'https://',
        ':8080',
        '.example.com',
        'broken..example.com',
      ]) {
        expect(extractNormalizedPlaybackHost(invalid)).toBeNull();
      }
    });
  });

  describe('session dead-domain tracking and 10-minute TTL', () => {
    it('shares dead-domain memory across different episode URLs on the same host', () => {
      const startMs = 1_700_000_000_000;
      recordSessionDeadDomain('https://V.Fengbao15.com/show/ep01/index.m3u8', {
        status: 404,
        reason: 'manifestLoadError',
        nowMs: startMs,
      });

      expect(
        isSessionDeadDomain(
          'https://v.fengbao15.com/show/ep02/index.m3u8',
          startMs + 5_000
        )
      ).toBe(true);
      expect(isSessionDeadDomain('v.fengbao15.com', startMs + 5_000)).toBe(
        true
      );
      expect(isSessionDeadDomain('healthy.cdn.example', startMs + 5_000)).toBe(
        false
      );
      expect(getActiveSessionDeadDomains(startMs + 5_000)).toEqual(
        new Set(['v.fengbao15.com'])
      );
    });

    it('keeps entries active up to 10 minutes and prunes entries strictly past 10 minutes', () => {
      const startMs = 1_700_000_000_000;
      recordSessionDeadDomain('play.dyttzyv.com', {
        status: 403,
        nowMs: startMs,
      });

      expect(
        isSessionDeadDomain(
          'play.dyttzyv.com',
          startMs + SESSION_BAD_DOMAIN_TTL_MS
        )
      ).toBe(true);
      expect(
        isSessionDeadDomain(
          'play.dyttzyv.com',
          startMs + SESSION_BAD_DOMAIN_TTL_MS + 1
        )
      ).toBe(false);
      expect(
        getActiveSessionDeadDomains(startMs + SESSION_BAD_DOMAIN_TTL_MS + 1)
      ).toEqual(new Set());
    });

    it('refreshes TTL when a domain is recorded again and restores immediately on clearSessionDeadDomain', () => {
      const startMs = 1_700_000_000_000;
      recordSessionDeadDomain('vv.jisuzyv.com', {
        status: 444,
        nowMs: startMs,
      });

      const refreshMs = startMs + 8 * 60 * 1000;
      recordSessionDeadDomain('https://vv.jisuzyv.com/ep2.m3u8', {
        status: 444,
        nowMs: refreshMs,
      });

      expect(
        isSessionDeadDomain('vv.jisuzyv.com', startMs + 12 * 60 * 1000)
      ).toBe(true);

      clearSessionDeadDomain('https://VV.JISUZYV.COM:443/ep3.m3u8');
      expect(
        isSessionDeadDomain('vv.jisuzyv.com', startMs + 12 * 60 * 1000)
      ).toBe(false);
      expect(getActiveSessionDeadDomains(startMs + 12 * 60 * 1000)).toEqual(
        new Set()
      );
    });

    it('returns a defensive copy from getActiveSessionDeadDomains and ignores invalid inputs', () => {
      const startMs = 1_700_000_000_000;
      recordSessionDeadDomain('', { nowMs: startMs });
      recordSessionDeadDomain(null, { nowMs: startMs });
      recordSessionDeadDomain('play.xluuss.com', { nowMs: startMs });

      const active = getActiveSessionDeadDomains(startMs);
      active.add('mutated.example.com');
      active.delete('play.xluuss.com');

      expect(isSessionDeadDomain('play.xluuss.com', startMs)).toBe(true);
      expect(isSessionDeadDomain('mutated.example.com', startMs)).toBe(false);
      expect(isSessionDeadDomain('', startMs)).toBe(false);
      expect(isSessionDeadDomain(undefined, startMs)).toBe(false);
    });
  });

  describe('sessionStorage persistence and SSR resilience', () => {
    it('persists entries to sessionStorage and rehydrates them after a module reload', () => {
      const startMs = 1_700_000_000_000;
      const store = new Map<string, string>();
      const fakeStorage: Storage = {
        get length() {
          return store.size;
        },
        clear: () => store.clear(),
        getItem: (key: string) => store.get(key) ?? null,
        key: (index: number) => Array.from(store.keys())[index] ?? null,
        removeItem: (key: string) => {
          store.delete(key);
        },
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
      };

      const originalDescriptor = Object.getOwnPropertyDescriptor(
        globalThis,
        'sessionStorage'
      );
      Object.defineProperty(globalThis, 'sessionStorage', {
        configurable: true,
        writable: true,
        value: fakeStorage,
      });

      try {
        resetSessionDeadDomainsForTests();
        recordSessionDeadDomain('https://v.fengbao15.com/ep1.m3u8', {
          status: 404,
          reason: 'dead-link',
          nowMs: startMs,
        });
        expect(store.size).toBe(1);

        jest.resetModules();
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const reloaded = require('./session-domain-health') as {
          isSessionDeadDomain: typeof isSessionDeadDomain;
          getActiveSessionDeadDomains: typeof getActiveSessionDeadDomains;
          resetSessionDeadDomainsForTests: typeof resetSessionDeadDomainsForTests;
        };
        expect(
          reloaded.isSessionDeadDomain('v.fengbao15.com', startMs + 60_000)
        ).toBe(true);
        expect(reloaded.getActiveSessionDeadDomains(startMs + 60_000)).toEqual(
          new Set(['v.fengbao15.com'])
        );

        reloaded.resetSessionDeadDomainsForTests();
        expect(store.size).toBe(0);
      } finally {
        if (originalDescriptor) {
          Object.defineProperty(
            globalThis,
            'sessionStorage',
            originalDescriptor
          );
        } else {
          delete (globalThis as Record<string, unknown>).sessionStorage;
        }
      }
    });

    it('gracefully falls back to in-memory tracking when sessionStorage throws', () => {
      const startMs = 1_700_000_000_000;
      const originalDescriptor = Object.getOwnPropertyDescriptor(
        globalThis,
        'sessionStorage'
      );
      Object.defineProperty(globalThis, 'sessionStorage', {
        configurable: true,
        get() {
          throw new Error('SecurityError');
        },
      });

      try {
        recordSessionDeadDomain('play.dyttzyv.com', {
          status: 403,
          nowMs: startMs,
        });
        expect(isSessionDeadDomain('play.dyttzyv.com', startMs + 1000)).toBe(
          true
        );
        clearSessionDeadDomain('play.dyttzyv.com');
        expect(isSessionDeadDomain('play.dyttzyv.com', startMs + 1000)).toBe(
          false
        );
      } finally {
        if (originalDescriptor) {
          Object.defineProperty(
            globalThis,
            'sessionStorage',
            originalDescriptor
          );
        } else {
          delete (globalThis as Record<string, unknown>).sessionStorage;
        }
      }
    });
  });
});
