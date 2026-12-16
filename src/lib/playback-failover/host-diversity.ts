/** Selection-score gap where a different playback host is worth trying first. */
export const CLOSE_PLAYBACK_HOST_SCORE_GAP = 12;

export interface HostDiversityCandidate {
  key: string;
  host: string | null;
  score: number;
}

/**
 * When the leading line shares its playback host with another close line, a
 * different host inside the same gap is a better first try: one CDN failure
 * would take the whole crowd down. A clearly better line is left in front,
 * and the same-host lines stay available as fallback.
 *
 * Returns the key to place just above the current leader, or null.
 */
export function selectDistinctHostBoost(
  candidates: HostDiversityCandidate[],
  gap = CLOSE_PLAYBACK_HOST_SCORE_GAP
): { key: string; score: number } | null {
  if (candidates.length < 2) return null;
  const ranked = [...candidates].sort(
    (left, right) => right.score - left.score
  );
  const best = ranked[0];
  if (!best.host) return null;
  const crowded = ranked.filter(
    (item) => item.host === best.host && best.score - item.score <= gap
  );
  if (crowded.length < 2) return null;
  const diverse = ranked.find(
    (item) =>
      item.host && item.host !== best.host && best.score - item.score <= gap
  );
  if (!diverse) return null;
  return { key: diverse.key, score: best.score + 0.01 };
}
