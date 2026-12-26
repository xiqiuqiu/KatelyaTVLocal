import type { RecoveryProbe } from './types';

export const RECOVERY_PROBE_SAMPLE_BYTES = 32 * 1024;
export const RECOVERY_PROBE_DEFAULT_TIMEOUT_MS = 5500;
export const RECOVERY_PROBE_MIN_THROUGHPUT_BYTES = 8 * 1024;

const RESUME_POSITION_TOLERANCE_SECONDS = 0.5;
const MAX_MASTER_PLAYLIST_HOPS = 2;

export type RecoveryProbeOutcomeStatus = 'ok' | 'dead' | 'timeout';

export interface RecoveryProbeCandidateOutcome {
  sourceKey: string;
  status: RecoveryProbeOutcomeStatus;
  httpStatus?: number | null;
  reason?: string;
  elapsedMs: number;
  /** Measured segment sample throughput in bits/sec when >= 8KB read. */
  throughputBps?: number | null;
}

export interface RecoveryProbeDetailedResult {
  winner: string | null;
  /** Winning candidate's measured segment throughput in bits/sec, if available. */
  winnerThroughputBps?: number | null;
  deadSourceKeys: string[];
  timedOutSourceKeys: string[];
  outcomes: RecoveryProbeCandidateOutcome[];
}

export interface ProbeRecoverySourcesOptions {
  fetchImpl?: typeof fetch;
  sampleBytes?: number;
}

interface ParsedHlsSegment {
  url: string;
  start: number;
  end: number;
  duration: number;
  keyUrl: string | null;
  mapUrl: string | null;
}

interface CandidateAttemptOutcome {
  status: 'ok' | 'dead';
  httpStatus?: number | null;
  reason?: string;
  throughputBps?: number | null;
}

function nowMs(): number {
  if (
    typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
  ) {
    return performance.now();
  }
  return Date.now();
}

function resolveUrlSafe(rawUri: string, baseUrl: string): string | null {
  const trimmed = rawUri.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return null;
  }
}

function isResponseOk(response: Response): boolean {
  if (typeof response.ok === 'boolean') return response.ok;
  if (typeof response.status === 'number') {
    return response.status >= 200 && response.status < 300;
  }
  return false;
}

function getHttpStatus(response: Response): number | null {
  return typeof response.status === 'number' ? response.status : null;
}

function cancelResponseBody(response: Response | null | undefined): void {
  try {
    void Promise.resolve(response?.body?.cancel?.()).catch(() => undefined);
  } catch {
    // Ignore stream cancellation errors from closed or mocked responses.
  }
}

function isMasterPlaylist(text: string): boolean {
  const normalized = text.replace(/^\uFEFF/, '');
  return (
    /^\s*#EXT-X-STREAM-INF(?::|\s|$)/im.test(normalized) &&
    !/^\s*#EXTINF:/im.test(normalized)
  );
}

function extractFirstMasterVariantUrl(
  masterText: string,
  baseUrl: string
): string | null {
  const lines = masterText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim());

  for (let i = 0; i < lines.length; i += 1) {
    if (!/^#EXT-X-STREAM-INF(?::|\s|$)/i.test(lines[i])) {
      continue;
    }

    for (let j = i + 1; j < lines.length; j += 1) {
      const nextLine = lines[j];
      if (!nextLine) continue;
      if (/^#EXT-X-STREAM-INF(?::|\s|$)/i.test(nextLine)) {
        i = j - 1;
        break;
      }
      if (nextLine.startsWith('#')) continue;

      const resolved = resolveUrlSafe(nextLine, baseUrl);
      if (resolved) return resolved;
      break;
    }
  }

  return null;
}

function parseMediaPlaylistSegments(
  playlistText: string,
  baseUrl: string
): ParsedHlsSegment[] {
  const lines = playlistText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim());

  const segments: ParsedHlsSegment[] = [];
  let activeKeyUrl: string | null = null;
  let activeMapUrl: string | null = null;
  let pendingDuration: number | null = null;
  let cumulativeTime = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;

    if (/^#EXT-X-KEY:/i.test(line)) {
      const attrs = line.slice('#EXT-X-KEY:'.length);
      const methodMatch = attrs.match(/(?:^|,)METHOD=([^,\s]+)/i);
      const method = methodMatch?.[1]?.toUpperCase();
      if (method === 'NONE') {
        activeKeyUrl = null;
      } else if (method === 'AES-128') {
        const keyFormatMatch = attrs.match(/KEYFORMAT="([^"]+)"/i);
        const keyFormat = keyFormatMatch?.[1]?.toLowerCase();
        if (!keyFormat || keyFormat === 'identity') {
          const uriMatch = attrs.match(/URI="([^"]+)"/i);
          activeKeyUrl = uriMatch ? resolveUrlSafe(uriMatch[1], baseUrl) : null;
        }
      } else {
        activeKeyUrl = null;
      }
      continue;
    }

    if (/^#EXT-X-MAP:/i.test(line)) {
      const attrs = line.slice('#EXT-X-MAP:'.length);
      const uriMatch = attrs.match(/URI="([^"]+)"/i);
      if (uriMatch) {
        activeMapUrl = resolveUrlSafe(uriMatch[1], baseUrl);
      }
      continue;
    }

    if (/^#EXTINF:/i.test(line)) {
      const match = line.match(/^#EXTINF:\s*([0-9]+(?:\.[0-9]+)?)/i);
      const parsed = match ? Number(match[1]) : 0;
      pendingDuration = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
      continue;
    }

    if (line.startsWith('#')) continue;

    if (pendingDuration !== null) {
      const duration = pendingDuration;
      pendingDuration = null;
      const resolvedUrl = resolveUrlSafe(line, baseUrl);
      if (!resolvedUrl) continue;

      const start = cumulativeTime;
      const end = start + duration;
      cumulativeTime = end;
      segments.push({
        url: resolvedUrl,
        start,
        end,
        duration,
        keyUrl: activeKeyUrl,
        mapUrl: activeMapUrl,
      });
    }
  }

  return segments;
}

function selectTargetSegment(
  segments: ParsedHlsSegment[],
  position: number
): ParsedHlsSegment {
  if (!Number.isFinite(position) || position <= 0) {
    return segments[0];
  }

  const totalDuration = segments[segments.length - 1].end;
  if (position >= totalDuration) {
    return segments[segments.length - 1];
  }

  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    if (segment.start <= position && position < segment.end) {
      return segment;
    }
  }

  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    if (
      segment.start - RESUME_POSITION_TOLERANCE_SECONDS <= position &&
      position < segment.end + RESUME_POSITION_TOLERANCE_SECONDS
    ) {
      return segment;
    }
  }

  return segments[segments.length - 1];
}

async function readSegmentSampleBytes(
  response: Response,
  sampleBytes: number,
  signal: AbortSignal
): Promise<number> {
  const body = response.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    let bytesRead = 0;
    try {
      while (bytesRead < sampleBytes) {
        if (signal.aborted) break;
        const chunk = await reader.read();
        if (chunk.done) break;
        const value = chunk.value;
        if (value && typeof value.byteLength === 'number') {
          bytesRead += value.byteLength;
        } else if (typeof value === 'string') {
          bytesRead += (value as string).length;
        }
      }
    } finally {
      try {
        void Promise.resolve(reader.cancel?.()).catch(() => undefined);
      } catch {
        // Ignore stream cancellation errors from closed or mocked readers.
      }
    }
    return bytesRead;
  }

  if (typeof response.arrayBuffer === 'function') {
    const buffer = await response.arrayBuffer();
    return buffer.byteLength;
  }

  if (typeof response.text === 'function') {
    const text = await response.text();
    return text.length;
  }

  return 0;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

async function probeSingleCandidate(
  url: string,
  position: number,
  sampleBytes: number,
  candidateSignal: AbortSignal,
  invokeFetch: typeof fetch
): Promise<CandidateAttemptOutcome | null> {
  let currentStage = 'playlist';

  try {
    const playlistResponse = await invokeFetch(url, {
      method: 'GET',
      signal: candidateSignal,
      mode: 'cors',
    });
    if (candidateSignal.aborted) {
      cancelResponseBody(playlistResponse);
      return null;
    }
    if (!isResponseOk(playlistResponse)) {
      const httpStatus = getHttpStatus(playlistResponse);
      cancelResponseBody(playlistResponse);
      return {
        status: 'dead',
        httpStatus,
        reason: `playlist-http-${httpStatus ?? 'error'}`,
      };
    }

    let mediaText = await playlistResponse.text();
    let mediaBaseUrl = playlistResponse.url || url;
    let mediaStatus = getHttpStatus(playlistResponse);
    if (candidateSignal.aborted) return null;

    const visitedMasterUrls = new Set<string>([mediaBaseUrl]);
    let masterHops = 0;

    while (isMasterPlaylist(mediaText)) {
      if (masterHops >= MAX_MASTER_PLAYLIST_HOPS) {
        return {
          status: 'dead',
          httpStatus: mediaStatus,
          reason: 'master-playlist-depth-exceeded',
        };
      }
      masterHops += 1;

      const variantUrl = extractFirstMasterVariantUrl(mediaText, mediaBaseUrl);
      if (!variantUrl || visitedMasterUrls.has(variantUrl)) {
        return {
          status: 'dead',
          httpStatus: mediaStatus,
          reason: 'empty-master-playlist',
        };
      }
      visitedMasterUrls.add(variantUrl);

      currentStage = 'level';
      const levelResponse = await invokeFetch(variantUrl, {
        method: 'GET',
        signal: candidateSignal,
        mode: 'cors',
      });
      if (candidateSignal.aborted) {
        cancelResponseBody(levelResponse);
        return null;
      }
      if (!isResponseOk(levelResponse)) {
        const httpStatus = getHttpStatus(levelResponse);
        cancelResponseBody(levelResponse);
        return {
          status: 'dead',
          httpStatus,
          reason: `level-http-${httpStatus ?? 'error'}`,
        };
      }

      mediaText = await levelResponse.text();
      mediaBaseUrl = levelResponse.url || variantUrl;
      mediaStatus = getHttpStatus(levelResponse);
      if (candidateSignal.aborted) return null;
    }

    const segments = parseMediaPlaylistSegments(mediaText, mediaBaseUrl);
    if (segments.length === 0) {
      return {
        status: 'dead',
        httpStatus: mediaStatus,
        reason: 'empty-playlist',
      };
    }

    const target = selectTargetSegment(segments, position);

    if (target.keyUrl) {
      currentStage = 'key';
      const keyResponse = await invokeFetch(target.keyUrl, {
        method: 'GET',
        signal: candidateSignal,
        mode: 'cors',
      });
      if (candidateSignal.aborted) {
        cancelResponseBody(keyResponse);
        return null;
      }
      const keyOk = isResponseOk(keyResponse);
      const keyStatus = getHttpStatus(keyResponse);
      cancelResponseBody(keyResponse);
      if (!keyOk) {
        return {
          status: 'dead',
          httpStatus: keyStatus,
          reason: `key-http-${keyStatus ?? 'error'}`,
        };
      }
    }

    if (target.mapUrl) {
      currentStage = 'map';
      const mapResponse = await invokeFetch(target.mapUrl, {
        method: 'GET',
        signal: candidateSignal,
        mode: 'cors',
      });
      if (candidateSignal.aborted) {
        cancelResponseBody(mapResponse);
        return null;
      }
      const mapOk = isResponseOk(mapResponse);
      const mapStatus = getHttpStatus(mapResponse);
      cancelResponseBody(mapResponse);
      if (!mapOk) {
        return {
          status: 'dead',
          httpStatus: mapStatus,
          reason: `map-http-${mapStatus ?? 'error'}`,
        };
      }
    }

    currentStage = 'segment';
    const segmentFetchStartMs = nowMs();
    const segmentResponse = await invokeFetch(target.url, {
      method: 'GET',
      signal: candidateSignal,
      mode: 'cors',
    });
    if (candidateSignal.aborted) {
      cancelResponseBody(segmentResponse);
      return null;
    }
    if (!isResponseOk(segmentResponse)) {
      const httpStatus = getHttpStatus(segmentResponse);
      cancelResponseBody(segmentResponse);
      return {
        status: 'dead',
        httpStatus,
        reason: `segment-http-${httpStatus ?? 'error'}`,
      };
    }

    const bytesRead = await readSegmentSampleBytes(
      segmentResponse,
      sampleBytes,
      candidateSignal
    );
    const segDownloadMs = nowMs() - segmentFetchStartMs;
    if (candidateSignal.aborted) return null;

    if (bytesRead <= 0) {
      return {
        status: 'dead',
        httpStatus: getHttpStatus(segmentResponse),
        reason: 'empty-segment',
      };
    }

    const computedThroughputBps =
      bytesRead >= RECOVERY_PROBE_MIN_THROUGHPUT_BYTES && segDownloadMs > 0
        ? Math.round((bytesRead * 8 * 1000) / segDownloadMs)
        : null;
    const throughputBps =
      computedThroughputBps != null &&
      Number.isFinite(computedThroughputBps) &&
      computedThroughputBps > 0
        ? computedThroughputBps
        : null;

    return {
      status: 'ok',
      httpStatus: getHttpStatus(segmentResponse) ?? 200,
      throughputBps,
    };
  } catch (error) {
    if (candidateSignal.aborted || isAbortError(error)) {
      return null;
    }
    return {
      status: 'dead',
      httpStatus: null,
      reason: `${currentStage}-network-error`,
    };
  }
}

/**
 * Lightweight HLS recovery probe (`manifest -> target segment first 32KB`).
 * Races all candidates under one shared deadline, never touches the DOM or
 * creates MediaSource / `Hls` instances, and separates dead lines from slow
 * timeouts so slow lines are not permanently blacklisted.
 */
export function probeRecoverySourcesDetailed(
  probe: RecoveryProbe,
  signal: AbortSignal,
  timeoutMs = RECOVERY_PROBE_DEFAULT_TIMEOUT_MS,
  options?: ProbeRecoverySourcesOptions
): Promise<RecoveryProbeDetailedResult> {
  const explicitFetch = options?.fetchImpl;
  const hasGlobalFetch = typeof globalThis.fetch === 'function';
  if (
    signal.aborted ||
    !probe.candidates.length ||
    (explicitFetch !== undefined
      ? typeof explicitFetch !== 'function'
      : !hasGlobalFetch)
  ) {
    return Promise.resolve({
      winner: null,
      deadSourceKeys: [],
      timedOutSourceKeys: [],
      outcomes: [],
    });
  }

  const invokeFetch: typeof fetch =
    explicitFetch !== undefined
      ? explicitFetch
      : (input, init) => globalThis.fetch(input, init);
  const sampleBytes =
    typeof options?.sampleBytes === 'number' &&
    Number.isFinite(options.sampleBytes) &&
    options.sampleBytes > 0
      ? Math.floor(options.sampleBytes)
      : RECOVERY_PROBE_SAMPLE_BYTES;
  const effectiveTimeoutMs =
    typeof timeoutMs === 'number' &&
    Number.isFinite(timeoutMs) &&
    timeoutMs >= 0
      ? timeoutMs
      : RECOVERY_PROBE_DEFAULT_TIMEOUT_MS;

  return new Promise<RecoveryProbeDetailedResult>((resolve) => {
    interface CandidateEntry {
      sourceKey: string;
      url: string;
      controller: AbortController;
      startedAtMs: number;
      settled: boolean;
    }

    const entries: CandidateEntry[] = probe.candidates.map(
      ({ sourceKey, url }) => ({
        sourceKey,
        url,
        controller: new AbortController(),
        startedAtMs: nowMs(),
        settled: false,
      })
    );

    const outcomes: RecoveryProbeCandidateOutcome[] = [];
    const deadKeys = new Set<string>();
    const timedOutKeys = new Set<string>();
    let remaining = entries.length;
    let settled = false;

    const abortAllRemaining = (except?: CandidateEntry) => {
      for (const entry of entries) {
        if (entry === except || entry.controller.signal.aborted) continue;
        entry.controller.abort();
      }
    };

    const finish = (
      winner: string | null,
      winningEntry?: CandidateEntry,
      winnerThroughputBps?: number | null
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', handleExternalAbort);
      abortAllRemaining(winningEntry);
      resolve({
        winner,
        ...(winner !== null
          ? { winnerThroughputBps: winnerThroughputBps ?? null }
          : {}),
        deadSourceKeys: Array.from(deadKeys),
        timedOutSourceKeys: Array.from(timedOutKeys),
        outcomes: [...outcomes],
      });
    };

    const handleExternalAbort = () => {
      finish(null);
    };

    const handleTimeout = () => {
      if (settled) return;
      const finishedAtMs = nowMs();
      for (const entry of entries) {
        if (entry.settled) continue;
        entry.settled = true;
        timedOutKeys.add(entry.sourceKey);
        outcomes.push({
          sourceKey: entry.sourceKey,
          status: 'timeout',
          httpStatus: null,
          reason: 'probe-timeout',
          elapsedMs: Math.max(0, Math.round(finishedAtMs - entry.startedAtMs)),
        });
      }
      finish(null);
    };

    const timer = setTimeout(handleTimeout, effectiveTimeoutMs);
    signal.addEventListener('abort', handleExternalAbort, { once: true });

    for (const entry of entries) {
      if (settled) break;

      void probeSingleCandidate(
        entry.url,
        probe.position,
        sampleBytes,
        entry.controller.signal,
        invokeFetch
      ).then((result) => {
        if (settled || entry.settled) return;

        if (!result) {
          // Cancelled externally or aborted before settlement.
          return;
        }

        entry.settled = true;
        const elapsedMs = Math.max(0, Math.round(nowMs() - entry.startedAtMs));

        if (result.status === 'ok') {
          const throughputBps = result.throughputBps ?? null;
          outcomes.push({
            sourceKey: entry.sourceKey,
            status: 'ok',
            httpStatus: result.httpStatus ?? 200,
            elapsedMs,
            throughputBps,
          });
          finish(entry.sourceKey, entry, throughputBps);
          return;
        }

        deadKeys.add(entry.sourceKey);
        outcomes.push({
          sourceKey: entry.sourceKey,
          status: 'dead',
          httpStatus: result.httpStatus ?? null,
          reason: result.reason,
          elapsedMs,
        });

        remaining -= 1;
        if (remaining === 0) {
          finish(null);
        }
      });
    }
  });
}

/** Thin backward-compatible wrapper returning only the winning `sourceKey`. */
export async function probeRecoverySources(
  probe: RecoveryProbe,
  signal: AbortSignal,
  timeoutMs = RECOVERY_PROBE_DEFAULT_TIMEOUT_MS
): Promise<string | null> {
  const result = await probeRecoverySourcesDetailed(probe, signal, timeoutMs);
  return result.winner;
}
