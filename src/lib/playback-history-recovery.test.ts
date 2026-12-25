import {
  type PlaybackHistoryRecord,
  resolvePlaybackHistoryRecovery,
} from '@/lib/playback-history-recovery';
import type { SearchResult, SourceStatus } from '@/lib/types';

function createSource(overrides: Partial<SearchResult> = {}): SearchResult {
  return {
    id: '1',
    source: 'source-a',
    title: '测试影片',
    year: '2026',
    poster: '',
    episodes: [1, 2].map(
      (n) => `https://example.com/${overrides.source || 'source-a'}/${n}.m3u8`
    ),
    source_name: '测试源',
    ...overrides,
  };
}

function createRecord(
  overrides: Partial<PlaybackHistoryRecord> = {}
): PlaybackHistoryRecord {
  return {
    index: 2,
    play_time: 96,
    ...overrides,
  };
}

describe('resolvePlaybackHistoryRecovery', () => {
  it('replaces a remembered failed history route with a source for the same episode', () => {
    const requested = createSource();
    const alternate = createSource({ source: 'alternate', id: '2' });
    const result = resolvePlaybackHistoryRecovery({
      currentSource: requested.source,
      currentId: requested.id,
      searchResults: [requested, alternate],
      detailResults: [],
      isFromPlayRecord: true,
      historyRecord: createRecord(),
      sourceStatuses: new Map<string, SourceStatus>([
        ['source-a-1', { kind: 'unavailable', fromMemory: true }],
        ['alternate-2', { kind: 'direct' }],
      ]),
    });
    expect(result.detail).toBe(alternate);
    expect(result.sources).toEqual([requested, alternate]);
    expect(result.fellBackFromHistory).toBe(true);
    expect(result.resumeEpisodeIndex).toBe(1);
    expect(result.resumeTime).toBe(94.5);
  });

  it('merges detail-only requested sources with deduplicated search candidates for history fallback', () => {
    const requested = createSource();
    const alternate = createSource({ source: 'alternate', id: '2' });
    const result = resolvePlaybackHistoryRecovery({
      currentSource: requested.source,
      currentId: requested.id,
      searchResults: [alternate, alternate],
      detailResults: [requested],
      isFromPlayRecord: true,
      historyRecord: createRecord(),
      sourceStatuses: new Map([['source-a-1', { kind: 'unavailable' }]]),
    });
    expect(result.sources).toEqual([requested, alternate]);
    expect(result.detail).toBe(alternate);
    expect(result.resumeEpisodeIndex).toBe(1);
    expect(result.resumeTime).toBe(94.5);
  });

  it('uses another history route that has the requested episode when the direct detail is incomplete', () => {
    const requested = createSource({ episodes: ['one.m3u8'] });
    const alternate = createSource({ source: 'alternate', id: '2' });
    const result = resolvePlaybackHistoryRecovery({
      currentSource: requested.source,
      currentId: requested.id,
      searchResults: [alternate],
      detailResults: [requested],
      isFromPlayRecord: true,
      historyRecord: createRecord(),
    });
    expect(result.detail).toBe(alternate);
    expect(result.resumeEpisodeIndex).toBe(1);
    expect(result.resumeTime).toBe(94.5);
  });

  it('reports a missing history episode when no route provides it', () => {
    const requested = createSource({ episodes: ['one.m3u8'] });
    const result = resolvePlaybackHistoryRecovery({
      currentSource: requested.source,
      currentId: requested.id,
      searchResults: [],
      detailResults: [requested],
      isFromPlayRecord: true,
      historyRecord: createRecord(),
    });
    expect(result.detail).toBeNull();
    expect(result.resumeEpisodeIndex).toBeNull();
    expect(result.error).toContain('第 2 集');
  });

  it('does not silently downgrade episode 16 when alternate sources only have 15 episodes', () => {
    const requested = createSource({
      episodes: Array(16).fill('episode.m3u8'),
    });
    const alternate = createSource({
      source: 'alternate',
      id: '2',
      episodes: Array(15).fill('episode.m3u8'),
    });
    const result = resolvePlaybackHistoryRecovery({
      currentSource: requested.source,
      currentId: requested.id,
      searchResults: [requested, alternate],
      detailResults: [],
      isFromPlayRecord: true,
      historyRecord: createRecord({ index: 16 }),
      sourceStatuses: new Map<string, SourceStatus>([
        ['source-a-1', { kind: 'unavailable', fromMemory: true }],
        ['alternate-2', { kind: 'direct' }],
      ]),
    });
    expect(result.detail).toBe(requested);
    expect(result.resumeEpisodeIndex).toBe(15);
  });

  it('keeps the requested source when search results still contain it', () => {
    const requested = createSource({ source: 'old-source', id: 'old-id' });
    const fallback = createSource({ source: 'new-source', id: 'new-id' });

    const result = resolvePlaybackHistoryRecovery({
      currentSource: 'old-source',
      currentId: 'old-id',
      searchResults: [fallback, requested],
      detailResults: [],
      isFromPlayRecord: true,
      historyRecord: createRecord(),
    });

    expect(result.detail).toBe(requested);
    expect(result.sources).toEqual([fallback, requested]);
    expect(result.fellBackFromHistory).toBe(false);
    expect(result.resumeEpisodeIndex).toBe(1);
    expect(result.resumeTime).toBeGreaterThan(0);
  });

  it('falls back to same-title search results for expired play-record source ids', () => {
    const replacement = createSource({ source: 'new-source', id: 'new-id' });

    const result = resolvePlaybackHistoryRecovery({
      currentSource: 'old-source',
      currentId: 'old-id',
      searchResults: [replacement],
      detailResults: [],
      isFromPlayRecord: true,
      historyRecord: createRecord(),
    });

    expect(result.detail).toBe(replacement);
    expect(result.sources).toEqual([replacement]);
    expect(result.fellBackFromHistory).toBe(true);
    expect(result.resumeEpisodeIndex).toBe(1);
    expect(result.resumeTime).toBeGreaterThan(0);
  });

  it('uses detail fallback as the final source list when search results miss', () => {
    const detail = createSource({ source: 'detail-source', id: 'detail-id' });

    const result = resolvePlaybackHistoryRecovery({
      currentSource: 'detail-source',
      currentId: 'detail-id',
      searchResults: [],
      detailResults: [detail],
      isFromPlayRecord: true,
      historyRecord: createRecord(),
    });

    expect(result.detail).toBe(detail);
    expect(result.sources).toEqual([detail]);
    expect(result.fellBackFromHistory).toBe(false);
    expect(result.resumeEpisodeIndex).toBe(1);
    expect(result.resumeTime).toBeGreaterThan(0);
  });

  it('does not fall back to a different source for non-history entry points', () => {
    const replacement = createSource({ source: 'new-source', id: 'new-id' });

    const result = resolvePlaybackHistoryRecovery({
      currentSource: 'old-source',
      currentId: 'old-id',
      searchResults: [replacement],
      detailResults: [],
      isFromPlayRecord: false,
      historyRecord: createRecord(),
    });

    expect(result.detail).toBeNull();
    expect(result.sources).toEqual([]);
    expect(result.error).toBe('未找到匹配结果');
  });

  it('reports missing episodes instead of clamping an expired history route to episode one', () => {
    const replacement = createSource({
      source: 'new-source',
      id: 'new-id',
      episodes: ['https://example.com/1.m3u8'],
    });

    const result = resolvePlaybackHistoryRecovery({
      currentSource: 'old-source',
      currentId: 'old-id',
      searchResults: [replacement],
      detailResults: [],
      isFromPlayRecord: true,
      historyRecord: createRecord({ index: 4, play_time: 240 }),
    });

    expect(result.detail).toBeNull();
    expect(result.resumeEpisodeIndex).toBeNull();
    expect(result.resumeTime).toBeNull();
    expect(result.error).toContain('第 4 集');
  });

  it('restores episode from the play record when the URL omits episode', () => {
    const requested = createSource({
      episodes: [
        'https://example.com/1.m3u8',
        'https://example.com/2.m3u8',
        'https://example.com/3.m3u8',
      ],
    });

    const result = resolvePlaybackHistoryRecovery({
      currentSource: 'source-a',
      currentId: '1',
      searchResults: [requested],
      detailResults: [],
      isFromPlayRecord: false,
      urlEpisodeIndex: null,
      historyRecord: createRecord({ index: 3, play_time: 180 }),
    });

    expect(result.resumeEpisodeIndex).toBe(2);
    expect(result.resumeTime).toBeGreaterThan(0);
    expect(result.contentKey).toBe('测试影片::2026');
  });

  it('does not invent episode one when a play record already has progress', () => {
    const requested = createSource();

    const result = resolvePlaybackHistoryRecovery({
      currentSource: 'source-a',
      currentId: '1',
      searchResults: [requested],
      detailResults: [],
      isFromPlayRecord: true,
      urlEpisodeIndex: null,
      historyRecord: createRecord({ index: 2, play_time: 96 }),
    });

    expect(result.resumeEpisodeIndex).not.toBe(0);
    expect(result.resumeEpisodeIndex).toBe(1);
  });

  it('lets an explicit URL episode win over the play-record episode', () => {
    const requested = createSource({
      episodes: [
        'https://example.com/1.m3u8',
        'https://example.com/2.m3u8',
        'https://example.com/3.m3u8',
      ],
    });

    const result = resolvePlaybackHistoryRecovery({
      currentSource: 'source-a',
      currentId: '1',
      searchResults: [requested],
      detailResults: [],
      isFromPlayRecord: false,
      urlEpisodeIndex: 0,
      historyRecord: createRecord({ index: 3, play_time: 180 }),
    });

    expect(result.resumeEpisodeIndex).toBe(0);
    expect(result.resumeTime).toBeNull();
  });

  it('reports missingRequestedEpisode for explicit ?episode=N exceeding episodes.length instead of clamping (Decision 5A)', () => {
    const requested = createSource({
      episodes: ['https://example.com/1.m3u8', 'https://example.com/2.m3u8'],
    });

    const result = resolvePlaybackHistoryRecovery({
      currentSource: 'source-a',
      currentId: '1',
      searchResults: [requested],
      detailResults: [],
      isFromPlayRecord: false,
      urlEpisodeIndex: 5,
      historyRecord: null,
    });

    expect(result.detail).toBeNull();
    expect(result.errorKind).toBe('missing-episode');
    expect(result.missingRequestedEpisode).toBe(true);
    expect(result.requestedEpisodeIndex).toBe(5);
    expect(result.resumeEpisodeIndex).toBeNull();
    expect(result.error).toContain('第 6 集');
  });

  it('treats sparse whitespace-only episode entries as missing on both history and direct entries', () => {
    const sparse = createSource({
      episodes: ['https://example.com/1.m3u8', '   '],
    });
    const alternate = createSource({
      source: 'alternate',
      id: '2',
      episodes: ['https://alt.example/1.m3u8', 'https://alt.example/2.m3u8'],
    });

    const historyRes = resolvePlaybackHistoryRecovery({
      currentSource: sparse.source,
      currentId: sparse.id,
      searchResults: [alternate],
      detailResults: [sparse],
      isFromPlayRecord: true,
      historyRecord: createRecord({ index: 2 }),
    });
    expect(historyRes.detail).toBe(alternate);
    expect(historyRes.fellBackFromHistory).toBe(true);

    const directRes = resolvePlaybackHistoryRecovery({
      currentSource: sparse.source,
      currentId: sparse.id,
      searchResults: [sparse],
      detailResults: [],
      isFromPlayRecord: false,
      urlEpisodeIndex: 1,
    });
    expect(directRes.detail).toBeNull();
    expect(directRes.missingRequestedEpisode).toBe(true);
    expect(directRes.errorKind).toBe('missing-episode');
  });
});
