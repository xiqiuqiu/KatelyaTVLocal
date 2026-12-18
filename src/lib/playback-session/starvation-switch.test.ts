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

  function afterTwoFailures() {
    const sources = [
      current,
      createSource('first', '1'),
      createSource('second', '2'),
      createSource('alias', '1', current.episodes),
      createSource('third', '3', ['other.m3u8', 'https://a.test/third.m3u8']),
      createSource('sibling', '4', ['other.m3u8', 'https://a.test/other.m3u8']),
      createSource('fourth', '5', ['other.m3u8', 'https://b.test/fourth.m3u8']),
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
    for (const key of ['first-1', 'second-2']) {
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
      attemptId: 2,
      sourceKey: 'second-2',
    }).state;
    const last = reducePlaybackSession(state, {
      type: 'timer.sourceChangeTimeout',
      attemptId: 2,
      sourceKey: 'second-2',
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

  it('verifies two distinct hosts after two blind failures and keeps the original resume point', () => {
    const { state, probe } = afterTwoFailures();
    expect(probe).toEqual({
      position: 478.5,
      candidates: [
        { sourceKey: 'third-3', url: 'https://a.test/third.m3u8' },
        { sourceKey: 'fourth-5', url: 'https://b.test/fourth.m3u8' },
      ],
    });
    const resumed = reducePlaybackSession(state, {
      type: 'recovery.probeFinished',
      probe,
      winner: 'fourth-5',
      nowMs: 30100,
    });
    expect(resumed.effects).toContainEqual(
      expect.objectContaining({
        type: 'switchSource',
        sourceKey: 'fourth-5',
        resumeTime: 478.5,
      })
    );
    expect(resumed.state.unverifiedRecoveryAttempts).toBe(2);
    expect(resumed.state.sourceStatuses.has('fourth-5')).toBe(false);
  });

  it('probes the remaining distinct-URL sibling in a second batch before exhausting', () => {
    const { state, probe } = afterTwoFailures();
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
        { sourceKey: 'sibling-4', url: 'https://a.test/other.m3u8' },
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
    const { state, probe } = afterTwoFailures();
    const changed = reducePlaybackSession(state, event);
    const late = reducePlaybackSession(changed.state, {
      type: 'recovery.probeFinished',
      probe,
      winner: 'third-3',
      nowMs: 30100,
    });
    expect(late.effects).toEqual([]);
    expect(late.state.deferredSourceRecovery).toBeNull();
  });

  it('advances to a second probe batch when batch 1 fails and unprobed hosts remain, then exhausts at the batch cap', () => {
    const sources = [
      current,
      createSource('first', '1'),
      createSource('second', '2'),
      createSource('third', '3', ['other.m3u8', 'https://a.test/third.m3u8']),
      createSource('fourth', '4', ['other.m3u8', 'https://b.test/fourth.m3u8']),
      createSource('fifth', '5', ['other.m3u8', 'https://c.test/fifth.m3u8']),
      createSource('sixth', '6', ['other.m3u8', 'https://d.test/sixth.m3u8']),
      createSource('seventh', '7', [
        'other.m3u8',
        'https://e.test/seventh.m3u8',
      ]),
      createSource('eighth', '8', ['other.m3u8', 'https://f.test/eighth.m3u8']),
      createSource('ninth', '9', ['other.m3u8', 'https://g.test/ninth.m3u8']),
    ];
    let state = playingWith(sources, new Map());
    for (const key of ['first-1', 'second-2']) {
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
      'third-3',
      'fourth-4',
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
      'fifth-5',
      'sixth-6',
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
      'seventh-7',
      'eighth-8',
    ]);

    const exhausted = reducePlaybackSession(batch3.state, {
      type: 'recovery.probeFinished',
      probe: probe3,
      winner: null,
      nowMs: 42000,
    });
    expect(exhausted.state.recoveryStage).toBe('exhausted');
    expect(exhausted.state.deferredSourceRecovery).toBeNull();
    expect(exhausted.effects).toContainEqual(
      expect.objectContaining({ type: 'showInPlayerFailure' })
    );
  });

  it('does not burn probe budget when an in-flight probe is cancelled by recovery.progressHealthy', () => {
    const { state, probe } = afterTwoFailures();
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
    const { state, probe } = afterTwoFailures();
    const switched = reducePlaybackSession(state, {
      type: 'recovery.probeFinished',
      probe,
      winner: 'fourth-5',
      nowMs: 30500,
    });
    const loaded = reducePlaybackSession(switched.state, {
      type: 'sources.loaded',
      sources: switched.state.sources,
      currentEpisodeIndex: 1,
      currentSourceKey: 'fourth-5',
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
    ).toContain('third-3');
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
