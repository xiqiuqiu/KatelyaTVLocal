#!/usr/bin/env node
/**
 * Automated Before (Legacy Baseline) vs After (Optimized Production Modules)
 * Verification Runner for KatelyaTVLocal Playback Core Optimization.
 *
 * Directly tests real production modules from `src/lib/` in real headless
 * Google Chrome + Node:
 *   - Suite 1: Headless Chrome + hls.js@1.6.16 Fault Profiles (N=3 runs/profile)
 *              comparing Legacy Baseline vs Actual `buildHlsPlaybackConfig('desktop-hlsjs')`
 *              + Actual `samplePlaybackStarvation` throughput gate + microtask R2 escape
 *              + 3.5s bounded seek-settle timeout.
 *   - Suite 2: Headless Chrome + artplayer@5.4.0 + hls.js@1.6.16 Switch & 20-Switch Stress
 *              comparing Legacy `art.switch` vs Controlled Direct Hls Switch with `startPosition`.
 *   - Suite 3: Headless Chrome + CDP 2Mbps/80ms Throttling — Probe Contention
 *              comparing Legacy uncoordinated probe storm vs Actual `PlaybackProbeCoordinator`.
 *   - Suite 4: Node Main-Thread Microbenchmark — Actual `analyzeM3U8AdCandidates`
 *              (cold & warm LRU across 200 / 600 / 1500 segments + master playlist O(1) fast-exit).
 *
 * Exits 0 only when all optimized assertions beat or meet target thresholds.
 */

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { DEFAULT_FIXTURES_DIR, ensureFixtures } from './generate-fixtures.mjs';
import { loadProdModulesNode } from './prod-modules.mjs';
import { createPlaybackHarnessServer } from './server.mjs';

function parseCliArgs(argv) {
  const opts = {
    runs: 3,
    suites: new Set([1, 2, 3, 4]),
    jsonOut: null,
    mdOut: null,
    jsonOnly: false,
    forceFixtures: false,
  };

  for (const arg of argv) {
    if (arg.startsWith('--runs=')) {
      const n = Number(arg.slice('--runs='.length));
      if (Number.isFinite(n) && n >= 1) opts.runs = Math.floor(n);
    } else if (arg.startsWith('--suites=')) {
      const parts = arg
        .slice('--suites='.length)
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => [1, 2, 3, 4].includes(n));
      if (parts.length > 0) opts.suites = new Set(parts);
    } else if (arg.startsWith('--json-out=')) {
      opts.jsonOut = arg.slice('--json-out='.length);
    } else if (arg.startsWith('--md-out=')) {
      opts.mdOut = arg.slice('--md-out='.length);
    } else if (arg === '--json-only') {
      opts.jsonOnly = true;
    } else if (arg === '--force-fixtures') {
      opts.forceFixtures = true;
    }
  }
  return opts;
}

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
  return { available: false, bin: null, version: null, checked: candidates };
}

function median(values) {
  const valid = values
    .filter((v) => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const mid = Math.floor(valid.length / 2);
  if (valid.length % 2 === 1) return Number(valid[mid].toFixed(3));
  return Number(((valid[mid - 1] + valid[mid]) / 2).toFixed(3));
}

function percentile(values, p) {
  const valid = values
    .filter((v) => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const idx = Math.min(
    valid.length - 1,
    Math.max(0, Math.ceil((p / 100) * valid.length) - 1)
  );
  return Number(valid[idx].toFixed(3));
}

function mean(values) {
  const valid = values.filter(
    (v) => typeof v === 'number' && Number.isFinite(v)
  );
  if (valid.length === 0) return null;
  const sum = valid.reduce((a, b) => a + b, 0);
  return Number((sum / valid.length).toFixed(3));
}

function fmtNum(val, decimals = 1, suffix = '') {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  return `${Number(val).toFixed(decimals)}${suffix}`;
}

function fmtInt(val) {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  return Math.round(val).toLocaleString('en-US');
}

async function launchChromeSession(browserBin) {
  const userDataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'katelyatv-verify-chrome-')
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
    }, 12_000);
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

  async function runTab({
    url,
    resultGlobal,
    timeoutMs = 25_000,
    networkConditions = null,
    pollMs = 150,
  }) {
    const createRes = await fetch(
      `${debugOrigin}/json/new?${encodeURIComponent('about:blank')}`,
      { method: 'PUT' }
    );
    const target = await createRes.json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    let cdpId = 0;
    const pending = new Map();
    const consoleErrors = [];
    const cdpNetwork = {
      requestsById: new Map(),
      fgBytes: 0,
      bgBytes: 0,
    };

    ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
        return;
      }

      if (msg.method === 'Runtime.exceptionThrown') {
        const desc =
          msg.params?.exceptionDetails?.exception?.description ||
          msg.params?.exceptionDetails?.text ||
          'unknown runtime exception';
        consoleErrors.push(desc);
      } else if (msg.method === 'Network.requestWillBeSent') {
        const reqUrl = msg.params?.request?.url || '';
        cdpNetwork.requestsById.set(msg.params.requestId, reqUrl);
      } else if (msg.method === 'Network.dataReceived') {
        const reqUrl = cdpNetwork.requestsById.get(msg.params.requestId) || '';
        const len =
          msg.params?.encodedDataLength || msg.params?.dataLength || 0;
        if (reqUrl.includes('/__probe/bg-payload')) {
          cdpNetwork.bgBytes += len;
        } else if (reqUrl.includes('/hls/')) {
          cdpNetwork.fgBytes += len;
        }
      }
    });

    const sendCdp = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++cdpId;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });

    try {
      await sendCdp('Page.enable');
      await sendCdp('Runtime.enable');
      await sendCdp('Network.enable');
      await sendCdp('Network.setCacheDisabled', { cacheDisabled: true });
      if (networkConditions) {
        await sendCdp('Network.emulateNetworkConditions', networkConditions);
      }
      await sendCdp('Page.navigate', { url });

      const deadline = Date.now() + timeoutMs;
      let result = null;
      while (Date.now() < deadline) {
        const evalRes = await sendCdp('Runtime.evaluate', {
          expression: `window.${resultGlobal} ? JSON.stringify(window.${resultGlobal}) : null`,
          returnByValue: true,
        });
        if (evalRes?.result?.value) {
          const parsed = JSON.parse(evalRes.result.value);
          if (parsed.done) {
            result = parsed;
            break;
          }
        }
        await new Promise((r) => setTimeout(r, pollMs));
      }

      if (!result) {
        throw new Error(
          `Timed out waiting for window.${resultGlobal} on ${url}. Exceptions: ${consoleErrors.join(
            '; '
          )}`
        );
      }
      return {
        result,
        consoleErrors,
        cdpNetwork: {
          fgBytes: cdpNetwork.fgBytes,
          bgBytes: cdpNetwork.bgBytes,
        },
      };
    } finally {
      ws.close();
      await fetch(`${debugOrigin}/json/close/${target.id}`).catch(
        () => undefined
      );
    }
  }

  async function close() {
    chrome.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 250));
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }

  return { runTab, close };
}

function computeSegmentWaste(requestLog) {
  const tsReqs = requestLog.filter(
    (r) => typeof r.pathname === 'string' && r.pathname.endsWith('.ts')
  );
  const seenCount = new Map();
  let redundantSegReqs = 0;
  let wastedBytes = 0;

  for (const r of tsReqs) {
    const key = r.pathname;
    const prev = seenCount.get(key) || 0;
    seenCount.set(key, prev + 1);
    if (prev >= 1) {
      redundantSegReqs += 1;
      wastedBytes += r.bytes || 0;
    } else if (r.aborted) {
      wastedBytes += r.bytes || 0;
    }
  }

  return {
    totalSegReqs: tsReqs.length,
    redundantSegReqs,
    wastedBytes,
  };
}

// ============================================================================
// Suite 1: Headless Chrome + hls.js@1.6.16 Fault Profiles
// ============================================================================

async function runSuite1(chrome, harness, baseUrl, runsPerProfile) {
  const profiles = [
    {
      id: 'healthy',
      label: 'healthy',
      src: `${baseUrl}/hls/healthy/ep1/index.m3u8`,
      maxDurationMs: 4000,
      videoBitrateBps: 241500,
      expectSelfHeal: false,
      expectR3: false,
    },
    {
      id: 'single-bad-segment-404',
      label: 'single-bad-segment (404)',
      src: `${baseUrl}/hls/single-bad-segment/ep1/index.m3u8?seg=3&mode=404`,
      maxDurationMs: 14_000,
      videoBitrateBps: 241500,
      expectSelfHeal: true,
      expectR3: false,
    },
    {
      id: 'prefetch-404',
      label: 'prefetch-404',
      src: `${baseUrl}/hls/prefetch-404/ep1/index.m3u8?seg=6`,
      maxDurationMs: 18_500,
      videoBitrateBps: 241500,
      expectSelfHeal: true,
      expectR3: false,
    },
    {
      id: 'hung-segment-15s',
      label: 'hung-segment (15s)',
      src: `${baseUrl}/hls/hung-segment/ep1/index.m3u8?seg=3&hangMs=15000`,
      maxDurationMs: 17_000,
      videoBitrateBps: 241500,
      expectSelfHeal: true,
      expectR3: false,
    },
    {
      id: 'starvation-16kbps',
      label: 'starvation (16kbps)',
      src: `${baseUrl}/hls/starvation/ep1/index.m3u8?kbps=16&chunkMs=100`,
      maxDurationMs: 16_500,
      videoBitrateBps: 241500,
      expectSelfHeal: false,
      expectR3: true,
    },
    {
      id: 'starvation-240kbps',
      label: 'starvation (240kbps)',
      src: `${baseUrl}/hls/starvation/ep500/index.m3u8?kbps=240&chunkMs=50`,
      maxDurationMs: 17_500,
      videoBitrateBps: 547400,
      expectSelfHeal: false,
      expectR3: true,
    },
  ];

  const profileSummaries = [];

  for (const prof of profiles) {
    const runs = { baseline: [], optimized: [] };

    for (let rep = 0; rep < runsPerProfile; rep += 1) {
      const armOrder =
        rep % 2 === 0 ? ['baseline', 'optimized'] : ['optimized', 'baseline'];

      for (const arm of armOrder) {
        harness.clearRequestLog();
        const url =
          `${baseUrl}/__probe/suite1.html` +
          `?arm=${arm}` +
          `&profile=${encodeURIComponent(prof.id)}` +
          `&src=${encodeURIComponent(prof.src)}` +
          `&maxDurationMs=${prof.maxDurationMs}` +
          `&videoBitrateBps=${prof.videoBitrateBps}` +
          `&expectSelfHeal=${prof.expectSelfHeal ? '1' : '0'}` +
          `&expectR3=${prof.expectR3 ? '1' : '0'}`;

        const { result } = await chrome.runTab({
          url,
          resultGlobal: '__SUITE1_RESULT__',
          timeoutMs: prof.maxDurationMs + 10_000,
        });
        const waste = computeSegmentWaste(harness.getRequestLog());
        runs[arm].push({ ...result, ...waste });
      }
    }

    const summarizeArm = (armRuns) => {
      const falseR3Count = prof.expectR3
        ? 0
        : armRuns.filter((r) => r.r3Triggered).length;
      const r3Count = armRuns.filter((r) => r.r3Triggered).length;
      const r2SelfHealCount = armRuns.filter((r) => r.r2SelfHealed).length;
      const deadlockCount = armRuns.filter((r) => r.deadlocked).length;
      const reasons = armRuns.map((r) => r.r3Reason).filter(Boolean);
      const topReason = reasons.length > 0 ? reasons[0] : null;
      return {
        n: armRuns.length,
        ttffP50Ms: median(armRuns.map((r) => r.firstFrameMs)),
        stallToResumeP50Ms: median(armRuns.map((r) => r.stallToResumeMs)),
        r2SelfHealCount,
        r3Count,
        falseR3Count,
        deadlockCount,
        r3TimeP50Ms: median(armRuns.map((r) => r.r3AtMs)),
        r3Reason: topReason,
        wastedBytesP50: median(armRuns.map((r) => r.wastedBytes)) ?? 0,
        wastedBytesTotal: armRuns.reduce(
          (sum, r) => sum + (r.wastedBytes || 0),
          0
        ),
        redundantSegReqsMean: mean(armRuns.map((r) => r.redundantSegReqs)) ?? 0,
        throughputGateDeferredRuns: armRuns.filter(
          (r) => (r.throughputGateDeferredCount || 0) > 0
        ).length,
        prodConfigVerified: armRuns.every(
          (r) =>
            !r.prodConfigUsed ||
            (r.prodMaxBufferHole === 0.3 && r.prodFragTtfbMs === 5000)
        ),
      };
    };

    profileSummaries.push({
      id: prof.id,
      label: prof.label,
      expectSelfHeal: prof.expectSelfHeal,
      expectR3: prof.expectR3,
      baseline: summarizeArm(runs.baseline),
      optimized: summarizeArm(runs.optimized),
      raw: runs,
    });
  }

  // Evaluate strict assertions
  const checks = [];
  const addCheck = (name, pass, detail) => checks.push({ name, pass, detail });

  const byId = Object.fromEntries(profileSummaries.map((p) => [p.id, p]));

  addCheck(
    'Suite 1: Production buildHlsPlaybackConfig(desktop-hlsjs) active in Chrome',
    profileSummaries.every(
      (p) =>
        p.raw.optimized.every((r) => r.prodConfigUsed) &&
        p.optimized.prodConfigVerified
    ),
    'maxBufferHole=0.3, fragLoadPolicy.maxTimeToFirstByteMs=5000'
  );

  addCheck(
    'Suite 1 [healthy]: Optimized 0 false R3, 0 deadlocks, valid TTFF',
    byId.healthy.optimized.falseR3Count === 0 &&
      byId.healthy.optimized.deadlockCount === 0 &&
      byId.healthy.optimized.ttffP50Ms !== null,
    `opt TTFF=${byId.healthy.optimized.ttffP50Ms}ms, falseR3=${byId.healthy.optimized.falseR3Count}/${runsPerProfile}`
  );

  addCheck(
    'Suite 1 [single-bad-segment 404]: Optimized 100% R2 self-heal & 0 false R3 (vs Baseline false R3)',
    byId['single-bad-segment-404'].optimized.r2SelfHealCount ===
      runsPerProfile &&
      byId['single-bad-segment-404'].optimized.falseR3Count === 0 &&
      byId['single-bad-segment-404'].baseline.r2SelfHealCount === 0,
    `opt=${byId['single-bad-segment-404'].optimized.r2SelfHealCount}/${runsPerProfile} heal, base=${byId['single-bad-segment-404'].baseline.falseR3Count}/${runsPerProfile} false R3`
  );

  addCheck(
    'Suite 1 [prefetch-404]: Optimized 100% R2 self-heal, 0 false R3, no 404 retry storm',
    byId['prefetch-404'].optimized.r2SelfHealCount === runsPerProfile &&
      byId['prefetch-404'].optimized.falseR3Count === 0 &&
      byId['prefetch-404'].optimized.redundantSegReqsMean <= 4 &&
      byId['prefetch-404'].baseline.r2SelfHealCount === 0,
    `opt=${byId['prefetch-404'].optimized.r2SelfHealCount}/${runsPerProfile} heal (redReqs=${byId['prefetch-404'].optimized.redundantSegReqsMean}), base=${byId['prefetch-404'].baseline.falseR3Count}/${runsPerProfile} false R3`
  );

  addCheck(
    'Suite 1 [hung-segment 15s]: Optimized 100% R2 self-heal via throughput gate, 0 false R3, 0 deadlocks',
    byId['hung-segment-15s'].optimized.r2SelfHealCount === runsPerProfile &&
      byId['hung-segment-15s'].optimized.falseR3Count === 0 &&
      byId['hung-segment-15s'].optimized.deadlockCount === 0 &&
      byId['hung-segment-15s'].optimized.throughputGateDeferredRuns ===
        runsPerProfile,
    `opt=${byId['hung-segment-15s'].optimized.r2SelfHealCount}/${runsPerProfile} heal (gateDeferred=${byId['hung-segment-15s'].optimized.throughputGateDeferredRuns}/${runsPerProfile}), base heal=${byId['hung-segment-15s'].baseline.r2SelfHealCount}/${runsPerProfile} deadlock=${byId['hung-segment-15s'].baseline.deadlockCount}/${runsPerProfile}`
  );

  addCheck(
    'Suite 1 [starvation 16kbps]: Optimized 0 deadlocks & 100% bounded R3 escalation (vs Baseline deadlocks)',
    byId['starvation-16kbps'].optimized.deadlockCount === 0 &&
      byId['starvation-16kbps'].optimized.r3Count === runsPerProfile &&
      byId['starvation-16kbps'].baseline.deadlockCount === runsPerProfile,
    `opt R3=${byId['starvation-16kbps'].optimized.r3TimeP50Ms}ms (0 deadlocks), base deadlocks=${byId['starvation-16kbps'].baseline.deadlockCount}/${runsPerProfile}`
  );

  addCheck(
    'Suite 1 [starvation 240kbps]: Optimized 100% R3, 0 deadlocks, <= Baseline R3 time & wasted bytes',
    byId['starvation-240kbps'].optimized.deadlockCount === 0 &&
      byId['starvation-240kbps'].optimized.r3Count === runsPerProfile &&
      byId['starvation-240kbps'].optimized.r3TimeP50Ms <=
        (byId['starvation-240kbps'].baseline.r3TimeP50Ms ?? Infinity) + 300 &&
      byId['starvation-240kbps'].optimized.wastedBytesTotal <=
        byId['starvation-240kbps'].baseline.wastedBytesTotal,
    `opt R3=${byId['starvation-240kbps'].optimized.r3TimeP50Ms}ms / wasted=${byId['starvation-240kbps'].optimized.wastedBytesP50}B vs base ${byId['starvation-240kbps'].baseline.r3TimeP50Ms}ms / ${byId['starvation-240kbps'].baseline.wastedBytesP50}B`
  );

  const agg = {
    baseline: {
      falseR3: profileSummaries.reduce(
        (s, p) => s + p.baseline.falseR3Count,
        0
      ),
      deadlocks: profileSummaries.reduce(
        (s, p) => s + p.baseline.deadlockCount,
        0
      ),
      r2SelfHeal: profileSummaries
        .filter((p) => p.expectSelfHeal)
        .reduce((s, p) => s + p.baseline.r2SelfHealCount, 0),
      r2SelfHealTotal:
        profileSummaries.filter((p) => p.expectSelfHeal).length *
        runsPerProfile,
      wastedBytesTotal: profileSummaries.reduce(
        (s, p) => s + p.baseline.wastedBytesTotal,
        0
      ),
    },
    optimized: {
      falseR3: profileSummaries.reduce(
        (s, p) => s + p.optimized.falseR3Count,
        0
      ),
      deadlocks: profileSummaries.reduce(
        (s, p) => s + p.optimized.deadlockCount,
        0
      ),
      r2SelfHeal: profileSummaries
        .filter((p) => p.expectSelfHeal)
        .reduce((s, p) => s + p.optimized.r2SelfHealCount, 0),
      r2SelfHealTotal:
        profileSummaries.filter((p) => p.expectSelfHeal).length *
        runsPerProfile,
      wastedBytesTotal: profileSummaries.reduce(
        (s, p) => s + p.optimized.wastedBytesTotal,
        0
      ),
    },
  };

  return {
    passed: checks.every((c) => c.pass),
    runsPerProfile,
    profiles: profileSummaries.map(({ raw: _raw, ...rest }) => rest),
    aggregate: agg,
    checks,
  };
}

// ============================================================================
// Suite 2: Headless Chrome + ArtPlayer 5.4.0 + hls.js@1.6.16 Switch & Stress
// ============================================================================

async function runSuite2(chrome, harness, baseUrl, switchTrials) {
  const ep1 = `${baseUrl}/hls/healthy/ep1/index.m3u8`;
  const ep2 = `${baseUrl}/hls/healthy/ep2/index.m3u8`;
  const arms = {};

  for (const arm of ['baseline', 'optimized']) {
    harness.clearRequestLog();
    const url =
      `${baseUrl}/__probe/suite2.html` +
      `?arm=${arm}` +
      `&ep1=${encodeURIComponent(ep1)}` +
      `&ep2=${encodeURIComponent(ep2)}` +
      `&targetTime=14` +
      `&switchTrials=${switchTrials}` +
      `&rapidCount=20`;

    const { result } = await chrome.runTab({
      url,
      resultGlobal: '__SUITE2_RESULT__',
      timeoutMs: 40_000,
      networkConditions: {
        offline: false,
        latency: 40,
        downloadThroughput: (5 * 1024 * 1024) / 8, // 5 Mbps realistic broadband
        uploadThroughput: (2 * 1024 * 1024) / 8,
      },
    });

    const reqLog = harness.getRequestLog();
    const enrichedMeasurements = result.switchMeasurements.map((m) => {
      const seg0Reqs = reqLog.filter(
        (r) =>
          typeof r.query === 'string' &&
          r.query.includes(`tag=${m.switchTag}`) &&
          typeof r.pathname === 'string' &&
          r.pathname.endsWith('/seg000.ts')
      );
      const wastedSeg0Bytes = seg0Reqs.reduce(
        (sum, r) => sum + (r.bytes || 0),
        0
      );
      return { ...m, wastedSeg0Bytes, seg0ReqCount: seg0Reqs.length };
    });

    arms[arm] = {
      artplayerVersion: result.artplayerVersion,
      hlsVersion: result.hlsVersion,
      switchTrials: enrichedMeasurements.length,
      switchToTargetP50Ms: median(
        enrichedMeasurements.map((m) => m.switchToTargetMs)
      ),
      zeroFlashCount: enrichedMeasurements.filter((m) => m.zeroFlashed).length,
      wastedSeg0BytesP50:
        median(enrichedMeasurements.map((m) => m.wastedSeg0Bytes)) ?? 0,
      wastedSeg0BytesTotal: enrichedMeasurements.reduce(
        (s, m) => s + m.wastedSeg0Bytes,
        0
      ),
      spuriousPauseTotal: enrichedMeasurements.reduce(
        (s, m) => s + m.spuriousPauses,
        0
      ),
      pauseSwitchAutoplay: result.pauseSwitch.autoplayed,
      rapidSwitchListenerDelta: result.rapidSwitchStress.peakListenerDelta,
      rapidSwitchListenersBefore: result.rapidSwitchStress.listenersBefore,
      rapidSwitchListenersPeak: result.rapidSwitchStress.peakListeners,
      rapidSwitchListenersAfter: result.rapidSwitchStress.listenersAfter,
      measurements: enrichedMeasurements,
    };
  }

  const checks = [];
  const addCheck = (name, pass, detail) => checks.push({ name, pass, detail });

  addCheck(
    'Suite 2: Zero 0:00 flashes on Controlled Direct Switch (vs Legacy flash)',
    arms.optimized.zeroFlashCount === 0 && arms.baseline.zeroFlashCount > 0,
    `opt=${arms.optimized.zeroFlashCount}/${switchTrials}, base=${arms.baseline.zeroFlashCount}/${switchTrials}`
  );
  addCheck(
    'Suite 2: Zero wasted seg000.ts bytes on Controlled Direct Switch (vs Legacy waste)',
    arms.optimized.wastedSeg0BytesTotal === 0 &&
      arms.baseline.wastedSeg0BytesTotal > 0,
    `opt=${arms.optimized.wastedSeg0BytesTotal}B, base=${arms.baseline.wastedSeg0BytesTotal}B`
  );
  addCheck(
    'Suite 2: Zero spurious pause events on Controlled Direct Switch (vs Legacy art.switch)',
    arms.optimized.spuriousPauseTotal === 0 &&
      arms.baseline.spuriousPauseTotal > 0,
    `opt=${arms.optimized.spuriousPauseTotal}, base=${arms.baseline.spuriousPauseTotal}`
  );
  addCheck(
    'Suite 2: Pause -> Switch autoplays on Controlled Direct Switch (vs Legacy stays paused)',
    arms.optimized.pauseSwitchAutoplay === true &&
      arms.baseline.pauseSwitchAutoplay === false,
    `opt=${arms.optimized.pauseSwitchAutoplay}, base=${arms.baseline.pauseSwitchAutoplay}`
  );
  addCheck(
    'Suite 2: 20-rapid-switch art.e listener delta === 0 (vs Legacy leak)',
    arms.optimized.rapidSwitchListenerDelta === 0 &&
      arms.baseline.rapidSwitchListenerDelta > 0,
    `opt=+${arms.optimized.rapidSwitchListenerDelta}, base=+${arms.baseline.rapidSwitchListenerDelta}`
  );
  addCheck(
    'Suite 2: Controlled Direct Switch-to-target latency beats Legacy',
    arms.optimized.switchToTargetP50Ms < arms.baseline.switchToTargetP50Ms,
    `opt=${arms.optimized.switchToTargetP50Ms}ms vs base=${arms.baseline.switchToTargetP50Ms}ms`
  );

  return {
    passed: checks.every((c) => c.pass),
    baseline: arms.baseline,
    optimized: arms.optimized,
    checks,
  };
}

// ============================================================================
// Suite 3: Headless Chrome + CDP 2Mbps/80ms Throttling — Probe Contention
// ============================================================================

async function runSuite3(chrome, harness, baseUrl, runsPerArm) {
  const fgSrc = `${baseUrl}/hls/healthy/ep500/index.m3u8`;
  const networkConditions = {
    offline: false,
    latency: 80,
    downloadThroughput: (2 * 1024 * 1024) / 8, // 2 Mbps
    uploadThroughput: (1 * 1024 * 1024) / 8, // 1 Mbps
  };

  const runs = { baseline: [], optimized: [] };

  for (let rep = 0; rep < runsPerArm; rep += 1) {
    const order =
      rep % 2 === 0 ? ['baseline', 'optimized'] : ['optimized', 'baseline'];
    for (const arm of order) {
      harness.clearRequestLog();
      const url =
        `${baseUrl}/__probe/suite3.html` +
        `?arm=${arm}` +
        `&src=${encodeURIComponent(fgSrc)}` +
        `&bgBytes=262144` +
        `&startupProbes=6` +
        `&seekProbes=4` +
        `&seekTarget=18` +
        `&runTag=${arm}_r${rep}`;

      const { result, cdpNetwork } = await chrome.runTab({
        url,
        resultGlobal: '__SUITE3_RESULT__',
        timeoutMs: 30_000,
        networkConditions,
      });

      runs[arm].push({ ...result, cdpBgBytesTotal: cdpNetwork.bgBytes });
    }
  }

  const summarize = (armRuns) => ({
    n: armRuns.length,
    fgTtffP50Ms: median(armRuns.map((r) => r.fgTtffMs)),
    fgTtffMeanMs: mean(armRuns.map((r) => r.fgTtffMs)),
    seekToFrameP50Ms: median(armRuns.map((r) => r.seekToFrameMs)),
    seekToFrameMeanMs: mean(armRuns.map((r) => r.seekToFrameMs)),
    nonFgBytesStartupP50:
      median(armRuns.map((r) => r.nonFgBytesDuringStartup)) ?? 0,
    nonFgBytesSeekP50: median(armRuns.map((r) => r.nonFgBytesDuringSeek)) ?? 0,
    totalNonFgBytesCriticalP50:
      median(armRuns.map((r) => r.totalNonFgBytesDuringCritical)) ?? 0,
    bgCompletedMean: mean(armRuns.map((r) => r.bgCompletedCount)) ?? 0,
    bgAbortedMean: mean(armRuns.map((r) => r.bgAbortedCount)) ?? 0,
  });

  const baseline = summarize(runs.baseline);
  const optimized = summarize(runs.optimized);

  const checks = [];
  const addCheck = (name, pass, detail) => checks.push({ name, pass, detail });

  addCheck(
    'Suite 3: Zero non-FG bytes during startup critical window (PlaybackProbeCoordinator)',
    optimized.nonFgBytesStartupP50 === 0 && baseline.nonFgBytesStartupP50 > 0,
    `opt=${optimized.nonFgBytesStartupP50}B vs base=${baseline.nonFgBytesStartupP50}B`
  );
  addCheck(
    'Suite 3: >= 90% reduction in total non-FG bytes during critical windows',
    baseline.totalNonFgBytesCriticalP50 > 0 &&
      optimized.totalNonFgBytesCriticalP50 <=
        baseline.totalNonFgBytesCriticalP50 * 0.1,
    `opt=${optimized.totalNonFgBytesCriticalP50}B vs base=${baseline.totalNonFgBytesCriticalP50}B`
  );
  addCheck(
    'Suite 3: Optimized FG TTFF beats Legacy uncoordinated probe storm under 2Mbps/80ms',
    optimized.fgTtffP50Ms < baseline.fgTtffP50Ms,
    `opt=${optimized.fgTtffP50Ms}ms vs base=${baseline.fgTtffP50Ms}ms`
  );
  addCheck(
    'Suite 3: Optimized seek-to-frame latency beats Legacy under 2Mbps/80ms',
    optimized.seekToFrameP50Ms < baseline.seekToFrameP50Ms,
    `opt=${optimized.seekToFrameP50Ms}ms vs base=${baseline.seekToFrameP50Ms}ms`
  );
  addCheck(
    'Suite 3: Background probes resume & complete after critical windows close',
    optimized.bgCompletedMean >= 1,
    `opt bgCompletedMean=${optimized.bgCompletedMean}, bgAbortedMean=${optimized.bgAbortedMean}`
  );

  return {
    passed: checks.every((c) => c.pass),
    throttling: { downloadMbps: 2, latencyMs: 80 },
    baseline,
    optimized,
    checks,
  };
}

// ============================================================================
// Suite 4: Node Main-Thread Microbenchmark — Actual Production analyzeM3U8AdCandidates
// ============================================================================

function generateSyntheticPlaylist(segmentCount) {
  const adStartIndex = Math.floor(segmentCount / 2);
  const adSegCount = 5;
  const segDur = 4.0;
  const adSegDur = 3.0;
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:4',
    '#EXT-X-MEDIA-SEQUENCE:0',
  ];

  for (let i = 0; i < adStartIndex; i += 1) {
    lines.push(
      `#EXTINF:${segDur.toFixed(3)},`,
      `seg_${String(i).padStart(5, '0')}.ts`
    );
  }
  lines.push('#EXT-X-DISCONTINUITY');
  for (let i = 0; i < adSegCount; i += 1) {
    lines.push(
      `#EXTINF:${adSegDur.toFixed(3)},`,
      `https://ads.promo-cdn.example.com/ads/spot_${i}.ts`
    );
  }
  lines.push('#EXT-X-DISCONTINUITY');
  for (let i = adStartIndex; i < segmentCount - adSegCount; i += 1) {
    lines.push(
      `#EXTINF:${segDur.toFixed(3)},`,
      `seg_${String(i).padStart(5, '0')}.ts`
    );
  }
  lines.push('#EXT-X-ENDLIST');

  const expectedStart = Number((adStartIndex * segDur).toFixed(3));
  const expectedDuration = Number((adSegCount * adSegDur).toFixed(3));
  const expectedEnd = Number((expectedStart + expectedDuration).toFixed(3));

  return {
    content: lines.join('\n'),
    baseUrl:
      'https://video.main-cdn.example.com/20260401/ep01/2000k/hls/index.m3u8',
    expectedAd: {
      startTimeSeconds: expectedStart,
      endTimeSeconds: expectedEnd,
      durationSeconds: expectedDuration,
      segmentCount: adSegCount,
    },
  };
}

const MASTER_PLAYLIST_FIXTURE = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
  '360p/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=854x480',
  '480p/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720',
  '720p/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080',
  '1080p/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=8500000,RESOLUTION=3840x2160',
  '2160p/index.m3u8',
].join('\n');

/**
 * Faithful legacy pre-b104eb1 multi-pass baseline:
 *  - Splits full lines on every call (no master O(1) fast-exit)
 *  - Resolves every segment URL via `new URL(raw, baseUrl)` across multiple passes
 *  - Eagerly rebuilds `filteredContent` on every call (no lazy getter, no LRU cache)
 */
function legacyAnalyzeM3U8Baseline(content, baseUrl, prodFilterAdsFromM3U8) {
  const lines = content.split(/\r?\n/);
  const blocks = [];
  let cur = {
    lines: [],
    urls: [],
    hosts: new Set(),
    dur: 0,
    count: 0,
    start: 0,
    sep: false,
  };
  let elapsed = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed === '#EXT-X-DISCONTINUITY') {
      blocks.push(cur);
      cur = {
        lines: [],
        urls: [],
        hosts: new Set(),
        dur: 0,
        count: 0,
        start: elapsed,
        sep: true,
      };
      continue;
    }
    cur.lines.push(lines[i]);
    if (trimmed.startsWith('#EXTINF:')) {
      const m = /^#EXTINF:([0-9.]+)/.exec(trimmed);
      const d = m ? Number.parseFloat(m[1]) : 0;
      cur.dur += d;
      cur.count += 1;
      elapsed += d;
    } else if (trimmed && !trimmed.startsWith('#')) {
      try {
        const u = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
        cur.urls.push(u.toString());
        cur.hosts.add(u.hostname.toLowerCase());
      } catch {
        cur.urls.push(trimmed);
      }
    }
  }
  blocks.push(cur);

  // Pass 2: segment pass via new URL() (as pre-b104eb1 splitIntoSegments did)
  const segments = [];
  let segTime = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const t = lines[i].trim();
    if (!t.startsWith('#EXTINF:')) continue;
    const m = /^#EXTINF:([0-9.]+)/.exec(t);
    const d = m ? Number.parseFloat(m[1]) : 0;
    const raw = (lines[i + 1] || '').trim();
    let resolved = raw;
    let host = null;
    try {
      const u = baseUrl ? new URL(raw, baseUrl) : new URL(raw);
      resolved = u.toString();
      host = u.hostname.toLowerCase();
    } catch {
      // ignore
    }
    segments.push({ start: segTime, end: segTime + d, url: resolved, host });
    segTime += d;
  }

  // Pass 3: eager filtered playlist string assembly
  const filteredContent = prodFilterAdsFromM3U8(content, baseUrl);
  const hostCounts = new Map();
  for (const b of blocks) {
    for (const h of b.hosts)
      hostCounts.set(h, (hostCounts.get(h) || 0) + b.count);
  }
  let primaryHost = null;
  let maxHostCount = 0;
  hostCounts.forEach((cnt, h) => {
    if (cnt > maxHostCount) {
      maxHostCount = cnt;
      primaryHost = h;
    }
  });
  const candidates = [];
  for (const b of blocks) {
    if (
      b.sep &&
      b.count > 0 &&
      primaryHost &&
      Array.from(b.hosts).some((h) => h !== primaryHost)
    ) {
      candidates.push({
        startTimeSeconds: Number(b.start.toFixed(3)),
        endTimeSeconds: Number((b.start + b.dur).toFixed(3)),
        segmentCount: b.count,
      });
    }
  }
  return { candidates, filteredContent, segmentCount: segments.length };
}

function measureFn(fn, iterations, warmup = 10) {
  for (let i = 0; i < warmup; i += 1) fn();
  const samplesMs = [];
  for (let i = 0; i < iterations; i += 1) {
    const t0 = performance.now();
    fn();
    samplesMs.push(performance.now() - t0);
  }
  return {
    iterations,
    p50Ms: median(samplesMs),
    p95Ms: percentile(samplesMs, 95),
    meanMs: mean(samplesMs),
  };
}

function runSuite4() {
  const { hlsAdFilter } = loadProdModulesNode();
  const {
    analyzeM3U8AdCandidates,
    clearM3U8AdAnalysisCache,
    getM3U8AdAnalysisCacheStats,
    filterAdsFromM3U8,
  } = hlsAdFilter;

  const sizes = [200, 600, 1500];
  const benchmarks = [];
  const correctnessChecks = [];

  for (const segCount of sizes) {
    const fixture = generateSyntheticPlaylist(segCount);

    // Correctness check: production cold, production warm, lazy filteredContent, and legacy parity
    clearM3U8AdAnalysisCache();
    const coldRes = analyzeM3U8AdCandidates(fixture.content, fixture.baseUrl);
    const warmRes = analyzeM3U8AdCandidates(fixture.content, fixture.baseUrl);
    const statsAfter = getM3U8AdAnalysisCacheStats();
    const legacyRes = legacyAnalyzeM3U8Baseline(
      fixture.content,
      fixture.baseUrl,
      filterAdsFromM3U8
    );

    const cand = coldRes.candidates[0];
    const lazyFiltered = coldRes.filteredContent;
    const adRemovedCleanly =
      !lazyFiltered.includes('ads.promo-cdn.example.com') &&
      lazyFiltered.includes('seg_00000.ts');

    const correct =
      coldRes.candidates.length === 1 &&
      cand.startTimeSeconds === fixture.expectedAd.startTimeSeconds &&
      cand.endTimeSeconds === fixture.expectedAd.endTimeSeconds &&
      cand.segmentCount === fixture.expectedAd.segmentCount &&
      cand.confidence === 'high' &&
      cand.action === 'filter' &&
      warmRes === coldRes &&
      statsAfter.misses === 1 &&
      statsAfter.hits === 1 &&
      adRemovedCleanly &&
      legacyRes.candidates.length === 1 &&
      legacyRes.candidates[0].startTimeSeconds === cand.startTimeSeconds;

    correctnessChecks.push({
      segCount,
      pass: correct,
      detectedRange: cand
        ? `${cand.startTimeSeconds}s-${cand.endTimeSeconds}s (${cand.segmentCount} segs, ${cand.confidence})`
        : 'none',
    });

    const iters = segCount >= 1500 ? 60 : 120;
    const legacyTiming = measureFn(
      () =>
        legacyAnalyzeM3U8Baseline(
          fixture.content,
          fixture.baseUrl,
          filterAdsFromM3U8
        ),
      iters,
      10
    );

    const prodColdTiming = measureFn(
      () => {
        clearM3U8AdAnalysisCache();
        analyzeM3U8AdCandidates(fixture.content, fixture.baseUrl);
      },
      iters,
      10
    );

    clearM3U8AdAnalysisCache();
    analyzeM3U8AdCandidates(fixture.content, fixture.baseUrl);
    const prodWarmTiming = measureFn(
      () => {
        analyzeM3U8AdCandidates(fixture.content, fixture.baseUrl);
      },
      500,
      50
    );

    const coldSpeedup =
      prodColdTiming.p50Ms > 0
        ? Number((legacyTiming.p50Ms / prodColdTiming.p50Ms).toFixed(2))
        : null;
    const warmSpeedup =
      prodWarmTiming.p50Ms > 0
        ? Number((legacyTiming.p50Ms / prodWarmTiming.p50Ms).toFixed(1))
        : null;

    benchmarks.push({
      label: `${segCount} segments`,
      segmentCount: segCount,
      legacyP50Ms: legacyTiming.p50Ms,
      legacyP95Ms: legacyTiming.p95Ms,
      prodColdP50Ms: prodColdTiming.p50Ms,
      prodColdP95Ms: prodColdTiming.p95Ms,
      prodWarmP50Ms: prodWarmTiming.p50Ms,
      prodWarmP95Ms: prodWarmTiming.p95Ms,
      coldSpeedupX: coldSpeedup,
      warmSpeedupX: warmSpeedup,
    });
  }

  // Master playlist O(1) fast-exit benchmark & correctness
  const masterUrl =
    'https://video.main-cdn.example.com/20260401/ep01/master.m3u8';
  clearM3U8AdAnalysisCache();
  const masterRes = analyzeM3U8AdCandidates(MASTER_PLAYLIST_FIXTURE, masterUrl);
  const masterCorrect =
    masterRes.candidates.length === 0 &&
    masterRes.removedLineCount === 0 &&
    masterRes.filteredContent === MASTER_PLAYLIST_FIXTURE;

  const masterLegacyTiming = measureFn(
    () =>
      legacyAnalyzeM3U8Baseline(
        MASTER_PLAYLIST_FIXTURE,
        masterUrl,
        filterAdsFromM3U8
      ),
    500,
    50
  );
  const masterProdTiming = measureFn(
    () => {
      analyzeM3U8AdCandidates(MASTER_PLAYLIST_FIXTURE, masterUrl);
    },
    1000,
    100
  );

  const checks = [];
  const addCheck = (name, pass, detail) => checks.push({ name, pass, detail });

  addCheck(
    'Suite 4: Exact ad-candidate detection & lazy filteredContent correctness (200 / 600 / 1500 segs)',
    correctnessChecks.every((c) => c.pass),
    correctnessChecks
      .map((c) => `${c.segCount}seg=${c.detectedRange}`)
      .join('; ')
  );
  addCheck(
    'Suite 4: Master playlist O(1) fast-exit correctness & latency (< 0.05ms)',
    masterCorrect && masterProdTiming.p50Ms < 0.05,
    `p50=${masterProdTiming.p50Ms}ms (legacy=${masterLegacyTiming.p50Ms}ms)`
  );
  addCheck(
    'Suite 4: Cold single-pass beats Legacy at 200 / 600 / 1500 segs & 1500-seg p50 < 10ms',
    benchmarks.every((b) => b.prodColdP50Ms < b.legacyP50Ms) &&
      benchmarks[benchmarks.length - 1].prodColdP50Ms < 10,
    benchmarks
      .map(
        (b) =>
          `${b.segmentCount}seg: ${b.legacyP50Ms}ms -> ${b.prodColdP50Ms}ms (${b.coldSpeedupX}x)`
      )
      .join('; ')
  );
  addCheck(
    'Suite 4: Warm LRU cache hit p50 < 0.5ms across all playlist sizes',
    benchmarks.every(
      (b) => b.prodWarmP50Ms < 0.5 && b.prodWarmP50Ms < b.prodColdP50Ms
    ),
    benchmarks
      .map((b) => `${b.segmentCount}seg warm=${b.prodWarmP50Ms}ms`)
      .join('; ')
  );

  return {
    passed: checks.every((c) => c.pass),
    benchmarks,
    masterPlaylist: {
      correct: masterCorrect,
      legacyP50Ms: masterLegacyTiming.p50Ms,
      prodFastExitP50Ms: masterProdTiming.p50Ms,
      speedupX:
        masterProdTiming.p50Ms > 0
          ? Number(
              (masterLegacyTiming.p50Ms / masterProdTiming.p50Ms).toFixed(1)
            )
          : null,
    },
    correctnessChecks,
    checks,
  };
}

// ============================================================================
// Markdown Report Formatter
// ============================================================================

function buildMarkdownReport(report) {
  const lines = [];
  lines.push(
    '# KatelyaTVLocal Playback Core — Before vs After Verification Report'
  );
  lines.push('');
  lines.push(
    `- **Status**: \`${report.status}\` (${report.passedChecks}/${report.totalChecks} assertions passed)`
  );
  lines.push(
    `- **Environment**: Node \`${report.environment.nodeVersion}\` | Chrome \`${report.environment.chromeVersion}\` | \`hls.js@${report.environment.hlsVersion}\` | \`artplayer@${report.environment.artplayerVersion}\``
  );
  lines.push(`- **Timestamp**: \`${report.generatedAt}\``);
  lines.push('');

  if (report.suites.suite1) {
    const s1 = report.suites.suite1;
    lines.push(
      `## Suite 1 — Headless Chrome + \`hls.js\` Fault Profiles (N=${s1.runsPerProfile} runs/profile)`
    );
    lines.push('');
    lines.push(
      '| Fault Profile | Arm | TTFF p50 (ms) | Stall→Resume p50 (ms) | R2 Self-Heal | False R3 | Deadlocks | R3 Time p50 (ms) & Reason | Wasted Bytes p50 (B) | Redundant Seg Reqs |'
    );
    lines.push(
      '| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |'
    );
    for (const p of s1.profiles) {
      for (const [label, arm] of [
        ['Before (Legacy)', p.baseline],
        ['After (Optimized)', p.optimized],
      ]) {
        const healStr = p.expectSelfHeal
          ? `${arm.r2SelfHealCount}/${arm.n}`
          : 'N/A';
        const r3Str =
          arm.r3TimeP50Ms !== null
            ? `${fmtNum(arm.r3TimeP50Ms, 1)} (\`${arm.r3Reason}\`)`
            : '—';
        lines.push(
          `| ${
            label === 'Before (Legacy)' ? `**${p.label}**` : ''
          } | ${label} | ${fmtNum(arm.ttffP50Ms, 1)} | ${fmtNum(
            arm.stallToResumeP50Ms,
            1
          )} | ${healStr} | ${arm.falseR3Count}/${arm.n} | ${
            arm.deadlockCount
          }/${arm.n} | ${r3Str} | ${fmtInt(arm.wastedBytesP50)} | ${fmtNum(
            arm.redundantSegReqsMean,
            1
          )} |`
        );
      }
    }
    lines.push('');
    lines.push(
      `**Suite 1 Aggregate**: Before = \`${
        s1.aggregate.baseline.falseR3
      }\` false R3, \`${s1.aggregate.baseline.deadlocks}\` deadlocks, \`${
        s1.aggregate.baseline.r2SelfHeal
      }/${s1.aggregate.baseline.r2SelfHealTotal}\` R2 self-heal, \`${fmtInt(
        s1.aggregate.baseline.wastedBytesTotal
      )} B\` wasted | After = \`${
        s1.aggregate.optimized.falseR3
      }\` false R3, \`${s1.aggregate.optimized.deadlocks}\` deadlocks, \`${
        s1.aggregate.optimized.r2SelfHeal
      }/${s1.aggregate.optimized.r2SelfHealTotal}\` R2 self-heal, \`${fmtInt(
        s1.aggregate.optimized.wastedBytesTotal
      )} B\` wasted.`
    );
    lines.push('');
  }

  if (report.suites.suite2) {
    const s2 = report.suites.suite2;
    lines.push(
      `## Suite 2 — Headless Chrome + \`artplayer@${s2.optimized.artplayerVersion}\` + \`hls.js@${s2.optimized.hlsVersion}\` Switch & 20-Switch Stress`
    );
    lines.push('');
    lines.push(
      '| Metric | Before (Legacy `art.switch`) | After (Controlled Direct Hls + `startPosition`) |'
    );
    lines.push('| --- | ---: | ---: |');
    lines.push(
      `| Switch-to-Target Latency p50 (ms) | ${fmtNum(
        s2.baseline.switchToTargetP50Ms,
        1
      )} | **${fmtNum(s2.optimized.switchToTargetP50Ms, 1)}** |`
    );
    lines.push(
      `| \`0:00\` Flash Count | ${s2.baseline.zeroFlashCount}/${s2.baseline.switchTrials} | **${s2.optimized.zeroFlashCount}/${s2.optimized.switchTrials}** |`
    );
    lines.push(
      `| Wasted \`seg000.ts\` Bytes (p50 / total) | ${fmtInt(
        s2.baseline.wastedSeg0BytesP50
      )} B / ${fmtInt(s2.baseline.wastedSeg0BytesTotal)} B | **${fmtInt(
        s2.optimized.wastedSeg0BytesP50
      )} B / ${fmtInt(s2.optimized.wastedSeg0BytesTotal)} B** |`
    );
    lines.push(
      `| Spurious \`pause\` Events | ${s2.baseline.spuriousPauseTotal} | **${s2.optimized.spuriousPauseTotal}** |`
    );
    lines.push(
      `| Pause → Switch Autoplay (ADR 0009) | ${
        s2.baseline.pauseSwitchAutoplay ? 'PASS' : 'FAIL (stayed paused)'
      } | **${
        s2.optimized.pauseSwitchAutoplay ? 'PASS (autoplayed)' : 'FAIL'
      }** |`
    );
    lines.push(
      `| 20-Rapid-Switch \`art.e\` Listener Peak Delta | +${s2.baseline.rapidSwitchListenerDelta} (${s2.baseline.rapidSwitchListenersBefore} → ${s2.baseline.rapidSwitchListenersPeak}) | **+${s2.optimized.rapidSwitchListenerDelta}** (${s2.optimized.rapidSwitchListenersBefore} → ${s2.optimized.rapidSwitchListenersPeak}) |`
    );
    lines.push('');
  }

  if (report.suites.suite3) {
    const s3 = report.suites.suite3;
    lines.push(
      `## Suite 3 — Headless Chrome + CDP ${s3.throttling.downloadMbps}Mbps / ${s3.throttling.latencyMs}ms Throttling — Probe Contention (N=${s3.optimized.n})`
    );
    lines.push('');
    lines.push(
      '| Metric | Before (Uncoordinated Probe Storm) | After (`PlaybackProbeCoordinator`) |'
    );
    lines.push('| --- | ---: | ---: |');
    lines.push(
      `| FG TTFF p50 (ms) | ${fmtNum(s3.baseline.fgTtffP50Ms, 1)} | **${fmtNum(
        s3.optimized.fgTtffP50Ms,
        1
      )}** |`
    );
    lines.push(
      `| Seek-to-Frame Latency p50 (ms) | ${fmtNum(
        s3.baseline.seekToFrameP50Ms,
        1
      )} | **${fmtNum(s3.optimized.seekToFrameP50Ms, 1)}** |`
    );
    lines.push(
      `| Non-FG Bytes During Startup Window (p50) | ${fmtInt(
        s3.baseline.nonFgBytesStartupP50
      )} B | **${fmtInt(s3.optimized.nonFgBytesStartupP50)} B** |`
    );
    lines.push(
      `| Non-FG Bytes During Seek Window (p50) | ${fmtInt(
        s3.baseline.nonFgBytesSeekP50
      )} B | **${fmtInt(s3.optimized.nonFgBytesSeekP50)} B** |`
    );
    lines.push(
      `| Total Non-FG Bytes During Critical Windows (p50) | ${fmtInt(
        s3.baseline.totalNonFgBytesCriticalP50
      )} B | **${fmtInt(s3.optimized.totalNonFgBytesCriticalP50)} B** |`
    );
    lines.push(
      `| Post-Window Background Probes Completed (mean) | ${fmtNum(
        s3.baseline.bgCompletedMean,
        1
      )} | **${fmtNum(s3.optimized.bgCompletedMean, 1)}** |`
    );
    lines.push('');
  }

  if (report.suites.suite4) {
    const s4 = report.suites.suite4;
    lines.push(
      '## Suite 4 — Node Main-Thread Microbenchmark — Production `analyzeM3U8AdCandidates`'
    );
    lines.push('');
    lines.push(
      '| Playlist Case | Before Legacy p50 (ms) | After Cold p50 (ms) | Cold Speedup | After Warm LRU p50 (ms) | Warm Speedup |'
    );
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
    for (const b of s4.benchmarks) {
      lines.push(
        `| ${b.label} | ${fmtNum(b.legacyP50Ms, 3)} | **${fmtNum(
          b.prodColdP50Ms,
          3
        )}** | **${b.coldSpeedupX}×** | **${fmtNum(b.prodWarmP50Ms, 4)}** | **${
          b.warmSpeedupX
        }×** |`
      );
    }
    lines.push(
      `| Master Playlist O(1) Fast-Exit | ${fmtNum(
        s4.masterPlaylist.legacyP50Ms,
        4
      )} | **${fmtNum(s4.masterPlaylist.prodFastExitP50Ms, 4)}** | **${
        s4.masterPlaylist.speedupX
      }×** | — | — |`
    );
    lines.push('');
  }

  lines.push('## Verification Assertions');
  lines.push('');
  for (const chk of report.checks) {
    lines.push(`- [${chk.pass ? 'x' : ' '}] **${chk.name}** — ${chk.detail}`);
  }
  lines.push('');

  return lines.join('\n');
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const browser = detectBrowserBinary();
  const needsBrowser =
    opts.suites.has(1) || opts.suites.has(2) || opts.suites.has(3);

  if (needsBrowser && !browser.available) {
    process.stderr.write(
      `ERROR: Headless Chrome/Chromium binary is required for Suites 1–3. Checked: ${(
        browser.checked || []
      ).join(', ')}\n`
    );
    process.exit(1);
  }

  const suitesOutput = {};
  const allChecks = [];
  let harness = null;
  let chrome = null;
  let hlsVersion = '1.6.16';
  let artplayerVersion = '5.4.0';

  try {
    if (needsBrowser) {
      const fixtures = ensureFixtures({
        outDir: DEFAULT_FIXTURES_DIR,
        force: opts.forceFixtures,
      });
      harness = createPlaybackHarnessServer({
        fixturesDir: fixtures.outDir,
        port: 0,
      });
      const serverInfo = await harness.start();
      chrome = await launchChromeSession(browser.bin);

      if (opts.suites.has(1)) {
        const s1 = await runSuite1(
          chrome,
          harness,
          serverInfo.baseUrl,
          opts.runs
        );
        suitesOutput.suite1 = s1;
        allChecks.push(...s1.checks);
      }

      if (opts.suites.has(2)) {
        const s2 = await runSuite2(
          chrome,
          harness,
          serverInfo.baseUrl,
          opts.runs
        );
        suitesOutput.suite2 = s2;
        if (s2.optimized.hlsVersion) hlsVersion = s2.optimized.hlsVersion;
        if (s2.optimized.artplayerVersion) {
          artplayerVersion = s2.optimized.artplayerVersion;
        }
        allChecks.push(...s2.checks);
      }

      if (opts.suites.has(3)) {
        const s3 = await runSuite3(
          chrome,
          harness,
          serverInfo.baseUrl,
          opts.runs
        );
        suitesOutput.suite3 = s3;
        allChecks.push(...s3.checks);
      }
    }

    if (opts.suites.has(4)) {
      const s4 = runSuite4();
      suitesOutput.suite4 = s4;
      allChecks.push(...s4.checks);
    }

    const passedChecks = allChecks.filter((c) => c.pass).length;
    const allPassed = allChecks.length > 0 && passedChecks === allChecks.length;

    const report = {
      status: allPassed ? 'PASS' : 'FAIL',
      generatedAt: new Date().toISOString(),
      environment: {
        nodeVersion: process.version,
        chromeVersion: browser.version || 'N/A',
        hlsVersion,
        artplayerVersion,
      },
      passedChecks,
      totalChecks: allChecks.length,
      suites: suitesOutput,
      checks: allChecks,
    };

    const markdown = buildMarkdownReport(report);

    if (opts.jsonOut) {
      fs.mkdirSync(path.dirname(path.resolve(opts.jsonOut)), {
        recursive: true,
      });
      fs.writeFileSync(opts.jsonOut, `${JSON.stringify(report, null, 2)}\n`);
    }
    if (opts.mdOut) {
      fs.mkdirSync(path.dirname(path.resolve(opts.mdOut)), { recursive: true });
      fs.writeFileSync(opts.mdOut, `${markdown}\n`);
    }

    if (opts.jsonOnly) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`${markdown}\n`);
      process.stdout.write('---JSON-REPORT---\n');
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    }

    process.exitCode = allPassed ? 0 : 1;
  } finally {
    if (chrome) await chrome.close();
    if (harness) await harness.stop();
  }
}

await main();
