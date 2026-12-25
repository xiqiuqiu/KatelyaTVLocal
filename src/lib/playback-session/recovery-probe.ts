import Hls from 'hls.js';

import type { RecoveryProbe } from './types';

const RESUME_POSITION_TOLERANCE_SECONDS = 0.5;

/** One shared deadline, including manifest requests. Never attach to the player. */
export function probeRecoverySources(
  probe: RecoveryProbe,
  signal: AbortSignal,
  timeoutMs: number
): Promise<string | null> {
  return new Promise((resolve) => {
    if (signal.aborted || !Hls.isSupported() || !probe.candidates.length) {
      resolve(null);
      return;
    }
    const active = new Set<Hls>();
    let remaining = probe.candidates.length;
    let settled = false;
    const cancel = () => finish(null);
    const timer = setTimeout(cancel, timeoutMs);
    function finish(winner: string | null) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      active.forEach((instance) => instance.destroy());
      active.clear();
      resolve(winner);
    }
    signal.addEventListener('abort', cancel, { once: true });
    for (const { sourceKey, url } of probe.candidates) {
      if (settled) break;
      let hls: Hls | undefined;
      const fail = () => {
        if (settled || (hls && !active.delete(hls))) return;
        hls?.destroy();
        if (--remaining === 0) finish(null);
      };
      try {
        const video = document.createElement('video');
        video.muted = true;
        video.disableRemotePlayback = true;
        video.setAttribute('disableRemotePlayback', '');
        const instance = new Hls({
          startPosition: probe.position,
          testBandwidth: false,
          maxBufferLength: 1,
          maxMaxBufferLength: 1,
        });
        hls = instance;
        active.add(instance);
        instance.on(Hls.Events.ERROR, (_, data) => {
          if (data.fatal) fail();
        });
        // Stop scheduling the next segment while the first is being appended.
        instance.on(Hls.Events.FRAG_LOADED, (_, { frag }) => {
          if (frag.type === 'main' && frag.sn !== 'initSegment')
            instance.pauseBuffering();
        });
        instance.on(Hls.Events.FRAG_BUFFERED, (_, { frag }) => {
          if (
            !active.has(instance) ||
            frag.type !== 'main' ||
            frag.sn === 'initSegment'
          )
            return;
          if (
            frag.start <= probe.position + RESUME_POSITION_TOLERANCE_SECONDS &&
            probe.position <
              frag.start + frag.duration + RESUME_POSITION_TOLERANCE_SECONDS
          ) {
            finish(sourceKey);
          } else fail();
        });
        instance.loadSource(url);
        if (active.has(instance)) instance.attachMedia(video);
      } catch {
        fail();
      }
    }
  });
}
