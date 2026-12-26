import { ReadableStream as WebReadableStream } from 'stream/web';

import {
  type TieredSearchBatchMeta,
  runTieredColdStartSearch,
} from '@/lib/search-early-return-client';
import type { SearchResult } from '@/lib/types';

if (typeof global.ReadableStream === 'undefined') {
  (
    global as unknown as { ReadableStream: typeof WebReadableStream }
  ).ReadableStream = WebReadableStream;
}

function makeResult(
  source: string,
  id: string,
  episodes: string[] = [`https://${source}.example/${id}/1.m3u8`]
): SearchResult {
  return {
    id,
    title: '三体',
    poster: '',
    episodes,
    source,
    source_name: source,
    year: '2023',
  };
}

function makeJsonResponse(body: unknown, status = 200): Response {
  const serialized = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (key: string) =>
        key.toLowerCase() === 'content-type'
          ? 'application/json; charset=utf-8'
          : null,
    },
    json: async () => body,
    text: async () => serialized,
    body: null,
  } as unknown as Response;
}

function makeNdjsonStreamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)));
      controller.close();
    },
  });

  return {
    ok: true,
    status: 200,
    headers: {
      get: (key: string) =>
        key.toLowerCase() === 'content-type'
          ? 'application/x-ndjson; charset=utf-8'
          : null,
    },
    body: stream,
  } as unknown as Response;
}

describe('search-early-return-client', () => {
  it('resolves fast-path on Tier-1, bypasses Workbox cache via no-store, and gates Tier-2 behind waitForBackgroundWindow when candidate is sufficient', async () => {
    const tier1Item = makeResult('site-1', '101', [
      'https://cdn1.example/ep1.m3u8',
      'https://cdn1.example/ep2.m3u8',
    ]);
    // Freeze episodes to prove ADR 0009 immutability
    Object.freeze(tier1Item.episodes);

    const tier2ItemA = makeResult('site-2', '201', [
      'https://cdn2.example/ep1.m3u8',
    ]);
    const tier2ItemB = makeResult('site-3', '301', [
      'https://cdn3.example/ep1.m3u8',
    ]);

    let releaseBackgroundWindow!: () => void;
    const waitForBackgroundWindow = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseBackgroundWindow = resolve;
        })
    );

    const fetchImpl = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('tier=1')) {
        return makeJsonResponse({
          results: [tier1Item],
          tier1SiteKeys: ['site-1'],
          remainingSiteKeys: ['site-2', 'site-3'],
          tier2ChunkSize: 15,
          totalSites: 3,
          timedOut: false,
          cacheStatus: 'miss',
        });
      }

      // Split an NDJSON line right across two chunks to test incremental line buffering!
      const line1 = `${JSON.stringify({
        type: 'batch',
        siteKeys: ['site-2'],
        results: [tier1Item, tier2ItemA], // includes duplicate of tier1Item
      })}\n`;
      const line2 = `${JSON.stringify({
        type: 'batch',
        siteKeys: ['site-3'],
        results: [tier2ItemB],
      })}\n${JSON.stringify({
        type: 'done',
        completedSiteKeys: ['site-2', 'site-3'],
        totalResults: 3,
      })}\n`;

      const splitIndex = Math.floor(line1.length / 2);
      return makeNdjsonStreamResponse([
        line1.slice(0, splitIndex),
        line1.slice(splitIndex) + line2.slice(0, 15),
        line2.slice(15),
      ]);
    }) as unknown as typeof fetch;

    const batches: Array<{
      results: SearchResult[];
      meta: TieredSearchBatchMeta;
    }> = [];
    const onComplete = jest.fn();

    const handle = await runTieredColdStartSearch({
      query: '三 体',
      sourceDataVersion: '2',
      fetchImpl,
      waitForBackgroundWindow,
      hasSufficientCandidate: (merged) => merged.length > 0,
      onResultsBatch: (results, meta) => {
        batches.push({ results, meta });
      },
      onComplete,
    });

    // Fast-path resolved immediately on Tier-1 before Tier-2 starts!
    expect(handle.tier1Results).toEqual([tier1Item]);
    expect(batches).toHaveLength(1);
    expect(batches[0].meta).toEqual(
      expect.objectContaining({
        phase: 'tier1',
        done: false,
      })
    );

    // Tier-1 used cache: 'no-store' and normalized query
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(jest.mocked(fetchImpl).mock.calls[0][0]).toBe(
      '/api/search/tiered?q=%E4%B8%89%E4%BD%93&tier=1&v=2'
    );
    expect(jest.mocked(fetchImpl).mock.calls[0][1]).toEqual(
      expect.objectContaining({ cache: 'no-store' })
    );

    // Wait a tick -> Tier-2 should be paused awaiting waitForBackgroundWindow
    await Promise.resolve();
    expect(waitForBackgroundWindow).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Close critical playback window -> Tier-2 streams NDJSON
    releaseBackgroundWindow();
    const completion = await handle.backgroundCompletion;

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(jest.mocked(fetchImpl).mock.calls[1][1]).toEqual(
      expect.objectContaining({ cache: 'no-store' })
    );
    expect(completion.aborted).toBe(false);
    expect(completion.completedTier2SiteKeys).toEqual(['site-2', 'site-3']);
    // Deduplicated by source-id (tier1Item not duplicated)
    expect(completion.mergedResults).toEqual([
      tier1Item,
      tier2ItemA,
      tier2ItemB,
    ]);
    // Episode array reference untouched (ADR 0009)
    expect(completion.mergedResults[0].episodes).toBe(tier1Item.episodes);
    expect(onComplete).toHaveBeenCalledWith(completion);
    expect(batches[batches.length - 1].meta.done).toBe(true);
  });

  it('streams Tier-2 immediately without waiting when hasSufficientCandidate is false, then gates subsequent chunks once a candidate arrives', async () => {
    const chunk1Hit = makeResult('site-2', '201', [
      'https://cdn2.example/ep1.m3u8',
      'https://cdn2.example/ep2.m3u8',
    ]);
    const chunk2Hit = makeResult('site-4', '401');

    let releaseSecondChunkWindow!: () => void;
    const waitForBackgroundWindow = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseSecondChunkWindow = resolve;
        })
    );

    const fetchImpl = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('tier=1')) {
        return makeJsonResponse({
          results: [], // Top-K miss!
          tier1SiteKeys: ['site-1'],
          remainingSiteKeys: ['site-2', 'site-3', 'site-4', 'site-5'],
          tier2ChunkSize: 2,
          totalSites: 5,
          timedOut: false,
          cacheStatus: 'miss',
        });
      }
      if (url.includes('sites=site-2%2Csite-3')) {
        return makeNdjsonStreamResponse([
          `${JSON.stringify({
            type: 'batch',
            siteKeys: ['site-2'],
            results: [chunk1Hit],
          })}\n${JSON.stringify({
            type: 'done',
            completedSiteKeys: ['site-2', 'site-3'],
            totalResults: 1,
          })}\n`,
        ]);
      }
      return makeNdjsonStreamResponse([
        `${JSON.stringify({
          type: 'batch',
          siteKeys: ['site-4'],
          results: [chunk2Hit],
        })}\n${JSON.stringify({
          type: 'done',
          completedSiteKeys: ['site-4', 'site-5'],
          totalResults: 1,
        })}\n`,
      ]);
    }) as unknown as typeof fetch;

    const handle = await runTieredColdStartSearch({
      query: '三体',
      fetchImpl,
      waitForBackgroundWindow,
      hasSufficientCandidate: (merged) =>
        merged.some((item) => item.episodes.length >= 2),
    });

    // Wait for chunk 1 to complete immediately without waiting for background window
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }

    // Chunk 1 ran immediately (fetch #2), then chunk 2 paused on waitForBackgroundWindow!
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(waitForBackgroundWindow).toHaveBeenCalledTimes(1);

    releaseSecondChunkWindow();
    const completion = await handle.backgroundCompletion;

    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(completion.mergedResults).toEqual([chunk1Hit, chunk2Hit]);
  });

  it('gracefully falls back to plain JSON when Tier-2 response is not NDJSON', async () => {
    const tier1Item = makeResult('site-1', '1');
    const tier2Item = makeResult('site-2', '2');

    const fetchImpl = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('tier=1')) {
        return makeJsonResponse({
          results: [tier1Item],
          tier1SiteKeys: ['site-1'],
          remainingSiteKeys: ['site-2'],
          tier2ChunkSize: 15,
          totalSites: 2,
          timedOut: false,
          cacheStatus: 'miss',
        });
      }
      return makeJsonResponse({
        results: [tier2Item],
        completedSiteKeys: ['site-2'],
        totalResults: 1,
      });
    }) as unknown as typeof fetch;

    const handle = await runTieredColdStartSearch({
      query: '三体',
      fetchImpl,
    });

    const completion = await handle.backgroundCompletion;
    expect(completion.aborted).toBe(false);
    expect(completion.mergedResults).toEqual([tier1Item, tier2Item]);
    expect(completion.completedTier2SiteKeys).toEqual(['site-2']);
  });

  it('cancels cleanly via AbortSignal while waiting for background window', async () => {
    const controller = new AbortController();
    const tier1Item = makeResult('site-1', '1');

    const waitForBackgroundWindow = jest.fn(
      (sig?: AbortSignal) =>
        new Promise<void>((resolve) => {
          sig?.addEventListener('abort', () => resolve(), { once: true });
        })
    );

    const fetchImpl = jest.fn(async () =>
      makeJsonResponse({
        results: [tier1Item],
        tier1SiteKeys: ['site-1'],
        remainingSiteKeys: ['site-2'],
        tier2ChunkSize: 15,
        totalSites: 2,
        timedOut: false,
        cacheStatus: 'hit',
      })
    ) as unknown as typeof fetch;

    const onComplete = jest.fn();
    const handle = await runTieredColdStartSearch({
      query: '三体',
      signal: controller.signal,
      fetchImpl,
      waitForBackgroundWindow,
      hasSufficientCandidate: () => true,
      onComplete,
    });

    await Promise.resolve();
    controller.abort();
    const completion = await handle.backgroundCompletion;

    expect(completion.aborted).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1); // Tier-2 never fired
    expect(onComplete).toHaveBeenCalledWith(
      expect.objectContaining({ aborted: true })
    );
  });
});
