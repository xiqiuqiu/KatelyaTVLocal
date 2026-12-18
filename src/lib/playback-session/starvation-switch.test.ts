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

  it('ends recovery when both probes fail without starting another probe', () => {
    const { state, probe } = afterTwoFailures();
    const failed = reducePlaybackSession(state, {
      type: 'recovery.probeFinished',
      probe,
      winner: null,
      nowMs: 31800,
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
