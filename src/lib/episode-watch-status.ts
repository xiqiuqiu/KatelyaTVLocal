import type { PlayRecord } from '@/lib/types';
import {
  type WatchProgressAuthorityMode,
  type WatchProgressRoute,
  buildLegacyPlayRecordStorageKey,
  buildWatchProgressContentKey,
  mergeWatchProgressRecords,
  parseWatchProgressStorageKey,
} from '@/lib/watch-progress';

export type EpisodeWatchState = 'unwatched' | 'in-progress' | 'watched';

export interface EpisodeWatchStatus {
  state: EpisodeWatchState;
  progressPercent: number;
  playTime: number;
  totalTime: number;
}

export interface BuildEpisodeWatchStatusMapInput {
  records: Record<string, PlayRecord>;
  contentKey: string;
  legacyRoute?: WatchProgressRoute | null;
  authorityMode: WatchProgressAuthorityMode;
}

const MIN_IN_PROGRESS_SECONDS = 15;
const WATCHED_PROGRESS_RATIO = 0.9;
const OUTRO_MIN_DURATION_SECONDS = 180;
const OUTRO_REMAINING_SECONDS = 120;

export function classifyEpisodeWatchRecord(
  record: Pick<PlayRecord, 'play_time' | 'total_time'>
): EpisodeWatchStatus {
  const playTime =
    Number.isFinite(record.play_time) && record.play_time > 0
      ? record.play_time
      : 0;
  const totalTime =
    Number.isFinite(record.total_time) && record.total_time > 0
      ? record.total_time
      : 0;

  if (playTime <= 0 || totalTime <= 0) {
    return {
      state: 'unwatched',
      progressPercent: 0,
      playTime,
      totalTime,
    };
  }

  if (playTime >= totalTime) {
    return {
      state: 'watched',
      progressPercent: 100,
      playTime,
      totalTime,
    };
  }

  if (playTime < MIN_IN_PROGRESS_SECONDS) {
    return {
      state: 'unwatched',
      progressPercent: 0,
      playTime,
      totalTime,
    };
  }

  const ratio = playTime / totalTime;
  if (
    ratio >= WATCHED_PROGRESS_RATIO ||
    (totalTime > OUTRO_MIN_DURATION_SECONDS &&
      totalTime - playTime <= OUTRO_REMAINING_SECONDS)
  ) {
    return {
      state: 'watched',
      progressPercent: 100,
      playTime,
      totalTime,
    };
  }

  const progressPercent = Math.min(99, Math.max(1, Math.round(ratio * 100)));
  return {
    state: 'in-progress',
    progressPercent,
    playTime,
    totalTime,
  };
}

function isValidEpisodeNumber(value: number): boolean {
  return Number.isInteger(value) && value >= 1;
}

export function buildEpisodeWatchStatusMap(
  input: BuildEpisodeWatchStatusMapInput
): Map<number, EpisodeWatchStatus> {
  const result = new Map<number, EpisodeWatchStatus>();
  const legacyKey =
    input.legacyRoute?.source && input.legacyRoute?.id
      ? buildLegacyPlayRecordStorageKey(
          input.legacyRoute.source,
          input.legacyRoute.id
        )
      : null;

  if (input.authorityMode === 'legacy') {
    const legacyRecord = legacyKey ? input.records[legacyKey] : null;
    if (!legacyRecord || !isValidEpisodeNumber(legacyRecord.index)) {
      return result;
    }

    const status = classifyEpisodeWatchRecord(legacyRecord);
    if (status.state !== 'unwatched') {
      result.set(legacyRecord.index, status);
    }
    return result;
  }

  const candidatesByEpisode = new Map<number, PlayRecord[]>();
  const addCandidate = (episodeNumber: number, record: PlayRecord) => {
    if (!isValidEpisodeNumber(episodeNumber)) {
      return;
    }
    const existing = candidatesByEpisode.get(episodeNumber);
    if (existing) {
      existing.push(record);
    } else {
      candidatesByEpisode.set(episodeNumber, [record]);
    }
  };

  for (const [key, record] of Object.entries(input.records)) {
    if (!record) continue;
    const parsed = parseWatchProgressStorageKey(key);
    if (parsed) {
      if (input.contentKey && parsed.contentKey === input.contentKey) {
        addCandidate(parsed.episodeIndex + 1, record);
      }
      continue;
    }

    const matchesLegacyRoute = legacyKey !== null && key === legacyKey;
    const matchesContentKey =
      Boolean(input.contentKey) &&
      buildWatchProgressContentKey({
        title: record.search_title || record.title,
        year: record.year,
      }) === input.contentKey;

    if (matchesLegacyRoute || matchesContentKey) {
      addCandidate(record.index, record);
    }
  }

  candidatesByEpisode.forEach((records, episodeNumber) => {
    const winner = mergeWatchProgressRecords(records);
    if (!winner) return;
    const status = classifyEpisodeWatchRecord(winner);
    if (status.state !== 'unwatched') {
      result.set(episodeNumber, status);
    }
  });

  return result;
}

export function upsertEpisodeWatchRecord(
  current: ReadonlyMap<number, EpisodeWatchStatus>,
  episodeNumber: number,
  record: Pick<PlayRecord, 'play_time' | 'total_time'>
): Map<number, EpisodeWatchStatus> {
  const next = new Map(current);
  if (!isValidEpisodeNumber(episodeNumber)) {
    return next;
  }

  const status = classifyEpisodeWatchRecord(record);
  if (status.state === 'unwatched') {
    next.delete(episodeNumber);
  } else {
    next.set(episodeNumber, status);
  }
  return next;
}
