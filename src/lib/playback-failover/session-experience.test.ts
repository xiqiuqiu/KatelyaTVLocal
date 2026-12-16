import { shouldAcceptPlaybackAttemptSuccess } from '@/lib/playback-failover/late-success';
import {
  isSourceExperienceCooling,
  noteSourceExperienceFailure,
  noteSourceExperienceHealthy,
  overlayCooledSourceStatus,
  SOURCE_EXPERIENCE_COOLDOWN_MS,
  SOURCE_EXPERIENCE_RECOVERY_MS,
} from '@/lib/playback-failover/session-experience';

describe('session experience and late success', () => {
  it('cools a line after a failure and restores it after sustained playback', () => {
    const experiences = new Map();
    noteSourceExperienceFailure(experiences, 'decoy-decoy', 1_000);
    expect(isSourceExperienceCooling(experiences, 'decoy-decoy', 1_000)).toBe(
      true
    );
    expect(
      isSourceExperienceCooling(
        experiences,
        'decoy-decoy',
        1_000 + SOURCE_EXPERIENCE_COOLDOWN_MS
      )
    ).toBe(false);

    const cooled = overlayCooledSourceStatus(
      {
        kind: 'direct',
        reason: '本机测速通过',
        rankScore: 90,
        domain: 'b.cdn',
        localConfidence: 'high',
      },
      true
    );
    expect(cooled?.kind).toBe('unavailable');
    expect(cooled?.localConfidence).toBe('low');
    expect(cooled?.rankScore).toBe(90);

    noteSourceExperienceHealthy(
      experiences,
      'decoy-decoy',
      SOURCE_EXPERIENCE_RECOVERY_MS
    );
    expect(experiences.has('decoy-decoy')).toBe(false);
  });

  it('drops a success that belongs to an attempt already marked timed out', () => {
    const rejected = new Set([4]);
    expect(
      shouldAcceptPlaybackAttemptSuccess({
        attemptId: 4,
        rejectedAttemptIds: rejected,
      })
    ).toBe(false);
    expect(
      shouldAcceptPlaybackAttemptSuccess({
        attemptId: 5,
        rejectedAttemptIds: rejected,
      })
    ).toBe(true);
  });
});
