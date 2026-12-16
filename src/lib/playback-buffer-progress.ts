function getBufferedGradient(video: HTMLVideoElement): string {
  const { duration, buffered } = video;
  if (!Number.isFinite(duration) || duration <= 0 || !buffered?.length) {
    return 'none';
  }

  const percent = (time: number) =>
    (Math.min(duration, Math.max(0, time)) / duration) * 100;
  const stops: string[] = [];
  let cursor = 0;
  for (let index = 0; index < buffered.length; index += 1) {
    const start = Math.max(cursor, percent(buffered.start(index)));
    const end = percent(buffered.end(index));
    if (end <= start) continue;
    if (start > cursor) stops.push(`transparent ${cursor}% ${start}%`);
    stops.push(`var(--art-loaded-color) ${start}% ${end}%`);
    cursor = end;
  }
  if (stops.length === 0) return 'none';
  if (cursor < 100) stops.push(`transparent ${cursor}% 100%`);
  return `linear-gradient(to right, ${stops.join(', ')})`;
}

/** Render buffered ranges in the existing ArtPlayer track, below the playhead. */
export function createPlaybackBufferProgress(
  player: HTMLElement | undefined,
  video: HTMLVideoElement
) {
  const track = player?.querySelector<HTMLElement>('.art-progress-loaded');
  track?.setAttribute('data-buffer-ranges', '');
  let lastGradient = '';
  const apply = (gradient: string) => {
    if (!track || gradient === lastGradient) return;
    lastGradient = gradient;
    track.style.setProperty('--playback-buffer-progress', gradient);
  };
  return {
    sync: () => apply(getBufferedGradient(video)),
    clear: () => apply('none'),
  };
}
