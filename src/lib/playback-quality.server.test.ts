import { playbackQoeRecordSchema } from './playback-quality';
import {
  cleanupPlaybackQuality,
  playbackQualityDayKey,
  readPlaybackQualitySummary,
  savePlaybackQuality,
} from './playback-quality.server';

describe('playback quality storage', () => {
  it('uses Taipei date boundaries independently of host timezone', () => {
    expect(playbackQualityDayKey(Date.parse('2026-10-25T15:59:59Z'))).toBe(
      '2026-10-25'
    );
    expect(playbackQualityDayKey(Date.parse('2026-10-25T16:00:00Z'))).toBe(
      '2026-10-26'
    );
  });
  it('skips storage without creating fake zero metrics when D1 is absent', async () => {
    await expect(savePlaybackQuality({}, 'alice', [])).resolves.toBe('no-d1');
    await expect(readPlaybackQualitySummary({}, 7)).resolves.toBeNull();
    await expect(cleanupPlaybackQuality({})).resolves.toBeUndefined();
  });
  it('returns null rates for empty denominators and keeps latency evidence separate', async () => {
    const all = jest
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            completed: 0,
            within30: 0,
            completedChains: 0,
            successfulChains: 0,
          },
        ],
      })
      .mockResolvedValueOnce({ results: [] })
      .mockResolvedValueOnce({ results: [] });
    const first = jest.fn().mockResolvedValue({
      observedVisits: 0,
      uninterruptedVisits: 0,
      recovered: 0,
      failed: 0,
    });
    const statement = { bind: jest.fn().mockReturnThis(), all, first };
    const db = { prepare: jest.fn(() => statement) };
    const result = await readPlaybackQualitySummary(
      { DB: db },
      7,
      Date.parse('2026-10-26T00:00:00Z')
    );
    expect(result?.groups[0]).toMatchObject({
      firstRoundWithin30Rate: null,
      finalSuccessRate: null,
    });
    expect(result?.qoe).toMatchObject({
      uninterruptedRate: null,
      recoverySuccessRate: null,
    });
    expect(result?.latency).toEqual([]);
    expect(statement.bind).toHaveBeenNthCalledWith(
      1,
      '2026-10-20',
      0,
      expect.any(Number),
      expect.any(Number)
    );
  });
  it('bounds scheduled cleanup work', async () => {
    const run = jest.fn().mockResolvedValue({ meta: { changes: 0 } });
    const statement = { bind: jest.fn().mockReturnThis(), run };
    const db = { prepare: jest.fn(() => statement) };
    await cleanupPlaybackQuality({ DB: db }, 40 * 86_400_000);
    expect(db.prepare).toHaveBeenCalledWith(
      expect.stringContaining('LIMIT 2000')
    );
    expect(statement.bind).toHaveBeenCalledWith(10 * 86_400_000);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('validates and persists optional sourceKey and attribution on playback_qoe rows', async () => {
    const legacy = playbackQoeRecordSchema.parse({
      rowKind: 'qoe',
      sessionId: 'legacy-1',
      testSession: false,
      visit: 1,
      seq: 1,
      uninterrupted: true,
      recovered: 0,
      failed: 0,
    });
    const attributed = playbackQoeRecordSchema.parse({
      rowKind: 'qoe',
      sessionId: 'attr-1',
      testSession: false,
      visit: 1,
      seq: 2,
      uninterrupted: false,
      recovered: 0,
      failed: 1,
      sourceKey: 'bfzy-123',
      attribution: 'source_fault',
    });
    expect(
      playbackQoeRecordSchema.safeParse({
        ...attributed,
        attribution: 'invalid_reason',
      }).success
    ).toBe(false);

    const first = jest.fn().mockResolvedValue({ seq: 1 });
    const statement = { bind: jest.fn().mockReturnThis(), first };
    const db = { prepare: jest.fn(() => statement) };

    const status = await savePlaybackQuality(
      { DB: db },
      'alice',
      [legacy, attributed],
      Date.parse('2026-12-26T00:00:00Z')
    );

    expect(status).toBe('saved');
    expect(statement.bind).toHaveBeenNthCalledWith(
      1,
      'alice',
      'legacy-1',
      1,
      1,
      0,
      1,
      0,
      0,
      null,
      null,
      '2026-12-26',
      Date.parse('2026-12-26T00:00:00Z'),
      'alice',
      '2026-12-26',
      2000,
      'alice',
      'legacy-1',
      1
    );
    expect(statement.bind).toHaveBeenNthCalledWith(
      2,
      'alice',
      'attr-1',
      1,
      2,
      0,
      0,
      0,
      1,
      'bfzy-123',
      'source_fault',
      '2026-12-26',
      Date.parse('2026-12-26T00:00:00Z'),
      'alice',
      '2026-12-26',
      2000,
      'alice',
      'attr-1',
      1
    );
  });
});
