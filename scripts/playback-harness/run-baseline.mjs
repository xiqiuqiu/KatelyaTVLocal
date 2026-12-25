#!/usr/bin/env node
/**
 * End-to-end verification & baseline measurement runner for the local real-HLS
 * fault-injection harness.
 *
 * Verifies:
 *   1. Deterministic ffmpeg HLS fixture generation (<2s, tiny temp fixtures)
 *   2. Every HTTP fault-injection profile (healthy, manifest-delay 1500ms & 4000ms,
 *      single-bad-segment 404/truncated/corrupt, starvation, ad-discontinuity,
 *      duplicate-url, out-of-order-history)
 *   3. Real headless browser probe with local hls.js (if Chrome/Chromium is present)
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { DEFAULT_FIXTURES_DIR, ensureFixtures } from './generate-fixtures.mjs';
import { createPlaybackHarnessServer } from './server.mjs';

function detectBrowserBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);

  for (const bin of candidates) {
    if (fs.existsSync(bin)) {
      let version = 'unknown';
      try {
        version = execFileSync(bin, ['--version'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim();
      } catch {
        // ignore version failure
      }
      return { available: true, bin, version };
    }
  }
  return {
    available: false,
    bin: null,
    version: null,
    checked: candidates,
  };
}

async function runHttpProfileChecks(baseUrl) {
  const results = {};

  // 1. healthy
  {
    const t0 = performance.now();
    const res = await fetch(`${baseUrl}/hls/healthy/ep1/index.m3u8`);
    const body = await res.text();
    const manifestMs = Number((performance.now() - t0).toFixed(1));
    assert.equal(res.status, 200);
    assert.match(body, /#EXTM3U/);
    assert.match(body, /seg000\.ts/);

    const segRes = await fetch(`${baseUrl}/hls/healthy/ep1/seg000.ts`);
    const segBuf = Buffer.from(await segRes.arrayBuffer());
    assert.equal(segRes.status, 200);
    assert.equal(
      segBuf[0],
      0x47,
      'healthy segment must start with MPEG-TS sync byte 0x47'
    );

    const ep2Res = await fetch(`${baseUrl}/hls/healthy/ep2/index.m3u8`);
    assert.equal(ep2Res.status, 200);

    results.healthy = {
      pass: true,
      manifestMs,
      seg0Bytes: segBuf.length,
      mpegTsSyncByte: '0x47',
    };
  }

  // 2. manifest-delay (1500ms & 4000ms)
  {
    const t1 = performance.now();
    const r1500 = await fetch(
      `${baseUrl}/hls/manifest-delay/ep1/index.m3u8?delayMs=1500`
    );
    await r1500.text();
    const elapsed1500 = Number((performance.now() - t1).toFixed(1));
    assert.equal(r1500.status, 200);
    assert.ok(elapsed1500 >= 1450, `expected >=1450ms, got ${elapsed1500}`);

    const t2 = performance.now();
    const r4000 = await fetch(
      `${baseUrl}/hls/manifest-delay/ep1/index.m3u8?delayMs=4000`
    );
    await r4000.text();
    const elapsed4000 = Number((performance.now() - t2).toFixed(1));
    assert.equal(r4000.status, 200);
    assert.ok(elapsed4000 >= 3950, `expected >=3950ms, got ${elapsed4000}`);

    results.manifestDelay = {
      pass: true,
      measured1500Ms: elapsed1500,
      measured4000Ms: elapsed4000,
    };
  }

  // 3. single-bad-segment (404, truncated, corrupt + neighbor healthy)
  {
    const r404 = await fetch(
      `${baseUrl}/hls/single-bad-segment/ep1/seg003.ts?seg=3&mode=404`
    );
    assert.equal(r404.status, 404);

    const rGood = await fetch(
      `${baseUrl}/hls/single-bad-segment/ep1/seg002.ts?seg=3&mode=404`
    );
    const goodBuf = Buffer.from(await rGood.arrayBuffer());
    assert.equal(rGood.status, 200);
    assert.equal(goodBuf[0], 0x47);

    const rTrunc = await fetch(
      `${baseUrl}/hls/single-bad-segment/ep1/seg003.ts?seg=3&mode=truncated`
    );
    const truncBuf = Buffer.from(await rTrunc.arrayBuffer());
    assert.equal(rTrunc.status, 200);
    assert.ok(truncBuf.length <= 512 && truncBuf.length < goodBuf.length);

    const rCorrupt = await fetch(
      `${baseUrl}/hls/single-bad-segment/ep1/seg003.ts?seg=3&mode=corrupt`
    );
    const corruptBuf = Buffer.from(await rCorrupt.arrayBuffer());
    assert.equal(rCorrupt.status, 200);
    assert.notEqual(
      corruptBuf[0],
      0x47,
      'corrupt segment must not have TS sync byte'
    );

    results.singleBadSegment = {
      pass: true,
      mode404Status: r404.status,
      neighborSeg2Bytes: goodBuf.length,
      truncatedBytes: truncBuf.length,
      corruptFirstByte: `0x${corruptBuf[0].toString(16)}`,
    };
  }

  // 4. starvation (throttled below realtime)
  {
    // Read a single 2s segment at 48kbps (~6KB/s); segment is ~50KB so read ~1s and verify rate
    const t0 = performance.now();
    const res = await fetch(
      `${baseUrl}/hls/starvation/ep1/seg000.ts?kbps=240&chunkMs=50`
    );
    assert.equal(res.status, 200);
    const buf = Buffer.from(await res.arrayBuffer());
    const elapsedMs = Number((performance.now() - t0).toFixed(1));
    const measuredKbps = Number(((buf.length * 8) / elapsedMs).toFixed(1));
    // Expected ~240 kbps; confirm throttled significantly below instant local speed
    assert.ok(
      elapsedMs >= 500,
      `expected throttled transfer >=500ms, got ${elapsedMs}ms`
    );
    results.starvation = {
      pass: true,
      targetKbps: 240,
      measuredKbps,
      bytes: buf.length,
      elapsedMs,
    };
  }

  // 5. ad-discontinuity
  {
    const metaRes = await fetch(
      `${baseUrl}/__control/ad-metadata?episode=ep1&adStartSeg=3`
    );
    const meta = await metaRes.json();
    const plRes = await fetch(
      `${baseUrl}/hls/ad-discontinuity/ep1/index.m3u8?adStartSeg=3`
    );
    const plText = await plRes.text();
    const discCount = (plText.match(/#EXT-X-DISCONTINUITY/g) || []).length;
    assert.equal(plRes.status, 200);
    assert.equal(
      discCount,
      2,
      'ad block must be bracketed by 2 #EXT-X-DISCONTINUITY tags'
    );
    assert.match(plText, /ad000\.ts/);
    assert.equal(plRes.headers.get('x-harness-ad-range'), '6-14');

    const adSegRes = await fetch(
      `${baseUrl}/hls/ad-discontinuity/ep1/ad000.ts?adStartSeg=3`
    );
    const adBuf = Buffer.from(await adSegRes.arrayBuffer());
    assert.equal(adSegRes.status, 200);
    assert.equal(adBuf[0], 0x47);

    results.adDiscontinuity = {
      pass: true,
      discontinuityTags: discCount,
      adRange: meta,
      adSeg0Bytes: adBuf.length,
    };
  }

  // 6. duplicate-url
  {
    const catRes = await fetch(`${baseUrl}/__control/catalog`);
    const catalog = await catRes.json();
    const [dupA, dupB, healthyC] = catalog.duplicateUrl;
    assert.notEqual(`${dupA.source}-${dupA.id}`, `${dupB.source}-${dupB.id}`);
    assert.equal(
      dupA.episodes[0],
      dupB.episodes[0],
      'dup-a and dup-b must share exact failing URL'
    );
    assert.notEqual(dupA.episodes[0], healthyC.episodes[0]);

    const failRes = await fetch(dupA.episodes[0]);
    const okRes = await fetch(healthyC.episodes[0]);
    assert.equal(failRes.status, 503);
    assert.equal(okRes.status, 200);

    results.duplicateUrl = {
      pass: true,
      sharedFailingUrl: dupA.episodes[0],
      sharedFailingStatus: failRes.status,
      healthyUrl: healthyC.episodes[0],
      healthyStatus: okRes.status,
    };
  }

  // 7. out-of-order-history (stale GET completes AFTER fresh POST)
  {
    const order = [];
    const getPromise = fetch(
      `${baseUrl}/api/history?key=default&delayMs=350`
    ).then(async (r) => {
      const data = await r.json();
      order.push({ op: 'GET', version: data.version, stale: data._meta.stale });
      return { status: r.status, data };
    });

    await new Promise((r) => setTimeout(r, 40));

    const postPromise = fetch(`${baseUrl}/api/history`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        key: 'default',
        episodeIndex: 0,
        currentTime: 15,
        delayMs: 20,
        source: 'user-rewind',
      }),
    }).then(async (r) => {
      const data = await r.json();
      order.push({ op: 'POST', version: data.record.version, stale: false });
      return { status: r.status, data };
    });

    const [getResult, postResult] = await Promise.all([
      getPromise,
      postPromise,
    ]);
    assert.equal(
      order[0].op,
      'POST',
      'fresh POST must resolve before stale GET'
    );
    assert.equal(order[1].op, 'GET', 'stale GET must resolve after fresh POST');
    assert.equal(getResult.data._meta.stale, true);
    assert.ok(postResult.data.record.version > getResult.data.version);

    results.outOfOrderHistory = {
      pass: true,
      completionOrder: order,
      staleGetCurrentTime: getResult.data.currentTime,
      freshPostCurrentTime: postResult.data.record.currentTime,
    };
  }

  return results;
}

async function runChromeHlsProbes(browserBin, baseUrl) {
  const userDataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'katelyatv-harness-chrome-')
  );
  const chrome = spawn(
    browserBin,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--autoplay-policy=no-user-gesture-required',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let stderrBuf = '';
  const wsEndpoint = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(
        new Error(
          `Timed out waiting for Chrome DevTools endpoint. stderr:\n${stderrBuf}`
        )
      );
    }, 10_000);
    chrome.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderrBuf);
      if (m) {
        clearTimeout(timeout);
        resolve(m[1]);
      }
    });
    chrome.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Chrome exited early (${code}). stderr:\n${stderrBuf}`));
    });
  });

  const debugOrigin = wsEndpoint
    .replace(/^ws:/, 'http:')
    .replace(/\/devtools\/.*$/, '');

  async function runSingleProbe(probeConfig) {
    const targetUrl =
      `${baseUrl}/__probe/index.html?profile=${encodeURIComponent(
        probeConfig.profile
      )}` +
      `&src=${encodeURIComponent(probeConfig.src)}` +
      `&durationMs=${probeConfig.durationMs}` +
      (probeConfig.startTime ? `&startTime=${probeConfig.startTime}` : '');

    const createRes = await fetch(
      `${debugOrigin}/json/new?${encodeURIComponent(targetUrl)}`,
      { method: 'PUT' }
    );
    const target = await createRes.json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    let cdpId = 0;
    const sendCdp = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++cdpId;
        const onMsg = (evt) => {
          const msg = JSON.parse(String(evt.data));
          if (msg.id === id) {
            ws.removeEventListener('message', onMsg);
            if (msg.error) reject(new Error(msg.error.message));
            else resolve(msg.result);
          }
        };
        ws.addEventListener('message', onMsg);
        ws.send(JSON.stringify({ id, method, params }));
      });

    await sendCdp('Runtime.enable');

    const deadline = Date.now() + probeConfig.durationMs + 10_000;
    let probeResult = null;
    while (Date.now() < deadline) {
      const evalRes = await sendCdp('Runtime.evaluate', {
        expression:
          'window.__PROBE_RESULT__ ? JSON.stringify(window.__PROBE_RESULT__) : null',
        returnByValue: true,
      });
      if (evalRes?.result?.value) {
        const parsed = JSON.parse(evalRes.result.value);
        if (parsed.done) {
          probeResult = parsed;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    ws.close();
    await fetch(`${debugOrigin}/json/close/${target.id}`).catch(
      () => undefined
    );
    if (!probeResult) {
      throw new Error(`Probe timed out for ${probeConfig.profile}`);
    }
    return probeResult;
  }

  try {
    const probes = [
      {
        profile: 'healthy',
        src: `${baseUrl}/hls/healthy/ep1/index.m3u8`,
        durationMs: 2500,
      },
      {
        profile: 'manifest-delay-1500',
        src: `${baseUrl}/hls/manifest-delay/ep1/index.m3u8?delayMs=1500`,
        durationMs: 3200,
      },
      {
        profile: 'single-bad-segment-404',
        src: `${baseUrl}/hls/single-bad-segment/ep1/index.m3u8?seg=1&mode=404`,
        durationMs: 3000,
      },
      {
        profile: 'starvation',
        src: `${baseUrl}/hls/starvation/ep1/index.m3u8?kbps=16&chunkMs=100`,
        durationMs: 3000,
      },
      {
        profile: 'ad-discontinuity',
        src: `${baseUrl}/hls/ad-discontinuity/ep1/index.m3u8?adStartSeg=3`,
        durationMs: 2500,
      },
    ];

    const outputs = {};
    for (const p of probes) {
      outputs[p.profile] = await runSingleProbe(p);
    }
    return outputs;
  } finally {
    chrome.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

async function main() {
  const forceGen = process.argv.includes('--force-fixtures');
  const skipBrowser = process.argv.includes('--skip-browser');

  const fixtures = ensureFixtures({
    outDir: DEFAULT_FIXTURES_DIR,
    force: forceGen,
  });

  const harness = createPlaybackHarnessServer({
    fixturesDir: fixtures.outDir,
    port: 0,
  });
  const serverInfo = await harness.start();

  try {
    const httpChecks = await runHttpProfileChecks(serverInfo.baseUrl);
    const browser = detectBrowserBinary();
    let browserProbes = null;

    if (!skipBrowser && browser.available) {
      browserProbes = await runChromeHlsProbes(browser.bin, serverInfo.baseUrl);
      // Assert real browser probe expectations
      assert.equal(browserProbes.healthy.hlsSupported, true);
      assert.ok(
        browserProbes.healthy.firstFrameMs !== null &&
          browserProbes.healthy.currentTime > 0.3,
        'healthy browser probe must advance real video currentTime'
      );
      assert.equal(browserProbes.healthy.fatalErrors.length, 0);
      assert.ok(
        browserProbes['manifest-delay-1500'].manifestLoadedMs >= 1450,
        'manifest-delay browser probe must observe >=1450ms manifest load'
      );
      assert.ok(
        browserProbes['single-bad-segment-404'].errors.some(
          (e) => e.details === 'fragLoadError' && e.responseCode === 404
        ),
        'single-bad-segment-404 must trigger real hls.js fragLoadError 404'
      );
      assert.equal(
        browserProbes['ad-discontinuity'].discontinuityCount,
        2,
        'ad-discontinuity must parse 2 discontinuity transitions in hls.js'
      );
    }

    const report = {
      status: 'PASS',
      fixtures: {
        outDir: fixtures.outDir,
        reused: fixtures.reused,
        ffmpegVersion: fixtures.ffmpegVersion,
        totalBytes: fixtures.totalBytes,
        totalElapsedMs: fixtures.totalElapsedMs,
        streams: Object.fromEntries(
          Object.entries(fixtures.streams).map(([k, v]) => [
            k,
            {
              durationSeconds: v.durationSeconds,
              segmentCount: v.segmentCount,
              totalBytes: v.totalBytes,
              elapsedMs: v.elapsedMs,
            },
          ])
        ),
      },
      httpChecks,
      browser,
      browserProbes,
    };

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await harness.stop();
  }
}

await main();
