#!/usr/bin/env node
/**
 * Deterministic real-HLS fixture generator for KatelyaTVLocal playback harness.
 *
 * Uses local ffmpeg to generate tiny, disposable H.264/AAC MPEG-TS HLS streams:
 *   - ep1: 30s, 2s segments, 320x180@15fps (testsrc2 with frame/time counter + 440Hz audio)
 *   - ep2: 30s, 2s segments, 320x180@15fps (smptebars + 660Hz audio)
 *   - ad:   8s, 2s segments, 320x180@15fps (rgbtestsrc + 880Hz audio) for discontinuity splice
 *
 * Defaults to a disposable temp directory so no media binaries enter git.
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

export const DEFAULT_FIXTURES_DIR = path.join(
  os.tmpdir(),
  'katelyatv-playback-harness-fixtures'
);

export const FIXTURE_SPECS = [
  {
    id: 'ep1',
    durationSeconds: 30,
    segmentDurationSeconds: 2,
    videoInput: 'testsrc2=size=320x180:rate=15:duration=30',
    audioInput: 'sine=frequency=440:sample_rate=44100:duration=30',
    segmentPrefix: 'seg',
    description: 'Episode 1 (testsrc2 counter + 440Hz tone, 30s, 2s segments)',
  },
  {
    id: 'ep2',
    durationSeconds: 30,
    segmentDurationSeconds: 2,
    videoInput: 'smptebars=size=320x180:rate=15:duration=30',
    audioInput: 'sine=frequency=660:sample_rate=44100:duration=30',
    segmentPrefix: 'seg',
    description: 'Episode 2 (smptebars + 660Hz tone, 30s, 2s segments)',
  },
  {
    id: 'ep500',
    durationSeconds: 30,
    segmentDurationSeconds: 2,
    videoInput: 'testsrc2=size=480x270:rate=15:duration=30',
    audioInput: 'sine=frequency=520:sample_rate=44100:duration=30',
    segmentPrefix: 'seg',
    videoBitrate: '480k',
    maxBitrate: '540k',
    bufSize: '960k',
    audioBitrate: '64k',
    description:
      'Episode 500kbps (testsrc2 480x270 + 520Hz tone, 30s, 2s segments, ~550kbps avg)',
  },
  {
    id: 'ad',
    durationSeconds: 8,
    segmentDurationSeconds: 2,
    videoInput: 'rgbtestsrc=size=320x180:rate=15:duration=8',
    audioInput: 'sine=frequency=880:sample_rate=44100:duration=8',
    segmentPrefix: 'ad',
    description:
      'Ad discontinuity clip (rgbtestsrc + 880Hz tone, 8s, 2s segments)',
  },
];

export function resolveFfmpegBin() {
  const candidates = [
    process.env.FFMPEG_BIN,
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    'ffmpeg',
  ].filter(Boolean);

  for (const bin of candidates) {
    try {
      if (bin.includes(path.sep) && !fs.existsSync(bin)) {
        continue;
      }
      const out = execFileSync(bin, ['-version'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const firstLine = out.split(/\r?\n/)[0] || bin;
      return { bin, version: firstLine.trim() };
    } catch {
      // try next candidate
    }
  }
  throw new Error(
    'ffmpeg binary not found (checked FFMPEG_BIN, /opt/homebrew/bin/ffmpeg, /usr/local/bin/ffmpeg, PATH)'
  );
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
}

function generateSingleStream(ffmpegBin, outDir, spec) {
  const streamDir = path.join(outDir, spec.id);
  fs.rmSync(streamDir, { recursive: true, force: true });
  fs.mkdirSync(streamDir, { recursive: true });

  const playlistPath = path.join(streamDir, 'index.m3u8');
  const segmentPattern = path.join(streamDir, `${spec.segmentPrefix}%03d.ts`);
  const gopFrames = spec.segmentDurationSeconds * 15; // 15fps -> exact segment GOP

  const t0 = performance.now();
  execFileSync(
    ffmpegBin,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      spec.videoInput,
      '-f',
      'lavfi',
      '-i',
      spec.audioInput,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-tune',
      'zerolatency',
      '-pix_fmt',
      'yuv420p',
      '-b:v',
      spec.videoBitrate || '180k',
      '-maxrate',
      spec.maxBitrate || '220k',
      '-bufsize',
      spec.bufSize || '360k',
      '-g',
      String(gopFrames),
      '-keyint_min',
      String(gopFrames),
      '-sc_threshold',
      '0',
      '-force_key_frames',
      `expr:gte(t,n_forced*${spec.segmentDurationSeconds})`,
      '-c:a',
      'aac',
      '-b:a',
      spec.audioBitrate || '32k',
      '-ac',
      '1',
      '-ar',
      '44100',
      '-f',
      'hls',
      '-hls_time',
      String(spec.segmentDurationSeconds),
      '-hls_list_size',
      '0',
      '-hls_playlist_type',
      'vod',
      '-hls_segment_filename',
      segmentPattern,
      playlistPath,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const elapsedMs = Number((performance.now() - t0).toFixed(1));

  const files = fs.readdirSync(streamDir).sort();
  const segments = files.filter((f) => f.endsWith('.ts'));
  let totalBytes = 0;
  for (const f of files) {
    totalBytes += fs.statSync(path.join(streamDir, f)).size;
  }
  const playlistContent = fs.readFileSync(playlistPath, 'utf8');

  return {
    id: spec.id,
    description: spec.description,
    durationSeconds: spec.durationSeconds,
    segmentDurationSeconds: spec.segmentDurationSeconds,
    segmentCount: segments.length,
    segments,
    totalBytes,
    playlistSha256: sha256(playlistContent),
    elapsedMs,
  };
}

export function ensureFixtures(options = {}) {
  const outDir =
    options.outDir || process.env.HARNESS_FIXTURES_DIR || DEFAULT_FIXTURES_DIR;
  const force = Boolean(options.force);
  const manifestPath = path.join(outDir, 'manifest.json');

  if (!force && fs.existsSync(manifestPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const allPresent = FIXTURE_SPECS.every((spec) =>
        fs.existsSync(path.join(outDir, spec.id, 'index.m3u8'))
      );
      if (allPresent && existing.schemaVersion === 2) {
        return { ...existing, outDir, reused: true };
      }
    } catch {
      // regenerate
    }
  }

  const { bin, version } = resolveFfmpegBin();
  fs.mkdirSync(outDir, { recursive: true });

  const t0 = performance.now();
  const streams = {};
  let totalBytes = 0;
  for (const spec of FIXTURE_SPECS) {
    const meta = generateSingleStream(bin, outDir, spec);
    streams[spec.id] = meta;
    totalBytes += meta.totalBytes;
  }
  const totalElapsedMs = Number((performance.now() - t0).toFixed(1));

  const manifest = {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    ffmpegBin: bin,
    ffmpegVersion: version,
    totalBytes,
    totalElapsedMs,
    streams,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return { ...manifest, outDir, reused: false };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out-dir');
  const outDir = outIdx >= 0 ? args[outIdx + 1] : undefined;
  const force = args.includes('--force');
  const result = ensureFixtures({ outDir, force });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
