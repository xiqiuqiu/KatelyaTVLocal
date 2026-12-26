import {
  createInitialPlaybackSessionState,
  reducePlaybackSession,
} from '@/lib/playback-session';
import type { SearchResult, SourceStatus } from '@/lib/types';

function createSource(
  source: string,
  id: string,
  episodes: string[] = [1, 2].map((n) => `${source}-${id}/ep-${n}.m3u8`)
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

function playingWith(
  sources: SearchResult[],
  statuses: Map<string, SourceStatus>
) {
  const loaded = reducePlaybackSession(createInitialPlaybackSessionState(), {
    type: 'sources.loaded',
    sources,
    currentSourceKey: 'current-1',
    currentEpisodeIndex: 1,
    sourceStatuses: statuses,
  }).state;
  return reducePlaybackSession(loaded, { type: 'user.play' }).state;
}

const midPlayback = { currentTime: 480 };

describe('starvation switches source immediately', () => {
  const current = createSource('current', '1');
  const verified = createSource('verified', '2');
  const unknown = createSource('unknown', '3');

  it('switches to a verified source without same-source recovery', () => {
    const state = playingWith(
      [current, verified],
      new Map<string, SourceStatus>([
        ['verified-2', { kind: 'direct', reason: '浏览器可直接播放' }],
      ])
    );

    const result = reducePlaybackSession(state, {
      type: 'recovery.runtimeEvidence',
      nowMs: 20_000,
      snapshot: midPlayback,
      evidence: {
        platform: 'hlsjs',
        stallCandidate: true,
        starved: true,
      },
    });

    expect(
      result.effects.some((effect) => effect.type === 'sameSourceRecover')
    ).toBe(false);
    expect(result.effects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'switchSource',
          sourceKey: 'verified-2',
          reason: 'auto-recovery',
        }),
      ])
    );
  });

  it('may try one unverified source once playback is already underway', () => {
    const state = playingWith(
      [current, unknown],
      new Map<string, SourceStatus>([['unknown-3', { kind: 'idle' }]])
    );

    const result = reducePlaybackSession(state, {
      type: 'recovery.runtimeEvidence',
      nowMs: 20_000,
      snapshot: midPlayback,
      evidence: {
        platform: 'hlsjs',
        stallCandidate: true,
        starved: true,
      },
    });

    expect(
      result.effects.some(
        (effect) =>
          effect.type === 'switchSource' && effect.sourceKey === 'unknown-3'
      )
    ).toBe(true);
  });

  it('prefers a verified source over an unverified one', () => {
    const state = playingWith(
      [current, unknown, verified],
      new Map<string, SourceStatus>([
        ['unknown-3', { kind: 'idle' }],
        ['verified-2', { kind: 'playable', reason: '后端测速可用' }],
      ])
    );

    const result = reducePlaybackSession(state, {
      type: 'recovery.runtimeEvidence',
      nowMs: 20_000,
      snapshot: midPlayback,
      evidence: { platform: 'hlsjs', starved: true },
    });

    expect(
      result.effects.find((effect) => effect.type === 'switchSource')
    ).toEqual(expect.objectContaining({ sourceKey: 'verified-2' }));
  });

  it('lets a mid-playback hard failure try one unverified source', () => {
    const state = playingWith(
      [current, unknown],
      new Map<string, SourceStatus>([['unknown-3', { kind: 'idle' }]])
    );

    const result = reducePlaybackSession(state, {
      type: 'recovery.runtimeEvidence',
      nowMs: 20_000,
      snapshot: midPlayback,
      evidence: {
        platform: 'hlsjs',
        stallCandidate: true,
        hardFailure: true,
      },
    });

    expect(
      result.effects.find((effect) => effect.type === 'switchSource')
    ).toEqual(expect.objectContaining({ sourceKey: 'unknown-3' }));
  });

  function afterFourFailures() {
    const sources = [
      current,
      createSource('first', '1'),
      createSource('second', '2'),
      createSource('third', '3'),
      createSource('fourth', '4'),
      createSource('alias', '1', current.episodes),
      createSource('fifth', '5', ['other.m3u8', 'https://a.test/fifth.m3u8']),
      createSource('sibling', '6', ['other.m3u8', 'https://a.test/other.m3u8']),
      createSource('sixth', '7', ['other.m3u8', 'https://b.test/sixth.m3u8']),
      createSource('seventh', '8', [
        'other.m3u8',
        'https://c.test/seventh.m3u8',
      ]),
    ];
    let state = playingWith(sources, new Map());
    const fail = () =>
      reducePlaybackSession(state, {
        type: 'recovery.runtimeEvidence',
        nowMs: 20000,
        snapshot: midPlayback,
        evidence: {
          platform: 'hlsjs',
          hardFailure: true,
          stallCandidate: true,
        },
      });
    for (const key of ['first-1', 'second-2', 'third-3', 'fourth-4']) {
      const result = fail();
      expect(result.effects).toContainEqual(
        expect.objectContaining({ type: 'switchSource', sourceKey: key })
      );
      state = reducePlaybackSession(result.state, {
        type: 'sources.loaded',
        sources,
        currentEpisodeIndex: 1,
        currentSourceKey: key,
      }).state;
    }
    state = reducePlaybackSession(state, {
      type: 'sourceChange.started',
      attemptId: 4,
      sourceKey: 'fourth-4',
    }).state;
    const last = reducePlaybackSession(state, {
      type: 'timer.sourceChangeTimeout',
      attemptId: 4,
      sourceKey: 'fourth-4',
      snapshot: { currentTime: 0 },
      nowMs: 30000,
    });
    const probe = last.state.deferredSourceRecovery?.probe;
    if (!probe) throw new Error('Expected last-chance validation');
    expect(last.effects).toContainEqual({
      type: 'probeRecoverySources',
      probe,
    });
    expect(last.effects).not.toContainEqual(
      expect.objectContaining({ type: 'showInPlayerFailure' })
    );
    return { state: last.state, probe };
  }

  it('verifies three distinct hosts after four blind failures and keeps the original resume point', () => {
    const { state, probe } = afterFourFailures();
    expect(probe).toEqual({
      position: 478.5,
      candidates: [
        { sourceKey: 'fifth-5', url: 'https://a.test/fifth.m3u8' },
        { sourceKey: 'sixth-7', url: 'https://b.test/sixth.m3u8' },
        { sourceKey: 'seventh-8', url: 'https://c.test/seventh.m3u8' },
      ],
    });
    const resumed = reducePlaybackSession(state, {
      type: 'recovery.probeFinished',
      probe,
      winner: 'sixth-7',
      nowMs: 30100,
    });
    expect(resumed.effects).toContainEqual(
      expect.objectContaining({
        type: 'switchSource',
        sourceKey: 'sixth-7',
        resumeTime: 478.5,
      })
    );
    expect(resumed.state.unverifiedRecoveryAttempts).toBe(4);
    expect(resumed.state.sourceStatuses.has('sixth-7')).toBe(false);
  });

  it('probes the remaining distinct-URL sibling in a second batch before exhausting', () => {
    const { state, probe } = afterFourFailures();
    const secondBatch = reducePlaybackSession(state, {
      type: 'recovery.probeFinished',
      probe,
      winner: null,
      nowMs: 34000,
    });
    const probe2 = secondBatch.state.deferredSourceRecovery?.probe;
    if (!probe2) throw new Error('Expected second probe batch');
    expect(probe2).toEqual({
      position: 478.5,
      candidates: [
        { sourceKey: 'sibling-6', url: 'https://a.test/other.m3u8' },
      ],
    });
    expect(secondBatch.effects).toContainEqual({
      type: 'probeRecoverySources',
      probe: probe2,
    });

    const failed = reducePlaybackSession(secondBatch.state, {
      type: 'recovery.probeFinished',
      probe: probe2,
      winner: null,
      nowMs: 38000,
    });
    expect(failed.state.recoveryStage).toBe('exhausted');
    expect(failed.effects).toContainEqual(
      expect.objectContaining({ type: 'showInPlayerFailure' })
    );
    expect(failed.state.deferredSourceRecovery).toBeNull();
  });

  it.each([
    { type: 'user.pause' },
    { type: 'user.switchEpisode', episodeIndex: 0, nowMs: 30010 },
    { type: 'user.switchSource', sourceKey: 'manual-1', nowMs: 30010 },
    { type: 'startup.activity', hidden: true, nowMs: 30010 },
    { type: 'recovery.progressHealthy', snapshot: midPlayback, nowMs: 30010 },
  ] as const)('ignores probe results after $type', (event) => {
    const { state, probe } = afterFourFailures();
    const changed = reducePlaybackSession(state, event);
    const late = reducePlaybackSession(changed.state, {
      type: 'recovery.probeFinished',
      probe,
      winner: 'fifth-5',
      nowMs: 30100,
    });
    expect(late.effects).toEqual([]);
    expect(late.state.deferredSourceRecovery).toBeNull();
  });

  it('advances across four probe batches of three hosts before exhausting at the batch cap', () => {
    const sources = [
      current,
      createSource('blind1', '1'),
      createSource('blind2', '2'),
      createSource('blind3', '3'),
      createSource('blind4', '4'),
      ...Array.from({ length: 13 }, (_, index) =>
        createSource(`cand${index + 1}`, String(index + 10), [
          'other.m3u8',
          `https://h${index + 1}.test/ep.m3u8`,
        ])
      ),
    ];
    let state = playingWith(sources, new Map());
    for (const key of ['blind1-1', 'blind2-2', 'blind3-3', 'blind4-4']) {
      const result = reducePlaybackSession(state, {
        type: 'recovery.runtimeEvidence',
        nowMs: 20000,
        snapshot: midPlayback,
        evidence: {
          platform: 'hlsjs',
          hardFailure: true,
          stallCandidate: true,
        },
      });
      expect(result.effects).toContainEqual(
        expect.objectContaining({ type: 'switchSource', sourceKey: key })
      );
      state = reducePlaybackSession(result.state, {
        type: 'sources.loaded',
        sources,
        currentEpisodeIndex: 1,
        currentSourceKey: key,
      }).state;
    }

    const batch1 = reducePlaybackSession(state, {
      type: 'recovery.runtimeEvidence',
      nowMs: 30000,
      snapshot: midPlayback,
      evidence: { platform: 'hlsjs', starved: true, stallCandidate: true },
    });
    const probe1 = batch1.state.deferredSourceRecovery?.probe;
    if (!probe1) throw new Error('Expected first probe batch');
    expect(probe1.candidates.map((c) => c.sourceKey)).toEqual([
      'cand1-10',
      'cand2-11',
      'cand3-12',
    ]);

    const batch2 = reducePlaybackSession(batch1.state, {
      type: 'recovery.probeFinished',
      probe: probe1,
      winner: null,
      nowMs: 34000,
    });
    const probe2 = batch2.state.deferredSourceRecovery?.probe;
    if (!probe2) throw new Error('Expected second probe batch');
    expect(probe2.candidates.map((c) => c.sourceKey)).toEqual([
      'cand4-13',
      'cand5-14',
      'cand6-15',
    ]);
    expect(batch2.effects).toContainEqual({
      type: 'probeRecoverySources',
      probe: probe2,
    });
    expect(batch2.effects).not.toContainEqual(
      expect.objectContaining({ type: 'showInPlayerFailure' })
    );

    const batch3 = reducePlaybackSession(batch2.state, {
      type: 'recovery.probeFinished',
      probe: probe2,
      winner: null,
      nowMs: 38000,
    });
    const probe3 = batch3.state.deferredSourceRecovery?.probe;
    if (!probe3) throw new Error('Expected third probe batch');
    expect(probe3.candidates.map((c) => c.sourceKey)).toEqual([
      'cand7-16',
      'cand8-17',
      'cand9-18',
    ]);

    const batch4 = reducePlaybackSession(batch3.state, {
      type: 'recovery.probeFinished',
      probe: probe3,
      winner: null,
      nowMs: 42000,
    });
    const probe4 = batch4.state.deferredSourceRecovery?.probe;
    if (!probe4) throw new Error('Expected fourth probe batch');
    expect(probe4.candidates.map((c) => c.sourceKey)).toEqual([
      'cand10-19',
      'cand11-20',
      'cand12-21',
    ]);

    const exhausted = reducePlaybackSession(batch4.state, {
      type: 'recovery.probeFinished',
      probe: probe4,
      winner: null,
      nowMs: 46000,
    });
    expect(exhausted.state.recoveryStage).toBe('exhausted');
    expect(exhausted.state.deferredSourceRecovery).toBeNull();
    expect(exhausted.effects).toContainEqual(
      expect.objectContaining({ type: 'showInPlayerFailure' })
    );
  });

  it('does not burn probe budget when an in-flight probe is cancelled by recovery.progressHealthy', () => {
    const { state, probe } = afterFourFailures();
    const recovered = reducePlaybackSession(state, {
      type: 'recovery.progressHealthy',
      snapshot: midPlayback,
      nowMs: 30500,
    });
    expect(recovered.state.deferredSourceRecovery).toBeNull();

    // When playback later starves again, the previously cancelled candidates
    // are still eligible to be probed instead of immediately exhausting.
    const nextStarve = reducePlaybackSession(recovered.state, {
      type: 'recovery.runtimeEvidence',
      nowMs: 40000,
      snapshot: { currentTime: 490 },
      evidence: { platform: 'hlsjs', starved: true, stallCandidate: true },
    });
    expect(nextStarve.state.deferredSourceRecovery?.probe?.candidates).toEqual(
      probe.candidates
    );
    expect(nextStarve.effects).toContainEqual(
      expect.objectContaining({ type: 'probeRecoverySources' })
    );
  });

  it('keeps the cancelled peer candidate available when a batch winner later fails', () => {
    const { state, probe } = afterFourFailures();
    const switched = reducePlaybackSession(state, {
      type: 'recovery.probeFinished',
      probe,
      winner: 'sixth-7',
      nowMs: 30500,
    });
    const loaded = reducePlaybackSession(switched.state, {
      type: 'sources.loaded',
      sources: switched.state.sources,
      currentEpisodeIndex: 1,
      currentSourceKey: 'sixth-7',
    }).state;
    const laterFailure = reducePlaybackSession(loaded, {
      type: 'recovery.runtimeEvidence',
      nowMs: 50000,
      snapshot: { currentTime: 500 },
      evidence: { platform: 'hlsjs', hardFailure: true, stallCandidate: true },
    });
    expect(
      laterFailure.state.deferredSourceRecovery?.probe?.candidates.map(
        (c) => c.sourceKey
      )
    ).toContain('fifth-5');
  });

  it('keeps a single soft stall on the same-source ladder', () => {
    const state = playingWith(
      [current, verified],
      new Map<string, SourceStatus>([['verified-2', { kind: 'direct' }]])
    );

    const result = reducePlaybackSession(state, {
      type: 'video.waiting',
      nowMs: 20_000,
      snapshot: midPlayback,
    });

    expect(
      result.effects.some((effect) => effect.type === 'switchSource')
    ).toBe(false);
    expect(result.state.recoveryStage).toBe('R0');
  });
});
