#!/usr/bin/env node
/**
 * Deterministic Local Real-HLS Fault-Injection Server for KatelyaTVLocal.
 *
 * Serves real ffmpeg-generated HLS streams with programmable fault profiles
 * via URL path/query parameters or live HTTP Control API:
 *   - healthy:             fast clean playback (control baseline)
 *   - manifest-delay:      configurable delay on .m3u8 (e.g. ?delayMs=1500 or 4000)
 *   - single-bad-segment:  404 / truncated / corrupt bytes on one segment (?seg=3&mode=404|truncated|corrupt)
 *   - prefetch-404:        seg 6 returns 404 while seg 0–5 buffer (?seg=6)
 *   - hung-segment:        15s 0-byte TTFB hang on seg 3 (?seg=3&hangMs=15000)
 *   - starvation:          throttles segment transfer below realtime (?kbps=16 or 240)
 *   - ad-discontinuity:    splices real #EXT-X-DISCONTINUITY ad block with known timeline range (?adStartSeg=3)
 *   - duplicate-url:       catalog with two distinct source keys backed by same failing URL + 3rd healthy source
 *   - out-of-order-history: /api/history GET/POST returning stale GET slower than fresh POST
 *
 * Also serves offline browser probe assets:
 *   - /__probe/index.html, /__probe/hls.min.js, /__probe/artplayer.js, /__probe/prod-modules.js
 *   - /__probe/suite1.html, /__probe/suite2.html, /__probe/suite3.html
 *   - /__probe/bg-payload (for Suite 3 probe contention)
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import { DEFAULT_FIXTURES_DIR, ensureFixtures } from './generate-fixtures.mjs';
import {
  buildProdModulesBrowserBundle,
  resolvePackageFile,
} from './prod-modules.mjs';

const DEFAULT_PROFILE_CONFIG = {
  'manifest-delay': { delayMs: 1500 },
  'single-bad-segment': { seg: 3, mode: '404' }, // mode: '404' | 'truncated' | 'corrupt'
  'prefetch-404': { seg: 6 },
  'hung-segment': { seg: 3, hangMs: 15000 },
  starvation: { kbps: 12, chunkMs: 100 },
  'ad-discontinuity': { adStartSeg: 3 },
  'shared-failing': { statusCode: 503, delayMs: 25 },
  'out-of-order-history': { getDelayMs: 400, postDelayMs: 20 },
};

const BG_PAYLOAD_POOL = (() => {
  const buf = Buffer.alloc(1024 * 1024);
  let state = 0x12345678;
  for (let i = 0; i < buf.length; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    buf[i] = state >>> 24;
  }
  return buf;
})();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'X-Harness-Profile, X-Harness-Fault, X-Harness-Ad-Range, X-History-Snapshot-Version, X-History-Latest-Version, X-History-Stale'
  );
  res.setHeader('Cache-Control', 'no-store');
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  setCors(res);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload, null, 2));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function parseMediaEntries(playlistText) {
  const lines = playlistText.split(/\r?\n/);
  const header = [];
  const entries = [];
  let pendingExtinf = null;
  for (const line of lines) {
    if (line.startsWith('#EXTINF:')) {
      pendingExtinf = line;
    } else if (pendingExtinf && line && !line.startsWith('#')) {
      const durationMatch = /^#EXTINF:([0-9.]+)/.exec(pendingExtinf);
      entries.push({
        extinf: pendingExtinf,
        duration: durationMatch ? Number(durationMatch[1]) : 2,
        uri: line.trim(),
      });
      pendingExtinf = null;
    } else if (line && line !== '#EXT-X-ENDLIST') {
      header.push(line);
    }
  }
  return { header, entries };
}

function buildAdDiscontinuityPlaylist(
  epPlaylistText,
  adPlaylistText,
  adStartSeg,
  querySuffix
) {
  const ep = parseMediaEntries(epPlaylistText);
  const ad = parseMediaEntries(adPlaylistText);
  const insertAt = Math.max(0, Math.min(adStartSeg, ep.entries.length));

  let adStartSeconds = 0;
  for (let i = 0; i < insertAt; i += 1) {
    adStartSeconds += ep.entries[i].duration;
  }
  const adDurationSeconds = ad.entries.reduce((sum, e) => sum + e.duration, 0);
  const adEndSeconds = adStartSeconds + adDurationSeconds;

  const lines = [...ep.header];
  for (let i = 0; i < insertAt; i += 1) {
    lines.push(ep.entries[i].extinf, `${ep.entries[i].uri}${querySuffix}`);
  }
  lines.push('#EXT-X-DISCONTINUITY');
  for (const adEntry of ad.entries) {
    lines.push(adEntry.extinf, `${adEntry.uri}${querySuffix}`);
  }
  lines.push('#EXT-X-DISCONTINUITY');
  for (let i = insertAt; i < ep.entries.length; i += 1) {
    lines.push(ep.entries[i].extinf, `${ep.entries[i].uri}${querySuffix}`);
  }
  lines.push('#EXT-X-ENDLIST', '');

  return {
    playlist: lines.join('\n'),
    adRange: {
      startTimeSeconds: Number(adStartSeconds.toFixed(3)),
      endTimeSeconds: Number(adEndSeconds.toFixed(3)),
      durationSeconds: Number(adDurationSeconds.toFixed(3)),
      adStartSeg: insertAt,
      adSegmentCount: ad.entries.length,
    },
  };
}

function rewritePlaylistQuery(playlistText, querySuffix) {
  if (!querySuffix) return playlistText;
  return playlistText
    .split(/\r?\n/)
    .map((line) => (line.endsWith('.ts') ? `${line}${querySuffix}` : line))
    .join('\n');
}

function buildProbeHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>KatelyaTVLocal Playback Harness Probe</title>
  <script src="/__probe/hls.min.js"></script>
</head>
<body>
  <video id="v" muted playsinline autoplay width="320" height="180"></video>
  <pre id="out">initializing...</pre>
  <script>
    (async () => {
      const params = new URLSearchParams(location.search);
      const src = params.get('src');
      const profile = params.get('profile') || 'unknown';
      const durationMs = Number(params.get('durationMs') || 3500);
      const startTime = Number(params.get('startTime') || 0);
      const video = document.getElementById('v');
      const out = document.getElementById('out');

      const t0 = performance.now();
      const result = {
        profile,
        src,
        hlsSupported: Boolean(window.Hls && window.Hls.isSupported()),
        hlsVersion: window.Hls ? window.Hls.version : null,
        manifestLoadedMs: null,
        firstFrameMs: null,
        endedAtMs: null,
        currentTime: 0,
        bufferedRanges: [],
        fragmentsLoaded: 0,
        discontinuityCount: 0,
        discontinuityRanges: [],
        waitingCount: 0,
        stalledCount: 0,
        errors: [],
        fatalErrors: [],
        done: false,
      };

      const snapshotBuffered = () => {
        const ranges = [];
        for (let i = 0; i < video.buffered.length; i += 1) {
          ranges.push([
            Number(video.buffered.start(i).toFixed(3)),
            Number(video.buffered.end(i).toFixed(3)),
          ]);
        }
        return ranges;
      };

      const publish = () => {
        result.currentTime = Number((video.currentTime || 0).toFixed(3));
        result.bufferedRanges = snapshotBuffered();
        window.__PROBE_RESULT__ = result;
        out.textContent = JSON.stringify(result, null, 2);
      };

      video.addEventListener('waiting', () => { result.waitingCount += 1; publish(); });
      video.addEventListener('stalled', () => { result.stalledCount += 1; publish(); });
      video.addEventListener('playing', () => {
        if (result.firstFrameMs === null) {
          result.firstFrameMs = Number((performance.now() - t0).toFixed(1));
        }
        publish();
      });

      if (!result.hlsSupported || !src) {
        result.done = true;
        result.endedAtMs = Number((performance.now() - t0).toFixed(1));
        publish();
        return;
      }

      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        maxBufferLength: 10,
        fragLoadPolicy: {
          default: {
            maxTimeToFirstByteMs: 8000,
            maxLoadTimeMs: 12000,
            timeoutRetry: { maxNumRetry: 1, retryDelayMs: 200, maxRetryDelayMs: 500 },
            errorRetry: { maxNumRetry: 1, retryDelayMs: 200, maxRetryDelayMs: 500 },
          },
        },
      });

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (result.manifestLoadedMs === null) {
          result.manifestLoadedMs = Number((performance.now() - t0).toFixed(1));
        }
        if (startTime > 0) {
          video.currentTime = startTime;
        }
        video.play().catch((err) => {
          result.errors.push({ type: 'play-reject', message: String(err) });
        });
        publish();
      });

      hls.on(Hls.Events.LEVEL_LOADED, (_evt, data) => {
        const frags = data?.details?.fragments || [];
        let ccChanges = 0;
        let prevCc = null;
        const ccRanges = {};
        for (const f of frags) {
          if (prevCc !== null && f.cc !== prevCc) ccChanges += 1;
          prevCc = f.cc;
          if (!ccRanges[f.cc]) {
            ccRanges[f.cc] = { cc: f.cc, start: Number(f.start.toFixed(3)), end: Number((f.start + f.duration).toFixed(3)), count: 0 };
          }
          ccRanges[f.cc].end = Number((f.start + f.duration).toFixed(3));
          ccRanges[f.cc].count += 1;
        }
        result.discontinuityCount = ccChanges;
        result.discontinuityRanges = Object.values(ccRanges);
        publish();
      });

      hls.on(Hls.Events.FRAG_LOADED, () => {
        result.fragmentsLoaded += 1;
        publish();
      });

      hls.on(Hls.Events.ERROR, (_evt, data) => {
        const entry = {
          type: data.type,
          details: data.details,
          fatal: Boolean(data.fatal),
          url: data.frag?.url || data.url || null,
          responseCode: data.response?.code || null,
          atMs: Number((performance.now() - t0).toFixed(1)),
        };
        result.errors.push(entry);
        if (data.fatal) result.fatalErrors.push(entry);
        publish();
      });

      hls.loadSource(src);
      hls.attachMedia(video);

      const ticker = setInterval(publish, 200);
      await new Promise((r) => setTimeout(r, durationMs));
      clearInterval(ticker);
      result.done = true;
      result.endedAtMs = Number((performance.now() - t0).toFixed(1));
      publish();
      hls.destroy();
    })();
  </script>
</body>
</html>`;
}

function buildSuite1Html() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Suite 1 — HLS Fault Profiles Verification</title>
  <script src="/__probe/hls.min.js"></script>
  <script src="/__probe/prod-modules.js"></script>
</head>
<body>
  <video id="v" muted playsinline autoplay width="320" height="180"></video>
  <pre id="out">initializing suite 1...</pre>
  <script>
    (async () => {
      const params = new URLSearchParams(location.search);
      const arm = params.get('arm') || 'optimized';
      const profile = params.get('profile') || 'healthy';
      const src = params.get('src');
      const maxDurationMs = Number(params.get('maxDurationMs') || 16000);
      const videoBitrateBps = Number(params.get('videoBitrateBps') || 241500);
      const expectSelfHeal = params.get('expectSelfHeal') === '1';
      const expectR3 = params.get('expectR3') === '1';

      const video = document.getElementById('v');
      const out = document.getElementById('out');
      const prod = window.__PROD_MODULES__;
      const t0 = performance.now();
      const nowMs = () => performance.now() - t0;

      const isOptimized = arm === 'optimized';

      const prodHlsConfig = isOptimized
        ? prod.buildHlsPlaybackConfig('desktop-hlsjs')
        : null;

      const hlsConfig = isOptimized
        ? {
            enableWorker: true,
            lowLatencyMode: false,
            ...prodHlsConfig,
          }
        : {
            enableWorker: true,
            lowLatencyMode: false,
            maxBufferLength: 30,
            maxBufferHole: 0.1,
            nudgeMaxRetry: 3,
            fragLoadingTimeOut: 12000,
            fragLoadingMaxRetry: 1,
            fragLoadingRetryDelay: 1000,
          };

      const result = {
        arm,
        profile,
        hlsVersion: window.Hls ? window.Hls.version : null,
        prodConfigUsed: Boolean(prodHlsConfig),
        prodMaxBufferHole: prodHlsConfig ? prodHlsConfig.maxBufferHole : null,
        prodFragTtfbMs: prodHlsConfig
          ? prodHlsConfig.fragLoadPolicy.default.maxTimeToFirstByteMs
          : null,
        firstFrameMs: null,
        stallToResumeMs: null,
        r0Count: 0,
        r1Count: 0,
        r2Count: 0,
        r2SelfHealed: false,
        r2TargetTime: null,
        r3Triggered: false,
        r3AtMs: null,
        r3Reason: null,
        throughputGateDeferredCount: 0,
        deadlocked: false,
        finalCurrentTime: 0,
        fragmentsLoaded: 0,
        errors: [],
        done: false,
      };

      const getRanges = () => {
        const ranges = [];
        for (let i = 0; i < video.buffered.length; i += 1) {
          ranges.push({ start: video.buffered.start(i), end: video.buffered.end(i) });
        }
        return ranges;
      };

      let finished = false;
      let stallStartMs = null;
      let r0EnteredAtMs = null;
      let r1Attempts = 0;
      let r2InFlight = false;
      let r2SeekTimer = null;
      let pendingDeferredR2 = null;
      let lastProgressTime = 0;
      let lastProgressAtMs = 0;
      let recentFragmentBitrateBps = null;
      let activeFragZeroBytes = false;
      let starvationState = prod.createPlaybackStarvationState();
      let hls = null;

      const publish = () => {
        result.finalCurrentTime = Number((video.currentTime || 0).toFixed(3));
        window.__SUITE1_RESULT__ = result;
        out.textContent = JSON.stringify(result, null, 2);
      };

      const finish = (deadlockedFlag) => {
        if (finished) return;
        finished = true;
        if (r2SeekTimer) {
          clearTimeout(r2SeekTimer);
          r2SeekTimer = null;
        }
        if (deadlockedFlag) {
          result.deadlocked = true;
        }
        result.done = true;
        result.endedAtMs = Number(nowMs().toFixed(1));
        publish();
        if (hls) {
          try { hls.destroy(); } catch {}
        }
      };

      const triggerR3 = (reason) => {
        if (finished || result.r3Triggered) return;
        result.r3Triggered = true;
        result.r3AtMs = Number(nowMs().toFixed(1));
        result.r3Reason = reason;
        publish();
        setTimeout(() => finish(false), 150);
      };

      const executeR2Escape = (targetTime) => {
        if (finished || result.r3Triggered || r2InFlight) return;
        r2InFlight = true;
        result.r2Count += 1;
        result.r2TargetTime = Number(targetTime.toFixed(3));
        if (stallStartMs === null) {
          stallStartMs = nowMs();
        }
        if (isOptimized) {
          starvationState = prod.resetPlaybackStarvationForR2Seek();
          // Microtask R2 escape: set currentTime first, then startLoad on microtask
          video.currentTime = targetTime;
          r2SeekTimer = setTimeout(() => {
            r2SeekTimer = null;
            if (r2InFlight && !finished && !result.r3Triggered) {
              r2InFlight = false;
              triggerR3('r2-seek-settle-timeout');
            }
          }, 3500);
          queueMicrotask(() => {
            if (finished || !hls) return;
            hls.startLoad(targetTime);
            video.play().catch(() => {});
          });
        } else {
          // Baseline: legacy synchronous startLoad-before-seek & unbounded seek (no 3.5s seek-settle timeout)
          hls.startLoad(targetTime);
          video.currentTime = targetTime;
          video.play().catch(() => {});
        }
        publish();
      };

      const enterStallObserve = (atMs) => {
        if (r0EnteredAtMs === null) {
          r0EnteredAtMs = atMs;
          result.r0Count += 1;
          if (result.firstFrameMs !== null && stallStartMs === null) {
            stallStartMs = atMs;
          }
        }
      };

      hls = new Hls(hlsConfig);

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        video.play().catch(() => {});
      });

      hls.on(Hls.Events.FRAG_LOADING, () => {
        activeFragZeroBytes = true;
      });

      hls.on(Hls.Events.FRAG_LOAD_PROGRESS, (_evt, data) => {
        const loaded = data?.frag?.stats?.loaded || data?.stats?.loaded || 0;
        if (loaded > 0) {
          activeFragZeroBytes = false;
        }
      });

      hls.on(Hls.Events.FRAG_LOADED, (_evt, data) => {
        result.fragmentsLoaded += 1;
        activeFragZeroBytes = false;
        const stats = data?.frag?.stats || data?.stats;
        if (stats) {
          const loaded = stats.loaded || stats.total || 0;
          const loadMs = Math.max(
            1,
            (stats.loading?.end || 0) - (stats.loading?.start || 0)
          );
          if (loaded > 0 && loadMs > 0) {
            const sampleBps = (loaded * 8 * 1000) / loadMs;
            recentFragmentBitrateBps =
              recentFragmentBitrateBps === null
                ? sampleBps
                : recentFragmentBitrateBps * 0.4 + sampleBps * 0.6;
          }
        }
      });

      hls.on(Hls.Events.ERROR, (_evt, data) => {
        const at = nowMs();
        result.errors.push({
          type: data.type,
          details: data.details,
          fatal: Boolean(data.fatal),
          responseCode: data.response?.code || null,
          sn: data.frag?.sn ?? null,
          atMs: Number(at.toFixed(1)),
        });

        if (finished || result.r3Triggered) return;

        if (!data.fatal) {
          if (!isOptimized) {
            // Baseline: unfiltered non-fatal enters R0 immediately
            enterStallObserve(at);
          } else {
            // Optimized: filter benign non-fatal errors (bufferSeekOverHole, retries in progress)
            if (data.details === 'bufferStalledError') {
              const fwd = prod.getForwardBufferSeconds(video.currentTime, getRanges());
              if (fwd <= 0.35) {
                enterStallObserve(at);
              }
            }
          }
          return;
        }

        // Fatal HLS error
        const isSingleSegFatal =
          (data.details === 'fragLoadError' || data.details === 'fragLoadTimeOut') &&
          data.frag &&
          typeof data.frag.start === 'number' &&
          typeof data.frag.duration === 'number';

        if (!isOptimized) {
          // Baseline: immediate fatal -> R3
          triggerR3('fatal:' + data.details);
          return;
        }

        // Optimized: 1 silent R2 escape for mid-play single-segment fatal
        if (isSingleSegFatal && result.firstFrameMs !== null && result.r2Count < 1) {
          const badStart = data.frag.start;
          const escapeTarget = Number((data.frag.start + data.frag.duration + 0.05).toFixed(3));
          const fwd = prod.getForwardBufferSeconds(video.currentTime, getRanges());
          if (badStart > video.currentTime + 0.5 && fwd > 0.5) {
            // Deferred Prefetch R2 Escape: keep hls stopped while consuming healthy runway
            pendingDeferredR2 = { badStart, target: escapeTarget };
            hls.stopLoad();
          } else {
            executeR2Escape(escapeTarget);
          }
          return;
        }

        triggerR3('fatal:' + data.details);
      });

      video.addEventListener('playing', () => {
        const at = nowMs();
        if (result.firstFrameMs === null) {
          result.firstFrameMs = Number(at.toFixed(1));
          lastProgressAtMs = at;
          lastProgressTime = video.currentTime;
          r0EnteredAtMs = null;
          r1Attempts = 0;
          stallStartMs = null;
        }
        publish();
      });

      video.addEventListener('waiting', () => {
        const at = nowMs();
        if (pendingDeferredR2 && video.currentTime >= pendingDeferredR2.badStart - 0.6) {
          const target = pendingDeferredR2.target;
          pendingDeferredR2 = null;
          executeR2Escape(target);
          return;
        }
        if (result.firstFrameMs !== null) {
          enterStallObserve(at);
        }
      });

      hls.loadSource(src);
      hls.attachMedia(video);

      // Periodic tick (200ms): progress check, deferred R2 trigger, R0->R1->R2 ladder, production starvation gate
      const tickInterval = setInterval(() => {
        if (finished) {
          clearInterval(tickInterval);
          return;
        }

        const at = nowMs();
        const ct = video.currentTime || 0;
        const ranges = getRanges();
        const fwd = prod.getForwardBufferSeconds(ct, ranges);

        // Deferred prefetch-404 arrival trigger
        if (pendingDeferredR2 && ct >= pendingDeferredR2.badStart - 0.35) {
          const target = pendingDeferredR2.target;
          pendingDeferredR2 = null;
          executeR2Escape(target);
        }

        // Detect real forward playback progress
        if (ct > lastProgressTime + 0.08 && !video.seeking) {
          if (r2InFlight && result.r2TargetTime !== null && ct >= result.r2TargetTime + 0.05) {
            r2InFlight = false;
            if (r2SeekTimer) {
              clearTimeout(r2SeekTimer);
              r2SeekTimer = null;
            }
            if (stallStartMs !== null && result.stallToResumeMs === null) {
              result.stallToResumeMs = Number((at - stallStartMs).toFixed(1));
            }
          } else if (stallStartMs !== null && result.stallToResumeMs === null && r0EnteredAtMs !== null && !r2InFlight) {
            result.stallToResumeMs = Number((at - stallStartMs).toFixed(1));
          }

          lastProgressTime = ct;
          lastProgressAtMs = at;

          // End stall episode once sustained healthy progress resumes
          if (fwd > 0.5) {
            r0EnteredAtMs = null;
            r1Attempts = 0;
          }

          // Check R2 self-heal confirmation (>= 1.5s sustained playback past target)
          if (
            result.r2Count > 0 &&
            result.r2TargetTime !== null &&
            ct >= result.r2TargetTime + 1.5 &&
            !result.r3Triggered
          ) {
            result.r2SelfHealed = true;
            if (expectSelfHeal) {
              publish();
              clearInterval(tickInterval);
              finish(false);
              return;
            }
          }

          // Early exit for healthy profile after 2.2s clean playback
          if (profile === 'healthy' && ct >= 2.2 && at >= 2500) {
            publish();
            clearInterval(tickInterval);
            finish(false);
            return;
          }
        } else if (!video.paused) {
          // Stalled or startup-stalled (wait 5.5s during initial startup so slow 240kbps first segment can arrive)
          const stagnantMs = at - lastProgressAtMs;
          const thresholdMs = result.firstFrameMs === null ? 5500 : 500;
          if (stagnantMs >= thresholdMs && r0EnteredAtMs === null && !r2InFlight) {
            enterStallObserve(at);
          }
        }

        // Run R0 -> R1 -> R2 ladder on ongoing stall (if not in R2 seek)
        if (r0EnteredAtMs !== null && !r2InFlight && !result.r3Triggered) {
          const stalledFor = at - r0EnteredAtMs;
          if (stalledFor >= 2500) {
            const maxR1 = isOptimized ? 2 : 3;
            const targetR1Step = Math.floor((stalledFor - 2500) / 2500) + 1;
            if (targetR1Step > r1Attempts && r1Attempts < maxR1) {
              r1Attempts = targetR1Step;
              result.r1Count += 1;
              if (!isOptimized) {
                // Baseline: blind -1.5s R1 rewind + startLoad (aborts active retries, resets starvation, wastes bytes)
                if (ct > 0.2) {
                  const rewound = Math.max(0, ct - 1.5);
                  video.currentTime = rewound;
                  lastProgressTime = rewound;
                  starvationState = prod.createPlaybackStarvationState();
                }
                hls.startLoad();
                video.play().catch(() => {});
              } else {
                // Optimized: error-typed R1 on network/empty-buffer stall does NOT blind-rewind or abort active XHR
                video.play().catch(() => {});
              }
            } else if (
              stalledFor >= (result.firstFrameMs === null ? 3000 : 8000) &&
              result.r2Count < 1 &&
              !pendingDeferredR2
            ) {
              // R1 exhausted -> R2 forward escape (e.g. starvation-16kbps startup stall)
              const escapeTarget = Number((Math.max(ct, 0) + 2.05).toFixed(3));
              executeR2Escape(escapeTarget);
            }
          }
        }

        // Production samplePlaybackStarvation check (active once first frame played, or when not seeking)
        if (!result.r3Triggered && !r2InFlight && result.firstFrameMs !== null) {
          const sampleInput = {
            nowMs: at,
            currentTime: ct,
            playbackRate: video.playbackRate || 1,
            forwardBufferSeconds: fwd,
            paused: video.paused,
            seeking: video.seeking,
            ended: video.ended,
          };
          if (isOptimized) {
            sampleInput.throughputGate = {
              recentFragmentBitrateBps,
              videoBitrateBps,
              activeFragZeroBytes,
              r2AttemptedInEpisode: result.r2Count > 0,
            };
          }
          const sampleRes = prod.samplePlaybackStarvation(starvationState, sampleInput);
          starvationState = sampleRes.state;
          if (sampleRes.deferredByThroughputGate) {
            result.throughputGateDeferredCount += 1;
          }
          if (sampleRes.starved) {
            triggerR3('starvation:' + sampleRes.reason);
          }
        }

        publish();

        if (at >= maxDurationMs) {
          clearInterval(tickInterval);
          const isStuck =
            !result.r3Triggered &&
            (result.firstFrameMs === null ||
              at - lastProgressAtMs >= 3000 ||
              r2InFlight ||
              (expectR3 && !result.r3Triggered));
          finish(isStuck);
        }
      }, 200);
    })();
  </script>
</body>
</html>`;
}

function buildSuite2Html() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Suite 2 — ArtPlayer Switch & 20-Switch Stress Test</title>
  <script src="/__probe/hls.min.js"></script>
  <script src="/__probe/artplayer.js"></script>
  <script src="/__probe/prod-modules.js"></script>
</head>
<body>
  <div id="player" style="width: 320px; height: 180px;"></div>
  <pre id="out">initializing suite 2...</pre>
  <script>
    (async () => {
      const params = new URLSearchParams(location.search);
      const arm = params.get('arm') || 'optimized';
      const ep1Base = params.get('ep1');
      const ep2Base = params.get('ep2');
      const targetTime = Number(params.get('targetTime') || 14);
      const switchTrials = Number(params.get('switchTrials') || 3);
      const rapidCount = Number(params.get('rapidCount') || 20);
      const out = document.getElementById('out');
      const prod = window.__PROD_MODULES__;
      const isOptimized = arm === 'optimized';

      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const countArtListeners = (art) => {
        const map = art && art.e ? art.e : {};
        let total = 0;
        for (const key of Object.keys(map)) {
          if (Array.isArray(map[key])) total += map[key].length;
        }
        return total;
      };

      const prodHlsConfig = prod.buildHlsPlaybackConfig('desktop-hlsjs');
      let activeHls = null;

      function destroyActiveHls() {
        if (activeHls) {
          try {
            activeHls.destroy();
          } catch {}
          activeHls = null;
        }
      }

      function mountHls(video, url, startPosition) {
        destroyActiveHls();
        const cfg = isOptimized
          ? {
              enableWorker: true,
              lowLatencyMode: false,
              ...prodHlsConfig,
              ...(typeof startPosition === 'number' ? { startPosition } : {}),
            }
          : {
              enableWorker: true,
              lowLatencyMode: false,
              maxBufferLength: 30,
              maxBufferHole: 0.1,
            };
        const hls = new Hls(cfg);
        activeHls = hls;
        video.hls = hls;
        hls.loadSource(url);
        hls.attachMedia(video);
        return hls;
      }

      const art = new Artplayer({
        container: '#player',
        url: ep1Base + '?init=1',
        type: 'm3u8',
        muted: true,
        autoplay: false,
        customType: {
          m3u8(video, url) {
            mountHls(video, url, undefined);
          },
        },
      });

      const video = art.video;

      async function waitForPlaybackAt(minTime, timeoutMs = 8000) {
        const deadline = performance.now() + timeoutMs;
        let seenMin = false;
        let baselineTime = null;
        while (performance.now() < deadline) {
          if (!video.paused && !video.seeking && video.currentTime >= minTime) {
            if (!seenMin) {
              seenMin = true;
              baselineTime = video.currentTime;
            } else if (video.currentTime > baselineTime + 0.08) {
              return true;
            }
          }
          await sleep(25);
        }
        return false;
      }

      // Wait for initial playback
      await new Promise((resolve) => {
        if (video.readyState >= 2) return resolve();
        video.addEventListener('canplay', resolve, { once: true });
        setTimeout(resolve, 4000);
      });
      await video.play().catch(() => {});

      const switchMeasurements = [];

      // Part A: N switches with resume target (14.0s)
      for (let i = 0; i < switchTrials; i += 1) {
        const initTag = 'prep_' + arm + '_' + i;
        const switchTag = 'sw_' + arm + '_' + i;
        const prepUrl = ep1Base + '?tag=' + initTag;
        const nextUrl = ep2Base + '?tag=' + switchTag;

        // Position playback on ep1 at targetTime
        const prepHls = mountHls(video, prepUrl, targetTime);
        art.option.url = prepUrl;
        await new Promise((resolve) => {
          prepHls.once(Hls.Events.MANIFEST_PARSED, () => {
            video.play().catch(() => {});
            resolve();
          });
          setTimeout(resolve, 3000);
        });
        await waitForPlaybackAt(targetTime - 0.5, 5000);

        let spuriousPauses = 0;
        let zeroFlashed = false;
        let measuring = true;

        const onPause = () => {
          if (measuring) spuriousPauses += 1;
        };
        const checkFlash = () => {
          // Genuine 0:00 flash occurs when decoded/ready media (readyState >= 2)
          // presents or fires canplay/loadeddata/timeupdate at < 1.0s.
          if (measuring && video.readyState >= 2 && video.currentTime < 1.0) {
            zeroFlashed = true;
          }
        };

        video.addEventListener('pause', onPause);
        video.addEventListener('loadeddata', checkFlash);
        video.addEventListener('canplay', checkFlash);
        video.addEventListener('timeupdate', checkFlash);
        video.addEventListener('playing', checkFlash);

        let rafId = 0;
        const rafCheck = () => {
          if (!measuring) return;
          checkFlash();
          rafId = requestAnimationFrame(rafCheck);
        };
        rafId = requestAnimationFrame(rafCheck);

        const tStart = performance.now();

        if (!isOptimized) {
          // Legacy: art.switch = nextUrl (artplayer resets currentTime=0, pauses, loads seg000),
          // then app restores targetTime after canplay
          const restoreOnReady = () => {
            checkFlash();
            video.currentTime = targetTime;
          };
          video.addEventListener('canplay', restoreOnReady, { once: true });
          art.switch = nextUrl;
        } else {
          // Controlled Direct Hls Switch with startPosition
          art.option.url = nextUrl;
          const hls = mountHls(video, nextUrl, targetTime);
          hls.once(Hls.Events.MANIFEST_PARSED, () => {
            video.play().catch(() => {});
          });
        }

        const reachedTarget = await waitForPlaybackAt(targetTime - 0.5, 8000);
        const latencyMs = Number((performance.now() - tStart).toFixed(1));
        measuring = false;
        cancelAnimationFrame(rafId);

        video.removeEventListener('pause', onPause);
        video.removeEventListener('loadeddata', checkFlash);
        video.removeEventListener('canplay', checkFlash);
        video.removeEventListener('timeupdate', checkFlash);
        video.removeEventListener('playing', checkFlash);

        switchMeasurements.push({
          trial: i + 1,
          switchTag,
          reachedTarget,
          switchToTargetMs: latencyMs,
          zeroFlashed,
          spuriousPauses,
        });
      }

      // Part B: Pause -> Switch autoplay (ADR 0009)
      art.pause();
      await sleep(150);
      const wasPausedBeforeSwitch = video.paused;
      const pauseSwitchUrl = ep1Base + '?tag=pause_sw_' + arm;
      if (!isOptimized) {
        art.switch = pauseSwitchUrl;
      } else {
        art.option.url = pauseSwitchUrl;
        const hls = mountHls(video, pauseSwitchUrl, 0);
        hls.once(Hls.Events.MANIFEST_PARSED, () => {
          video.play().catch(() => {});
        });
      }
      const pauseSwitchAutoplayed = await waitForPlaybackAt(0.25, 2200);
      const pauseSwitchPausedAfter = video.paused;

      // Part C: 20-rapid-switch stress test -> art.e listener delta
      // Use manifest-delay (300ms) so switches are genuinely in-flight when superseded
      const delayedBase1 = ep1Base.replace('/hls/healthy/', '/hls/manifest-delay/');
      const delayedBase2 = ep2Base.replace('/hls/healthy/', '/hls/manifest-delay/');
      await sleep(250);
      const listenersBefore = countArtListeners(art);
      const listenerBreakdownBefore = Object.fromEntries(
        Object.entries(art.e || {}).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0])
      );

      let peakListeners = listenersBefore;
      for (let i = 0; i < rapidCount; i += 1) {
        const base = i % 2 === 0 ? delayedBase1 : delayedBase2;
        const rapidUrl = base + '?delayMs=300&rapid=' + arm + '_' + i;
        if (!isOptimized) {
          art.switch = rapidUrl;
        } else {
          art.option.url = rapidUrl;
          const hls = mountHls(video, rapidUrl, 0);
          hls.once(Hls.Events.MANIFEST_PARSED, () => {
            video.play().catch(() => {});
          });
        }
        const cur = countArtListeners(art);
        if (cur > peakListeners) peakListeners = cur;
        await sleep(35);
      }

      const listenersImmediateAfter = countArtListeners(art);
      await waitForPlaybackAt(0.2, 4000);
      await sleep(300);

      const listenersAfter = countArtListeners(art);
      const listenerBreakdownAfter = Object.fromEntries(
        Object.entries(art.e || {}).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0])
      );

      const result = {
        arm,
        artplayerVersion: Artplayer.version || '5.4.0',
        hlsVersion: Hls.version || null,
        switchMeasurements,
        pauseSwitch: {
          wasPausedBeforeSwitch,
          autoplayed: pauseSwitchAutoplayed,
          pausedAfter: pauseSwitchPausedAfter,
        },
        rapidSwitchStress: {
          rapidCount,
          listenersBefore,
          listenersImmediateAfter,
          peakListeners,
          listenersAfter,
          peakListenerDelta: peakListeners - listenersBefore,
          listenerDelta: listenersImmediateAfter - listenersBefore,
          settledListenerDelta: listenersAfter - listenersBefore,
          listenerBreakdownBefore,
          listenerBreakdownAfter,
        },
        done: true,
      };

      window.__SUITE2_RESULT__ = result;
      out.textContent = JSON.stringify(result, null, 2);

      destroyActiveHls();
      try { art.destroy(false); } catch {}
    })();
  </script>
</body>
</html>`;
}

function buildSuite3Html() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Suite 3 — Probe Contention under CDP Throttling</title>
  <script src="/__probe/hls.min.js"></script>
  <script src="/__probe/prod-modules.js"></script>
</head>
<body>
  <video id="v" muted playsinline autoplay width="320" height="180"></video>
  <pre id="out">initializing suite 3...</pre>
  <script>
    (async () => {
      const params = new URLSearchParams(location.search);
      const arm = params.get('arm') || 'optimized';
      const fgSrc = params.get('src');
      const bgBytes = Number(params.get('bgBytes') || 262144);
      const startupProbes = Number(params.get('startupProbes') || 6);
      const seekProbes = Number(params.get('seekProbes') || 4);
      const seekTarget = Number(params.get('seekTarget') || 18);
      const runTag = params.get('runTag') || 'r0';

      const video = document.getElementById('v');
      const out = document.getElementById('out');
      const prod = window.__PROD_MODULES__;
      const isOptimized = arm === 'optimized';
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

      let activeWindow = null; // 'startup' | 'seeking' | null
      let nonFgBytesDuringStartup = 0;
      let nonFgBytesDuringSeek = 0;
      let totalBgBytesCompleted = 0;
      let bgCompletedCount = 0;
      let bgAbortedCount = 0;
      let bgPreemptedRequeuedAttempts = 0;

      async function fetchBgPayload(probeId, signal) {
        const url =
          '/__probe/bg-payload?bytes=' +
          bgBytes +
          '&id=' +
          encodeURIComponent(runTag + '_' + probeId) +
          '&ts=' +
          Date.now();
        try {
          const res = await fetch(url, { signal, cache: 'no-store' });
          if (!res.body) {
            const buf = await res.arrayBuffer();
            if (activeWindow === 'startup') nonFgBytesDuringStartup += buf.byteLength;
            if (activeWindow === 'seeking') nonFgBytesDuringSeek += buf.byteLength;
            totalBgBytesCompleted += buf.byteLength;
            bgCompletedCount += 1;
            return buf.byteLength;
          }
          const reader = res.body.getReader();
          let bytes = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const len = value ? value.byteLength : 0;
            bytes += len;
            if (activeWindow === 'startup') nonFgBytesDuringStartup += len;
            if (activeWindow === 'seeking') nonFgBytesDuringSeek += len;
          }
          totalBgBytesCompleted += bytes;
          bgCompletedCount += 1;
          return bytes;
        } catch (err) {
          if (err && err.name === 'AbortError') {
            bgAbortedCount += 1;
            throw err;
          }
          throw err;
        }
      }

      const coordinator = isOptimized
        ? prod.createPlaybackProbeCoordinator({
            maxBackgroundConcurrency: 1,
            resumeSettleMs: 120,
          })
        : null;

      const prodHlsConfig = prod.buildHlsPlaybackConfig('desktop-hlsjs');
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        ...prodHlsConfig,
      });

      const bgPromises = [];

      // --- Phase 1: Startup Critical Window ---
      activeWindow = 'startup';
      const startupT0 = performance.now();
      const releaseStartup = coordinator
        ? coordinator.enterCriticalWindow('startup')
        : null;

      for (let i = 0; i < startupProbes; i += 1) {
        if (coordinator) {
          bgPromises.push(
            coordinator
              .scheduleBackground(
                (ctx) => {
                  bgPreemptedRequeuedAttempts += 1;
                  return fetchBgPayload('startup_' + i, ctx.signal);
                },
                { id: 'startup-' + i, requeueOnPreempt: true }
              )
              .catch(() => 0)
          );
        } else {
          bgPromises.push(fetchBgPayload('startup_' + i).catch(() => 0));
        }
      }

      const firstFramePromise = new Promise((resolve) => {
        const onAdvance = () => {
          if (video.currentTime > 0.05) {
            video.removeEventListener('timeupdate', onAdvance);
            resolve(performance.now() - startupT0);
          }
        };
        video.addEventListener('timeupdate', onAdvance);
        setTimeout(() => {
          video.removeEventListener('timeupdate', onAdvance);
          resolve(performance.now() - startupT0);
        }, 15000);
      });

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        video.play().catch(() => {});
      });
      hls.loadSource(fgSrc);
      hls.attachMedia(video);

      const fgTtffMs = Number((await firstFramePromise).toFixed(1));
      activeWindow = null;
      if (releaseStartup) releaseStartup();

      // Let background probes actively run in the pipe before seeking
      await sleep(700);

      // --- Phase 2: Seek Critical Window ---
      activeWindow = 'seeking';
      const seekT0 = performance.now();
      const releaseSeek = coordinator
        ? coordinator.enterCriticalWindow('seeking')
        : null;

      for (let i = 0; i < seekProbes; i += 1) {
        if (coordinator) {
          bgPromises.push(
            coordinator
              .scheduleBackground(
                (ctx) => {
                  bgPreemptedRequeuedAttempts += 1;
                  return fetchBgPayload('seek_' + i, ctx.signal);
                },
                { id: 'seek-' + i, requeueOnPreempt: true }
              )
              .catch(() => 0)
          );
        } else {
          bgPromises.push(fetchBgPayload('seek_' + i).catch(() => 0));
        }
      }

      const seekFramePromise = new Promise((resolve) => {
        let seekedSeen = false;
        let baselineAfterSeek = null;
        const onSeeked = () => {
          seekedSeen = true;
          baselineAfterSeek = video.currentTime;
        };
        const onTimeUpdate = () => {
          if (
            seekedSeen &&
            !video.seeking &&
            video.currentTime >= seekTarget - 0.5 &&
            video.currentTime > (baselineAfterSeek ?? seekTarget - 0.5) + 0.05
          ) {
            cleanup();
            resolve(performance.now() - seekT0);
          }
        };
        const timer = setTimeout(() => {
          cleanup();
          resolve(performance.now() - seekT0);
        }, 15000);
        function cleanup() {
          clearTimeout(timer);
          video.removeEventListener('seeked', onSeeked);
          video.removeEventListener('timeupdate', onTimeUpdate);
        }
        video.addEventListener('seeked', onSeeked);
        video.addEventListener('timeupdate', onTimeUpdate);
      });

      video.currentTime = seekTarget;
      const seekToFrameMs = Number((await seekFramePromise).toFixed(1));
      activeWindow = null;
      if (releaseSeek) releaseSeek();

      // Verify queued background probes resume & complete after critical windows close
      await Promise.race([
        Promise.all(bgPromises),
        sleep(2500),
      ]);

      const postWindowSnap = coordinator ? coordinator.getSnapshot() : null;
      if (coordinator) {
        coordinator.abortAll('suite3-trial-done');
      }

      const result = {
        arm,
        fgTtffMs,
        seekToFrameMs,
        nonFgBytesDuringStartup,
        nonFgBytesDuringSeek,
        totalNonFgBytesDuringCritical:
          nonFgBytesDuringStartup + nonFgBytesDuringSeek,
        bgCompletedCount,
        bgAbortedCount,
        bgPreemptedRequeuedAttempts,
        totalBgBytesCompleted,
        postWindowSnapshot: postWindowSnap,
        done: true,
      };

      window.__SUITE3_RESULT__ = result;
      out.textContent = JSON.stringify(result, null, 2);

      try { hls.destroy(); } catch {}
    })();
  </script>
</body>
</html>`;
}

export function createPlaybackHarnessServer(options = {}) {
  const fixturesDir = options.fixturesDir || DEFAULT_FIXTURES_DIR;
  const host = options.host || '127.0.0.1';
  const port = options.port ?? 0;

  let profileConfig = structuredClone(DEFAULT_PROFILE_CONFIG);
  let requestLog = [];
  let requestSeq = 0;
  let historySeq = 1;
  const historyStore = new Map();

  function resetState() {
    profileConfig = structuredClone(DEFAULT_PROFILE_CONFIG);
    requestLog = [];
    requestSeq = 0;
    historySeq = 1;
    historyStore.clear();
    historyStore.set('default', {
      key: 'default',
      episodeIndex: 0,
      currentTime: 120,
      version: 1,
      updatedAtMs: Date.now() - 60_000,
      source: 'seeded-stale',
    });
  }
  resetState();

  function recordRequest(entry) {
    requestLog.push(entry);
    if (requestLog.length > 5000) {
      requestLog.shift();
    }
  }

  function getBaseUrl(req) {
    const addr = server.address();
    if (addr && typeof addr === 'object') {
      return `http://${host}:${addr.port}`;
    }
    return `http://${req.headers.host || `${host}:${port}`}`;
  }

  function buildCatalog(baseUrl) {
    return {
      duplicateUrl: [
        {
          id: '1',
          source: 'dup-a',
          source_name: 'Duplicate Failing A',
          title: 'Harness Fixture Title',
          year: '2026',
          poster: '',
          episodes: [
            `${baseUrl}/hls/shared-failing/ep1/index.m3u8`,
            `${baseUrl}/hls/shared-failing/ep2/index.m3u8`,
          ],
        },
        {
          id: '2',
          source: 'dup-b',
          source_name: 'Duplicate Failing B (same media URL)',
          title: 'Harness Fixture Title',
          year: '2026',
          poster: '',
          episodes: [
            `${baseUrl}/hls/shared-failing/ep1/index.m3u8`,
            `${baseUrl}/hls/shared-failing/ep2/index.m3u8`,
          ],
        },
        {
          id: '3',
          source: 'healthy-c',
          source_name: 'Healthy Control C',
          title: 'Harness Fixture Title',
          year: '2026',
          poster: '',
          episodes: [
            `${baseUrl}/hls/healthy/ep1/index.m3u8`,
            `${baseUrl}/hls/healthy/ep2/index.m3u8`,
          ],
        },
      ],
      profiles: {
        healthy: {
          ep1: `${baseUrl}/hls/healthy/ep1/index.m3u8`,
          ep2: `${baseUrl}/hls/healthy/ep2/index.m3u8`,
          ep500: `${baseUrl}/hls/healthy/ep500/index.m3u8`,
        },
        manifestDelay1500: `${baseUrl}/hls/manifest-delay/ep1/index.m3u8?delayMs=1500`,
        manifestDelay4000: `${baseUrl}/hls/manifest-delay/ep1/index.m3u8?delayMs=4000`,
        singleBadSegment404: `${baseUrl}/hls/single-bad-segment/ep1/index.m3u8?seg=3&mode=404`,
        singleBadSegmentCorrupt: `${baseUrl}/hls/single-bad-segment/ep1/index.m3u8?seg=3&mode=corrupt`,
        singleBadSegmentTruncated: `${baseUrl}/hls/single-bad-segment/ep1/index.m3u8?seg=3&mode=truncated`,
        prefetch404: `${baseUrl}/hls/prefetch-404/ep1/index.m3u8?seg=6`,
        hungSegment15s: `${baseUrl}/hls/hung-segment/ep1/index.m3u8?seg=3&hangMs=15000`,
        starvation16kbps: `${baseUrl}/hls/starvation/ep1/index.m3u8?kbps=16&chunkMs=100`,
        starvation240kbps: `${baseUrl}/hls/starvation/ep500/index.m3u8?kbps=240&chunkMs=50`,
        starvation: `${baseUrl}/hls/starvation/ep1/index.m3u8?kbps=12`,
        adDiscontinuity: `${baseUrl}/hls/ad-discontinuity/ep1/index.m3u8?adStartSeg=3`,
        outOfOrderHistory: `${baseUrl}/api/history?key=default`,
      },
    };
  }

  async function serveThrottledBuffer(
    req,
    res,
    buffer,
    kbps,
    chunkMs,
    headers
  ) {
    const bytesPerSec = Math.max(256, Math.floor((kbps * 1000) / 8));
    const chunkSize = Math.max(256, Math.floor((bytesPerSec * chunkMs) / 1000));
    setCors(res);
    res.writeHead(200, {
      'Content-Type': 'video/mp2t',
      'Content-Length': String(buffer.length),
      ...headers,
    });
    let offset = 0;
    let aborted = false;
    const markAborted = () => {
      aborted = true;
    };
    req.on('close', markAborted);
    res.on('close', markAborted);
    while (offset < buffer.length && !aborted) {
      const end = Math.min(offset + chunkSize, buffer.length);
      const chunk = buffer.subarray(offset, end);
      res.write(chunk);
      offset = end;
      if (offset < buffer.length && !aborted) {
        await sleep(chunkMs);
      }
    }
    if (!aborted) {
      res.end();
    }
    return { bytesWritten: offset, aborted };
  }

  const server = http.createServer(async (req, res) => {
    const reqId = ++requestSeq;
    const arrivedAtMs = performance.now();
    const url = new URL(req.url || '/', getBaseUrl(req));
    const pathname = url.pathname;

    if (req.method === 'OPTIONS') {
      setCors(res);
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      // --- Control API ---
      if (pathname === '/__control/status' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          fixturesDir,
          profileConfig,
          requestCount: requestLog.length,
          historyKeys: Array.from(historyStore.keys()),
        });
      }

      if (pathname === '/__control/catalog' && req.method === 'GET') {
        return sendJson(res, 200, buildCatalog(getBaseUrl(req)));
      }

      if (pathname === '/__control/requests' && req.method === 'GET') {
        return sendJson(res, 200, { requests: requestLog });
      }

      if (pathname === '/__control/reset' && req.method === 'POST') {
        resetState();
        return sendJson(res, 200, { ok: true, profileConfig });
      }

      if (pathname === '/__control/profile' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.profile || typeof body.profile !== 'string') {
          return sendJson(res, 400, { error: 'profile string required' });
        }
        profileConfig[body.profile] = {
          ...(profileConfig[body.profile] || {}),
          ...(body.config || {}),
        };
        return sendJson(res, 200, {
          ok: true,
          profile: body.profile,
          config: profileConfig[body.profile],
        });
      }

      if (pathname === '/__control/ad-metadata' && req.method === 'GET') {
        const ep = url.searchParams.get('episode') || 'ep1';
        const adStartSeg = Number(
          url.searchParams.get('adStartSeg') ??
            profileConfig['ad-discontinuity'].adStartSeg
        );
        const epText = fs.readFileSync(
          path.join(fixturesDir, ep, 'index.m3u8'),
          'utf8'
        );
        const adText = fs.readFileSync(
          path.join(fixturesDir, 'ad', 'index.m3u8'),
          'utf8'
        );
        const built = buildAdDiscontinuityPlaylist(
          epText,
          adText,
          adStartSeg,
          ''
        );
        return sendJson(res, 200, { episode: ep, ...built.adRange });
      }

      // --- Offline Browser Probe Assets ---
      if (pathname === '/__probe/index.html') {
        setCors(res);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(buildProbeHtml());
        return;
      }

      if (pathname === '/__probe/suite1.html') {
        setCors(res);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(buildSuite1Html());
        return;
      }

      if (pathname === '/__probe/suite2.html') {
        setCors(res);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(buildSuite2Html());
        return;
      }

      if (pathname === '/__probe/suite3.html') {
        setCors(res);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(buildSuite3Html());
        return;
      }

      if (pathname === '/__probe/hls.min.js') {
        const hlsPath = resolvePackageFile('hls.js/dist/hls.min.js');
        setCors(res);
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
        });
        res.end(fs.readFileSync(hlsPath));
        return;
      }

      if (pathname === '/__probe/artplayer.js') {
        const artPath = resolvePackageFile('artplayer/dist/artplayer.js');
        setCors(res);
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
        });
        res.end(fs.readFileSync(artPath));
        return;
      }

      if (pathname === '/__probe/prod-modules.js') {
        setCors(res);
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
        });
        res.end(buildProdModulesBrowserBundle());
        return;
      }

      if (pathname === '/__probe/bg-payload') {
        const totalBytes = Math.min(
          BG_PAYLOAD_POOL.length,
          Math.max(1024, Number(url.searchParams.get('bytes') || 262144))
        );
        const chunkBytes = Math.max(
          4096,
          Number(url.searchParams.get('chunkBytes') || 16384)
        );
        const probeId = url.searchParams.get('id') || `bg-${reqId}`;
        setCors(res);
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(totalBytes),
          'X-Harness-Profile': 'bg-probe',
        });
        let offset = 0;
        let aborted = false;
        const markAborted = () => {
          aborted = true;
        };
        req.on('close', markAborted);
        res.on('close', markAborted);

        while (offset < totalBytes && !aborted) {
          const end = Math.min(offset + chunkBytes, totalBytes);
          const ok = res.write(BG_PAYLOAD_POOL.subarray(offset, end));
          offset = end;
          if (!ok && !aborted) {
            await new Promise((resolve) => {
              const onDone = () => {
                res.off('drain', onDone);
                res.off('close', onDone);
                resolve();
              };
              res.once('drain', onDone);
              res.once('close', onDone);
            });
          }
        }
        if (!aborted) {
          res.end();
        }
        recordRequest({
          reqId,
          method: req.method,
          pathname,
          query: url.search,
          profile: 'bg-probe',
          probeId,
          statusCode: aborted ? 499 : 200,
          bytes: offset,
          aborted,
          elapsedMs: Number((performance.now() - arrivedAtMs).toFixed(1)),
        });
        return;
      }

      // --- Out-of-order History Mock/Proxy Endpoint ---
      if (pathname === '/api/history') {
        const key = url.searchParams.get('key') || 'default';
        const cfg = profileConfig['out-of-order-history'];

        if (req.method === 'GET') {
          const delayMs = Number(
            url.searchParams.get('delayMs') ?? cfg.getDelayMs
          );
          // Capture snapshot AT ARRIVAL so a concurrent POST overtakes it!
          const snapshot = structuredClone(
            historyStore.get(key) || {
              key,
              episodeIndex: 0,
              currentTime: 0,
              version: 0,
              updatedAtMs: 0,
              source: 'empty',
            }
          );
          if (delayMs > 0) await sleep(delayMs);
          const latest = historyStore.get(key);
          const isStale = Boolean(latest && latest.version > snapshot.version);
          const completedAtMs = performance.now();
          recordRequest({
            reqId,
            method: 'GET',
            pathname,
            profile: 'out-of-order-history',
            snapshotVersion: snapshot.version,
            latestVersionAtResponse: latest?.version ?? snapshot.version,
            stale: isStale,
            elapsedMs: Number((completedAtMs - arrivedAtMs).toFixed(1)),
          });
          return sendJson(
            res,
            200,
            {
              ...snapshot,
              _meta: {
                reqId,
                stale: isStale,
                latestVersionAtResponse: latest?.version ?? snapshot.version,
                delayMs,
              },
            },
            {
              'X-Harness-Profile': 'out-of-order-history',
              'X-History-Snapshot-Version': String(snapshot.version),
              'X-History-Latest-Version': String(
                latest?.version ?? snapshot.version
              ),
              'X-History-Stale': String(isStale),
            }
          );
        }

        if (req.method === 'POST') {
          const body = await readJsonBody(req);
          const targetKey = body.key || key;
          const delayMs = Number(
            url.searchParams.get('delayMs') ?? body.delayMs ?? cfg.postDelayMs
          );
          if (delayMs > 0) await sleep(delayMs);
          const nextVersion = ++historySeq;
          const record = {
            key: targetKey,
            episodeIndex:
              typeof body.episodeIndex === 'number' ? body.episodeIndex : 0,
            currentTime:
              typeof body.currentTime === 'number' ? body.currentTime : 0,
            version: nextVersion,
            updatedAtMs: Date.now(),
            source: body.source || 'client-post',
          };
          historyStore.set(targetKey, record);
          const completedAtMs = performance.now();
          recordRequest({
            reqId,
            method: 'POST',
            pathname,
            profile: 'out-of-order-history',
            committedVersion: nextVersion,
            currentTime: record.currentTime,
            elapsedMs: Number((completedAtMs - arrivedAtMs).toFixed(1)),
          });
          return sendJson(
            res,
            200,
            { ok: true, record },
            {
              'X-Harness-Profile': 'out-of-order-history',
              'X-History-Snapshot-Version': String(nextVersion),
              'X-History-Latest-Version': String(nextVersion),
              'X-History-Stale': 'false',
            }
          );
        }
      }

      // --- HLS Fault-Injection Routes: /hls/<profile>/<episode>/<file> ---
      const hlsMatch =
        /^\/hls\/([a-z0-9-]+)\/(ep[12]|ep500|ad)\/([a-z0-9_.-]+)$/.exec(
          pathname
        );
      if (hlsMatch) {
        const [, profile, episode, filename] = hlsMatch;
        const querySuffix = url.search || '';

        if (profile === 'shared-failing') {
          const cfg = profileConfig['shared-failing'];
          const delayMs = Number(
            url.searchParams.get('delayMs') ?? cfg.delayMs
          );
          const statusCode = Number(
            url.searchParams.get('statusCode') ?? cfg.statusCode
          );
          if (delayMs > 0) await sleep(delayMs);
          recordRequest({
            reqId,
            method: req.method,
            pathname,
            query: url.search,
            profile,
            statusCode,
            fault: `http-${statusCode}`,
            elapsedMs: Number((performance.now() - arrivedAtMs).toFixed(1)),
          });
          setCors(res);
          res.writeHead(statusCode, {
            'Content-Type': 'text/plain; charset=utf-8',
            'X-Harness-Profile': profile,
            'X-Harness-Fault': `http-${statusCode}`,
          });
          res.end(`Injected shared-failing fault (${statusCode})`);
          return;
        }

        // Playlist (.m3u8)
        if (filename === 'index.m3u8') {
          const playlistPath = path.join(fixturesDir, episode, 'index.m3u8');
          if (!fs.existsSync(playlistPath)) {
            return sendJson(res, 404, { error: `missing fixture ${episode}` });
          }
          let playlistText = fs.readFileSync(playlistPath, 'utf8');
          const extraHeaders = { 'X-Harness-Profile': profile };
          let fault = 'none';

          if (profile === 'manifest-delay') {
            const delayMs = Number(
              url.searchParams.get('delayMs') ??
                profileConfig['manifest-delay'].delayMs
            );
            fault = `manifest-delay:${delayMs}ms`;
            extraHeaders['X-Harness-Fault'] = fault;
            if (delayMs > 0) await sleep(delayMs);
          }

          if (profile === 'ad-discontinuity') {
            const adStartSeg = Number(
              url.searchParams.get('adStartSeg') ??
                profileConfig['ad-discontinuity'].adStartSeg
            );
            const adText = fs.readFileSync(
              path.join(fixturesDir, 'ad', 'index.m3u8'),
              'utf8'
            );
            const built = buildAdDiscontinuityPlaylist(
              playlistText,
              adText,
              adStartSeg,
              querySuffix
            );
            playlistText = built.playlist;
            fault = `ad-discontinuity:${built.adRange.startTimeSeconds}-${built.adRange.endTimeSeconds}s`;
            extraHeaders['X-Harness-Fault'] = fault;
            extraHeaders[
              'X-Harness-Ad-Range'
            ] = `${built.adRange.startTimeSeconds}-${built.adRange.endTimeSeconds}`;
          } else {
            playlistText = rewritePlaylistQuery(playlistText, querySuffix);
          }

          recordRequest({
            reqId,
            method: req.method,
            pathname,
            query: url.search,
            profile,
            statusCode: 200,
            bytes: Buffer.byteLength(playlistText, 'utf8'),
            fault,
            elapsedMs: Number((performance.now() - arrivedAtMs).toFixed(1)),
          });
          setCors(res);
          res.writeHead(200, {
            'Content-Type': 'application/vnd.apple.mpegurl',
            ...extraHeaders,
          });
          res.end(playlistText);
          return;
        }

        // Media Segment (.ts) — support ad###.ts inside ad-discontinuity episode route
        if (filename.endsWith('.ts')) {
          const isAdSeg = filename.startsWith('ad');
          const segPath = path.join(
            fixturesDir,
            isAdSeg ? 'ad' : episode,
            filename
          );
          if (!fs.existsSync(segPath)) {
            return sendJson(res, 404, {
              error: `segment not found: ${filename}`,
            });
          }

          const segBuffer = fs.readFileSync(segPath);
          const segIndexMatch = /(\d+)\.ts$/.exec(filename);
          const segIndex = segIndexMatch ? Number(segIndexMatch[1]) : -1;

          // hung-segment: 0-byte TTFB hang on target segment (default seg 3, 15000ms)
          if (profile === 'hung-segment' && !isAdSeg) {
            const targetSeg = Number(
              url.searchParams.get('seg') ?? profileConfig['hung-segment'].seg
            );
            const hangMs = Number(
              url.searchParams.get('hangMs') ??
                profileConfig['hung-segment'].hangMs
            );
            if (segIndex === targetSeg) {
              const fault = `hung-segment:seg=${targetSeg}:hangMs=${hangMs}`;
              let aborted = false;
              await new Promise((resolve) => {
                const timer = setTimeout(resolve, hangMs);
                const onClose = () => {
                  aborted = true;
                  clearTimeout(timer);
                  resolve();
                };
                req.once('close', onClose);
                res.once('close', onClose);
              });
              recordRequest({
                reqId,
                method: req.method,
                pathname,
                query: url.search,
                profile,
                segIndex,
                statusCode: aborted ? 499 : 200,
                bytes: aborted ? 0 : segBuffer.length,
                aborted,
                fault,
                elapsedMs: Number((performance.now() - arrivedAtMs).toFixed(1)),
              });
              if (aborted || res.writableEnded || res.destroyed) {
                return;
              }
              setCors(res);
              res.writeHead(200, {
                'Content-Type': 'video/mp2t',
                'Content-Length': String(segBuffer.length),
                'X-Harness-Profile': profile,
                'X-Harness-Fault': fault,
              });
              res.end(segBuffer);
              return;
            }
          }

          // prefetch-404: seg 6 returns 404 while seg 0–5 buffer cleanly
          if (profile === 'prefetch-404' && !isAdSeg) {
            const targetSeg = Number(
              url.searchParams.get('seg') ?? profileConfig['prefetch-404'].seg
            );
            if (segIndex === targetSeg) {
              const fault = `prefetch-404:seg=${targetSeg}`;
              recordRequest({
                reqId,
                method: req.method,
                pathname,
                query: url.search,
                profile,
                segIndex,
                statusCode: 404,
                bytes: 0,
                fault,
                elapsedMs: Number((performance.now() - arrivedAtMs).toFixed(1)),
              });
              setCors(res);
              res.writeHead(404, {
                'Content-Type': 'text/plain; charset=utf-8',
                'X-Harness-Profile': profile,
                'X-Harness-Fault': fault,
              });
              res.end(`Injected prefetch 404 for segment ${targetSeg}`);
              return;
            }
          }

          if (profile === 'single-bad-segment' && !isAdSeg) {
            const targetSeg = Number(
              url.searchParams.get('seg') ??
                profileConfig['single-bad-segment'].seg
            );
            const mode =
              url.searchParams.get('mode') ??
              profileConfig['single-bad-segment'].mode;

            if (segIndex === targetSeg) {
              const fault = `single-bad-segment:seg=${targetSeg}:mode=${mode}`;
              recordRequest({
                reqId,
                method: req.method,
                pathname,
                query: url.search,
                profile,
                segIndex,
                statusCode: mode === '404' ? 404 : 200,
                bytes: mode === '404' ? 0 : segBuffer.length,
                fault,
                elapsedMs: Number((performance.now() - arrivedAtMs).toFixed(1)),
              });
              setCors(res);
              if (mode === '404') {
                res.writeHead(404, {
                  'Content-Type': 'text/plain; charset=utf-8',
                  'X-Harness-Profile': profile,
                  'X-Harness-Fault': fault,
                });
                res.end(`Injected 404 for segment ${targetSeg}`);
                return;
              }
              if (mode === 'truncated') {
                const truncated = segBuffer.subarray(
                  0,
                  Math.min(512, Math.floor(segBuffer.length / 8))
                );
                res.writeHead(200, {
                  'Content-Type': 'video/mp2t',
                  'Content-Length': String(truncated.length),
                  'X-Harness-Profile': profile,
                  'X-Harness-Fault': fault,
                });
                res.end(truncated);
                return;
              }
              if (mode === 'corrupt') {
                const corrupt = Buffer.alloc(
                  Math.min(4096, segBuffer.length),
                  0x5a
                ); // 0x5a != MPEG-TS sync byte 0x47
                res.writeHead(200, {
                  'Content-Type': 'video/mp2t',
                  'Content-Length': String(corrupt.length),
                  'X-Harness-Profile': profile,
                  'X-Harness-Fault': fault,
                });
                res.end(corrupt);
                return;
              }
            }
          }

          if (profile === 'starvation') {
            const kbps = Number(
              url.searchParams.get('kbps') ?? profileConfig.starvation.kbps
            );
            const chunkMs = Number(
              url.searchParams.get('chunkMs') ??
                profileConfig.starvation.chunkMs
            );
            const fault = `starvation:${kbps}kbps`;
            const { bytesWritten, aborted } = await serveThrottledBuffer(
              req,
              res,
              segBuffer,
              kbps,
              chunkMs,
              {
                'X-Harness-Profile': profile,
                'X-Harness-Fault': fault,
              }
            );
            recordRequest({
              reqId,
              method: req.method,
              pathname,
              query: url.search,
              profile,
              segIndex,
              statusCode: aborted ? 499 : 200,
              bytes: bytesWritten,
              aborted,
              fault,
              elapsedMs: Number((performance.now() - arrivedAtMs).toFixed(1)),
            });
            return;
          }

          recordRequest({
            reqId,
            method: req.method,
            pathname,
            query: url.search,
            profile,
            segIndex,
            statusCode: 200,
            bytes: segBuffer.length,
            fault: 'none',
            elapsedMs: Number((performance.now() - arrivedAtMs).toFixed(1)),
          });
          setCors(res);
          res.writeHead(200, {
            'Content-Type': 'video/mp2t',
            'Content-Length': String(segBuffer.length),
            'X-Harness-Profile': profile,
            'X-Harness-Fault': 'none',
          });
          res.end(segBuffer);
          return;
        }
      }

      sendJson(res, 404, { error: `Unknown route: ${pathname}` });
    } catch (err) {
      sendJson(res, 500, { error: String(err) });
    }
  });

  return {
    server,
    async start() {
      ensureFixtures({ outDir: fixturesDir });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      const addr = server.address();
      const baseUrl = `http://${host}:${addr.port}`;
      return { baseUrl, port: addr.port, host, fixturesDir };
    },
    async stop() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
    getRequestLog() {
      return requestLog;
    },
    clearRequestLog() {
      requestLog = [];
    },
  };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const args = process.argv.slice(2);
  const portIdx = args.indexOf('--port');
  const port = portIdx >= 0 ? Number(args[portIdx + 1]) : 4321;
  const dirIdx = args.indexOf('--fixtures-dir');
  const fixturesDir = dirIdx >= 0 ? args[dirIdx + 1] : DEFAULT_FIXTURES_DIR;

  const harness = createPlaybackHarnessServer({ port, fixturesDir });
  const info = await harness.start();
  process.stdout.write(
    `${JSON.stringify(
      {
        status: 'listening',
        ...info,
        catalogUrl: `${info.baseUrl}/__control/catalog`,
        probeUrl: `${info.baseUrl}/__probe/index.html`,
      },
      null,
      2
    )}\n`
  );
}
