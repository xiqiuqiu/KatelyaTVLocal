import {
  createProgressiveSourceProbeFailureStatus,
  selectProgressiveSourceProbeCandidates,
  shouldStartProgressiveSourceProbe,
} from '@/lib/progressive-source-probe';
import { SearchResult, SourceStatus } from '@/lib/types';

function createSource(
  source: string,
  id: string,
  episodes: string[] = [`https://example.com/${source}-${id}/1.m3u8`]
): SearchResult {
  return {
    id,
    source,
    title: `${source}-${id}`,
    year: '2026',
    poster: '',
    episodes,
    source_name: source,
  };
}

describe('progressive source probe scheduling', () => {
  it('does not start while playback is unstable or controlled by the user', () => {
    expect(
      shouldStartProgressiveSourceProbe({
        now: 20_000,
        stablePlaybackStartedAt: 10_000,
        stablePlaybackDelayMs: 8_000,
        isPaused: false,
        isEnded: false,
        isSeeking: false,
        isVideoLoading: false,
        isRecoveryActive: false,
        inFlight: false,
        foregroundReady: true,
      })
    ).toBe(true);

    expect(
      shouldStartProgressiveSourceProbe({
        now: 12_000,
        stablePlaybackStartedAt: 10_000,
        stablePlaybackDelayMs: 8_000,
        isPaused: false,
        isEnded: false,
        isSeeking: false,
        isVideoLoading: false,
        isRecoveryActive: false,
        inFlight: false,
        foregroundReady: true,
      })
    ).toBe(false);

    expect(
      shouldStartProgressiveSourceProbe({
        now: 20_000,
        stablePlaybackStartedAt: 10_000,
        stablePlaybackDelayMs: 8_000,
        isPaused: true,
        isEnded: false,
        isSeeking: false,
        isVideoLoading: false,
        isRecoveryActive: false,
        inFlight: false,
        foregroundReady: true,
      })
    ).toBe(false);

    expect(
      shouldStartProgressiveSourceProbe({
        now: 20_000,
        stablePlaybackStartedAt: 10_000,
        stablePlaybackDelayMs: 8_000,
        isPaused: false,
        isEnded: false,
        isSeeking: true,
        isVideoLoading: false,
        isRecoveryActive: false,
        inFlight: false,
        foregroundReady: true,
      })
    ).toBe(false);
  });

  it('defers backup work while the foreground buffer is too low', () => {
    expect(
      shouldStartProgressiveSourceProbe({
        now: 30_000,
        stablePlaybackStartedAt: 10_000,
        stablePlaybackDelayMs: 10_000,
        isPaused: false,
        isEnded: false,
        isSeeking: false,
        isVideoLoading: false,
        isRecoveryActive: false,
        inFlight: false,
        foregroundReady: false,
      })
    ).toBe(false);
  });

  it('selects one unprobed direct candidate after the current source using score order', () => {
    const current = createSource('current', '1');
    const fast = createSource('fast', '2');
    const slow = createSource('slow', '3');
    const failed = createSource('failed', '4');
    const statuses = new Map<string, SourceStatus>([
      ['fast-2', { kind: 'direct', reason: 'ranked fast', rankScore: 90 }],
      ['slow-3', { kind: 'direct', reason: 'ranked slow', rankScore: 20 }],
      ['failed-4', { kind: 'unavailable', reason: 'recent failure' }],
    ]);
    const scores = new Map([
      ['fast-2', { score: 110 }],
      ['slow-3', { score: 82 }],
      ['failed-4', { score: -20 }],
    ]);

    expect(
      selectProgressiveSourceProbeCandidates({
        sources: [current, slow, failed, fast],
        currentSourceKey: 'current-1',
        attemptedSourceKeys: new Set(['slow-3']),
        statuses,
        scores,
        currentEpisodeIndex: 0,
        limit: 1,
        getSourceKey: (source) => `${source.source}-${source.id}`,
      }).map((source) => `${source.source}-${source.id}`)
    ).toEqual(['fast-2']);
  });

  it('prepares an alternate media host for this episode before a higher-scoring same-host backup', () => {
    const current = createSource('current', '1', [
      'https://old.example.com/1',
      'https://a.example.com/2',
    ]);
    const same = createSource('same', '2', [
      'https://other.example.com/1',
      'https://a.example.com/backup/2',
    ]);
    const alternate = createSource('alternate', '3', [
      'https://a.example.com/1',
      'https://b.example.com/2',
    ]);
    const input = {
      sources: [current, same, alternate],
      currentSourceKey: 'current-1',
      attemptedSourceKeys: new Set<string>(),
      statuses: new Map<string, SourceStatus>([['same-2', { kind: 'direct' }]]),
      scores: new Map([
        ['same-2', { score: 98 }],
        ['alternate-3', { score: 74 }],
      ]),
      currentEpisodeIndex: 1,
      limit: 1,
    };
    expect(selectProgressiveSourceProbeCandidates(input)).toEqual([alternate]);
    expect(
      selectProgressiveSourceProbeCandidates({
        ...input,
        attemptedSourceKeys: new Set(['alternate-3']),
      })
    ).toEqual([same]);
  });

  it('marks background probe failures as soft unavailable, not verified', () => {
    const status = createProgressiveSourceProbeFailureStatus({
      domain: 'media.example.com',
      reason: 'metadata probe failed',
    });

    expect(status.kind).toBe('unavailable');
    expect(status.playbackMode).toBe('direct');
    expect(status.domain).toBe('media.example.com');
    expect(status.reason).toBe(
      '后台测速未通过（metadata probe failed），可手动尝试'
    );
    expect(status.localConfidence).toBe('low');
  });
});

it('spends no probe slots on aliases of active, attempted or already selected media', () => {
  const sources = ['a', 'b', 'a', 'b', 'c', 'c', 'd'].map((path, i) =>
    createSource('line', String(i), [
      'https://cdn.test/' + path + '.m3u8?sign=' + i,
    ])
  );
  expect(
    selectProgressiveSourceProbeCandidates({
      sources,
      currentSourceKey: 'line-0',
      attemptedSourceKeys: new Set(['line-1']),
      statuses: new Map(),
      scores: new Map(),
      currentEpisodeIndex: 0,
      limit: 3,
    }).map((s) => s.id)
  ).toEqual(['4', '6']);
});

describe('CN exploration slot reservation', () => {
  it('reserves the last slot for an unattempted cn-direct/cn-geofenced candidate when limit >= 2 and no CN route observed yet', () => {
    const current = createSource('globalA', '0', [
      'https://a.global.test/ep1.m3u8',
    ]);
    const global1 = createSource('globalB', '1', [
      'https://b.global.test/ep1.m3u8',
    ]);
    const global2 = createSource('globalC', '2', [
      'https://c.global.test/ep1.m3u8',
    ]);
    const global3 = createSource('globalD', '3', [
      'https://d.global.test/ep1.m3u8',
    ]);
    const cnCandidate = createSource('subo', '4', [
      'https://v.xluuss.com/ep1.m3u8',
    ]);

    const statuses = new Map<string, SourceStatus>([
      ['globalB-1', { kind: 'direct' }],
      ['globalC-2', { kind: 'direct' }],
      ['globalD-3', { kind: 'direct' }],
      ['subo-4', { kind: 'idle' }],
    ]);
    const scores = new Map([
      ['globalB-1', { score: 95 }],
      ['globalC-2', { score: 90 }],
      ['globalD-3', { score: 85 }],
      ['subo-4', { score: 40 }],
    ]);

    expect(
      selectProgressiveSourceProbeCandidates({
        sources: [current, global1, global2, global3, cnCandidate],
        currentSourceKey: 'globalA-0',
        attemptedSourceKeys: new Set(),
        statuses,
        scores,
        currentEpisodeIndex: 0,
        limit: 3,
      }).map((s) => `${s.source}-${s.id}`)
    ).toEqual(['globalB-1', 'globalC-2', 'subo-4']);
  });

  it('does not reserve an extra slot when top limit-1 already contains a CN candidate, or when hasObservedCnRoute or allowCnExploration=false or limit=1', () => {
    const current = createSource('globalA', '0', [
      'https://a.global.test/ep1.m3u8',
    ]);
    const global1 = createSource('globalB', '1', [
      'https://b.global.test/ep1.m3u8',
    ]);
    const global2 = createSource('globalC', '2', [
      'https://c.global.test/ep1.m3u8',
    ]);
    const cn1 = createSource('zy360', '3', ['https://v.maowushi.com/ep1.m3u8']);
    const cn2 = createSource('subo', '4', ['https://v.xluuss.com/ep1.m3u8']);

    const statuses = new Map<string, SourceStatus>([
      ['globalB-1', { kind: 'direct' }],
      ['globalC-2', { kind: 'direct' }],
      ['zy360-3', { kind: 'direct' }],
      ['subo-4', { kind: 'idle' }],
    ]);
    const scores = new Map([
      ['globalB-1', { score: 95 }],
      ['globalC-2', { score: 90 }],
      ['zy360-3', { score: 92 }],
      ['subo-4', { score: 40 }],
    ]);

    // zy360-3 is already in top limit-1 => keep normal order [globalB-1, zy360-3, globalC-2]
    expect(
      selectProgressiveSourceProbeCandidates({
        sources: [current, global1, global2, cn1, cn2],
        currentSourceKey: 'globalA-0',
        attemptedSourceKeys: new Set(),
        statuses,
        scores,
        currentEpisodeIndex: 0,
        limit: 3,
      }).map((s) => `${s.source}-${s.id}`)
    ).toEqual(['globalB-1', 'zy360-3', 'globalC-2']);

    // hasObservedCnRoute: true => normal order without CN reservation
    expect(
      selectProgressiveSourceProbeCandidates({
        sources: [current, global1, global2, cn2],
        currentSourceKey: 'globalA-0',
        attemptedSourceKeys: new Set(),
        statuses,
        scores,
        currentEpisodeIndex: 0,
        limit: 2,
        hasObservedCnRoute: true,
      }).map((s) => `${s.source}-${s.id}`)
    ).toEqual(['globalB-1', 'globalC-2']);

    // allowCnExploration: false => normal order without CN reservation
    expect(
      selectProgressiveSourceProbeCandidates({
        sources: [current, global1, global2, cn2],
        currentSourceKey: 'globalA-0',
        attemptedSourceKeys: new Set(),
        statuses,
        scores,
        currentEpisodeIndex: 0,
        limit: 2,
        allowCnExploration: false,
      }).map((s) => `${s.source}-${s.id}`)
    ).toEqual(['globalB-1', 'globalC-2']);

    // limit: 1 => never replaces the single slot
    expect(
      selectProgressiveSourceProbeCandidates({
        sources: [current, global1, global2, cn2],
        currentSourceKey: 'globalA-0',
        attemptedSourceKeys: new Set(),
        statuses,
        scores,
        currentEpisodeIndex: 0,
        limit: 1,
      }).map((s) => `${s.source}-${s.id}`)
    ).toEqual(['globalB-1']);
  });

  it('skips unavailable or already-attempted CN candidates when picking the exploration slot', () => {
    const current = createSource('globalA', '0', [
      'https://a.global.test/ep1.m3u8',
    ]);
    const global1 = createSource('globalB', '1', [
      'https://b.global.test/ep1.m3u8',
    ]);
    const global2 = createSource('globalC', '2', [
      'https://c.global.test/ep1.m3u8',
    ]);
    const cnUnavailable = createSource('subo', '3', [
      'https://v.xluuss.com/ep1.m3u8',
    ]);
    const cnAttempted = createSource('ffzy', '4', [
      'https://v.ffzy-ting.com/ep1.m3u8',
    ]);
    const cnAvailable = createSource('zy360', '5', [
      'https://v.maowushi.com/ep1.m3u8',
    ]);

    const statuses = new Map<string, SourceStatus>([
      ['globalB-1', { kind: 'direct' }],
      ['globalC-2', { kind: 'direct' }],
      ['subo-3', { kind: 'unavailable' }],
      ['ffzy-4', { kind: 'idle' }],
      ['zy360-5', { kind: 'idle' }],
    ]);
    const scores = new Map([
      ['globalB-1', { score: 95 }],
      ['globalC-2', { score: 90 }],
      ['subo-3', { score: 80 }],
      ['ffzy-4', { score: 70 }],
      ['zy360-5', { score: 30 }],
    ]);

    expect(
      selectProgressiveSourceProbeCandidates({
        sources: [
          current,
          global1,
          global2,
          cnUnavailable,
          cnAttempted,
          cnAvailable,
        ],
        currentSourceKey: 'globalA-0',
        attemptedSourceKeys: new Set(['ffzy-4']),
        statuses,
        scores,
        currentEpisodeIndex: 0,
        limit: 2,
      }).map((s) => `${s.source}-${s.id}`)
    ).toEqual(['globalB-1', 'zy360-5']);
  });

  it('explores one CN candidate on the second probe tick when limit is 1 and no CN route has been observed', () => {
    const current = createSource('globalA', '0', [
      'https://a.global.test/ep1.m3u8',
    ]);
    const global1 = createSource('globalB', '1', [
      'https://b.global.test/ep1.m3u8',
    ]);
    const global2 = createSource('globalC', '2', [
      'https://c.global.test/ep1.m3u8',
    ]);
    const cnCandidate = createSource('zy360', '3', [
      'https://v.maowushi.com/ep1.m3u8',
    ]);

    const statuses = new Map<string, SourceStatus>([
      ['globalB-1', { kind: 'direct' }],
      ['globalC-2', { kind: 'direct' }],
      ['zy360-3', { kind: 'idle' }],
    ]);
    const scores = new Map([
      ['globalB-1', { score: 95 }],
      ['globalC-2', { score: 90 }],
      ['zy360-3', { score: 40 }],
    ]);

    // Tick 1: attempted empty -> top ranked alternate
    expect(
      selectProgressiveSourceProbeCandidates({
        sources: [current, global1, global2, cnCandidate],
        currentSourceKey: 'globalA-0',
        attemptedSourceKeys: new Set(),
        statuses,
        scores,
        currentEpisodeIndex: 0,
        limit: 1,
      }).map((s) => `${s.source}-${s.id}`)
    ).toEqual(['globalB-1']);

    // Tick 2: 1 global already attempted, no CN attempted/observed yet -> explores CN candidate
    expect(
      selectProgressiveSourceProbeCandidates({
        sources: [current, global1, global2, cnCandidate],
        currentSourceKey: 'globalA-0',
        attemptedSourceKeys: new Set(['globalB-1']),
        statuses,
        scores,
        currentEpisodeIndex: 0,
        limit: 1,
      }).map((s) => `${s.source}-${s.id}`)
    ).toEqual(['zy360-3']);

    // Once CN route is observed, returns to pure score ranking
    expect(
      selectProgressiveSourceProbeCandidates({
        sources: [current, global1, global2, cnCandidate],
        currentSourceKey: 'globalA-0',
        attemptedSourceKeys: new Set(['globalB-1']),
        statuses,
        scores,
        currentEpisodeIndex: 0,
        limit: 1,
        hasObservedCnRoute: true,
      }).map((s) => `${s.source}-${s.id}`)
    ).toEqual(['globalC-2']);
  });
});
