import type { SearchResult, SourceStatus, SourceVideoInfo } from '@/lib/types';
import { SOURCE_CORS_BLOCKED_REASON } from '@/lib/types';

import {
  clearAttemptedLedgersOnEpisodeChange,
  clearAttemptedLedgersOnTitleChange,
} from './attempted-ledgers';
import {
  buildSourceAvailabilityList,
  resolveSourceStatusEvidence,
  selectInitialSourceCandidate,
  selectInitialSourceCandidates,
  selectRecoveryCandidate,
  selectRecoveryProbeCandidates,
} from './index';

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

function createSelectionScore(
  source: SearchResult,
  score: number,
  originalIndex: number
) {
  const sourceKey = `${source.source}-${source.id}`;
  return {
    sourceKey,
    score,
    reason: '测试排序',
    source,
    originalIndex,
  };
}

describe('buildSourceAvailabilityList', () => {
  it('keeps the current source first and blocks manual switching to it', () => {
    const current = createSource('current', '1');
    const other = createSource('other', '2');

    const list = buildSourceAvailabilityList({
      sources: [other, current],
      currentSourceKey: 'current-1',
      currentEpisodeIndex: 0,
    });

    expect(list.map((item) => item.sourceKey)).toEqual([
      'current-1',
      'other-2',
    ]);
    expect(list[0]).toMatchObject({
      isCurrent: true,
      manualSwitch: {
        mode: 'blocked',
        reason: '当前正在播放此线路',
      },
      autoRecovery: {
        eligible: false,
        reason: '当前正在播放此线路',
      },
    });
  });

  it('blocks a source that lacks the current episode URL', () => {
    const list = buildSourceAvailabilityList({
      sources: [createSource('short', '1', ['episode-1.m3u8'])],
      currentEpisodeIndex: 2,
    });

    expect(list[0]).toMatchObject({
      episode: {
        exists: false,
        url: null,
        reason: '当前集不可用',
      },
      manualSwitch: {
        mode: 'blocked',
        reason: '当前集不可用',
      },
      autoRecovery: {
        eligible: false,
        reason: '当前集不可用',
      },
    });
  });

  it('rescues an unavailable source when backend metrics show it is playable', () => {
    const statuses = new Map<string, SourceStatus>([
      [
        'rescued-1',
        {
          kind: 'unavailable',
          reason: '该源近期在本机不可用',
          fromMemory: true,
        },
      ],
    ]);
    const measured = new Map<string, SourceVideoInfo>([
      [
        'rescued-1',
        {
          quality: '1080p',
          loadSpeed: '后端 2.4 MB/s · 280ms',
          pingTime: 280,
          speedSource: 'backend',
          speedPending: false,
        },
      ],
    ]);

    const list = buildSourceAvailabilityList({
      sources: [createSource('rescued', '1')],
      currentEpisodeIndex: 0,
      statuses,
      measured,
    });

    expect(list[0]).toMatchObject({
      availabilityKind: 'playable',
      evidenceKind: 'backend-playable',
      manualSwitch: {
        mode: 'switch-now',
        reason: '后端测速可用，可尝试播放',
      },
      autoRecovery: {
        eligible: true,
        reason: '后端测速可用，可尝试播放',
      },
    });
  });

  it('excludes a CORS-blocked source from startup and recovery despite older backend speed', () => {
    const inputs = {
      sources: [createSource('blocked', '1')],
      currentEpisodeIndex: 0,
      statuses: new Map<string, SourceStatus>([
        [
          'blocked-1',
          { kind: 'unavailable', reason: SOURCE_CORS_BLOCKED_REASON },
        ],
      ]),
      measured: new Map<string, SourceVideoInfo>([
        [
          'blocked-1',
          {
            quality: '1080p',
            loadSpeed: '2 MB/s',
            pingTime: 50,
            speedSource: 'backend',
          },
        ],
      ]),
    };

    expect(selectInitialSourceCandidate(inputs)).toBeNull();
    expect(
      selectRecoveryCandidate({
        ...inputs,
        allowUnverifiedFallback: true,
      })
    ).toBeNull();
  });

  it('rescues an unavailable source when browser metrics show it is playable', () => {
    const statuses = new Map<string, SourceStatus>([
      [
        'browser-1',
        {
          kind: 'unavailable',
          reason: '该源近期在本机不可用',
          fromMemory: true,
        },
      ],
    ]);
    const measured = new Map<string, SourceVideoInfo>([
      [
        'browser-1',
        {
          quality: '1080p',
          loadSpeed: '2.1 MB/s',
          pingTime: 180,
          speedSource: 'browser',
          speedPending: false,
          hasError: false,
        },
      ],
    ]);

    const list = buildSourceAvailabilityList({
      sources: [createSource('browser', '1')],
      currentEpisodeIndex: 0,
      statuses,
      measured,
    });

    // Symptom lock: cards can show speed yet still render 不可用 when only
    // browser metrics exist. Browser playable evidence must rescue too.
    expect(list[0]?.availabilityKind).toBe('playable');
    expect(list[0]?.manualSwitch.mode).toBe('switch-now');
    expect(list[0]?.effectiveStatus?.kind).not.toBe('unavailable');
  });
});

describe('selectRecoveryCandidate', () => {
  it('selects the first automatic recovery eligible source', () => {
    const [current, unknown, direct] = [
      createSource('current', '1'),
      createSource('unknown', '2'),
      createSource('direct', '3'),
    ];
    const statuses = new Map<string, SourceStatus>([
      ['unknown-2', { kind: 'idle' }],
      ['direct-3', { kind: 'direct', reason: '浏览器可直接播放' }],
    ]);

    const candidate = selectRecoveryCandidate({
      sources: [current, unknown, direct],
      currentSourceKey: 'current-1',
      currentEpisodeIndex: 0,
      statuses,
    });

    expect(candidate?.sourceKey).toBe('direct-3');
    expect(candidate?.source).toBe(direct);
  });

  it('never selects unknown sources for automatic recovery by default', () => {
    const statuses = new Map<string, SourceStatus>([
      ['unknown-2', { kind: 'idle' }],
      ['probing-3', { kind: 'probing', reason: '检测中' }],
    ]);

    const candidate = selectRecoveryCandidate({
      sources: [
        createSource('current', '1'),
        createSource('unknown', '2'),
        createSource('probing', '3'),
      ],
      currentSourceKey: 'current-1',
      currentEpisodeIndex: 0,
      statuses,
    });

    expect(candidate).toBeNull();
  });

  it('startup fallback may select an idle source when no verified alt exists', () => {
    const statuses = new Map<string, SourceStatus>([
      ['unknown-2', { kind: 'idle' }],
      ['probing-3', { kind: 'probing', reason: '检测中' }],
    ]);

    const candidate = selectRecoveryCandidate({
      sources: [
        createSource('current', '1'),
        createSource('unknown', '2'),
        createSource('probing', '3'),
      ],
      currentSourceKey: 'current-1',
      currentEpisodeIndex: 0,
      statuses,
      allowUnverifiedFallback: true,
    });

    expect(candidate?.sourceKey).toBe('unknown-2');
  });

  it('startup fallback still prefers a verified direct source over idle', () => {
    const statuses = new Map<string, SourceStatus>([
      ['unknown-2', { kind: 'idle' }],
      ['direct-3', { kind: 'direct', reason: '浏览器可直接播放' }],
    ]);

    const candidate = selectRecoveryCandidate({
      sources: [
        createSource('current', '1'),
        createSource('unknown', '2'),
        createSource('direct', '3'),
      ],
      currentSourceKey: 'current-1',
      currentEpisodeIndex: 0,
      statuses,
      allowUnverifiedFallback: true,
    });

    expect(candidate?.sourceKey).toBe('direct-3');
  });

  it('skips current and already-attempted auto-recovery sources', () => {
    const statuses = new Map<string, SourceStatus>([
      ['direct-2', { kind: 'direct', reason: '浏览器可直接播放' }],
      ['direct-3', { kind: 'direct', reason: '浏览器可直接播放' }],
    ]);

    const candidate = selectRecoveryCandidate({
      sources: [
        createSource('current', '1'),
        createSource('direct', '2'),
        createSource('direct', '3'),
      ],
      currentSourceKey: 'current-1',
      currentEpisodeIndex: 0,
      statuses,
      attemptedSourceKeys: new Set(['direct-2']),
    });

    expect(candidate?.sourceKey).toBe('direct-3');
  });

  it('prefers the higher selection score among auto-eligible sources', () => {
    const statuses = new Map<string, SourceStatus>([
      ['slow-2', { kind: 'direct', reason: '慢' }],
      ['fast-3', { kind: 'direct', reason: '快' }],
    ]);
    const sourceSelectionScores = new Map([
      [
        'slow-2',
        {
          sourceKey: 'slow-2',
          score: 10,
          reason: '慢',
          source: createSource('slow', '2'),
          originalIndex: 1,
        },
      ],
      [
        'fast-3',
        {
          sourceKey: 'fast-3',
          score: 90,
          reason: '快',
          source: createSource('fast', '3'),
          originalIndex: 2,
        },
      ],
    ]);

    const candidate = selectRecoveryCandidate({
      sources: [
        createSource('current', '1'),
        createSource('slow', '2'),
        createSource('fast', '3'),
      ],
      currentSourceKey: 'current-1',
      currentEpisodeIndex: 0,
      statuses,
      sourceSelectionScores,
    });

    expect(candidate?.sourceKey).toBe('fast-3');
  });
});

describe('shared eligibility model for manual vs auto', () => {
  it('keeps unknown tryable manually while excluding it from auto recovery', () => {
    const list = buildSourceAvailabilityList({
      sources: [createSource('unknown', '1')],
      currentEpisodeIndex: 0,
      statuses: new Map([['unknown-1', { kind: 'idle' }]]),
    });

    expect(list[0]).toMatchObject({
      availabilityKind: 'unknown',
      manualSwitch: { mode: 'probe-first' },
      autoRecovery: { eligible: false },
    });
  });

  it('keeps probing switch-now for manual while excluding it from auto recovery', () => {
    const list = buildSourceAvailabilityList({
      sources: [createSource('probing', '1')],
      currentEpisodeIndex: 0,
      statuses: new Map([
        ['probing-1', { kind: 'probing', reason: '检测中，可尝试播放' }],
      ]),
    });

    expect(list[0]).toMatchObject({
      availabilityKind: 'probing',
      manualSwitch: { mode: 'switch-now' },
      autoRecovery: { eligible: false },
    });
  });

  it('makes every auto-eligible source manually switch-now', () => {
    const statuses = new Map<string, SourceStatus>([
      ['direct-1', { kind: 'direct', reason: '浏览器可直接播放' }],
      ['playable-2', { kind: 'playable', reason: '可尝试播放' }],
    ]);

    const list = buildSourceAvailabilityList({
      sources: [createSource('direct', '1'), createSource('playable', '2')],
      currentEpisodeIndex: 0,
      statuses,
    });

    for (const item of list) {
      if (item.autoRecovery.eligible) {
        expect(item.manualSwitch.mode).toBe('switch-now');
      }
    }
  });
});

describe('initial source selection', () => {
  it('preserves score order among direct and playable sources', () => {
    const direct = createSource('direct', '1');
    const playable = createSource('playable', '2');
    const candidate = selectInitialSourceCandidate({
      sources: [direct, playable],
      currentEpisodeIndex: 0,
      statuses: new Map<string, SourceStatus>([
        ['direct-1', { kind: 'direct' }],
        ['playable-2', { kind: 'playable' }],
      ]),
      sourceSelectionScores: new Map([
        ['direct-1', createSelectionScore(direct, 50, 0)],
        ['playable-2', createSelectionScore(playable, 80, 1)],
      ]),
    });

    expect(candidate?.sourceKey).toBe('playable-2');
  });
});

describe('same-host recovery candidates', () => {
  const sources = [
    createSource('subo', '1', ['https://cdn.subo.example/1.m3u8']),
    createSource('subocaiji', '2', ['https://cdn.subo.example/2.m3u8']),
    createSource('other', '3', ['https://cdn.other.example/3.m3u8']),
  ];
  const scores = new Map(
    sources.map((source, index) => [
      `${source.source}-${source.id}`,
      createSelectionScore(source, 100 - index, index),
    ])
  );

  it('tries another host before a sibling of the failing line', () => {
    const statuses = new Map<string, SourceStatus>([
      ['subocaiji-2', { kind: 'direct' }],
      ['other-3', { kind: 'direct' }],
    ]);
    expect(
      selectRecoveryCandidate({
        sources,
        currentSourceKey: 'subo-1',
        currentEpisodeIndex: 0,
        statuses,
        sourceSelectionScores: scores,
      })?.sourceKey
    ).toBe('other-3');
  });

  it('still reaches the same-host sibling once other hosts are tried', () => {
    expect(
      selectRecoveryCandidate({
        sources,
        currentSourceKey: 'subo-1',
        currentEpisodeIndex: 0,
        sourceSelectionScores: scores,
        attemptedSourceKeys: new Set(['other-3']),
        allowUnverifiedFallback: true,
      })?.sourceKey
    ).toBe('subocaiji-2');
  });

  it('demotes same-host siblings in blind fallback too', () => {
    expect(
      selectRecoveryCandidate({
        sources,
        currentSourceKey: 'subo-1',
        currentEpisodeIndex: 0,
        sourceSelectionScores: scores,
        allowUnverifiedFallback: true,
      })?.sourceKey
    ).toBe('other-3');
  });
});

describe('failed background probes', () => {
  const probeFailed: SourceStatus = {
    kind: 'unavailable',
    reason: '后台测速未通过（CORS），可手动尝试',
    fromMemory: true,
    localConfidence: 'low',
  };
  const sources = [
    createSource('current', '1'),
    createSource('failed', '2'),
    createSource('untested', '3'),
  ];

  it('are not verified recovery candidates', () => {
    expect(
      selectRecoveryCandidate({
        sources,
        currentSourceKey: 'current-1',
        currentEpisodeIndex: 0,
        statuses: new Map([['failed-2', probeFailed]]),
      })
    ).toBeNull();
  });

  it('rank behind untested lines in blind fallback', () => {
    const statuses = new Map([['failed-2', probeFailed]]);
    const first = selectRecoveryCandidate({
      sources,
      currentSourceKey: 'current-1',
      currentEpisodeIndex: 0,
      statuses,
      allowUnverifiedFallback: true,
    });
    expect(first?.sourceKey).toBe('untested-3');

    const second = selectRecoveryCandidate({
      sources,
      currentSourceKey: 'current-1',
      currentEpisodeIndex: 0,
      statuses,
      attemptedSourceKeys: new Set(['untested-3']),
      allowUnverifiedFallback: true,
    });
    expect(second?.sourceKey).toBe('failed-2');
  });

  it('can still be tried manually after a probe', () => {
    const item = buildSourceAvailabilityList({
      sources,
      currentSourceKey: 'current-1',
      currentEpisodeIndex: 0,
      statuses: new Map([['failed-2', probeFailed]]),
    }).find((entry) => entry.sourceKey === 'failed-2');
    expect(item?.manualSwitch.mode).toBe('probe-first');
  });

  it('keeps a confident unavailable record out of blind fallback', () => {
    expect(
      selectRecoveryCandidate({
        sources: sources.slice(0, 2),
        currentSourceKey: 'current-1',
        currentEpisodeIndex: 0,
        statuses: new Map<string, SourceStatus>([
          ['failed-2', { kind: 'unavailable', fromMemory: true }],
        ]),
        allowUnverifiedFallback: true,
      })
    ).toBeNull();
  });
});

describe('source status evidence freshness', () => {
  const rememberedUnavailable: SourceStatus = {
    kind: 'unavailable',
    reason: '旧记忆不可用',
    fromMemory: true,
  };
  const rememberedDirect: SourceStatus = {
    kind: 'direct',
    reason: '旧记忆可用',
    fromMemory: true,
  };

  it('keeps current playable evidence over remembered unavailable', () => {
    const current: SourceStatus = { kind: 'direct', reason: '本次探测可用' };

    expect(resolveSourceStatusEvidence(current, rememberedUnavailable)).toBe(
      current
    );
  });

  it('keeps current unavailable evidence over remembered playable', () => {
    const current: SourceStatus = {
      kind: 'unavailable',
      reason: '本次探测失败',
    };

    expect(resolveSourceStatusEvidence(current, rememberedDirect)).toBe(
      current
    );
  });

  it('uses remembered unavailable when current evidence is absent', () => {
    expect(resolveSourceStatusEvidence(undefined, rememberedUnavailable)).toBe(
      rememberedUnavailable
    );
  });
});

describe('auto-recovery vs probe-scheduling attempted ledgers', () => {
  it('clears only auto-recovery attempted when the episode changes', () => {
    const next = clearAttemptedLedgersOnEpisodeChange({
      autoRecoveryAttempted: new Set(['a-1', 'b-2']),
      probeSchedulingAttempted: new Set(['probe-3', 'probe-4']),
    });

    expect(Array.from(next.autoRecoveryAttempted)).toEqual([]);
    expect(Array.from(next.probeSchedulingAttempted)).toEqual([
      'probe-3',
      'probe-4',
    ]);
  });

  it('clears both ledgers when the title changes', () => {
    const next = clearAttemptedLedgersOnTitleChange();

    expect(Array.from(next.autoRecoveryAttempted)).toEqual([]);
    expect(Array.from(next.probeSchedulingAttempted)).toEqual([]);
  });
});

it.each([true, false])(
  'avoids aliases of current and failed media in recovery (verified=%s)',
  (verified) => {
    const sources = [
      createSource('a', '1', ['https://a.test/index.m3u8?id=1&token=old']),
      createSource('b', '2', ['https://b.test/live.m3u8']),
      createSource('alias', '3', ['https://a.test/index.m3u8?token=new&id=1']),
      createSource('alias', '4', ['https://b.test/live.m3u8']),
      createSource('fresh', '5', ['https://a.test/index.m3u8?id=2']),
    ];
    const input = {
      sources,
      currentSourceKey: 'b-2',
      currentEpisodeIndex: 0,
      attemptedSourceKeys: new Set(['a-1']),
      allowUnverifiedFallback: true,
      statuses: new Map(
        sources.map((s) => [
          s.source + '-' + s.id,
          { kind: verified ? 'direct' : 'idle' } as SourceStatus,
        ])
      ),
    };
    expect(selectRecoveryCandidate(input)?.sourceKey).toBe('fresh-5');
    expect(
      selectRecoveryCandidate({ ...input, sources: sources.slice(0, 4) })
    ).toBeNull();
    expect(
      buildSourceAvailabilityList(input).find((i) => i.sourceKey === 'alias-4')
        ?.manualSwitch.mode
    ).toBe(verified ? 'switch-now' : 'probe-first');
  }
);

describe('initial candidate episodeMediaKey deduplication', () => {
  it('skips aliases of CORS-blocked or hard-unavailable URLs and deduplicates by episodeMediaKey', () => {
    const sources = [
      createSource('blocked', '1', [
        'https://cdn.blocked.example/ep1.m3u8?token=old',
      ]),
      createSource('blocked-alias', '2', [
        'http://cdn.blocked.example/ep1.m3u8?token=new',
      ]),
      createSource('dup-a', '3', ['https://cdn.good.example/ep1.m3u8?t=1']),
      createSource('dup-b', '4', ['https://cdn.good.example/ep1.m3u8?t=2']),
      createSource('other', '5', ['https://cdn.other.example/ep1.m3u8']),
    ];
    const statuses = new Map<string, SourceStatus>([
      [
        'blocked-1',
        { kind: 'unavailable', reason: SOURCE_CORS_BLOCKED_REASON },
      ],
      ['blocked-alias-2', { kind: 'idle' }],
      ['dup-a-3', { kind: 'direct' }],
      ['dup-b-4', { kind: 'direct' }],
      ['other-5', { kind: 'idle' }],
    ]);

    const candidates = selectInitialSourceCandidates({
      sources,
      currentEpisodeIndex: 0,
      statuses,
    });

    expect(candidates.map((item) => item.sourceKey)).toEqual([
      'dup-a-3',
      'other-5',
    ]);
    expect(
      selectInitialSourceCandidate({
        sources,
        currentEpisodeIndex: 0,
        statuses,
      })?.sourceKey
    ).toBe('dup-a-3');
  });
});

describe('authFailedSourceKeys recovery retry', () => {
  it('allows an alternate source with a different signed token when the previous attempt failed with 401/403', () => {
    const sources = [
      createSource('expired', '1', [
        'https://cdn.signed.example/ep1.m3u8?id=7&token=expired-1',
      ]),
      createSource('same-token', '2', [
        'https://cdn.signed.example/ep1.m3u8?token=expired-1&id=7',
      ]),
      createSource('fresh-token', '3', [
        'https://cdn.signed.example/ep1.m3u8?id=7&token=fresh-2',
      ]),
    ];
    const statuses = new Map<string, SourceStatus>([
      ['same-token-2', { kind: 'direct' }],
      ['fresh-token-3', { kind: 'direct' }],
    ]);

    expect(
      selectRecoveryCandidate({
        sources,
        currentSourceKey: 'expired-1',
        currentEpisodeIndex: 0,
        statuses,
        authFailedSourceKeys: new Set(['expired-1']),
      })?.sourceKey
    ).toBe('fresh-token-3');

    // Without authFailedSourceKeys, the tokenized alias stays blocked.
    expect(
      selectRecoveryCandidate({
        sources,
        currentSourceKey: 'expired-1',
        currentEpisodeIndex: 0,
        statuses,
      })
    ).toBeNull();
  });
});

describe('selectRecoveryProbeCandidates blind-spot fixes', () => {
  it('does not let probing panel status or soft-unavailable hide viable recovery probe targets', () => {
    const sources = [
      createSource('current', '1', ['https://cdn.cur.example/1.m3u8']),
      createSource('probing-a', '2', ['https://cdn.a.example/1.m3u8']),
      createSource('soft-fail', '3', ['https://cdn.b.example/1.m3u8']),
      createSource('hard-fail', '4', ['https://cdn.c.example/1.m3u8']),
    ];
    const statuses = new Map<string, SourceStatus>([
      ['probing-a-2', { kind: 'probing', reason: '检测中' }],
      [
        'soft-fail-3',
        {
          kind: 'unavailable',
          reason: '后台测速超时',
          localConfidence: 'low',
        },
      ],
      ['hard-fail-4', { kind: 'unavailable', reason: '404' }],
    ]);

    const probes = selectRecoveryProbeCandidates({
      sources,
      currentSourceKey: 'current-1',
      currentEpisodeIndex: 0,
      statuses,
    });

    expect(probes.map((p) => p.sourceKey)).toEqual([
      'probing-a-2',
      'soft-fail-3',
    ]);
  });

  it('still prioritizes unknown sources ahead of probing and soft-unavailable sources', () => {
    const sources = [
      createSource('current', '1', ['https://cdn.cur.example/1.m3u8']),
      createSource('soft-fail', '2', ['https://cdn.a.example/1.m3u8']),
      createSource('probing', '3', ['https://cdn.b.example/1.m3u8']),
      createSource('unknown-a', '4', ['https://cdn.c.example/1.m3u8']),
      createSource('unknown-b', '5', ['https://cdn.d.example/1.m3u8']),
    ];
    const statuses = new Map<string, SourceStatus>([
      ['soft-fail-2', { kind: 'unavailable', localConfidence: 'low' }],
      ['probing-3', { kind: 'probing' }],
      ['unknown-a-4', { kind: 'idle' }],
      ['unknown-b-5', { kind: 'idle' }],
    ]);

    const probes = selectRecoveryProbeCandidates({
      sources,
      currentSourceKey: 'current-1',
      currentEpisodeIndex: 0,
      statuses,
    });

    expect(probes.map((p) => p.sourceKey)).toEqual([
      'unknown-a-4',
      'unknown-b-5',
      'probing-3',
    ]);
  });

  it('demotes known dead domains behind healthy domains in automatic selection and probing while keeping them manually selectable', () => {
    const deadA = createSource('dead-a', '1', ['https://dead.cdn/1.m3u8']);
    const deadB = createSource('dead-b', '2', ['https://dead.cdn/2.m3u8']);
    const healthy = createSource('healthy', '3', ['https://good.cdn/3.m3u8']);
    const current = createSource('current', '0', ['https://cur.cdn/0.m3u8']);
    const sources = [current, deadA, deadB, healthy];
    const scores = new Map([
      ['dead-a-1', createSelectionScore(deadA, 100, 1)],
      ['dead-b-2', createSelectionScore(deadB, 90, 2)],
      ['healthy-3', createSelectionScore(healthy, 10, 3)],
    ]);
    const demotedDomains = new Set(['dead.cdn']);

    // Verified auto-recovery picks healthy domain over higher-scored demoted domains
    expect(
      selectRecoveryCandidate({
        sources,
        currentSourceKey: 'current-0',
        currentEpisodeIndex: 0,
        statuses: new Map<string, SourceStatus>([
          ['dead-a-1', { kind: 'direct' }],
          ['healthy-3', { kind: 'direct' }],
        ]),
        sourceSelectionScores: scores,
        demotedDomains,
      })?.sourceKey
    ).toBe('healthy-3');

    // Unverified fallback also sorts healthy domain strictly ahead of demoted domains
    expect(
      selectRecoveryCandidate({
        sources,
        currentSourceKey: 'current-0',
        currentEpisodeIndex: 0,
        sourceSelectionScores: scores,
        allowUnverifiedFallback: true,
        demotedDomains,
      })?.sourceKey
    ).toBe('healthy-3');

    // Initial selection also demotes dead domains behind healthy domains
    expect(
      selectInitialSourceCandidate({
        sources: [deadA, healthy],
        currentEpisodeIndex: 0,
        sourceSelectionScores: scores,
        demotedDomains,
      })?.sourceKey
    ).toBe('healthy-3');

    // Recovery probe places healthy domain first and still includes demoted domains as fallback slots
    expect(
      selectRecoveryProbeCandidates({
        sources,
        currentSourceKey: 'current-0',
        currentEpisodeIndex: 0,
        sourceSelectionScores: scores,
        demotedDomains,
      }).map((c) => c.sourceKey)
    ).toEqual(['healthy-3', 'dead-a-1', 'dead-b-2']);

    // Manual selection NEVER hides or blocks demoted domains
    const list = buildSourceAvailabilityList({
      sources,
      currentSourceKey: 'current-0',
      currentEpisodeIndex: 0,
      statuses: new Map<string, SourceStatus>([
        ['dead-a-1', { kind: 'direct' }],
        ['dead-b-2', { kind: 'idle' }],
      ]),
      demotedDomains,
    });
    expect(
      list.find((i) => i.sourceKey === 'dead-a-1')?.manualSwitch.mode
    ).toBe('switch-now');
    expect(
      list.find((i) => i.sourceKey === 'dead-b-2')?.manualSwitch.mode
    ).toBe('probe-first');
  });

  it('sorts timedOutSourceKeys behind fresh unprobed candidates and prefers up to 3 distinct hosts', () => {
    const sources = [
      createSource('current', '0', ['https://cur.cdn/0.m3u8']),
      createSource('timedout', '1', ['https://slow.cdn/1.m3u8']),
      createSource('fresh-a1', '2', ['https://a.cdn/1.m3u8']),
      createSource('fresh-a2', '3', ['https://a.cdn/2.m3u8']),
      createSource('fresh-b', '4', ['https://b.cdn/1.m3u8']),
      createSource('fresh-c', '5', ['https://c.cdn/1.m3u8']),
    ];

    // Picks 3 fresh candidates across distinct hosts, skipping same-host sibling & timed-out line
    const firstBatch = selectRecoveryProbeCandidates({
      sources,
      currentSourceKey: 'current-0',
      currentEpisodeIndex: 0,
      timedOutSourceKeys: new Set(['timedout-1']),
    });
    expect(firstBatch.map((c) => c.sourceKey)).toEqual([
      'fresh-a1-2',
      'fresh-b-4',
      'fresh-c-5',
    ]);

    // Once fresh lines are attempted, timed-out line is still retried
    const retryBatch = selectRecoveryProbeCandidates({
      sources,
      currentSourceKey: 'current-0',
      currentEpisodeIndex: 0,
      attemptedSourceKeys: new Set([
        'fresh-a1-2',
        'fresh-a2-3',
        'fresh-b-4',
        'fresh-c-5',
      ]),
      timedOutSourceKeys: new Set(['timedout-1']),
    });
    expect(retryBatch.map((c) => c.sourceKey)).toEqual(['timedout-1']);
  });
});

describe('sessionFailedSourceKeys manualSwitch read model (Decision 5A)', () => {
  it('tags session-failed lines as retryable instead of silently showing direct and excludes them from autoRecovery', () => {
    const sources = [
      createSource('current', '1'),
      createSource('failed-direct', '2'),
      createSource('cors-blocked', '3'),
    ];
    const statuses = new Map<string, SourceStatus>([
      ['failed-direct-2', { kind: 'direct', reason: '推荐直连' }],
      [
        'cors-blocked-3',
        { kind: 'unavailable', reason: SOURCE_CORS_BLOCKED_REASON },
      ],
    ]);

    const list = buildSourceAvailabilityList({
      sources,
      currentSourceKey: 'current-1',
      currentEpisodeIndex: 0,
      statuses,
      sessionFailedSourceKeys: new Set(['failed-direct-2', 'cors-blocked-3']),
    });

    const failedDirect = list.find(
      (item) => item.sourceKey === 'failed-direct-2'
    );
    expect(failedDirect).toMatchObject({
      sessionFailed: true,
      availabilityKind: 'playable',
      effectiveStatus: { kind: 'playable' },
      manualSwitch: { mode: 'switch-now' },
      autoRecovery: { eligible: false },
    });
    expect(failedDirect?.effectiveStatus?.kind).not.toBe('direct');

    const corsBlocked = list.find(
      (item) => item.sourceKey === 'cors-blocked-3'
    );
    expect(corsBlocked).toMatchObject({
      availabilityKind: 'unavailable',
      manualSwitch: { mode: 'blocked' },
      autoRecovery: { eligible: false },
    });
  });

  it('treats whitespace-only episode entries as missing', () => {
    const list = buildSourceAvailabilityList({
      sources: [createSource('sparse', '1', ['   '])],
      currentEpisodeIndex: 0,
    });

    expect(list[0]).toMatchObject({
      availabilityKind: 'episode-missing',
      episode: { exists: false, url: null },
      manualSwitch: { mode: 'blocked' },
    });
  });
});

describe('cross-source episode alignment in source availability (P3)', () => {
  const zy360Titles = [
    ...Array.from({ length: 109 }, (_, i) => `第${i + 1}话`),
    '第110话',
    '第110集',
    '第111话',
    '第111集',
    '第112话',
    '第112集',
    ...Array.from({ length: 8 }, (_, i) => `第${i + 113}话`),
    '第121话',
    '第121集',
    '第122话',
    '第122话',
    ...Array.from({ length: 97 }, (_, i) => `第${i + 123}集`),
  ];
  const mdzyTitles = [
    ...Array.from({ length: 100 }, (_, i) => `第${i + 1}集`),
    '总集篇上',
    '总集篇下',
    ...Array.from({ length: 119 }, (_, i) => `第${i + 101}集`),
  ];
  const ruyiTitles = Array.from({ length: 219 }, (_, i) => `第${i + 1}集`);

  const zy360: SearchResult = {
    ...createSource(
      'zy360',
      '1',
      zy360Titles.map((_, i) => `https://zy360.example/ep-${i + 1}.m3u8`)
    ),
    episode_titles: zy360Titles,
  };
  const mdzy: SearchResult = {
    ...createSource(
      'mdzy',
      '2',
      mdzyTitles.map((_, i) => `https://mdzy.example/ep-${i + 1}.m3u8`)
    ),
    episode_titles: mdzyTitles,
  };
  const ruyi: SearchResult = {
    ...createSource(
      'ruyi',
      '3',
      ruyiTitles.map((_, i) => `https://ruyi.example/ep-${i + 1}.m3u8`)
    ),
    episode_titles: ruyiTitles,
  };

  it('recognizes index-shifted sources (zy360 224 vs mdzy 221 vs ruyi 219) on 第219集', () => {
    const statuses = new Map<string, SourceStatus>([
      ['mdzy-2', { kind: 'direct', reason: '推荐直连' }],
      ['ruyi-3', { kind: 'direct', reason: '推荐直连' }],
    ]);

    const list = buildSourceAvailabilityList({
      sources: [zy360, mdzy, ruyi],
      currentSourceKey: 'zy360-1',
      currentEpisodeIndex: 223, // zy360 "第219集"
      statuses,
    });

    const mdzyItem = list.find((item) => item.sourceKey === 'mdzy-2');
    expect(mdzyItem).toMatchObject({
      availabilityKind: 'direct',
      episode: {
        exists: true,
        url: 'https://mdzy.example/ep-221.m3u8',
        episodeIndex: 220,
      },
      manualSwitch: { mode: 'switch-now' },
      autoRecovery: { eligible: true },
    });

    const ruyiItem = list.find((item) => item.sourceKey === 'ruyi-3');
    expect(ruyiItem).toMatchObject({
      availabilityKind: 'direct',
      episode: {
        exists: true,
        url: 'https://ruyi.example/ep-219.m3u8',
        episodeIndex: 218,
      },
      manualSwitch: { mode: 'switch-now' },
      autoRecovery: { eligible: true },
    });

    const recovery = selectRecoveryCandidate({
      sources: [zy360, mdzy, ruyi],
      currentSourceKey: 'zy360-1',
      currentEpisodeIndex: 223,
      statuses,
    });
    expect(recovery?.sourceKey).toBe('mdzy-2');
    expect(recovery?.episode.episodeIndex).toBe(220);
  });

  it('supports explicit currentEpisodeTitles when the current source is not in the list and rejects unmatched specials', () => {
    const statuses = new Map<string, SourceStatus>([
      ['ruyi-3', { kind: 'direct', reason: '推荐直连' }],
    ]);

    // Watching mdzy[100]("总集篇上") — ruyi has 219 episodes but NO "总集篇上"
    const list = buildSourceAvailabilityList({
      sources: [ruyi],
      currentSourceKey: 'mdzy-2',
      currentEpisodeIndex: 100,
      currentEpisodeTitles: mdzyTitles,
      statuses,
    });

    expect(list[0]).toMatchObject({
      availabilityKind: 'episode-missing',
      episode: { exists: false, url: null },
      manualSwitch: { mode: 'blocked', reason: '当前集不可用' },
      autoRecovery: { eligible: false },
    });
  });
});
