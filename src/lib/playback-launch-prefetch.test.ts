import {
  cancelPlaybackLaunchPrefetch,
  consumePrefetchedLaunchResponse,
  LAUNCH_PREFETCH_TTL_MS,
  parsePlayHrefPrefetchTargets,
  prefetchPlaybackLaunch,
  resetPlaybackLaunchPrefetchForTests,
} from '@/lib/playback-launch-prefetch';
import { buildTieredSearchTier1Url } from '@/lib/search-early-return-client';
import { SOURCE_DATA_VERSION } from '@/lib/source-query';
import { buildWatchProgressContentKey } from '@/lib/watch-progress';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeResponse(status = 200, body: unknown = { ok: true }) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function requireDefined<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

describe('playback-launch-prefetch', () => {
  const originalRuntimeConfig = (
    window as Window & { RUNTIME_CONFIG?: { STORAGE_TYPE?: string } }
  ).RUNTIME_CONFIG;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetPlaybackLaunchPrefetchForTests();
    delete (window as Window & { RUNTIME_CONFIG?: { STORAGE_TYPE?: string } })
      .RUNTIME_CONFIG;
  });

  afterEach(() => {
    resetPlaybackLaunchPrefetchForTests();
    if (originalRuntimeConfig === undefined) {
      delete (window as Window & { RUNTIME_CONFIG?: { STORAGE_TYPE?: string } })
        .RUNTIME_CONFIG;
    } else {
      (
        window as Window & { RUNTIME_CONFIG?: { STORAGE_TYPE?: string } }
      ).RUNTIME_CONFIG = originalRuntimeConfig;
    }
    if (originalFetch === undefined) {
      delete (globalThis as { fetch?: typeof fetch }).fetch;
    } else {
      globalThis.fetch = originalFetch;
    }
  });

  describe('parsePlayHrefPrefetchTargets', () => {
    it('builds exact detail, tier-1 search, and playrecords URLs for d1 storage', () => {
      const href =
        '/play?source=dytt&id=12345&title=%E5%BA%86%E4%BD%99%E5%B9%B4&stitle=%E5%BA%86%E4%BD%99%E5%B9%B4%20%E7%AC%AC%E4%BA%8C%E5%AD%A3&year=2024';

      const targets = parsePlayHrefPrefetchTargets(href, {
        storageType: 'd1',
      });

      const expectedSearchTitle = '庆余年 第二季';
      const expectedContentKey = buildWatchProgressContentKey({
        title: expectedSearchTitle,
        year: '2024',
      });
      const expectedPlayRecordsQuery = new URLSearchParams({
        contentKey: expectedContentKey,
        source: 'dytt',
        id: '12345',
      });

      expect(targets).toEqual({
        detailUrl: `/api/detail?source=dytt&id=12345&v=${SOURCE_DATA_VERSION}`,
        tieredTier1Url: buildTieredSearchTier1Url({
          query: expectedSearchTitle,
          sourceDataVersion: SOURCE_DATA_VERSION,
        }),
        playRecordsUrl: `/api/playrecords?${expectedPlayRecordsQuery}`,
      });
    });

    it('falls back to title when stitle is absent and uses unknown year sentinel', () => {
      const targets = parsePlayHrefPrefetchTargets(
        '/play?source=bfzy&id=99&title=%E7%B9%81%E8%8A%B1',
        { storageType: 'redis', sourceDataVersion: '7' }
      );

      const expectedQuery = new URLSearchParams({
        contentKey: '繁花::unknown',
        source: 'bfzy',
        id: '99',
      });

      expect(targets).toEqual({
        detailUrl: '/api/detail?source=bfzy&id=99&v=7',
        tieredTier1Url: buildTieredSearchTier1Url({
          query: '繁花',
          sourceDataVersion: '7',
        }),
        playRecordsUrl: `/api/playrecords?${expectedQuery}`,
      });
    });

    it('omits playRecordsUrl in localstorage mode and respects window.RUNTIME_CONFIG.STORAGE_TYPE', () => {
      const href = '/play?source=dytt&id=1&title=%E4%B8%89%E4%BD%93&year=2023';

      expect(
        parsePlayHrefPrefetchTargets(href, { storageType: 'localstorage' })
          .playRecordsUrl
      ).toBeNull();

      expect(parsePlayHrefPrefetchTargets(href).playRecordsUrl).toBeNull();

      (
        window as Window & { RUNTIME_CONFIG?: { STORAGE_TYPE?: string } }
      ).RUNTIME_CONFIG = { STORAGE_TYPE: 'd1' };
      expect(parsePlayHrefPrefetchTargets(href).playRecordsUrl).toBe(
        `/api/playrecords?${new URLSearchParams({
          contentKey: '三体::2023',
          source: 'dytt',
          id: '1',
        })}`
      );
    });

    it('omits detailUrl and playRecordsUrl when source or id is missing', () => {
      const targets = parsePlayHrefPrefetchTargets(
        '/play?title=%E5%BA%86%E4%BD%99%E5%B9%B4',
        { storageType: 'd1' }
      );

      expect(targets).toEqual({
        detailUrl: null,
        tieredTier1Url: buildTieredSearchTier1Url({
          query: '庆余年',
          sourceDataVersion: SOURCE_DATA_VERSION,
        }),
        playRecordsUrl: null,
      });
    });

    it('omits tieredTier1Url and playRecordsUrl when title and stitle are blank', () => {
      const targets = parsePlayHrefPrefetchTargets(
        '/play?source=dytt&id=7&title=%20%20',
        { storageType: 'd1' }
      );

      expect(targets).toEqual({
        detailUrl: `/api/detail?source=dytt&id=7&v=${SOURCE_DATA_VERSION}`,
        tieredTier1Url: null,
        playRecordsUrl: null,
      });
    });

    it('returns all nulls for non-/play paths, invalid URLs, and non-http protocols', () => {
      const empty = {
        detailUrl: null,
        tieredTier1Url: null,
        playRecordsUrl: null,
      };

      expect(parsePlayHrefPrefetchTargets('/')).toEqual(empty);
      expect(parsePlayHrefPrefetchTargets('/search?q=test')).toEqual(empty);
      expect(parsePlayHrefPrefetchTargets('/playlist?title=test')).toEqual(
        empty
      );
      expect(parsePlayHrefPrefetchTargets('/play/extra?title=test')).toEqual(
        empty
      );
      expect(parsePlayHrefPrefetchTargets('http://[::1')).toEqual(empty);
      expect(parsePlayHrefPrefetchTargets('javascript:alert(1)')).toEqual(
        empty
      );
      expect(parsePlayHrefPrefetchTargets('')).toEqual(empty);
    });

    it('accepts absolute same-origin /play URLs', () => {
      const targets = parsePlayHrefPrefetchTargets(
        'http://localhost/play?source=dytt&id=5&title=%E6%B5%8B%E8%AF%95',
        { storageType: 'localstorage' }
      );

      expect(targets.detailUrl).toBe(
        `/api/detail?source=dytt&id=5&v=${SOURCE_DATA_VERSION}`
      );
      expect(targets.tieredTier1Url).toBe(
        buildTieredSearchTier1Url({
          query: '测试',
          sourceDataVersion: SOURCE_DATA_VERSION,
        })
      );
    });
  });

  describe('prefetchPlaybackLaunch & consumePrefetchedLaunchResponse', () => {
    it('launches all target URLs in parallel and hands off single-consume responses without duplicate fetches', async () => {
      let now = 1_000;
      const deferredByUrl = new Map<
        string,
        ReturnType<typeof createDeferred<Response>>
      >();
      const signalsByUrl = new Map<string, AbortSignal | undefined>();

      const fetchImpl = jest.fn(
        (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const deferred = createDeferred<Response>();
          deferredByUrl.set(url, deferred);
          signalsByUrl.set(url, init?.signal ?? undefined);
          return deferred.promise;
        }
      ) as unknown as typeof fetch;

      const href =
        '/play?source=dytt&id=42&title=%E5%BA%86%E4%BD%99%E5%B9%B4&year=2024';
      const targets = parsePlayHrefPrefetchTargets(href, { storageType: 'd1' });
      const detailUrl = requireDefined(targets.detailUrl, 'detailUrl');
      const tieredTier1Url = requireDefined(
        targets.tieredTier1Url,
        'tieredTier1Url'
      );
      const playRecordsUrl = requireDefined(
        targets.playRecordsUrl,
        'playRecordsUrl'
      );

      const gen = prefetchPlaybackLaunch(href, {
        fetchImpl,
        nowMs: () => now,
        storageType: 'd1',
      });

      expect(gen).toBe(1);
      expect(fetchImpl).toHaveBeenCalledTimes(3);
      expect(deferredByUrl.has(detailUrl)).toBe(true);
      expect(deferredByUrl.has(tieredTier1Url)).toBe(true);
      expect(deferredByUrl.has(playRecordsUrl)).toBe(true);
      expect(signalsByUrl.get(detailUrl)?.aborted).toBe(false);

      now += 600;
      const detailPromise = consumePrefetchedLaunchResponse(
        detailUrl,
        undefined,
        { nowMs: () => now }
      );
      expect(detailPromise).not.toBeNull();
      // Single-consume: second read for same URL returns null.
      expect(
        consumePrefetchedLaunchResponse(detailUrl, undefined, {
          nowMs: () => now,
        })
      ).toBeNull();

      // Same-origin absolute URL matches cached relative pathname+search.
      const tieredPromise = consumePrefetchedLaunchResponse(
        `${window.location.origin}${tieredTier1Url}`,
        undefined,
        { nowMs: () => now }
      );
      expect(tieredPromise).not.toBeNull();

      // Cross-origin URL does NOT match.
      expect(
        consumePrefetchedLaunchResponse(
          `https://evil.example${playRecordsUrl}`,
          undefined,
          { nowMs: () => now }
        )
      ).toBeNull();

      const detailRes = createFakeResponse(200, { id: '42' });
      const tieredRes = createFakeResponse(200, { results: [] });
      requireDefined(deferredByUrl.get(detailUrl), 'detailDeferred').resolve(
        detailRes
      );
      requireDefined(
        deferredByUrl.get(tieredTier1Url),
        'tieredDeferred'
      ).resolve(tieredRes);

      await expect(detailPromise).resolves.toBe(detailRes);
      await expect(tieredPromise).resolves.toBe(tieredRes);
    });

    it('returns 0 when nothing to prefetch or fetch is unavailable', () => {
      delete (globalThis as { fetch?: typeof fetch }).fetch;

      expect(
        prefetchPlaybackLaunch('/play?title=%E5%BA%86%E4%BD%99%E5%B9%B4')
      ).toBe(0);

      const fetchImpl = jest.fn() as unknown as typeof fetch;
      expect(prefetchPlaybackLaunch('/search?q=foo', { fetchImpl })).toBe(0);
      expect(prefetchPlaybackLaunch('/play?tv=1', { fetchImpl })).toBe(0);
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('enforces the 15s TTL and aborts expired unconsumed entries', () => {
      let now = 5_000;
      const signals: AbortSignal[] = [];
      const fetchImpl = jest.fn(
        (_url: RequestInfo | URL, init?: RequestInit) => {
          if (init?.signal) signals.push(init.signal);
          return new Promise<Response>(() => undefined);
        }
      ) as unknown as typeof fetch;

      const href = '/play?source=dytt&id=1&title=%E4%B8%89%E4%BD%93';
      const targets = parsePlayHrefPrefetchTargets(href, {
        storageType: 'localstorage',
      });
      const detailUrl = requireDefined(targets.detailUrl, 'detailUrl');
      const tieredTier1Url = requireDefined(
        targets.tieredTier1Url,
        'tieredTier1Url'
      );

      prefetchPlaybackLaunch(href, {
        fetchImpl,
        nowMs: () => now,
        storageType: 'localstorage',
      });

      // Exactly at TTL boundary (15_000ms) is still valid.
      now = 5_000 + LAUNCH_PREFETCH_TTL_MS;
      expect(
        consumePrefetchedLaunchResponse(detailUrl, undefined, {
          nowMs: () => now,
        })
      ).not.toBeNull();

      // 1ms past TTL is expired and aborts the unconsumed request.
      now = 5_000 + LAUNCH_PREFETCH_TTL_MS + 1;
      expect(
        consumePrefetchedLaunchResponse(tieredTier1Url, undefined, {
          nowMs: () => now,
        })
      ).toBeNull();
      expect(signals[1]?.aborted).toBe(true);
    });

    it('cancels prior unconsumed entries when a new launch starts without aborting handed-off ones', () => {
      const signalsByUrl = new Map<string, AbortSignal>();
      const fetchImpl = jest.fn(
        (input: RequestInfo | URL, init?: RequestInit) => {
          if (init?.signal) signalsByUrl.set(String(input), init.signal);
          return new Promise<Response>(() => undefined);
        }
      ) as unknown as typeof fetch;

      const href1 = '/play?source=dytt&id=1&title=%E7%94%B5%E5%BD%B1A';
      const targets1 = parsePlayHrefPrefetchTargets(href1, {
        storageType: 'localstorage',
      });
      const detailUrl1 = requireDefined(targets1.detailUrl, 'detailUrl1');
      const tieredTier1Url1 = requireDefined(
        targets1.tieredTier1Url,
        'tieredTier1Url1'
      );
      const gen1 = prefetchPlaybackLaunch(href1, {
        fetchImpl,
        storageType: 'localstorage',
      });
      expect(gen1).toBe(1);

      // Hand off detailUrl from gen1; leave tieredTier1Url unconsumed.
      expect(consumePrefetchedLaunchResponse(detailUrl1)).not.toBeNull();

      const href2 = '/play?source=dytt&id=2&title=%E7%94%B5%E5%BD%B1B';
      const gen2 = prefetchPlaybackLaunch(href2, {
        fetchImpl,
        storageType: 'localstorage',
      });
      expect(gen2).toBe(2);

      // Handed-off gen1 detail was NOT aborted; unconsumed gen1 tiered WAS aborted.
      expect(signalsByUrl.get(detailUrl1)?.aborted).toBe(false);
      expect(signalsByUrl.get(tieredTier1Url1)?.aborted).toBe(true);
    });

    it('cancels only matching generation when generation is specified, and never aborts handed-off entries', () => {
      const signalsByUrl = new Map<string, AbortSignal>();
      const fetchImpl = jest.fn(
        (input: RequestInfo | URL, init?: RequestInit) => {
          if (init?.signal) signalsByUrl.set(String(input), init.signal);
          return new Promise<Response>(() => undefined);
        }
      ) as unknown as typeof fetch;

      const href = '/play?source=dytt&id=10&title=%E6%B5%8B%E8%AF%95';
      const targets = parsePlayHrefPrefetchTargets(href, {
        storageType: 'localstorage',
      });
      const detailUrl = requireDefined(targets.detailUrl, 'detailUrl');
      const tieredTier1Url = requireDefined(
        targets.tieredTier1Url,
        'tieredTier1Url'
      );
      const gen = prefetchPlaybackLaunch(href, {
        fetchImpl,
        storageType: 'localstorage',
      });

      // Hand off detailUrl first.
      expect(consumePrefetchedLaunchResponse(detailUrl)).not.toBeNull();

      // Mismatched generation does nothing.
      cancelPlaybackLaunchPrefetch(gen + 99);
      expect(signalsByUrl.get(tieredTier1Url)?.aborted).toBe(false);

      // Matching generation aborts unconsumed tieredTier1Url, not handed-off detailUrl.
      cancelPlaybackLaunchPrefetch(gen);
      expect(signalsByUrl.get(tieredTier1Url)?.aborted).toBe(true);
      expect(signalsByUrl.get(detailUrl)?.aborted).toBe(false);
      expect(consumePrefetchedLaunchResponse(tieredTier1Url)).toBeNull();
    });

    it('links callerSignal: skips already-aborted signal and forwards later aborts to the in-flight request', () => {
      const signalsByUrl = new Map<string, AbortSignal>();
      const fetchImpl = jest.fn(
        (input: RequestInfo | URL, init?: RequestInit) => {
          if (init?.signal) signalsByUrl.set(String(input), init.signal);
          return new Promise<Response>(() => undefined);
        }
      ) as unknown as typeof fetch;

      const href = '/play?source=dytt&id=55&title=%E6%B5%8B%E8%AF%95';
      const targets = parsePlayHrefPrefetchTargets(href, {
        storageType: 'localstorage',
      });
      const detailUrl = requireDefined(targets.detailUrl, 'detailUrl');
      prefetchPlaybackLaunch(href, {
        fetchImpl,
        storageType: 'localstorage',
      });

      // Already-aborted callerSignal does not consume the entry.
      const preAborted = new AbortController();
      preAborted.abort();
      expect(
        consumePrefetchedLaunchResponse(detailUrl, preAborted.signal)
      ).toBeNull();
      expect(signalsByUrl.get(detailUrl)?.aborted).toBe(false);

      // Live callerSignal consumes the entry and forwards subsequent abort.
      const liveController = new AbortController();
      const consumed = consumePrefetchedLaunchResponse(
        detailUrl,
        liveController.signal
      );
      expect(consumed).not.toBeNull();
      expect(signalsByUrl.get(detailUrl)?.aborted).toBe(false);

      liveController.abort();
      expect(signalsByUrl.get(detailUrl)?.aborted).toBe(true);
    });

    it('evicts unconsumed rejected and non-OK responses without unhandled rejections', async () => {
      const deferredByUrl = new Map<
        string,
        ReturnType<typeof createDeferred<Response>>
      >();
      const fetchImpl = jest.fn((input: RequestInfo | URL) => {
        const deferred = createDeferred<Response>();
        deferredByUrl.set(String(input), deferred);
        return deferred.promise;
      }) as unknown as typeof fetch;

      const href = '/play?source=dytt&id=77&title=%E5%BC%82%E5%B8%B8';
      const targets = parsePlayHrefPrefetchTargets(href, {
        storageType: 'localstorage',
      });
      const detailUrl = requireDefined(targets.detailUrl, 'detailUrl');
      const tieredTier1Url = requireDefined(
        targets.tieredTier1Url,
        'tieredTier1Url'
      );
      prefetchPlaybackLaunch(href, {
        fetchImpl,
        storageType: 'localstorage',
      });

      requireDefined(deferredByUrl.get(detailUrl), 'detailDeferred').reject(
        new Error('network down')
      );
      requireDefined(
        deferredByUrl.get(tieredTier1Url),
        'tieredDeferred'
      ).resolve(createFakeResponse(500, { error: 'boom' }));

      // Allow settlement microtasks to run.
      await Promise.resolve();
      await Promise.resolve();

      expect(consumePrefetchedLaunchResponse(detailUrl)).toBeNull();
      expect(consumePrefetchedLaunchResponse(tieredTier1Url)).toBeNull();
    });

    it('propagates rejection to caller if a handed-off request rejects later', async () => {
      const deferred = createDeferred<Response>();
      const fetchImpl = jest.fn(
        () => deferred.promise
      ) as unknown as typeof fetch;

      const href = '/play?title=%E5%BA%86%E4%BD%99%E5%B9%B4';
      const targets = parsePlayHrefPrefetchTargets(href, {
        storageType: 'localstorage',
      });
      const tieredTier1Url = requireDefined(
        targets.tieredTier1Url,
        'tieredTier1Url'
      );
      prefetchPlaybackLaunch(href, {
        fetchImpl,
        storageType: 'localstorage',
      });

      const consumed = consumePrefetchedLaunchResponse(tieredTier1Url);
      expect(consumed).not.toBeNull();

      const error = new Error('connection reset');
      deferred.reject(error);

      await expect(consumed).rejects.toBe(error);
    });

    it('handles synchronous throws from fetchImpl safely', () => {
      const fetchImpl = jest.fn(() => {
        throw new Error('sync fetch error');
      }) as unknown as typeof fetch;

      const gen = prefetchPlaybackLaunch('/play?title=%E6%B5%8B%E8%AF%95', {
        fetchImpl,
        storageType: 'localstorage',
      });
      expect(gen).toBe(0);
    });
  });
});
