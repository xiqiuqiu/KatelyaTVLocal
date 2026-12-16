import { createProgressiveSourceProbeFailureStatus } from '@/lib/progressive-source-probe';
import type { SourceStatus } from '@/lib/types';

/** How long a line that just failed to sustain playback stays off the verified list. */
export const SOURCE_EXPERIENCE_COOLDOWN_MS = 45_000;
/** Continuous playback that clears a session penalty before the cooldown ends. */
export const SOURCE_EXPERIENCE_RECOVERY_MS = 20_000;

export interface SourceExperience {
  cooldownUntilMs: number;
  /** Milliseconds of uninterrupted playback accumulated toward recovery. */
  healthyMs: number;
}

export type SourceExperienceMap = Map<string, SourceExperience>;

export function noteSourceExperienceFailure(
  experiences: SourceExperienceMap,
  sourceKey: string | null,
  nowMs: number
): void {
  if (!sourceKey) return;
  experiences.set(sourceKey, {
    cooldownUntilMs: nowMs + SOURCE_EXPERIENCE_COOLDOWN_MS,
    healthyMs: 0,
  });
}

export function noteSourceExperienceHealthy(
  experiences: SourceExperienceMap,
  sourceKey: string | null,
  deltaMs: number
): void {
  if (!sourceKey || deltaMs <= 0) return;
  const current = experiences.get(sourceKey);
  if (!current) return;
  const healthyMs = current.healthyMs + deltaMs;
  if (healthyMs >= SOURCE_EXPERIENCE_RECOVERY_MS) {
    experiences.delete(sourceKey);
    return;
  }
  experiences.set(sourceKey, { ...current, healthyMs });
}

export function isSourceExperienceCooling(
  experiences: SourceExperienceMap,
  sourceKey: string,
  nowMs: number
): boolean {
  const current = experiences.get(sourceKey);
  return Boolean(current && nowMs < current.cooldownUntilMs);
}

/**
 * Session-only overlay. A cooled line stays manually tryable, and automatic
 * recovery reaches it only after every warmer candidate. The stored status is
 * left untouched so the penalty disappears with the cooldown.
 */
export function overlayCooledSourceStatus(
  status: SourceStatus | undefined,
  cooled: boolean
): SourceStatus | undefined {
  if (!cooled) return status;
  if (status?.kind === 'unavailable' && status.localConfidence !== 'low') {
    return status;
  }
  const softened = createProgressiveSourceProbeFailureStatus({
    domain: status?.domain,
    reason: '本会话近期无法维持播放，暂时靠后',
  });
  return {
    ...softened,
    rankScore: status?.rankScore,
    rankScoreWithoutCron: status?.rankScoreWithoutCron,
    rankingSource: status?.rankingSource,
  };
}
