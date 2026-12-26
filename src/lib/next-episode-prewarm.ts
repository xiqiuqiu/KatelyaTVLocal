import type {
  HlsConfig,
  Loader,
  LoaderCallbacks,
  LoaderConfiguration,
  LoaderContext,
  LoaderStats,
} from 'hls.js';

import type { EpisodeAdSkipConfig } from './ad-skip-window';
import { type M3U8AdCandidate, analyzeM3U8AdCandidates } from './hls-ad-filter';
import {
  type HlsAdSkipWindow,
  getEffectiveAdWindowTrustTier,
  getHlsAdSkipWindowKey,
  toHlsAdSkipWindows,
} from './hls-ad-skip';
import { isHlsMediaPlaylistContent } from './hls-master-playlist';
import type { PlaybackProbePlatform } from './hls-playback-policy';

export const NEXT_EPISODE_PREWARM_DESKTOP_MAX_BYTES = 6 * 1024 * 1024;
export const NEXT_EPISODE_PREWARM_MOBILE_MAX_BYTES = 4 * 1024 * 1024;
export const NEXT_EPISODE_PREWARM_DEFAULT_TTL_MS = 50_000;
export const NEXT_EPISODE_PREWARM_DEFAULT_LEAD_SECONDS = 25;
export const NEXT_EPISODE_PREWARM_DEFAULT_MIN_FORWARD_BUFFER_SECONDS = 12;
export const NEXT_EPISODE_PREWARM_TAIL_AD_WINDOW_MARGIN_SECONDS = 15;

const DEFAULT_HLS_BANDWIDTH_ESTIMATE_BPS = 500_000;
const MOBILE_SLOW_EFFECTIVE_TYPES = new Set(['slow-2g', '2g', '3g']);
const DESKTOP_SLOW_EFFECTIVE_TYPES = new Set(['slow-2g', '2g']);
const UNMETERED_CONNECTION_TYPES = new Set(['wifi', 'ethernet']);

export type NextEpisodePrewarmMode = 'off' | 'manifest-only' | 'first-segment';

export type NextEpisodePrewarmPolicyReason =
  | 'save-data'
  | 'cellular-or-slow'
  | 'normal';

export interface NetworkInformationLike {
  saveData?: boolean;
  type?: string;
  effectiveType?: string;
}

export interface NextEpisodePrewarmPolicyInput {
  runtime: PlaybackProbePlatform;
  connection?: NetworkInformationLike | null;
}

export interface NextEpisodePrewarmPolicy {
  mode: NextEpisodePrewarmMode;
  maxSegmentBytes: number;
  reason: NextEpisodePrewarmPolicyReason;
}

export function resolveNextEpisodePrewarmPolicy({
  runtime,
  connection,
}: NextEpisodePrewarmPolicyInput): NextEpisodePrewarmPolicy {
  if (connection?.saveData === true) {
    return {
      mode: 'off',
      maxSegmentBytes: 0,
      reason: 'save-data',
    };
  }

  const normalizedType = connection?.type?.toLowerCase();
  const normalizedEffectiveType = connection?.effectiveType?.toLowerCase();
  const isKnownUnmetered =
    normalizedType !== undefined &&
    UNMETERED_CONNECTION_TYPES.has(normalizedType);
  const slowEffectiveTypes =
    runtime === 'desktop-hlsjs'
      ? DESKTOP_SLOW_EFFECTIVE_TYPES
      : MOBILE_SLOW_EFFECTIVE_TYPES;
  if (
    normalizedType === 'cellular' ||
    (!isKnownUnmetered &&
      normalizedEffectiveType !== undefined &&
      slowEffectiveTypes.has(normalizedEffectiveType))
  ) {
    return {
      mode: 'manifest-only',
      maxSegmentBytes: 0,
      reason: 'cellular-or-slow',
    };
  }

  return {
    mode: 'first-segment',
    maxSegmentBytes:
      runtime === 'desktop-hlsjs'
        ? NEXT_EPISODE_PREWARM_DESKTOP_MAX_BYTES
        : NEXT_EPISODE_PREWARM_MOBILE_MAX_BYTES,
    reason: 'normal',
  };
}

export type PrewarmAdSkipWindowLike = Pick<
  HlsAdSkipWindow,
  | 'startTimeSeconds'
  | 'endTimeSeconds'
  | 'trustTier'
  | 'confirmCount'
  | 'undoCount'
  | 'trustScore'
>;

export interface EffectiveRemainingInput {
  currentTime: number;
  duration: number;
  adSkipWindows?: ReadonlyArray<PrewarmAdSkipWindowLike> | null;
  outroStartSec?: number | null;
}

/**
 * Computes effective remaining playback time until episode end, accounting for
 * tail Ad Skip Windows (within 15s of duration) and optional outro boundary.
 * Boundaries at or behind `currentTime` are ignored.
 */
export function computeEffectiveRemainingSeconds({
  currentTime,
  duration,
  adSkipWindows,
  outroStartSec,
}: EffectiveRemainingInput): number {
  if (
    !Number.isFinite(duration) ||
    duration <= 0 ||
    !Number.isFinite(currentTime) ||
    currentTime < 0
  ) {
    return Number.POSITIVE_INFINITY;
  }

  if (currentTime >= duration) {
    return 0;
  }

  let effectiveEnd = duration;
  const tailThreshold =
    duration - NEXT_EPISODE_PREWARM_TAIL_AD_WINDOW_MARGIN_SECONDS;

  if (adSkipWindows && adSkipWindows.length > 0) {
    let earliestTailAdStart: number | undefined;
    for (let i = 0; i < adSkipWindows.length; i += 1) {
      const window = adSkipWindows[i];
      if (
        !Number.isFinite(window.startTimeSeconds) ||
        !Number.isFinite(window.endTimeSeconds) ||
        window.endTimeSeconds <= window.startTimeSeconds
      ) {
        continue;
      }
      if (getEffectiveAdWindowTrustTier(window) === 'observe') {
        continue;
      }
      if (
        window.endTimeSeconds >= tailThreshold &&
        window.startTimeSeconds > currentTime &&
        window.startTimeSeconds < duration
      ) {
        if (
          earliestTailAdStart === undefined ||
          window.startTimeSeconds < earliestTailAdStart
        ) {
          earliestTailAdStart = window.startTimeSeconds;
        }
      }
    }

    if (
      earliestTailAdStart !== undefined &&
      earliestTailAdStart < effectiveEnd
    ) {
      effectiveEnd = earliestTailAdStart;
    }
  }

  if (
    typeof outroStartSec === 'number' &&
    Number.isFinite(outroStartSec) &&
    outroStartSec > currentTime &&
    outroStartSec < effectiveEnd
  ) {
    effectiveEnd = outroStartSec;
  }

  return Math.max(0, effectiveEnd - currentTime);
}

export interface ShouldStartNextEpisodePrewarmInput
  extends EffectiveRemainingInput {
  forwardBufferSeconds: number;
  isPaused: boolean;
  isCriticalWindowActive: boolean;
  hasNextEpisode: boolean;
  triggerLeadSeconds?: number;
  minForwardBufferSeconds?: number;
}

export function shouldStartNextEpisodePrewarm({
  currentTime,
  duration,
  forwardBufferSeconds,
  adSkipWindows,
  outroStartSec,
  isPaused,
  isCriticalWindowActive,
  hasNextEpisode,
  triggerLeadSeconds = NEXT_EPISODE_PREWARM_DEFAULT_LEAD_SECONDS,
  minForwardBufferSeconds = NEXT_EPISODE_PREWARM_DEFAULT_MIN_FORWARD_BUFFER_SECONDS,
}: ShouldStartNextEpisodePrewarmInput): boolean {
  if (!hasNextEpisode || isPaused || isCriticalWindowActive) {
    return false;
  }

  if (
    !Number.isFinite(duration) ||
    duration <= 0 ||
    !Number.isFinite(currentTime) ||
    currentTime < 0 ||
    currentTime >= duration
  ) {
    return false;
  }

  if (
    !Number.isFinite(forwardBufferSeconds) ||
    forwardBufferSeconds < minForwardBufferSeconds
  ) {
    return false;
  }

  const effectiveRemaining = computeEffectiveRemainingSeconds({
    currentTime,
    duration,
    adSkipWindows,
    outroStartSec,
  });

  return effectiveRemaining <= triggerLeadSeconds;
}

interface ParsedMasterVariant {
  url: string;
  bandwidth: number;
  index: number;
}

function resolveUrlSafe(uri: string, baseUrl: string): string | null {
  try {
    return new URL(uri, baseUrl).toString();
  } catch {
    return null;
  }
}

function parseVariantBandwidth(streamInfLine: string): number {
  const avgMatch = streamInfLine.match(/(?:^|[,:\s])AVERAGE-BANDWIDTH=(\d+)/i);
  if (avgMatch) {
    const parsed = Number(avgMatch[1]);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }

  const bwMatch = streamInfLine.match(/(?:^|[,:\s])BANDWIDTH=(\d+)/i);
  if (bwMatch) {
    const parsed = Number(bwMatch[1]);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }

  return 0;
}

/**
 * Selects the variant URL from an HLS multivariant master playlist matching
 * `hls.js` initial level selection: highest variant with bandwidth <= estimate,
 * falling back to the lowest bandwidth variant if none qualify.
 */
export function selectMasterVariantUrl(
  masterText: string,
  masterResponseUrl: string,
  bandwidthEstimateBps?: number | null
): string | null {
  const lines = masterText.split(/\r?\n/).map((line) => line.trim());
  const variants: ParsedMasterVariant[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!/^#EXT-X-STREAM-INF(?::|\s|$)/i.test(line)) {
      continue;
    }

    const bandwidth = parseVariantBandwidth(line);
    for (let j = i + 1; j < lines.length; j += 1) {
      const nextLine = lines[j];
      if (!nextLine || nextLine.startsWith('#')) {
        continue;
      }

      const resolved = resolveUrlSafe(nextLine, masterResponseUrl);
      if (resolved) {
        variants.push({
          url: resolved,
          bandwidth,
          index: variants.length,
        });
      }
      break;
    }
  }

  if (variants.length === 0) {
    return null;
  }

  if (variants.length === 1) {
    return variants[0].url;
  }

  const effectiveEstimate =
    typeof bandwidthEstimateBps === 'number' &&
    Number.isFinite(bandwidthEstimateBps) &&
    bandwidthEstimateBps > 0
      ? bandwidthEstimateBps
      : DEFAULT_HLS_BANDWIDTH_ESTIMATE_BPS;

  let bestUnderEstimate: ParsedMasterVariant | null = null;
  let lowestVariant: ParsedMasterVariant = variants[0];

  for (let i = 0; i < variants.length; i += 1) {
    const candidate = variants[i];
    if (candidate.bandwidth < lowestVariant.bandwidth) {
      lowestVariant = candidate;
    }

    if (candidate.bandwidth <= effectiveEstimate) {
      if (
        bestUnderEstimate === null ||
        candidate.bandwidth > bestUnderEstimate.bandwidth
      ) {
        bestUnderEstimate = candidate;
      }
    }
  }

  return (bestUnderEstimate ?? lowestVariant).url;
}

export interface ParsedByteRange {
  rangeStart: number;
  rangeEnd: number;
}

export interface ParsedMediaAsset {
  url: string;
  byteRange?: ParsedByteRange;
}

export interface ParsedMediaPlaylistKey {
  method: 'AES-128';
  url: string;
}

export interface ParsedMediaPlaylistFirstAsset {
  segment: ParsedMediaAsset;
  key?: ParsedMediaPlaylistKey;
  map?: ParsedMediaAsset;
}

function parseByteRangeValue(
  raw: string,
  defaultOffset = 0
): ParsedByteRange | undefined {
  const match = raw.match(/^(\d+)(?:@(\d+))?$/);
  if (!match) {
    return undefined;
  }
  const length = Number(match[1]);
  const offset = match[2] !== undefined ? Number(match[2]) : defaultOffset;
  if (
    !Number.isFinite(length) ||
    length <= 0 ||
    !Number.isFinite(offset) ||
    offset < 0
  ) {
    return undefined;
  }
  return {
    rangeStart: offset,
    rangeEnd: offset + length,
  };
}

/**
 * Parses an HLS media playlist to extract the first `#EXTINF` segment URI
 * (with optional `#EXT-X-BYTERANGE`), its active `#EXT-X-KEY` (`METHOD=AES-128`),
 * and its optional `#EXT-X-MAP` (for fMP4 HLS), all resolved against
 * `levelResponseUrl`.
 */
export function parseMediaPlaylistFirstAsset(
  levelText: string,
  levelResponseUrl: string
): ParsedMediaPlaylistFirstAsset | null {
  const lines = levelText.split(/\r?\n/).map((line) => line.trim());

  let activeKey: ParsedMediaPlaylistKey | undefined;
  let activeMap: ParsedMediaAsset | undefined;
  let pendingSegmentByteRange: ParsedByteRange | undefined;
  let sawExtInf = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) {
      continue;
    }

    if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = line.slice('#EXT-X-KEY:'.length);
      const methodMatch = attrs.match(/(?:^|,)METHOD=([^,\s]+)/i);
      const method = methodMatch?.[1]?.toUpperCase();
      if (method === 'NONE') {
        activeKey = undefined;
      } else if (method === 'AES-128') {
        const keyFormatMatch = attrs.match(/KEYFORMAT="([^"]+)"/i);
        const keyFormat = keyFormatMatch?.[1]?.toLowerCase();
        if (!keyFormat || keyFormat === 'identity') {
          const uriMatch = attrs.match(/URI="([^"]+)"/i);
          if (uriMatch) {
            const resolved = resolveUrlSafe(uriMatch[1], levelResponseUrl);
            if (resolved) {
              activeKey = {
                method: 'AES-128',
                url: resolved,
              };
            }
          }
        }
      } else {
        activeKey = undefined;
      }
      continue;
    }

    if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = line.slice('#EXT-X-MAP:'.length);
      const uriMatch = attrs.match(/URI="([^"]+)"/i);
      if (uriMatch) {
        const resolved = resolveUrlSafe(uriMatch[1], levelResponseUrl);
        if (resolved) {
          const byteRangeMatch = attrs.match(/BYTERANGE="([^"]+)"/i);
          const byteRange = byteRangeMatch
            ? parseByteRangeValue(byteRangeMatch[1], 0)
            : undefined;
          activeMap = {
            url: resolved,
            ...(byteRange ? { byteRange } : {}),
          };
        }
      }
      continue;
    }

    if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const rawRange = line.slice('#EXT-X-BYTERANGE:'.length).trim();
      pendingSegmentByteRange = parseByteRangeValue(rawRange, 0);
      continue;
    }

    if (line.startsWith('#EXTINF:')) {
      sawExtInf = true;
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    if (sawExtInf) {
      const resolvedSegmentUrl = resolveUrlSafe(line, levelResponseUrl);
      if (!resolvedSegmentUrl) {
        return null;
      }
      return {
        segment: {
          url: resolvedSegmentUrl,
          ...(pendingSegmentByteRange
            ? { byteRange: pendingSegmentByteRange }
            : {}),
        },
        ...(activeKey ? { key: activeKey } : {}),
        ...(activeMap ? { map: activeMap } : {}),
      };
    }
  }

  return null;
}

export interface NextEpisodePrewarmIdentity {
  contentKey: string;
  sourceKey: string;
  episodeIndex: number;
  directUrl: string;
}

export function isSamePrewarmIdentity(
  left: NextEpisodePrewarmIdentity | null | undefined,
  right: NextEpisodePrewarmIdentity | null | undefined
): boolean {
  if (!left || !right) {
    return false;
  }
  return (
    left.contentKey === right.contentKey &&
    left.sourceKey === right.sourceKey &&
    left.episodeIndex === right.episodeIndex &&
    left.directUrl === right.directUrl
  );
}

export type PrewarmedResourceKind =
  | 'manifest'
  | 'level'
  | 'key'
  | 'map'
  | 'segment';

export interface PrewarmedResourceEntry {
  kind: PrewarmedResourceKind;
  requestUrl: string;
  responseUrl: string;
  rangeStart?: number;
  rangeEnd?: number;
  data: string | ArrayBuffer;
  byteLength: number;
  realTtfbMs: number;
  realDownloadMs: number;
  storedAt: number;
}

export interface PrewarmedAdSkipResult {
  playlistUrl: string;
  candidates: M3U8AdCandidate[];
  skipWindows: HlsAdSkipWindow[];
  mergedConfig: EpisodeAdSkipConfig | null;
  signature: string;
  storedAt: number;
}

export interface StartNextEpisodePrewarmOptions {
  identity: NextEpisodePrewarmIdentity;
  mode: NextEpisodePrewarmMode;
  maxSegmentBytes: number;
  bandwidthEstimateBps?: number | null;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  fetchAdSkipConfig?: (params: {
    identity: NextEpisodePrewarmIdentity;
    playlistUrl: string;
    candidates: M3U8AdCandidate[];
    skipWindows: HlsAdSkipWindow[];
    signal: AbortSignal;
  }) => Promise<EpisodeAdSkipConfig | null>;
}

export interface NextEpisodePrewarmRunResult {
  status:
    | 'completed'
    | 'degraded-manifest-only'
    | 'skipped'
    | 'aborted'
    | 'failed';
  identity: NextEpisodePrewarmIdentity;
  mode: NextEpisodePrewarmMode;
  degradedToManifestOnly: boolean;
  fetchedResources: PrewarmedResourceKind[];
  retainedBytes: number;
  retainedBinaryBytes: number;
  errorReason?: string;
}

export interface ConsumePrewarmResourceOptions {
  rangeStart?: number;
  rangeEnd?: number;
  responseType?: string;
  nowMs?: number;
}

export interface NextEpisodePrewarmControllerOptions {
  ttlMs?: number;
  nowMs?: () => number;
  perfNow?: () => number;
}

export interface NextEpisodePrewarmState {
  status: 'idle' | 'prewarming' | 'ready' | 'degraded-manifest-only';
  identity: NextEpisodePrewarmIdentity | null;
  mode: NextEpisodePrewarmMode | null;
  degradedToManifestOnly: boolean;
  resourceCount: number;
  resourceKinds: PrewarmedResourceKind[];
  hasAdSkipResult: boolean;
  retainedBytes: number;
  retainedBinaryBytes: number;
  lastAbortReason: string | null;
}

interface PrewarmSlot {
  identity: NextEpisodePrewarmIdentity;
  mode: NextEpisodePrewarmMode;
  createdAt: number;
  completed: boolean;
  degradedToManifestOnly: boolean;
  resources: Map<string, PrewarmedResourceEntry>;
  adSkip: PrewarmedAdSkipResult | null;
}

function getDefaultPerfNow(): number {
  if (
    typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
  ) {
    return performance.now();
  }
  return Date.now();
}

function getUtf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length;
}

function normalizeByteRange(
  rangeStart?: number,
  rangeEnd?: number
): ParsedByteRange | undefined {
  if (
    typeof rangeEnd === 'number' &&
    Number.isFinite(rangeEnd) &&
    rangeEnd > 0
  ) {
    const normalizedStart =
      typeof rangeStart === 'number' &&
      Number.isFinite(rangeStart) &&
      rangeStart >= 0
        ? rangeStart
        : 0;
    return {
      rangeStart: normalizedStart,
      rangeEnd,
    };
  }
  return undefined;
}

function makeResourceKey(
  url: string,
  rangeStart?: number,
  rangeEnd?: number
): string {
  const normalizedRange = normalizeByteRange(rangeStart, rangeEnd);
  if (!normalizedRange) {
    return url;
  }
  return `${url}#bytes=${normalizedRange.rangeStart}-${normalizedRange.rangeEnd}`;
}

function isResponseTypeCompatible(
  entry: PrewarmedResourceEntry,
  responseType?: string
): boolean {
  if (!responseType) {
    return true;
  }
  const normalized = responseType.toLowerCase();
  if (normalized === 'arraybuffer') {
    return entry.data instanceof ArrayBuffer;
  }
  if (normalized === 'text') {
    return typeof entry.data === 'string';
  }
  return true;
}

function isMultivariantMasterPlaylist(content: string): boolean {
  return (
    !isHlsMediaPlaylistContent(content) &&
    /#EXT-X-STREAM-INF(?::|\s|$)/i.test(content)
  );
}

function buildRangeHeader(
  byteRange?: ParsedByteRange
): Record<string, string> | undefined {
  if (!byteRange || byteRange.rangeEnd <= byteRange.rangeStart) {
    return undefined;
  }
  return {
    Range: `bytes=${byteRange.rangeStart}-${byteRange.rangeEnd - 1}`,
  };
}

function concatUint8Arrays(
  chunks: Uint8Array[],
  totalBytes: number
): ArrayBuffer {
  if (chunks.length === 0) {
    return new ArrayBuffer(0);
  }
  if (
    chunks.length === 1 &&
    chunks[0].byteOffset === 0 &&
    chunks[0].byteLength === chunks[0].buffer.byteLength
  ) {
    return chunks[0].buffer as ArrayBuffer;
  }
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    merged.set(chunks[i], offset);
    offset += chunks[i].byteLength;
  }
  return merged.buffer;
}

type BoundedReadResult =
  | { status: 'ok'; data: ArrayBuffer; byteLength: number }
  | { status: 'exceeded' }
  | { status: 'aborted' };

async function readResponseArrayBufferBounded(
  response: Response,
  maxBytes: number,
  signal: AbortSignal
): Promise<BoundedReadResult> {
  if (signal.aborted) {
    return { status: 'aborted' };
  }

  const contentLengthRaw = response.headers?.get?.('content-length');
  if (contentLengthRaw !== null && contentLengthRaw !== undefined) {
    const parsedLength = Number(contentLengthRaw);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      if (response.body && typeof response.body.cancel === 'function') {
        await response.body.cancel().catch(() => undefined);
      }
      return { status: 'exceeded' };
    }
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      for (;;) {
        if (signal.aborted) {
          chunks.length = 0;
          await reader.cancel().catch(() => undefined);
          return { status: 'aborted' };
        }

        const step = await reader.read();
        if (step.done) {
          break;
        }

        const chunk = step.value;
        if (!chunk || chunk.byteLength === 0) {
          continue;
        }

        totalBytes += chunk.byteLength;
        if (totalBytes > maxBytes) {
          chunks.length = 0;
          await reader.cancel().catch(() => undefined);
          return { status: 'exceeded' };
        }

        chunks.push(chunk);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore releaseLock errors when reader is already cancelled/closed.
      }
    }

    if (signal.aborted) {
      chunks.length = 0;
      return { status: 'aborted' };
    }

    const data = concatUint8Arrays(chunks, totalBytes);
    return {
      status: 'ok',
      data,
      byteLength: data.byteLength,
    };
  }

  const buffer = await response.arrayBuffer();
  if (signal.aborted) {
    return { status: 'aborted' };
  }
  if (buffer.byteLength > maxBytes) {
    return { status: 'exceeded' };
  }
  return {
    status: 'ok',
    data: buffer,
    byteLength: buffer.byteLength,
  };
}

/**
 * Single-slot bounded cache controller for Next-Episode Prewarm (Phase 2 2A/4A).
 *
 * - Zero React / DOM / MediaSource / Hls instance dependency.
 * - Single-use pop-on-consume so ArrayBuffer ownership transfers cleanly with
 *   zero retention leak.
 * - Swallows all network/CORS/timeout/abort errors silently (ADR 0007).
 */
export class NextEpisodePrewarmController {
  private readonly ttlMs: number;
  private readonly nowMs: () => number;
  private readonly perfNow: () => number;

  private slot: PrewarmSlot | null = null;
  private activeGeneration = 0;
  private activeAbortController: AbortController | null = null;
  private activePromise: Promise<NextEpisodePrewarmRunResult> | null = null;
  private activeIdentity: NextEpisodePrewarmIdentity | null = null;
  private lastAbortReason: string | null = null;

  constructor(options: NextEpisodePrewarmControllerOptions = {}) {
    this.ttlMs = Math.max(
      1,
      options.ttlMs ?? NEXT_EPISODE_PREWARM_DEFAULT_TTL_MS
    );
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.perfNow = options.perfNow ?? getDefaultPerfNow;
  }

  startPrewarm(
    options: StartNextEpisodePrewarmOptions
  ): Promise<NextEpisodePrewarmRunResult> {
    const { identity, mode, maxSegmentBytes } = options;

    if (mode === 'off' || !identity.directUrl) {
      return Promise.resolve({
        status: 'skipped',
        identity,
        mode,
        degradedToManifestOnly: false,
        fetchedResources: [],
        retainedBytes: this.getRetainedBytes(),
        retainedBinaryBytes: this.getRetainedBinaryBytes(),
      });
    }

    if (options.signal?.aborted) {
      return Promise.resolve({
        status: 'aborted',
        identity,
        mode,
        degradedToManifestOnly: false,
        fetchedResources: [],
        retainedBytes: this.getRetainedBytes(),
        retainedBinaryBytes: this.getRetainedBinaryBytes(),
      });
    }

    // Deduplicate concurrent start for the exact same identity.
    if (
      this.activePromise &&
      isSamePrewarmIdentity(this.activeIdentity, identity)
    ) {
      return this.activePromise;
    }

    // Skip if a fresh completed slot for the exact same identity is already ready
    // at an equal or higher prewarm tier.
    if (
      this.slot &&
      this.slot.completed &&
      isSamePrewarmIdentity(this.slot.identity, identity) &&
      this.nowMs() - this.slot.createdAt <= this.ttlMs &&
      (this.slot.mode === mode || this.slot.mode === 'first-segment')
    ) {
      return Promise.resolve({
        status: 'skipped',
        identity,
        mode,
        degradedToManifestOnly: this.slot.degradedToManifestOnly,
        fetchedResources: [],
        retainedBytes: this.getRetainedBytes(),
        retainedBinaryBytes: this.getRetainedBinaryBytes(),
      });
    }

    // Supersede any existing in-flight prewarm or cached slot immediately.
    this.abortAndClear('superseded');

    const runGeneration = ++this.activeGeneration;
    const internalController = new AbortController();
    this.activeAbortController = internalController;
    this.activeIdentity = identity;

    const slot: PrewarmSlot = {
      identity,
      mode,
      createdAt: this.nowMs(),
      completed: false,
      degradedToManifestOnly: false,
      resources: new Map<string, PrewarmedResourceEntry>(),
      adSkip: null,
    };
    this.slot = slot;

    const clearIfCurrent = (reason?: string) => {
      if (this.activeGeneration === runGeneration) {
        this.slot = null;
        if (reason) {
          this.lastAbortReason = reason;
        }
      }
    };

    const isRunActive = () =>
      this.activeGeneration === runGeneration &&
      !internalController.signal.aborted &&
      !options.signal?.aborted &&
      this.slot === slot;

    const onExternalAbort = () => {
      internalController.abort(options.signal?.reason);
      clearIfCurrent('signal-aborted');
    };

    if (options.signal) {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const fetchFn =
      options.fetchImpl ??
      (typeof fetch === 'function' ? fetch.bind(globalThis) : null);

    const runPromise = (async (): Promise<NextEpisodePrewarmRunResult> => {
      const fetchedResources: PrewarmedResourceKind[] = [];

      const buildResult = (
        status: NextEpisodePrewarmRunResult['status'],
        errorReason?: string
      ): NextEpisodePrewarmRunResult => ({
        status,
        identity,
        mode,
        degradedToManifestOnly:
          this.slot === slot ? slot.degradedToManifestOnly : false,
        fetchedResources,
        retainedBytes: this.getRetainedBytes(),
        retainedBinaryBytes: this.getRetainedBinaryBytes(),
        ...(errorReason ? { errorReason } : {}),
      });

      const degradeSlotToManifestOnly = () => {
        if (this.slot !== slot) {
          return;
        }
        Array.from(slot.resources.entries()).forEach(([key, entry]) => {
          if (
            entry.kind === 'key' ||
            entry.kind === 'map' ||
            entry.kind === 'segment'
          ) {
            slot.resources.delete(key);
          }
        });
        slot.degradedToManifestOnly = true;
        slot.completed = true;
      };

      const fetchTextResource = async (
        url: string,
        kind: 'manifest' | 'level'
      ): Promise<{
        text: string;
        responseUrl: string;
        entry: PrewarmedResourceEntry;
      } | null> => {
        if (!fetchFn) {
          return null;
        }
        const t0 = this.perfNow();
        const response = await fetchFn(url, {
          signal: internalController.signal,
        });
        const tHeaders = this.perfNow();
        if (!response.ok) {
          if (response.body && typeof response.body.cancel === 'function') {
            await response.body.cancel().catch(() => undefined);
          }
          return null;
        }
        const text = await response.text();
        const tEnd = this.perfNow();
        if (!isRunActive()) {
          return null;
        }

        const responseUrl = response.url || url;
        const entry: PrewarmedResourceEntry = {
          kind,
          requestUrl: url,
          responseUrl,
          data: text,
          byteLength: getUtf8ByteLength(text),
          realTtfbMs: Math.max(0, tHeaders - t0),
          realDownloadMs: Math.max(0, tEnd - tHeaders),
          storedAt: this.nowMs(),
        };
        slot.resources.set(makeResourceKey(url), entry);
        fetchedResources.push(kind);
        return { text, responseUrl, entry };
      };

      const fetchBinaryResource = async (params: {
        url: string;
        kind: 'key' | 'map' | 'segment';
        byteRange?: ParsedByteRange;
        remainingBudget: number;
      }): Promise<
        | { status: 'ok'; byteLength: number }
        | { status: 'exceeded' }
        | { status: 'aborted' }
        | { status: 'failed' }
      > => {
        if (!fetchFn) {
          return { status: 'failed' };
        }
        if (params.remainingBudget <= 0) {
          return { status: 'exceeded' };
        }

        const headers = buildRangeHeader(params.byteRange);
        const t0 = this.perfNow();
        const response = await fetchFn(params.url, {
          signal: internalController.signal,
          ...(headers ? { headers } : {}),
        });
        const tHeaders = this.perfNow();
        if (!isRunActive()) {
          if (response.body && typeof response.body.cancel === 'function') {
            await response.body.cancel().catch(() => undefined);
          }
          return { status: 'aborted' };
        }
        if (!response.ok) {
          if (response.body && typeof response.body.cancel === 'function') {
            await response.body.cancel().catch(() => undefined);
          }
          return { status: 'failed' };
        }

        const bounded = await readResponseArrayBufferBounded(
          response,
          params.remainingBudget,
          internalController.signal
        );
        const tEnd = this.perfNow();

        if (bounded.status === 'aborted' || !isRunActive()) {
          return { status: 'aborted' };
        }
        if (bounded.status === 'exceeded') {
          return { status: 'exceeded' };
        }

        const responseUrl = response.url || params.url;
        const entry: PrewarmedResourceEntry = {
          kind: params.kind,
          requestUrl: params.url,
          responseUrl,
          ...(params.byteRange
            ? {
                rangeStart: params.byteRange.rangeStart,
                rangeEnd: params.byteRange.rangeEnd,
              }
            : {}),
          data: bounded.data,
          byteLength: bounded.byteLength,
          realTtfbMs: Math.max(0, tHeaders - t0),
          realDownloadMs: Math.max(0, tEnd - tHeaders),
          storedAt: this.nowMs(),
        };
        slot.resources.set(
          makeResourceKey(
            params.url,
            params.byteRange?.rangeStart,
            params.byteRange?.rangeEnd
          ),
          entry
        );
        fetchedResources.push(params.kind);
        return { status: 'ok', byteLength: bounded.byteLength };
      };

      try {
        if (!fetchFn) {
          clearIfCurrent();
          return buildResult('failed', 'fetch-unavailable');
        }

        // Step 1: Fetch directUrl (master or direct media playlist).
        const rootPlaylist = await fetchTextResource(
          identity.directUrl,
          'manifest'
        );
        if (!isRunActive()) {
          clearIfCurrent('aborted');
          return buildResult('aborted');
        }
        if (!rootPlaylist) {
          clearIfCurrent();
          return buildResult('failed', 'manifest-fetch-failed');
        }

        // Step 2: Resolve and fetch level playlist if root is multivariant.
        let mediaPlaylistText = rootPlaylist.text;
        let mediaPlaylistUrl = rootPlaylist.responseUrl;

        if (isMultivariantMasterPlaylist(rootPlaylist.text)) {
          const variantUrl = selectMasterVariantUrl(
            rootPlaylist.text,
            rootPlaylist.responseUrl,
            options.bandwidthEstimateBps
          );
          if (!variantUrl) {
            clearIfCurrent();
            return buildResult('failed', 'no-master-variant');
          }

          const levelPlaylist = await fetchTextResource(variantUrl, 'level');
          if (!isRunActive()) {
            clearIfCurrent('aborted');
            return buildResult('aborted');
          }
          if (!levelPlaylist) {
            clearIfCurrent();
            return buildResult('failed', 'level-fetch-failed');
          }

          mediaPlaylistText = levelPlaylist.text;
          mediaPlaylistUrl = levelPlaylist.responseUrl;
        }

        // Step 3 & Step 4: Run synchronous ad-candidate analysis immediately, then
        // fetch D1 Ad Skip config and L2a binary assets (key/map/1st segment)
        // in parallel so D1 RTT never delays seg0 download.
        const hasMediaTimeline = isHlsMediaPlaylistContent(mediaPlaylistText);
        let adSkipPromise: Promise<void> | null = null;
        if (hasMediaTimeline) {
          const analysis = analyzeM3U8AdCandidates(
            mediaPlaylistText,
            mediaPlaylistUrl
          );
          const skipWindows = toHlsAdSkipWindows(analysis.candidates);
          const signature = skipWindows.map(getHlsAdSkipWindowKey).join('|');

          slot.adSkip = {
            playlistUrl: mediaPlaylistUrl,
            candidates: analysis.candidates,
            skipWindows,
            mergedConfig: null,
            signature,
            storedAt: this.nowMs(),
          };

          if (options.fetchAdSkipConfig) {
            const fetchAdSkip = options.fetchAdSkipConfig;
            adSkipPromise = (async () => {
              try {
                const mergedConfig = await fetchAdSkip({
                  identity,
                  playlistUrl: mediaPlaylistUrl,
                  candidates: analysis.candidates,
                  skipWindows,
                  signal: internalController.signal,
                });
                if (isRunActive() && slot.adSkip) {
                  slot.adSkip = {
                    ...slot.adSkip,
                    mergedConfig,
                    storedAt: this.nowMs(),
                  };
                }
              } catch {
                // Silent failure per ADR 0007; keep local analyzer windows.
              }
            })();
          }
        }

        // Step 4: If L2a (`first-segment`), fetch key + map + 1st segment under byte cap
        // concurrently with D1 ad-skip lookup.
        let binaryDegradeReason: string | undefined;
        let binaryAborted = false;
        if (mode === 'first-segment' && hasMediaTimeline) {
          const effectiveBudget = Math.max(0, maxSegmentBytes);
          if (effectiveBudget <= 0) {
            binaryDegradeReason = 'zero-byte-budget';
          } else {
            const firstAsset = parseMediaPlaylistFirstAsset(
              mediaPlaylistText,
              mediaPlaylistUrl
            );
            if (firstAsset) {
              let cumulativeBytes = 0;

              if (firstAsset.key) {
                const keyRes = await fetchBinaryResource({
                  url: firstAsset.key.url,
                  kind: 'key',
                  remainingBudget: effectiveBudget - cumulativeBytes,
                });
                if (keyRes.status === 'aborted' || !isRunActive()) {
                  binaryAborted = true;
                } else if (keyRes.status !== 'ok') {
                  binaryDegradeReason =
                    keyRes.status === 'exceeded'
                      ? 'key-exceeded-budget'
                      : 'key-fetch-failed';
                } else {
                  cumulativeBytes += keyRes.byteLength;
                }
              }

              if (!binaryAborted && !binaryDegradeReason && firstAsset.map) {
                const mapRes = await fetchBinaryResource({
                  url: firstAsset.map.url,
                  kind: 'map',
                  byteRange: firstAsset.map.byteRange,
                  remainingBudget: effectiveBudget - cumulativeBytes,
                });
                if (mapRes.status === 'aborted' || !isRunActive()) {
                  binaryAborted = true;
                } else if (mapRes.status !== 'ok') {
                  binaryDegradeReason =
                    mapRes.status === 'exceeded'
                      ? 'map-exceeded-budget'
                      : 'map-fetch-failed';
                } else {
                  cumulativeBytes += mapRes.byteLength;
                }
              }

              if (!binaryAborted && !binaryDegradeReason) {
                const segRes = await fetchBinaryResource({
                  url: firstAsset.segment.url,
                  kind: 'segment',
                  byteRange: firstAsset.segment.byteRange,
                  remainingBudget: effectiveBudget - cumulativeBytes,
                });
                if (segRes.status === 'aborted' || !isRunActive()) {
                  binaryAborted = true;
                } else if (segRes.status !== 'ok') {
                  binaryDegradeReason =
                    segRes.status === 'exceeded'
                      ? 'segment-exceeded-budget'
                      : 'segment-fetch-failed';
                }
              }
            }
          }
        }

        if (binaryAborted) {
          if (this.slot === slot && !slot.completed) {
            clearIfCurrent('aborted');
          }
          return buildResult('aborted');
        }

        if (adSkipPromise) {
          await adSkipPromise;
        }

        if (!isRunActive()) {
          if (this.slot === slot && !slot.completed) {
            clearIfCurrent('aborted');
          }
          return buildResult('aborted');
        }

        if (binaryDegradeReason) {
          degradeSlotToManifestOnly();
          return buildResult('degraded-manifest-only', binaryDegradeReason);
        }

        slot.completed = true;
        return buildResult('completed');
      } catch (error) {
        if (!isRunActive()) {
          clearIfCurrent('aborted');
          return buildResult('aborted');
        }
        // If manifest + ad data were already gathered when a binary fetch threw,
        // degrade cleanly to L1; otherwise drop partial slot silently (ADR 0007).
        if (slot.resources.has(makeResourceKey(identity.directUrl))) {
          const hasLevelOrDirectMedia =
            !isMultivariantMasterPlaylist(
              String(
                slot.resources.get(makeResourceKey(identity.directUrl))?.data ??
                  ''
              )
            ) ||
            Array.from(slot.resources.values()).some((r) => r.kind === 'level');
          if (hasLevelOrDirectMedia && mode === 'first-segment') {
            degradeSlotToManifestOnly();
            return buildResult(
              'degraded-manifest-only',
              error instanceof Error ? error.message : 'binary-fetch-error'
            );
          }
        }
        clearIfCurrent();
        return buildResult(
          'failed',
          error instanceof Error ? error.message : 'prewarm-error'
        );
      } finally {
        if (options.signal) {
          options.signal.removeEventListener('abort', onExternalAbort);
        }
        if (this.activeGeneration === runGeneration) {
          this.activeAbortController = null;
          this.activePromise = null;
          this.activeIdentity = null;
        }
      }
    })();

    this.activePromise = runPromise;
    return runPromise;
  }

  consumeResource(
    url: string,
    options: ConsumePrewarmResourceOptions = {}
  ): PrewarmedResourceEntry | null {
    if (!this.slot) {
      return null;
    }

    const now = options.nowMs ?? this.nowMs();
    const targetRange = normalizeByteRange(
      options.rangeStart,
      options.rangeEnd
    );
    const exactKey = makeResourceKey(
      url,
      targetRange?.rangeStart,
      targetRange?.rangeEnd
    );

    let matchedKey: string | null = null;
    let matchedEntry: PrewarmedResourceEntry | undefined =
      this.slot.resources.get(exactKey);

    if (matchedEntry) {
      matchedKey = exactKey;
    } else {
      // Fallback: match post-redirect responseUrl with identical normalized byte range.
      const entries = Array.from(this.slot.resources.entries());
      for (let i = 0; i < entries.length; i += 1) {
        const [candidateKey, candidate] = entries[i];
        const candidateRange = normalizeByteRange(
          candidate.rangeStart,
          candidate.rangeEnd
        );
        const sameRange =
          (!targetRange && !candidateRange) ||
          (targetRange !== undefined &&
            candidateRange !== undefined &&
            targetRange.rangeStart === candidateRange.rangeStart &&
            targetRange.rangeEnd === candidateRange.rangeEnd);
        if (sameRange && candidate.responseUrl === url) {
          matchedKey = candidateKey;
          matchedEntry = candidate;
          break;
        }
      }
    }

    if (!matchedEntry || matchedKey === null) {
      return null;
    }

    if (now - matchedEntry.storedAt > this.ttlMs) {
      this.slot.resources.delete(matchedKey);
      this.evictSlotIfEmptyAndExpired(now);
      return null;
    }

    if (!isResponseTypeCompatible(matchedEntry, options.responseType)) {
      return null;
    }

    // Single-use pop-on-consume so ArrayBuffer ownership transfers cleanly.
    this.slot.resources.delete(matchedKey);
    return matchedEntry;
  }

  peekAdSkipResult(
    identity: NextEpisodePrewarmIdentity,
    nowMs?: number
  ): PrewarmedAdSkipResult | null {
    if (
      !this.slot ||
      !this.slot.adSkip ||
      !isSamePrewarmIdentity(this.slot.identity, identity)
    ) {
      return null;
    }

    const now = nowMs ?? this.nowMs();
    if (now - this.slot.adSkip.storedAt > this.ttlMs) {
      this.slot.adSkip = null;
      this.evictSlotIfEmptyAndExpired(now);
      return null;
    }

    return this.slot.adSkip;
  }

  consumeAdSkipResult(
    identity: NextEpisodePrewarmIdentity,
    nowMs?: number
  ): PrewarmedAdSkipResult | null {
    const result = this.peekAdSkipResult(identity, nowMs);
    if (!result || !this.slot) {
      return null;
    }
    this.slot.adSkip = null;
    return result;
  }

  freezeManifestsForTargetSwitch(
    targetIdentity: NextEpisodePrewarmIdentity | null
  ): boolean {
    if (
      !targetIdentity ||
      !this.slot ||
      this.slot.completed ||
      !isSamePrewarmIdentity(this.slot.identity, targetIdentity)
    ) {
      return false;
    }

    if (!this.slot.resources.has(makeResourceKey(targetIdentity.directUrl))) {
      return false;
    }

    this.slot.resources.forEach((entry, key) => {
      if (entry.kind !== 'manifest' && entry.kind !== 'level') {
        this.slot?.resources.delete(key);
      }
    });
    this.slot.degradedToManifestOnly = true;
    this.slot.completed = true;

    this.activeGeneration += 1;
    const controller = this.activeAbortController;
    this.activeAbortController = null;
    this.activePromise = null;
    this.activeIdentity = null;
    if (controller && !controller.signal.aborted) {
      controller.abort();
    }
    return true;
  }

  abortAndClear(reason?: string): void {
    this.activeGeneration += 1;
    const controller = this.activeAbortController;
    this.activeAbortController = null;
    this.activePromise = null;
    this.activeIdentity = null;
    this.slot = null;
    this.lastAbortReason = reason ?? null;

    if (controller && !controller.signal.aborted) {
      controller.abort(reason);
    }
  }

  getRetainedBytes(): number {
    if (!this.slot) {
      return 0;
    }
    let total = 0;
    this.slot.resources.forEach((entry) => {
      total += entry.byteLength;
    });
    return total;
  }

  getRetainedBinaryBytes(): number {
    if (!this.slot) {
      return 0;
    }
    let total = 0;
    this.slot.resources.forEach((entry) => {
      if (entry.data instanceof ArrayBuffer) {
        total += entry.data.byteLength;
      }
    });
    return total;
  }

  getState(): NextEpisodePrewarmState {
    if (!this.slot) {
      return {
        status: 'idle',
        identity: null,
        mode: null,
        degradedToManifestOnly: false,
        resourceCount: 0,
        resourceKinds: [],
        hasAdSkipResult: false,
        retainedBytes: 0,
        retainedBinaryBytes: 0,
        lastAbortReason: this.lastAbortReason,
      };
    }

    const resourceKinds = Array.from(this.slot.resources.values()).map(
      (entry) => entry.kind
    );
    const status: NextEpisodePrewarmState['status'] = this.activePromise
      ? 'prewarming'
      : this.slot.degradedToManifestOnly
      ? 'degraded-manifest-only'
      : 'ready';

    return {
      status,
      identity: this.slot.identity,
      mode: this.slot.mode,
      degradedToManifestOnly: this.slot.degradedToManifestOnly,
      resourceCount: this.slot.resources.size,
      resourceKinds,
      hasAdSkipResult: this.slot.adSkip !== null,
      retainedBytes: this.getRetainedBytes(),
      retainedBinaryBytes: this.getRetainedBinaryBytes(),
      lastAbortReason: this.lastAbortReason,
    };
  }

  private evictSlotIfEmptyAndExpired(now: number): void {
    if (
      this.slot &&
      !this.activePromise &&
      this.slot.resources.size === 0 &&
      this.slot.adSkip === null &&
      now - this.slot.createdAt > this.ttlMs
    ) {
      this.slot = null;
    }
  }
}

export function createNextEpisodePrewarmController(
  options?: NextEpisodePrewarmControllerOptions
): NextEpisodePrewarmController {
  return new NextEpisodePrewarmController(options);
}

export interface TryServePrewarmedHlsRequestInput<
  TContext extends LoaderContext = LoaderContext
> {
  controller: NextEpisodePrewarmController | null | undefined;
  context: TContext;
  callbacks: LoaderCallbacks<TContext>;
  stats: LoaderStats;
  /** Performance timestamp (ms) used to back-date `stats.loading`. Defaults to `performance.now()`. */
  nowMs?: number;
  /** Optional wall-clock timestamp (ms) for TTL check. Defaults to `nowMs` when provided, else controller clock. */
  ttlNowMs?: number;
  onHit?: (entry: PrewarmedResourceEntry) => void;
}

function scheduleMicrotask(fn: () => void): void {
  if (typeof queueMicrotask === 'function') {
    queueMicrotask(fn);
  } else {
    void Promise.resolve().then(fn);
  }
}

/**
 * Attempts to satisfy an `hls.js` loader request from `NextEpisodePrewarmController`
 * while back-dating `stats.loading` with real prewarm TTFB/download timing so
 * `hls.js` ABR and `hlsThroughputRef` starvation gates experience zero distortion.
 */
export function tryServePrewarmedHlsRequest<
  TContext extends LoaderContext = LoaderContext
>({
  controller,
  context,
  callbacks,
  stats,
  nowMs,
  ttlNowMs,
  onHit,
}: TryServePrewarmedHlsRequestInput<TContext>): boolean {
  if (!controller || stats.aborted) {
    return false;
  }

  const hit = controller.consumeResource(context.url, {
    rangeStart: context.rangeStart,
    rangeEnd: context.rangeEnd,
    responseType: context.responseType,
    nowMs: ttlNowMs ?? nowMs,
  });

  if (!hit) {
    return false;
  }

  const now = nowMs ?? getDefaultPerfNow();
  const dl = Math.max(1, hit.realDownloadMs);
  const ttfb = Math.max(0, hit.realTtfbMs);
  const end = now;
  const first = end - dl;
  const start = end - (ttfb + dl);

  stats.loading.start = start;
  stats.loading.first = first;
  stats.loading.end = end;
  stats.loaded = hit.byteLength;
  stats.total = hit.byteLength;
  stats.chunkCount = Math.max(1, stats.chunkCount || 0);
  stats.bwEstimate = (hit.byteLength * 8000) / dl;

  onHit?.(hit);

  scheduleMicrotask(() => {
    if (stats.aborted) {
      return;
    }
    callbacks.onSuccess(
      {
        url: hit.responseUrl,
        data: hit.data,
      },
      stats,
      context,
      undefined
    );
  });

  return true;
}

export type HlsLoaderConstructor<
  TContext extends LoaderContext = LoaderContext
> = {
  new (config: HlsConfig): Loader<TContext>;
};

export interface PrewarmAwareLoaderOptions<
  TContext extends LoaderContext = LoaderContext
> {
  shouldIntercept?: (context: TContext) => boolean;
  onPrewarmHit?: (info: {
    context: TContext;
    resourceKind: PrewarmedResourceKind;
    responseUrl: string;
    byteLength: number;
  }) => void;
  getPerfNowMs?: () => number;
  getTtlNowMs?: () => number;
}

/**
 * Wraps any `hls.js` Loader constructor (`Hls.DefaultConfig.loader`,
 * `CustomHlsJsLoader` base, or `createHlsResumeFragmentLoader` `fLoader`) so
 * matching prewarmed resources are served from memory with back-dated stats
 * and single-use eviction before falling back to `super.load(...)`.
 */
export function createPrewarmAwareLoaderClass<
  TContext extends LoaderContext = LoaderContext
>(
  BaseLoader: HlsLoaderConstructor<TContext>,
  getController: () => NextEpisodePrewarmController | null | undefined,
  options: PrewarmAwareLoaderOptions<TContext> = {}
): HlsLoaderConstructor<TContext> {
  return class PrewarmAwareHlsLoader extends BaseLoader {
    private prewarmServed = false;
    private prewarmPendingAbort: (() => void) | null = null;

    override load(
      context: TContext,
      config: LoaderConfiguration,
      callbacks: LoaderCallbacks<TContext>
    ): void {
      const controller = getController();
      if (
        controller &&
        (!options.shouldIntercept || options.shouldIntercept(context))
      ) {
        let pending = true;
        const wrappedCallbacks: LoaderCallbacks<TContext> = {
          ...callbacks,
          onSuccess: (response, stats, ctx, networkDetails) => {
            pending = false;
            this.prewarmPendingAbort = null;
            callbacks.onSuccess(response, stats, ctx, networkDetails);
          },
        };

        const served = tryServePrewarmedHlsRequest({
          controller,
          context,
          callbacks: wrappedCallbacks,
          stats: this.stats,
          nowMs: options.getPerfNowMs?.(),
          ttlNowMs: options.getTtlNowMs?.(),
          onHit: options.onPrewarmHit
            ? (entry) =>
                options.onPrewarmHit?.({
                  context,
                  resourceKind: entry.kind,
                  responseUrl: entry.responseUrl,
                  byteLength: entry.byteLength,
                })
            : undefined,
        });

        if (served) {
          this.context = context;
          this.prewarmServed = true;
          this.prewarmPendingAbort = () => {
            if (!pending) {
              return;
            }
            pending = false;
            this.stats.aborted = true;
            callbacks.onAbort?.(this.stats, context, undefined);
          };
          return;
        }
      }

      super.load(context, config, callbacks);
    }

    override abort(): void {
      if (this.prewarmServed) {
        const abortPending = this.prewarmPendingAbort;
        this.prewarmPendingAbort = null;
        if (abortPending) {
          abortPending();
        } else {
          this.stats.aborted = true;
        }
        return;
      }
      super.abort();
    }

    override destroy(): void {
      if (this.prewarmServed) {
        this.prewarmPendingAbort = null;
        this.stats.aborted = true;
        this.context = null;
        return;
      }
      super.destroy();
    }
  };
}
