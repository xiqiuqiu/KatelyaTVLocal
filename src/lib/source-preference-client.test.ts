import {
  clearLocalMediaRouteMemory,
  inferLocalMediaNetworkRegion,
  recordLocalDomainOutcome,
} from './local-media-route-memory';
import { selectProgressiveSourceProbeCandidates } from './progressive-source-probe';
import { fetchSourcePreferencesInBatches } from './source-preference-client';

describe('source preference client batching', () => {
  beforeEach(() => {
    clearLocalMediaRouteMemory();
  });

  afterEach(() => {
    clearLocalMediaRouteMemory();
    jest.restoreAllMocks();
  });

  it.each([true, false])(
    'keeps ranked startup checks enabled until a batch confirms direct playback (verified: %s)',
    async (verified) => {
      const fetchMock = jest.fn(async (_url: string, init?: RequestInit) => ({
        ok: true,
        json: async () => ({
          orderedSourceKeys: [],
          results:
            verified && JSON.parse(String(init?.body)).startupProbe
              ? [{ sourceKey: 'source-1', kind: 'direct' }]
              : [],
        }),
      }));
      const sources = [1, 2].map((index) => ({
        sourceKey: `source-${index}`,
        episodeUrl: `https://example.com/${index}.m3u8`,
      }));
      await fetchSourcePreferencesInBatches(sources, {
        fetcher: fetchMock as unknown as typeof fetch,
        batchSize: 1,
        startupProbe: true,
      });
      const [first, second] = fetchMock.mock.calls.map(([, init]) => init);
      expect(JSON.parse(String(first?.body))).toHaveProperty(
        'startupProbe',
        true
      );
      const secondBody = JSON.parse(String(second?.body));
      if (verified) {
        expect(secondBody).not.toHaveProperty('startupProbe');
        expect(secondBody).toHaveProperty('checkRankedAvailability', false);
        expect(second).toHaveProperty('priority', 'low');
      } else {
        expect(secondBody).toHaveProperty('startupProbe', true);
        expect(secondBody).not.toHaveProperty('checkRankedAvailability');
        expect(second).not.toHaveProperty('priority');
      }
    }
  );

  it('splits large source preference requests and returns a merged order', async () => {
    const requests: unknown[] = [];
    const fetchMock = jest.fn(async (_url: string, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)));
      const body = JSON.parse(String(init?.body)) as {
        sources: Array<{ sourceKey: string }>;
      };

      return {
        ok: true,
        status: 200,
        json: async () => ({
          orderedSourceKeys: body.sources
            .map((source) => source.sourceKey)
            .reverse(),
          results: body.sources.map((source, index) => ({
            sourceKey: source.sourceKey,
            kind: index % 2 === 0 ? 'direct' : 'unavailable',
            reason: 'batched',
            probeTimeMs: 100 + index,
            rankingSource: 'live',
          })),
          generatedAt: 1710000000000,
          rankingSource: 'live',
          confidence: 'low',
        }),
      };
    });

    const sources = Array.from({ length: 45 }, (_, index) => ({
      sourceKey: `source-${index}`,
      episodeUrl: `https://example.com/${index}.m3u8`,
    }));

    const response = await fetchSourcePreferencesInBatches(sources, {
      fetcher: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(8);
    expect(
      requests.map(
        (request) => (request as { sources: unknown[] }).sources.length
      )
    ).toEqual([6, 6, 6, 6, 6, 6, 6, 3]);
    expect(requests[0]).not.toHaveProperty('checkRankedAvailability');
    requests
      .slice(1)
      .forEach((request) =>
        expect(request).toHaveProperty('checkRankedAvailability', false)
      );
    expect(response.results).toHaveLength(45);
    expect(response.orderedSourceKeys).toEqual(
      response.results.map((result) => result.sourceKey)
    );
    expect(response.rankingSource).toBe('live');
  });

  it('keeps later batches when one batch fails', async () => {
    let call = 0;
    const fetchMock = jest.fn(async (_url: string, init?: RequestInit) => {
      call += 1;
      const body = JSON.parse(String(init?.body)) as {
        sources: Array<{ sourceKey: string }>;
      };
      if (call === 1) {
        return { ok: false, status: 500, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          orderedSourceKeys: body.sources.map((source) => source.sourceKey),
          results: body.sources.map((source) => ({
            sourceKey: source.sourceKey,
            kind: 'direct',
            reason: 'ok',
            rankingSource: 'live',
          })),
          generatedAt: 1710000000000,
          rankingSource: 'live',
          confidence: 'low',
        }),
      };
    });
    const sources = Array.from({ length: 4 }, (_, index) => ({
      sourceKey: `source-${index}`,
      episodeUrl: `https://example.com/${index}.m3u8`,
    }));

    const response = await fetchSourcePreferencesInBatches(sources, {
      fetcher: fetchMock as unknown as typeof fetch,
      batchSize: 2,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(response.results.map((result) => result.sourceKey)).toEqual([
      'source-2',
      'source-3',
    ]);
  });

  it('passes the live fallback preference to every batch request', async () => {
    const requests: unknown[] = [];
    const fetchMock = jest.fn(async (_url: string, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)));

      return {
        ok: true,
        status: 200,
        json: async () => ({
          orderedSourceKeys: [],
          results: [],
          generatedAt: 1710000000000,
          rankingSource: 'd1',
          confidence: 'medium',
        }),
      };
    });

    const sources = Array.from({ length: 3 }, (_, index) => ({
      sourceKey: `source-${index}`,
      episodeUrl: `https://example.com/${index}.m3u8`,
    }));

    await fetchSourcePreferencesInBatches(sources, {
      fetcher: fetchMock as unknown as typeof fetch,
      batchSize: 2,
      allowLiveProbeFallback: false,
    });

    expect(requests).toEqual([
      {
        sources: sources.slice(0, 2),
        allowLiveProbeFallback: false,
      },
      {
        sources: sources.slice(2),
        allowLiveProbeFallback: false,
      },
    ]);
  });

  it('reports each merged batch and stops after the signal aborts', async () => {
    const batches: string[][] = [];
    const controller = new AbortController();
    const fetchMock = jest.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        sources: Array<{ sourceKey: string }>;
      };
      if (body.sources[0]?.sourceKey === 'source-2') {
        controller.abort();
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          orderedSourceKeys: body.sources.map((source) => source.sourceKey),
          results: body.sources.map((source) => ({
            sourceKey: source.sourceKey,
            kind: 'direct',
            reason: 'ok',
            rankingSource: 'live',
          })),
          generatedAt: 1710000000000,
          rankingSource: 'live',
          confidence: 'low',
        }),
      };
    });
    const sources = Array.from({ length: 6 }, (_, index) => ({
      sourceKey: `source-${index}`,
      episodeUrl: `https://example.com/${index}.m3u8`,
    }));

    const response = await fetchSourcePreferencesInBatches(sources, {
      fetcher: fetchMock as unknown as typeof fetch,
      batchSize: 2,
      signal: controller.signal,
      onBatch: (batch) => {
        batches.push(batch.results.map((result) => result.sourceKey));
      },
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(batches).toEqual([
      ['source-0', 'source-1'],
      ['source-0', 'source-1', 'source-2', 'source-3'],
    ]);
    expect(response.results).toHaveLength(4);
  });

  it('defers subsequent batches via waitBeforeBatch and exits cleanly if aborted while waiting', async () => {
    const controller = new AbortController();
    const fetchMock = jest.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        sources: Array<{ sourceKey: string }>;
      };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          orderedSourceKeys: body.sources.map((source) => source.sourceKey),
          results: body.sources.map((source) => ({
            sourceKey: source.sourceKey,
            kind: 'direct',
            reason: 'ok',
            rankingSource: 'live',
          })),
          generatedAt: 1710000000000,
          rankingSource: 'live',
          confidence: 'medium',
        }),
      };
    });
    const sources = Array.from({ length: 4 }, (_, index) => ({
      sourceKey: `source-${index}`,
      episodeUrl: `https://example.com/${index}.m3u8`,
    }));

    let releaseBatch1: () => void = () => undefined;
    let notifyBatch1Waiting: () => void = () => undefined;
    const batch1Waiting = new Promise<void>((resolve) => {
      notifyBatch1Waiting = resolve;
    });
    const waitPromise = fetchSourcePreferencesInBatches(sources, {
      fetcher: fetchMock as unknown as typeof fetch,
      batchSize: 2,
      signal: controller.signal,
      waitBeforeBatch: async (batchIndex) => {
        if (batchIndex === 0) return;
        notifyBatch1Waiting();
        await new Promise<void>((resolve) => {
          releaseBatch1 = resolve;
        });
      },
    });

    await batch1Waiting;
    expect(fetchMock).toHaveBeenCalledTimes(1);

    releaseBatch1();
    const result = await waitPromise;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.results).toHaveLength(4);
  });

  it('sends inferred cn networkRegion and re-ranks merged results using local media route memory', async () => {
    const now = Date.now();
    // Simulate S3 rule-split user: 1 successful local CN geofenced playback flips region to 'cn'
    recordLocalDomainOutcome({
      domain: 'v.xluuss.com',
      sourceKey: 'subo-1',
      ok: true,
      startupTimeMs: 1100,
      speedKbps: 3500,
      now,
    });
    // And another domain previously returned local 403
    recordLocalDomainOutcome({
      domain: 'dead.example.com',
      sourceKey: 'dead-3',
      ok: false,
      httpStatus: 403,
      now,
    });

    const sentBodies: Array<Record<string, unknown>> = [];
    const fetchMock = jest.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      sentBodies.push(body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          orderedSourceKeys: ['dead-3', 'global-2', 'subo-1'],
          results: [
            {
              sourceKey: 'dead-3',
              kind: 'direct',
              domain: 'dead.example.com',
              rankScore: 95,
              rankingSource: 'd1',
            },
            {
              sourceKey: 'global-2',
              kind: 'direct',
              domain: 'cdn.global.com',
              rankScore: 65,
              rankingSource: 'd1',
            },
            {
              sourceKey: 'subo-1',
              kind: 'unknown',
              domain: 'v.xluuss.com',
              rankScore: 55,
              rankingSource: 'd1',
            },
          ],
          generatedAt: now,
          rankingSource: 'd1',
          confidence: 'medium',
          networkRegion: 'cn',
        }),
      };
    });

    const sources = [
      { sourceKey: 'dead-3', episodeUrl: 'https://dead.example.com/1.m3u8' },
      { sourceKey: 'global-2', episodeUrl: 'https://cdn.global.com/1.m3u8' },
      { sourceKey: 'subo-1', episodeUrl: 'https://v.xluuss.com/1.m3u8' },
    ];

    const response = await fetchSourcePreferencesInBatches(sources, {
      fetcher: fetchMock as unknown as typeof fetch,
      batchSize: 6,
    });

    expect(sentBodies).toHaveLength(1);
    expect(sentBodies[0]).toHaveProperty('networkRegion', 'cn');
    expect(response.orderedSourceKeys).toEqual([
      'subo-1',
      'global-2',
      'dead-3',
    ]);
  });

  it('uses server response networkRegion to rank cn unknown sources competitively when localStorage is cold', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        orderedSourceKeys: ['us-1', 'subo-2'],
        results: [
          {
            sourceKey: 'us-1',
            kind: 'direct',
            domain: 'us.example.com',
            rankScore: 60,
            rankingSource: 'd1',
          },
          {
            sourceKey: 'subo-2',
            kind: 'unknown',
            domain: 'v.xluuss.com',
            rankScore: 78,
            rankingSource: 'd1',
          },
        ],
        generatedAt: Date.now(),
        rankingSource: 'd1',
        confidence: 'medium',
        networkRegion: 'cn',
      }),
    }));

    const response = await fetchSourcePreferencesInBatches(
      [
        { sourceKey: 'us-1', episodeUrl: 'https://us.example.com/1.m3u8' },
        { sourceKey: 'subo-2', episodeUrl: 'https://v.xluuss.com/1.m3u8' },
      ],
      {
        fetcher: fetchMock as unknown as typeof fetch,
      }
    );

    expect(response.orderedSourceKeys).toEqual(['subo-2', 'us-1']);
  });

  it('simulates S3 rule-split warmup from overseas cold start to automatic cn detection via background exploration', async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    const makeFetchMock = (serverRegion: 'overseas' | 'cn') =>
      jest.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sentBodies.push(body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            orderedSourceKeys: ['global-1', 'global-2', 'subo-3'],
            results: [
              {
                sourceKey: 'global-1',
                kind: 'direct',
                domain: 'g1.example.com',
                rankScore: 70,
                rankingSource: 'd1',
              },
              {
                sourceKey: 'global-2',
                kind: 'direct',
                domain: 'g2.example.com',
                rankScore: 68,
                rankingSource: 'd1',
              },
              {
                sourceKey: 'subo-3',
                kind: 'unknown',
                domain: 'v.xluuss.com',
                rankScore: 60,
                rankingSource: 'd1',
              },
            ],
            generatedAt: Date.now(),
            rankingSource: 'd1',
            confidence: 'medium',
            networkRegion: serverRegion,
          }),
        };
      });

    const requestSources = [
      { sourceKey: 'global-1', episodeUrl: 'https://g1.example.com/1.m3u8' },
      { sourceKey: 'global-2', episodeUrl: 'https://g2.example.com/1.m3u8' },
      { sourceKey: 'subo-3', episodeUrl: 'https://v.xluuss.com/1.m3u8' },
    ];

    // Step 1: Cold start — no local memory yet, server guesses overseas
    expect(inferLocalMediaNetworkRegion()).toBeNull();
    const coldResp = await fetchSourcePreferencesInBatches(requestSources, {
      fetcher: makeFetchMock('overseas') as unknown as typeof fetch,
    });
    expect(sentBodies[0]).not.toHaveProperty('networkRegion');
    expect(coldResp.orderedSourceKeys).toEqual([
      'global-1',
      'global-2',
      'subo-3',
    ]);

    // Step 2: Idle playback background probe reserves slot #2 for CN-geofenced subo-3
    const probeCandidates = selectProgressiveSourceProbeCandidates({
      sources: [
        {
          id: '1',
          source: 'global',
          title: 'Demo',
          year: '2026',
          poster: '',
          episodes: ['https://g1.example.com/1.m3u8'],
          source_name: 'global',
        },
        {
          id: '2',
          source: 'global',
          title: 'Demo',
          year: '2026',
          poster: '',
          episodes: ['https://g2.example.com/1.m3u8'],
          source_name: 'global',
        },
        {
          id: '4',
          source: 'global',
          title: 'Demo',
          year: '2026',
          poster: '',
          episodes: ['https://g4.example.com/1.m3u8'],
          source_name: 'global',
        },
        {
          id: '3',
          source: 'subo',
          title: 'Demo',
          year: '2026',
          poster: '',
          episodes: ['https://v.xluuss.com/1.m3u8'],
          source_name: 'subo',
        },
      ],
      currentSourceKey: 'global-1',
      attemptedSourceKeys: new Set(),
      statuses: new Map([
        ['global-2', { kind: 'direct' }],
        ['global-4', { kind: 'direct' }],
        ['subo-3', { kind: 'idle' }],
      ]),
      scores: new Map([
        ['global-2', { score: 90 }],
        ['global-4', { score: 85 }],
        ['subo-3', { score: 40 }],
      ]),
      currentEpisodeIndex: 0,
      limit: 2,
    });
    expect(probeCandidates.map((s) => `${s.source}-${s.id}`)).toEqual([
      'global-2',
      'subo-3',
    ]);

    // Local direct media probe succeeds fast on CN CDN -> flips region to 'cn'
    recordLocalDomainOutcome({
      domain: 'https://v.xluuss.com/1.m3u8',
      sourceKey: 'subo-3',
      ok: true,
      startupTimeMs: 1100,
      speedKbps: 3500,
    });
    expect(inferLocalMediaNetworkRegion()).toBe('cn');

    // Step 3: Next search/play automatically sends networkRegion:'cn' and promotes subo-3 to #1
    const warmResp = await fetchSourcePreferencesInBatches(requestSources, {
      fetcher: makeFetchMock('cn') as unknown as typeof fetch,
    });
    expect(sentBodies[1]).toHaveProperty('networkRegion', 'cn');
    expect(warmResp.orderedSourceKeys).toEqual([
      'subo-3',
      'global-1',
      'global-2',
    ]);
  });

  it('infers overseas and demotes locally 403/444 CN-geofenced lines for global US-proxy users', async () => {
    recordLocalDomainOutcome({
      domain: 'v.xluuss.com',
      sourceKey: 'subo-1',
      ok: false,
      httpStatus: 403,
    });
    recordLocalDomainOutcome({
      domain: 'v.ffzy-ting.com',
      sourceKey: 'ffzy-2',
      ok: false,
      httpStatus: 444,
    });
    recordLocalDomainOutcome({
      domain: 'cdn.global-ok.com',
      sourceKey: 'global-3',
      ok: true,
      startupTimeMs: 1600,
      speedKbps: 2500,
    });

    const sentBodies: Array<Record<string, unknown>> = [];
    const fetchMock = jest.fn(async (_url: string, init?: RequestInit) => {
      sentBodies.push(
        JSON.parse(String(init?.body)) as Record<string, unknown>
      );
      return {
        ok: true,
        status: 200,
        json: async () => ({
          orderedSourceKeys: ['subo-1', 'ffzy-2', 'global-3'],
          results: [
            // Even when server omits `domain`, client falls back to source episodeUrl
            {
              sourceKey: 'subo-1',
              kind: 'direct',
              rankScore: 95,
              rankingSource: 'd1',
            },
            {
              sourceKey: 'ffzy-2',
              kind: 'direct',
              rankScore: 90,
              rankingSource: 'd1',
            },
            {
              sourceKey: 'global-3',
              kind: 'direct',
              rankScore: 60,
              rankingSource: 'd1',
            },
          ],
          generatedAt: Date.now(),
          rankingSource: 'd1',
          confidence: 'medium',
          networkRegion: 'overseas',
        }),
      };
    });

    const response = await fetchSourcePreferencesInBatches(
      [
        { sourceKey: 'subo-1', episodeUrl: 'https://v.xluuss.com/1.m3u8' },
        { sourceKey: 'ffzy-2', episodeUrl: 'https://v.ffzy-ting.com/1.m3u8' },
        {
          sourceKey: 'global-3',
          episodeUrl: 'https://cdn.global-ok.com/1.m3u8',
        },
      ],
      {
        fetcher: fetchMock as unknown as typeof fetch,
      }
    );

    expect(sentBodies[0]).toHaveProperty('networkRegion', 'overseas');
    expect(response.orderedSourceKeys).toEqual([
      'global-3',
      'subo-1',
      'ffzy-2',
    ]);
  });
});
