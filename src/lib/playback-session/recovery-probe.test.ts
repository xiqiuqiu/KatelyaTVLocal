import {
  probeRecoverySources,
  probeRecoverySourcesDetailed,
  RECOVERY_PROBE_DEFAULT_TIMEOUT_MS,
  RECOVERY_PROBE_SAMPLE_BYTES,
} from './recovery-probe';

interface MockResponseOptions {
  status?: number;
  ok?: boolean;
  url?: string;
  bodyText?: string;
  chunks?: Uint8Array[];
  arrayBufferBytes?: number;
  onCancel?: jest.Mock;
}

function createMockResponse(options: MockResponseOptions = {}): Response {
  const status = options.status ?? 200;
  const ok = options.ok ?? (status >= 200 && status < 300);
  const url = options.url ?? '';
  const onCancel = options.onCancel ?? jest.fn();

  if (options.chunks) {
    let index = 0;
    const chunks = options.chunks;
    return {
      ok,
      status,
      url,
      body: {
        getReader: () => ({
          read: jest.fn(async () => {
            if (index < chunks.length) {
              const value = chunks[index];
              index += 1;
              return { done: false, value };
            }
            return { done: true, value: undefined };
          }),
          cancel: onCancel,
        }),
        cancel: onCancel,
      },
      text: jest.fn(async () => options.bodyText ?? ''),
      arrayBuffer: jest.fn(async () => new ArrayBuffer(0)),
    } as unknown as Response;
  }

  return {
    ok,
    status,
    url,
    body:
      options.arrayBufferBytes !== undefined
        ? null
        : {
            cancel: onCancel,
          },
    text: jest.fn(async () => options.bodyText ?? ''),
    arrayBuffer: jest.fn(
      async () => new ArrayBuffer(options.arrayBufferBytes ?? 0)
    ),
  } as unknown as Response;
}

function createPendingAbortableFetch(
  onAbort?: () => void
): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  return (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        onAbort?.();
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
        return;
      }
      signal?.addEventListener(
        'abort',
        () => {
          onAbort?.();
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        },
        { once: true }
      );
    });
}

describe('probeRecoverySourcesDetailed', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    jest.useRealTimers();
    globalThis.fetch = originalFetch;
  });

  it('exports expected default sample bytes and timeout constants', () => {
    expect(RECOVERY_PROBE_SAMPLE_BYTES).toBe(32 * 1024);
    expect(RECOVERY_PROBE_DEFAULT_TIMEOUT_MS).toBe(5500);
  });

  it('returns an empty result immediately when aborted, empty candidates, or fetch is unavailable', async () => {
    const abortedController = new AbortController();
    abortedController.abort();
    const fetchMock = jest.fn();

    await expect(
      probeRecoverySourcesDetailed(
        {
          position: 10,
          candidates: [{ sourceKey: 's1', url: 'https://a.test/ep.m3u8' }],
        },
        abortedController.signal,
        3000,
        { fetchImpl: fetchMock as unknown as typeof fetch }
      )
    ).resolves.toEqual({
      winner: null,
      deadSourceKeys: [],
      timedOutSourceKeys: [],
      outcomes: [],
    });
    expect(fetchMock).not.toHaveBeenCalled();

    const activeController = new AbortController();
    await expect(
      probeRecoverySourcesDetailed(
        { position: 10, candidates: [] },
        activeController.signal,
        3000,
        { fetchImpl: fetchMock as unknown as typeof fetch }
      )
    ).resolves.toEqual({
      winner: null,
      deadSourceKeys: [],
      timedOutSourceKeys: [],
      outcomes: [],
    });

    // Simulate environment without global fetch
    (globalThis as unknown as { fetch?: typeof fetch }).fetch = undefined;
    await expect(
      probeRecoverySourcesDetailed(
        {
          position: 10,
          candidates: [{ sourceKey: 's1', url: 'https://a.test/ep.m3u8' }],
        },
        activeController.signal,
        3000
      )
    ).resolves.toEqual({
      winner: null,
      deadSourceKeys: [],
      timedOutSourceKeys: [],
      outcomes: [],
    });
  });

  it('resolves master -> level playlist, verifies AES-128 key, selects mid-episode segment, and cancels reader after 32KB', async () => {
    const requestedUrls: string[] = [];
    const readerCancel = jest.fn(async () => undefined);
    const chunk16k = new Uint8Array(16 * 1024);

    // 50 segments of 4s each (0..200s). Position 178.57s -> seg-44 (176s..180s)
    const levelLines = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-KEY:METHOD=AES-128,URI="../keys/early.key"',
    ];
    for (let i = 0; i < 50; i += 1) {
      if (i === 40) {
        levelLines.push('#EXT-X-KEY:METHOD=AES-128,URI="../keys/mid.key"');
      }
      levelLines.push('#EXTINF:4.0,', `seg-${i}.ts`);
    }

    const fetchImpl: typeof fetch = jest.fn(async (input, init) => {
      const url = String(input);
      requestedUrls.push(url);
      expect(init?.mode).toBe('cors');
      expect(init?.signal).toBeDefined();

      if (url === 'https://cdn.test/redirect/master.m3u8') {
        return createMockResponse({
          url: 'https://edge.test/hls/v1/master.m3u8',
          bodyText: [
            '#EXTM3U',
            '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720',
            '720p/index.m3u8',
            '#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1920x1080',
            '1080p/index.m3u8',
          ].join('\n'),
        });
      }

      if (url === 'https://edge.test/hls/v1/720p/index.m3u8') {
        return createMockResponse({
          url,
          bodyText: levelLines.join('\n'),
        });
      }

      if (url === 'https://edge.test/hls/v1/keys/mid.key') {
        return createMockResponse({ status: 200, url });
      }

      if (url === 'https://edge.test/hls/v1/720p/seg-44.ts') {
        return createMockResponse({
          status: 200,
          url,
          chunks: [chunk16k, chunk16k, chunk16k],
          onCancel: readerCancel,
        });
      }

      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const controller = new AbortController();
    const result = await probeRecoverySourcesDetailed(
      {
        position: 178.57,
        candidates: [
          {
            sourceKey: 'zy360-101',
            url: 'https://cdn.test/redirect/master.m3u8',
          },
        ],
      },
      controller.signal,
      5500,
      { fetchImpl }
    );

    expect(result.winner).toBe('zy360-101');
    expect(result.deadSourceKeys).toEqual([]);
    expect(result.timedOutSourceKeys).toEqual([]);
    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0]).toMatchObject({
      sourceKey: 'zy360-101',
      status: 'ok',
      httpStatus: 200,
    });
    expect(requestedUrls).toEqual([
      'https://cdn.test/redirect/master.m3u8',
      'https://edge.test/hls/v1/720p/index.m3u8',
      'https://edge.test/hls/v1/keys/mid.key',
      'https://edge.test/hls/v1/720p/seg-44.ts',
    ]);
    // Stopped after 2 x 16KB = 32KB and immediately cancelled the stream reader.
    expect(readerCancel).toHaveBeenCalledTimes(1);
  });

  it('aborts slower sibling immediately when a faster candidate wins', async () => {
    const slowSiblingAborted = jest.fn();
    const slowFetch = createPendingAbortableFetch(slowSiblingAborted);

    const fetchImpl: typeof fetch = jest.fn((input, init) => {
      const url = String(input);
      if (url.startsWith('https://slow.test/')) {
        return slowFetch(input, init);
      }
      if (url === 'https://fast.test/ep.m3u8') {
        return Promise.resolve(
          createMockResponse({
            url,
            bodyText: '#EXTM3U\n#EXTINF:5,\nseg-0.ts\n#EXTINF:5,\nseg-1.ts\n',
          })
        );
      }
      if (url === 'https://fast.test/seg-1.ts') {
        return Promise.resolve(
          createMockResponse({
            url,
            arrayBufferBytes: 4096,
          })
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    }) as unknown as typeof fetch;

    const controller = new AbortController();
    const result = await probeRecoverySourcesDetailed(
      {
        position: 6.2,
        candidates: [
          { sourceKey: 'slow-line', url: 'https://slow.test/ep.m3u8' },
          { sourceKey: 'fast-line', url: 'https://fast.test/ep.m3u8' },
        ],
      },
      controller.signal,
      5500,
      { fetchImpl }
    );

    expect(result.winner).toBe('fast-line');
    expect(result.deadSourceKeys).toEqual([]);
    expect(result.timedOutSourceKeys).toEqual([]);
    expect(slowSiblingAborted).toHaveBeenCalledTimes(1);
  });

  it('fails fast on HTTP 403/404/444 and network socket rejection well before timeoutMs', async () => {
    jest.useFakeTimers();

    const fetchImpl: typeof fetch = jest.fn(async (input) => {
      const url = String(input);
      if (url === 'https://dead-403.test/ep.m3u8') {
        return createMockResponse({ status: 403, ok: false, url });
      }
      if (url === 'https://dead-404.test/ep.m3u8') {
        return createMockResponse({ status: 404, ok: false, url });
      }
      if (url === 'https://dead-444.test/ep.m3u8') {
        return createMockResponse({ status: 444, ok: false, url });
      }
      if (url === 'https://dead-socket.test/ep.m3u8') {
        const err = new Error('UND_ERR_SOCKET');
        throw err;
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const controller = new AbortController();
    const pending = probeRecoverySourcesDetailed(
      {
        position: 30,
        candidates: [
          { sourceKey: 'line-403', url: 'https://dead-403.test/ep.m3u8' },
          { sourceKey: 'line-404', url: 'https://dead-404.test/ep.m3u8' },
          { sourceKey: 'line-444', url: 'https://dead-444.test/ep.m3u8' },
          { sourceKey: 'line-socket', url: 'https://dead-socket.test/ep.m3u8' },
        ],
      },
      controller.signal,
      5500,
      { fetchImpl }
    );

    // Do NOT advance timers: all 4 candidates must fail fast immediately.
    const result = await pending;

    expect(result.winner).toBeNull();
    expect(result.timedOutSourceKeys).toEqual([]);
    expect(new Set(result.deadSourceKeys)).toEqual(
      new Set(['line-403', 'line-404', 'line-444', 'line-socket'])
    );
    expect(result.outcomes).toHaveLength(4);
    expect(
      result.outcomes.find((o) => o.sourceKey === 'line-403')
    ).toMatchObject({
      status: 'dead',
      httpStatus: 403,
    });
    expect(
      result.outcomes.find((o) => o.sourceKey === 'line-404')
    ).toMatchObject({
      status: 'dead',
      httpStatus: 404,
    });
    expect(
      result.outcomes.find((o) => o.sourceKey === 'line-444')
    ).toMatchObject({
      status: 'dead',
      httpStatus: 444,
    });
    expect(
      result.outcomes.find((o) => o.sourceKey === 'line-socket')
    ).toMatchObject({
      status: 'dead',
      httpStatus: null,
    });
  });

  it('separates timedOutSourceKeys from deadSourceKeys when deadline expires', async () => {
    jest.useFakeTimers();

    const slowAborted = jest.fn();
    const slowFetch = createPendingAbortableFetch(slowAborted);

    const fetchImpl: typeof fetch = jest.fn((input, init) => {
      const url = String(input);
      if (url === 'https://dead.test/ep.m3u8') {
        return Promise.resolve(
          createMockResponse({ status: 410, ok: false, url })
        );
      }
      if (url === 'https://slow.test/ep.m3u8') {
        return slowFetch(input, init);
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    }) as unknown as typeof fetch;

    const controller = new AbortController();
    const pending = probeRecoverySourcesDetailed(
      {
        position: 45,
        candidates: [
          { sourceKey: 'dead-line', url: 'https://dead.test/ep.m3u8' },
          { sourceKey: 'slow-line', url: 'https://slow.test/ep.m3u8' },
        ],
      },
      controller.signal,
      2000,
      { fetchImpl }
    );

    // Flush microtasks so dead-line settles before the deadline.
    await Promise.resolve();
    await Promise.resolve();

    jest.advanceTimersByTime(2000);
    const result = await pending;

    expect(result.winner).toBeNull();
    expect(result.deadSourceKeys).toEqual(['dead-line']);
    expect(result.timedOutSourceKeys).toEqual(['slow-line']);
    expect(slowAborted).toHaveBeenCalledTimes(1);
    expect(
      result.outcomes.find((o) => o.sourceKey === 'slow-line')
    ).toMatchObject({
      status: 'timeout',
      httpStatus: null,
    });
    expect(
      result.outcomes.find((o) => o.sourceKey === 'dead-line')
    ).toMatchObject({
      status: 'dead',
      httpStatus: 410,
    });
  });

  it('classifies empty playlists, failed AES-128 keys, and 0-byte segments as dead', async () => {
    const fetchImpl: typeof fetch = jest.fn(async (input) => {
      const url = String(input);
      if (url === 'https://empty-pl.test/ep.m3u8') {
        return createMockResponse({
          url,
          bodyText: '<html>blocked</html>',
        });
      }
      if (url === 'https://bad-key.test/ep.m3u8') {
        return createMockResponse({
          url,
          bodyText:
            '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="enc.key"\n#EXTINF:4,\nseg0.ts\n',
        });
      }
      if (url === 'https://bad-key.test/enc.key') {
        return createMockResponse({ status: 403, ok: false, url });
      }
      if (url === 'https://empty-seg.test/ep.m3u8') {
        return createMockResponse({
          url,
          bodyText: '#EXTM3U\n#EXTINF:4,\nseg0.ts\n',
        });
      }
      if (url === 'https://empty-seg.test/seg0.ts') {
        return createMockResponse({
          url,
          chunks: [],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const controller = new AbortController();
    const result = await probeRecoverySourcesDetailed(
      {
        position: 0,
        candidates: [
          { sourceKey: 'empty-pl', url: 'https://empty-pl.test/ep.m3u8' },
          { sourceKey: 'bad-key', url: 'https://bad-key.test/ep.m3u8' },
          { sourceKey: 'empty-seg', url: 'https://empty-seg.test/ep.m3u8' },
        ],
      },
      controller.signal,
      5500,
      { fetchImpl }
    );

    expect(result.winner).toBeNull();
    expect(result.timedOutSourceKeys).toEqual([]);
    expect(new Set(result.deadSourceKeys)).toEqual(
      new Set(['empty-pl', 'bad-key', 'empty-seg'])
    );
    expect(
      result.outcomes.find((o) => o.sourceKey === 'empty-pl')?.reason
    ).toBe('empty-playlist');
    expect(
      result.outcomes.find((o) => o.sourceKey === 'bad-key')?.httpStatus
    ).toBe(403);
    expect(
      result.outcomes.find((o) => o.sourceKey === 'empty-seg')?.reason
    ).toBe('empty-segment');
  });

  it('selects first segment for position <= 0 and last segment when position exceeds playlist duration', async () => {
    const requested: string[] = [];
    const playlist =
      '#EXTM3U\n#EXTINF:4,\nseg-first.ts\n#EXTINF:4,\nseg-mid.ts\n#EXTINF:4,\nseg-last.ts\n';

    const fetchImpl: typeof fetch = jest.fn(async (input) => {
      const url = String(input);
      requested.push(url);
      if (url.endsWith('.m3u8')) {
        return createMockResponse({ url, bodyText: playlist });
      }
      return createMockResponse({ url, arrayBufferBytes: 1024 });
    }) as unknown as typeof fetch;

    const controller = new AbortController();
    const startRes = await probeRecoverySourcesDetailed(
      {
        position: 0,
        candidates: [{ sourceKey: 's1', url: 'https://pos.test/ep.m3u8' }],
      },
      controller.signal,
      5500,
      { fetchImpl }
    );
    expect(startRes.winner).toBe('s1');
    expect(requested).toContain('https://pos.test/seg-first.ts');

    requested.length = 0;
    const endRes = await probeRecoverySourcesDetailed(
      {
        position: 999,
        candidates: [{ sourceKey: 's1', url: 'https://pos.test/ep.m3u8' }],
      },
      controller.signal,
      5500,
      { fetchImpl }
    );
    expect(endRes.winner).toBe('s1');
    expect(requested).toContain('https://pos.test/seg-last.ts');
  });

  it('verifies optional #EXT-X-MAP init segment when present in fMP4 playlists', async () => {
    const requested: string[] = [];
    const fetchImpl: typeof fetch = jest.fn(async (input) => {
      const url = String(input);
      requested.push(url);
      if (url === 'https://fmp4.test/ep.m3u8') {
        return createMockResponse({
          url,
          bodyText:
            '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4,\nseg-0.m4s\n',
        });
      }
      if (url === 'https://fmp4.test/init.mp4') {
        return createMockResponse({ url, status: 200 });
      }
      if (url === 'https://fmp4.test/seg-0.m4s') {
        return createMockResponse({ url, arrayBufferBytes: 2048 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const controller = new AbortController();
    const result = await probeRecoverySourcesDetailed(
      {
        position: 1.5,
        candidates: [{ sourceKey: 'fmp4', url: 'https://fmp4.test/ep.m3u8' }],
      },
      controller.signal,
      5500,
      { fetchImpl }
    );

    expect(result.winner).toBe('fmp4');
    expect(requested).toEqual([
      'https://fmp4.test/ep.m3u8',
      'https://fmp4.test/init.mp4',
      'https://fmp4.test/seg-0.m4s',
    ]);
  });

  it('aborts all in-flight candidates cleanly on external AbortSignal without marking them dead or timed out', async () => {
    const abortedCount = jest.fn();
    const pendingFetch = createPendingAbortableFetch(abortedCount);

    const controller = new AbortController();
    const pending = probeRecoverySourcesDetailed(
      {
        position: 20,
        candidates: [
          { sourceKey: 'line-a', url: 'https://a.test/ep.m3u8' },
          { sourceKey: 'line-b', url: 'https://b.test/ep.m3u8' },
        ],
      },
      controller.signal,
      5500,
      { fetchImpl: pendingFetch as unknown as typeof fetch }
    );

    controller.abort();
    const result = await pending;

    expect(result.winner).toBeNull();
    expect(result.deadSourceKeys).toEqual([]);
    expect(result.timedOutSourceKeys).toEqual([]);
    expect(result.outcomes).toEqual([]);
    expect(abortedCount).toHaveBeenCalledTimes(2);
  });

  it('records already-dead candidates alongside winner without marking aborted slow siblings dead or timed out, and never creates video elements', async () => {
    const createElementSpy = jest.spyOn(document, 'createElement');
    const slowAborted = jest.fn();
    const slowFetch = createPendingAbortableFetch(slowAborted);

    let resolveFastSegment!: (res: Response) => void;
    const fastSegmentPromise = new Promise<Response>((resolve) => {
      resolveFastSegment = resolve;
    });

    const fetchImpl: typeof fetch = jest.fn((input, init) => {
      const url = String(input);
      if (url === 'https://dead-451.test/ep.m3u8') {
        return Promise.resolve(
          createMockResponse({ status: 451, ok: false, url })
        );
      }
      if (url === 'https://slow.test/ep.m3u8') {
        return slowFetch(input, init);
      }
      if (url === 'https://fast.test/ep.m3u8') {
        return Promise.resolve(
          createMockResponse({
            url,
            bodyText: [
              '#EXTM3U',
              '#EXT-X-KEY:METHOD=AES-128,URI="early.key"',
              '#EXTINF:5,',
              'seg-0.ts',
              '#EXT-X-KEY:METHOD=NONE',
              '#EXTINF:5,',
              'seg-1.ts',
            ].join('\n'),
          })
        );
      }
      if (url === 'https://fast.test/seg-1.ts') {
        return fastSegmentPromise;
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    }) as unknown as typeof fetch;

    const controller = new AbortController();
    const pending = probeRecoverySourcesDetailed(
      {
        position: 7.5,
        candidates: [
          { sourceKey: 'dead-451', url: 'https://dead-451.test/ep.m3u8' },
          { sourceKey: 'slow-line', url: 'https://slow.test/ep.m3u8' },
          { sourceKey: 'fast-line', url: 'https://fast.test/ep.m3u8' },
        ],
      },
      controller.signal,
      5500,
      { fetchImpl, sampleBytes: 1024 }
    );

    // Let dead-451 settle first, then resolve fast-line's segment.
    await Promise.resolve();
    await Promise.resolve();
    resolveFastSegment(
      createMockResponse({
        url: 'https://fast.test/seg-1.ts',
        chunks: [new Uint8Array(1024), new Uint8Array(1024)],
      })
    );

    const result = await pending;

    expect(result.winner).toBe('fast-line');
    expect(result.deadSourceKeys).toEqual(['dead-451']);
    expect(result.timedOutSourceKeys).toEqual([]);
    expect(slowAborted).toHaveBeenCalledTimes(1);
    expect(
      createElementSpy.mock.calls.filter(([tag]) => tag === 'video')
    ).toHaveLength(0);
    createElementSpy.mockRestore();
  });

  it('measures throughputBps and winnerThroughputBps during 32KB segment sampling when >= 8KB and segDownloadMs > 0', async () => {
    let fakeNowMs = 1_000;
    const perfSpy = jest
      .spyOn(performance, 'now')
      .mockImplementation(() => fakeNowMs);

    try {
      const chunk16k = new Uint8Array(16 * 1024);
      const fetchImpl: typeof fetch = jest.fn(async (input) => {
        const url = String(input);
        if (url === 'https://fast-cdn.test/ep.m3u8') {
          fakeNowMs += 15;
          return createMockResponse({
            url,
            bodyText: '#EXTM3U\n#EXTINF:4,\nseg-0.ts\n',
          });
        }
        if (url === 'https://fast-cdn.test/seg-0.ts') {
          // Simulate 20ms total segment download for 32KB (32768 bytes)
          fakeNowMs += 20;
          return createMockResponse({
            url,
            chunks: [chunk16k, chunk16k],
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      }) as unknown as typeof fetch;

      const controller = new AbortController();
      const result = await probeRecoverySourcesDetailed(
        {
          position: 0,
          candidates: [
            { sourceKey: 'fast-cdn', url: 'https://fast-cdn.test/ep.m3u8' },
          ],
        },
        controller.signal,
        5500,
        { fetchImpl }
      );

      const expectedBps = Math.round((32 * 1024 * 8 * 1000) / 20);
      expect(result.winner).toBe('fast-cdn');
      expect(result.winnerThroughputBps).toBe(expectedBps);
      expect(result.outcomes).toHaveLength(1);
      expect(result.outcomes[0]).toMatchObject({
        sourceKey: 'fast-cdn',
        status: 'ok',
        throughputBps: expectedBps,
      });
    } finally {
      perfSpy.mockRestore();
    }
  });

  it('returns null throughputBps when sampled bytes < 8192 or segDownloadMs <= 0', async () => {
    let fakeNowMs = 5_000;
    const perfSpy = jest
      .spyOn(performance, 'now')
      .mockImplementation(() => fakeNowMs);

    try {
      const fetchSmall: typeof fetch = jest.fn(async (input) => {
        const url = String(input);
        if (url === 'https://small.test/ep.m3u8') {
          return createMockResponse({
            url,
            bodyText: '#EXTM3U\n#EXTINF:4,\nseg-0.ts\n',
          });
        }
        if (url === 'https://small.test/seg-0.ts') {
          fakeNowMs += 50;
          return createMockResponse({
            url,
            chunks: [new Uint8Array(4096)],
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      }) as unknown as typeof fetch;

      const smallRes = await probeRecoverySourcesDetailed(
        {
          position: 0,
          candidates: [
            { sourceKey: 'small-seg', url: 'https://small.test/ep.m3u8' },
          ],
        },
        new AbortController().signal,
        5500,
        { fetchImpl: fetchSmall }
      );

      expect(smallRes.winner).toBe('small-seg');
      expect(smallRes.winnerThroughputBps).toBeNull();
      expect(smallRes.outcomes[0].throughputBps).toBeNull();

      // Zero elapsed ms during segment fetch -> null throughput (no Infinity)
      const fetchInstant: typeof fetch = jest.fn(async (input) => {
        const url = String(input);
        if (url === 'https://instant.test/ep.m3u8') {
          return createMockResponse({
            url,
            bodyText: '#EXTM3U\n#EXTINF:4,\nseg-0.ts\n',
          });
        }
        if (url === 'https://instant.test/seg-0.ts') {
          return createMockResponse({
            url,
            chunks: [new Uint8Array(16 * 1024)],
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      }) as unknown as typeof fetch;

      const instantRes = await probeRecoverySourcesDetailed(
        {
          position: 0,
          candidates: [
            { sourceKey: 'instant-seg', url: 'https://instant.test/ep.m3u8' },
          ],
        },
        new AbortController().signal,
        5500,
        { fetchImpl: fetchInstant }
      );

      expect(instantRes.winner).toBe('instant-seg');
      expect(instantRes.winnerThroughputBps).toBeNull();
      expect(instantRes.outcomes[0].throughputBps).toBeNull();
    } finally {
      perfSpy.mockRestore();
    }
  });
});

describe('probeRecoverySources (backward-compatible wrapper)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('returns the winning sourceKey string when a candidate succeeds', async () => {
    globalThis.fetch = jest.fn(async (input) => {
      const url = String(input);
      if (url === 'https://modu.test/ep.m3u8') {
        return createMockResponse({
          url,
          bodyText: '#EXTM3U\n#EXTINF:180,\nseg-0.ts\n',
        });
      }
      if (url === 'https://modu.test/seg-0.ts') {
        return createMockResponse({
          url,
          chunks: [new Uint8Array(8192)],
        });
      }
      return createMockResponse({ status: 404, ok: false, url });
    }) as unknown as typeof fetch;

    const controller = new AbortController();
    const winner = await probeRecoverySources(
      {
        position: 178.57,
        candidates: [
          { sourceKey: 'moduapi-94485', url: 'https://modu.test/ep.m3u8' },
        ],
      },
      controller.signal,
      4000
    );

    expect(winner).toBe('moduapi-94485');
  });

  it('returns null when all candidates fail', async () => {
    globalThis.fetch = jest.fn(async (input) =>
      createMockResponse({ status: 404, ok: false, url: String(input) })
    ) as unknown as typeof fetch;

    const controller = new AbortController();
    const winner = await probeRecoverySources(
      {
        position: 10,
        candidates: [
          { sourceKey: 'dead-source', url: 'https://dead.test/ep.m3u8' },
        ],
      },
      controller.signal
    );

    expect(winner).toBeNull();
  });
});
