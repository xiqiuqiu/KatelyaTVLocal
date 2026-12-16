import { mkdirSync, writeFileSync } from 'fs';

import { POLICIES, runFailoverMatrix } from '@/lib/playback-failover/lab';

function cell(
  aggregate: ReturnType<typeof runFailoverMatrix>['aggregate'],
  policy: string,
  scenario: string
) {
  const row = aggregate.find(
    (item) => item.policy === policy && item.scenario === scenario
  );
  if (!row) throw new Error(`missing ${policy} ${scenario}`);
  return row;
}

describe('playback failover lab', () => {
  it('compares backup warmup, session experience, and host diversity', () => {
    const { aggregate } = runFailoverMatrix(8);
    mkdirSync('/opt/cursor/artifacts', { recursive: true });
    writeFileSync(
      '/opt/cursor/artifacts/playback-failover-lab.json',
      JSON.stringify(
        { policies: POLICIES.map((policy) => policy.id), aggregate },
        null,
        2
      )
    );

    const lines = [
      'policy scenario unwatchP50 recoveryP50 recoveryP95 stable30 rebuffer failMax probeKB false',
    ];
    aggregate.forEach((row) => {
      lines.push(
        [
          row.policy,
          row.scenario,
          row.unwatchableP50,
          row.recoveryP50 ?? '-',
          row.recoveryP95 ?? '-',
          row.stable30Rate == null ? '-' : row.stable30Rate.toFixed(2),
          row.rebufferP50,
          row.consecutiveFailureMaxP95,
          Math.round(row.probeBytesP50 / 1024),
          row.falseSwitches,
        ].join(' ')
      );
    });
    writeFileSync(
      '/opt/cursor/artifacts/playback-failover-lab.txt',
      `${lines.join('\n')}\n`
    );

    const chosen = 'experience+diversity';
    expect(cell(aggregate, 'baseline', 'stable').unwatchableP50).toBe(0);
    expect(cell(aggregate, chosen, 'stable').unwatchableP50).toBe(0);
    expect(cell(aggregate, 'baseline', 'user-actions').falseSwitches).toBe(0);
    expect(cell(aggregate, chosen, 'user-actions').falseSwitches).toBe(0);
    expect(cell(aggregate, chosen, 'periodic').unwatchableP50).toBe(
      cell(aggregate, 'baseline', 'periodic').unwatchableP50
    );
    expect(cell(aggregate, chosen, 'unique-good').unwatchableP50).toBe(
      cell(aggregate, 'baseline', 'unique-good').unwatchableP50
    );
    expect(cell(aggregate, chosen, 'wide-gap').unwatchableP50).toBe(
      cell(aggregate, 'baseline', 'wide-gap').unwatchableP50
    );
    expect(cell(aggregate, chosen, 'shared-cdn').unwatchableP50).toBeLessThan(
      cell(aggregate, 'baseline', 'shared-cdn').unwatchableP50 - 1500
    );
    expect(cell(aggregate, chosen, 'shared-cdn').consecutiveFailureMaxP95).toBe(
      0
    );
    expect(cell(aggregate, chosen, 'revisit').unwatchableP50).toBeLessThan(
      cell(aggregate, 'baseline', 'revisit').unwatchableP50 - 3000
    );
    expect(
      cell(aggregate, 'urgent', 'periodic').unwatchableP50
    ).toBeGreaterThanOrEqual(
      cell(aggregate, 'baseline', 'periodic').unwatchableP50
    );
  });
});
