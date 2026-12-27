import {
  normalizeNetworkRegion,
  parseBrowserSpeedKbps,
} from '@/lib/source-ranking/network-region';
import { PlaybackFeedbackInput } from '@/lib/types';

interface D1Statement {
  bind: (...values: unknown[]) => {
    run: () => Promise<unknown>;
  };
}

interface D1DatabaseLike {
  prepare: (query: string) => D1Statement;
}

type RuntimeSource = Record<string, unknown>;

function getSourceRankingDatabase(env?: RuntimeSource): D1DatabaseLike | null {
  const source = env || (process.env as unknown as RuntimeSource);
  const dbBinding = source.DB;

  if (
    dbBinding &&
    typeof dbBinding === 'object' &&
    typeof (dbBinding as D1DatabaseLike).prepare === 'function'
  ) {
    return dbBinding as D1DatabaseLike;
  }

  return null;
}

function createFeedbackId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }

  return `feedback-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isMissingColumnError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    /no such column/i.test(message) || /has no column named/i.test(message)
  );
}

function sanitizeBrowserSpeedLabel(label?: string | null): string | null {
  if (parseBrowserSpeedKbps(label) === null) {
    return null;
  }
  return label?.trim() || null;
}

export async function savePlaybackFeedback(
  env: RuntimeSource | undefined,
  input: PlaybackFeedbackInput,
  recordedAt = Date.now()
): Promise<boolean> {
  const dbBinding = getSourceRankingDatabase(env);
  if (!dbBinding) {
    return false;
  }

  const feedbackId = createFeedbackId();
  const sanitizedSpeedLabel = sanitizeBrowserSpeedLabel(
    input.browserSpeedLabel
  );
  const networkRegion = normalizeNetworkRegion(input.networkRegion);

  try {
    await dbBinding
      .prepare(
        `INSERT INTO playback_feedback_events
         (id, source_key, platform, playback_domain, title, playback_mode, startup_success, startup_time_ms, switched_to_proxy, browser_quality, browser_ping_ms, browser_speed_label, session_error, network_region, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        feedbackId,
        input.sourceKey,
        input.platform || null,
        input.playbackDomain || null,
        input.title || null,
        input.playbackMode,
        input.startupSuccess ? 1 : 0,
        input.startupTimeMs ?? null,
        0, // switched_to_proxy is NOT NULL and unused
        input.browserQuality || null,
        input.browserPingMs ?? null,
        sanitizedSpeedLabel,
        input.sessionError || null,
        networkRegion,
        recordedAt
      )
      .run();
  } catch (error) {
    if (!isMissingColumnError(error)) {
      throw error;
    }

    await dbBinding
      .prepare(
        `INSERT INTO playback_feedback_events
         (id, source_key, platform, playback_domain, title, playback_mode, startup_success, startup_time_ms, switched_to_proxy, browser_quality, browser_ping_ms, browser_speed_label, session_error, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        feedbackId,
        input.sourceKey,
        input.platform || null,
        input.playbackDomain || null,
        input.title || null,
        input.playbackMode,
        input.startupSuccess ? 1 : 0,
        input.startupTimeMs ?? null,
        0, // switched_to_proxy is NOT NULL and unused
        input.browserQuality || null,
        input.browserPingMs ?? null,
        sanitizedSpeedLabel,
        input.sessionError || null,
        recordedAt
      )
      .run();
  }

  return true;
}
