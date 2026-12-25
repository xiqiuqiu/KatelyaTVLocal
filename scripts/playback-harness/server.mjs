#!/usr/bin/env node
/**
 * Deterministic Local Real-HLS Fault-Injection Server for KatelyaTVLocal.
 *
 * Serves real ffmpeg-generated HLS streams with programmable fault profiles
 * via URL path/query parameters or live HTTP Control API:
 *   - healthy:             fast clean playback (control baseline)
 *   - manifest-delay:      configurable delay on .m3u8 (e.g. ?delayMs=1500 or 4000)
 *   - single-bad-segment:  404 / truncated / corrupt bytes on one segment (?seg=3&mode=404|truncated|corrupt)
 *   - starvation:          throttles segment transfer below realtime (?kbps=12)
 *   - ad-discontinuity:    splices real #EXT-X-DISCONTINUITY ad block with known timeline range (?adStartSeg=3)
 *   - duplicate-url:       catalog with two distinct source keys backed by same failing URL + 3rd healthy source
 *   - out-of-order-history: /api/history GET/POST returning stale GET slower than fresh POST
 *
 * Also serves /__probe/index.html + /__probe/hls.min.js for offline real-browser hls.js verification.
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import { DEFAULT_FIXTURES_DIR, ensureFixtures } from './generate-fixtures.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const LOCAL_HLS_JS = path.join(
  REPO_ROOT,
  'node_modules/hls.js/dist/hls.min.js'
);

const DEFAULT_PROFILE_CONFIG = {
  'manifest-delay': { delayMs: 1500 },
  'single-bad-segment': { seg: 3, mode: '404' }, // mode: '404' | 'truncated' | 'corrupt'
  starvation: { kbps: 12, chunkMs: 100 },
  'ad-discontinuity': { adStartSeg: 3 },
  'shared-failing': { statusCode: 503, delayMs: 25 },
  'out-of-order-history': { getDelayMs: 400, postDelayMs: 20 },
};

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
    if (requestLog.length > 500) {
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
        },
        manifestDelay1500: `${baseUrl}/hls/manifest-delay/ep1/index.m3u8?delayMs=1500`,
        manifestDelay4000: `${baseUrl}/hls/manifest-delay/ep1/index.m3u8?delayMs=4000`,
        singleBadSegment404: `${baseUrl}/hls/single-bad-segment/ep1/index.m3u8?seg=3&mode=404`,
        singleBadSegmentCorrupt: `${baseUrl}/hls/single-bad-segment/ep1/index.m3u8?seg=3&mode=corrupt`,
        singleBadSegmentTruncated: `${baseUrl}/hls/single-bad-segment/ep1/index.m3u8?seg=3&mode=truncated`,
        starvation: `${baseUrl}/hls/starvation/ep1/index.m3u8?kbps=12`,
        adDiscontinuity: `${baseUrl}/hls/ad-discontinuity/ep1/index.m3u8?adStartSeg=3`,
        outOfOrderHistory: `${baseUrl}/api/history?key=default`,
      },
    };
  }

  async function serveThrottledBuffer(res, buffer, kbps, chunkMs, headers) {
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
    res.on('close', () => {
      aborted = true;
    });
    while (offset < buffer.length && !aborted) {
      const end = Math.min(offset + chunkSize, buffer.length);
      res.write(buffer.subarray(offset, end));
      offset = end;
      if (offset < buffer.length && !aborted) {
        await sleep(chunkMs);
      }
    }
    if (!aborted) {
      res.end();
    }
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

      if (pathname === '/__probe/hls.min.js') {
        if (!fs.existsSync(LOCAL_HLS_JS)) {
          return sendJson(res, 404, { error: 'local hls.min.js not found' });
        }
        setCors(res);
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
        });
        res.end(fs.readFileSync(LOCAL_HLS_JS));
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
        /^\/hls\/([a-z0-9-]+)\/(ep[12]|ad)\/([a-z0-9_.-]+)$/.exec(pathname);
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
            profile,
            statusCode: 200,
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
                profile,
                statusCode: mode === '404' ? 404 : 200,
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
            await serveThrottledBuffer(res, segBuffer, kbps, chunkMs, {
              'X-Harness-Profile': profile,
              'X-Harness-Fault': fault,
            });
            recordRequest({
              reqId,
              method: req.method,
              pathname,
              profile,
              statusCode: 200,
              bytes: segBuffer.length,
              fault,
              elapsedMs: Number((performance.now() - arrivedAtMs).toFixed(1)),
            });
            return;
          }

          recordRequest({
            reqId,
            method: req.method,
            pathname,
            profile,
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
  console.log(
    JSON.stringify(
      {
        status: 'listening',
        ...info,
        catalogUrl: `${info.baseUrl}/__control/catalog`,
        probeUrl: `${info.baseUrl}/__probe/index.html`,
      },
      null,
      2
    )
  );
}
