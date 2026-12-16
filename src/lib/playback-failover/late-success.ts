/**
 * A source-change attempt that already timed out must not be rewritten as a
 * startup success when canplay or a probe result arrives afterwards.
 * Playback of that attempt can still continue; only the success score is dropped.
 */
export function shouldAcceptPlaybackAttemptSuccess(input: {
  attemptId: number;
  rejectedAttemptIds: ReadonlySet<number>;
}): boolean {
  return !input.rejectedAttemptIds.has(input.attemptId);
}
