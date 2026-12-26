'use client';

import Image from 'next/image';
import { useRouter } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';

import {
  cancelPlaybackLaunchPrefetch,
  prefetchPlaybackLaunch,
} from '@/lib/playback-launch-prefetch';
import {
  type PlaybackPreparationIntent,
  type PlaybackPreparationRect,
  createPlaybackPreparationState,
  reducePlaybackPreparationTransition,
} from '@/lib/playback-preparation-transition';
import { isTvMode } from '@/lib/tv-interaction';
import { processImageUrl } from '@/lib/utils';

type StartPlaybackPreparationInput = Omit<PlaybackPreparationIntent, 'origin'>;

type PlaybackPreparationApi = {
  active: boolean;
  start: (input: StartPlaybackPreparationInput) => void;
  consumeLaunchTiming: (href: string) => number | null;
  markFrameReady: () => void;
  markTerminalFailure: () => void;
  cancel: () => void;
};

const inactiveApi: PlaybackPreparationApi = {
  active: false,
  start: () => undefined,
  consumeLaunchTiming: () => null,
  markFrameReady: () => undefined,
  markTerminalFailure: () => undefined,
  cancel: () => undefined,
};

const PlaybackPreparationContext =
  createContext<PlaybackPreparationApi>(inactiveApi);

const ENTER_DURATION_MS = 220;
const READY_FADE_MS = 200;
const LATE_NAVIGATION_TTL_MS = 30_000;

function readReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function currentHref(): string {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

function pathnameOf(href: string): string {
  return new URL(href, window.location.origin).pathname;
}

function hrefMatchesTarget(current: string, target: string): boolean {
  const currentUrl = new URL(current, window.location.origin);
  const targetUrl = new URL(target, window.location.origin);
  if (currentUrl.pathname !== targetUrl.pathname) return false;
  if (targetUrl.hash && currentUrl.hash !== targetUrl.hash) return false;

  return Array.from(targetUrl.searchParams.entries()).every(([key, value]) =>
    currentUrl.searchParams.getAll(key).includes(value)
  );
}

function getPlayerRect(): PlaybackPreparationRect {
  const target = document.querySelector<HTMLElement>(
    '[data-playback-preparation-target]'
  );
  if (target) {
    const rect = target.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return {
        top: rect.top,
        left: rect.left,
        width: rect.width,
        height: rect.height,
      };
    }
  }

  const width = Math.min(1120, window.innerWidth * 0.94);
  const height = width * (9 / 16);
  return {
    top: Math.max(72, (window.innerHeight - height) / 2 - 24),
    left: (window.innerWidth - width) / 2,
    width,
    height,
  };
}

function findOriginCard(cardKey: string): HTMLElement | null {
  return (
    Array.from(
      document.querySelectorAll<HTMLElement>('[data-playback-preparation-card]')
    ).find((element) => element.dataset.playbackPreparationCard === cardKey) ??
    null
  );
}

function restoreOrigin(intent: PlaybackPreparationIntent) {
  window.scrollTo({ top: intent.origin.scrollY, left: 0, behavior: 'auto' });
  const card = findOriginCard(intent.cardKey);
  if (!card) return;

  card.scrollIntoView({
    block: 'nearest',
    inline: 'nearest',
    behavior: 'auto',
  });
  const focusTarget = card.matches('button, a, [tabindex]')
    ? card
    : card.querySelector<HTMLElement>('button, a, [tabindex]');
  focusTarget?.focus({ preventScroll: true });
}

function PlaybackPreparationOverlay({
  intent,
  returning,
  ready,
  onCancel,
  onSurfaceReady,
}: {
  intent: PlaybackPreparationIntent;
  returning: boolean;
  ready: boolean;
  onCancel: () => void;
  onSurfaceReady: () => void;
}) {
  const reducedMotion =
    readReducedMotion() ||
    isTvMode(new URL(intent.href, window.location.origin).searchParams);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const overlayRootRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(returning);
  const [target, setTarget] = useState<PlaybackPreparationRect>(() =>
    getPlayerRect()
  );

  // While the preparation overlay is covering the viewport it is a modal
  // dialog: block wheel / touch scroll from leaking into the destination page
  // behind it. Released as soon as the frame is ready (overlay starts fading).
  useEffect(() => {
    if (ready) return;
    const root = overlayRootRef.current;
    if (!root) return;
    const preventScroll = (event: Event) => event.preventDefault();
    root.addEventListener('wheel', preventScroll, { passive: false });
    root.addEventListener('touchmove', preventScroll, { passive: false });
    return () => {
      root.removeEventListener('wheel', preventScroll);
      root.removeEventListener('touchmove', preventScroll);
    };
  }, [ready]);

  useEffect(() => {
    let handoff: number | null = null;
    const update = () => {
      const surface = document.querySelector<HTMLElement>(
        '[data-playback-preparation-target]'
      );
      if (!surface || surface.getBoundingClientRect().width <= 0) return;
      const next = getPlayerRect();
      setTarget((previous) =>
        previous.top === next.top &&
        previous.left === next.left &&
        previous.width === next.width &&
        previous.height === next.height
          ? previous
          : next
      );
      if (hrefMatchesTarget(currentHref(), intent.href) && handoff === null) {
        // Hand off to the page shell; network preparation continues inside it.
        handoff = window.setTimeout(
          onSurfaceReady,
          reducedMotion ? 80 : ENTER_DURATION_MS
        );
      }
    };
    const observer = new MutationObserver(update);
    update();
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      if (handoff !== null) window.clearTimeout(handoff);
      window.removeEventListener('resize', update);
    };
  }, [intent.href, onSurfaceReady, reducedMotion]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setExpanded(!returning));
    return () => window.cancelAnimationFrame(frame);
  }, [returning]);

  useEffect(() => {
    if (!ready && !returning) {
      cancelButtonRef.current?.focus({ preventScroll: true });
    }
  }, [ready, returning]);

  const rect = expanded ? target : intent.rect;
  const scale = Math.min(
    rect.width / intent.rect.width,
    rect.height / intent.rect.height
  );
  const transform = `translate3d(${
    rect.left + (rect.width - intent.rect.width * scale) / 2 - intent.rect.left
  }px, ${
    rect.top + (rect.height - intent.rect.height * scale) / 2 - intent.rect.top
  }px, 0) scale(${scale})`;
  const duration = reducedMotion ? 120 : ENTER_DURATION_MS;
  const statusTop = Math.min(
    target.top + target.height + 18,
    Math.max(24, window.innerHeight - 120)
  );

  return (
    <div
      aria-label={`正在准备播放 ${intent.title}`}
      aria-modal={!ready && !returning}
      data-playback-preparation-overlay
      className={`fixed inset-0 z-[10040] transition-opacity ${
        ready ? 'pointer-events-none opacity-0' : 'opacity-100'
      }`}
      onKeyDown={(event) => {
        if (!ready && event.key === 'Tab') {
          event.preventDefault();
          cancelButtonRef.current?.focus({ preventScroll: true });
        }
      }}
      ref={overlayRootRef}
      role='dialog'
      style={{ transitionDuration: `${reducedMotion ? 80 : READY_FADE_MS}ms` }}
    >
      <div
        aria-hidden
        className='absolute inset-0 bg-black/65'
        style={{
          opacity: expanded && !returning ? 1 : 0,
          transition: `opacity ${duration}ms cubic-bezier(0.23,1,0.32,1)`,
        }}
      />

      <div
        className='absolute overflow-hidden bg-black shadow-xl'
        data-testid='playback-preparation-visual'
        style={{
          top: intent.rect.top,
          left: intent.rect.left,
          width: intent.rect.width,
          height: intent.rect.height,
          transformOrigin: 'top left',
          transform: reducedMotion ? 'none' : transform,
          borderRadius: 12,
          opacity: reducedMotion ? (expanded ? 1 : 0) : 1,
          transition: reducedMotion
            ? `opacity ${duration}ms linear`
            : `transform ${duration}ms cubic-bezier(0.23,1,0.32,1)`,
        }}
      >
        <Image
          alt=''
          aria-hidden
          className='object-cover'
          fill
          priority
          referrerPolicy='no-referrer'
          sizes='(max-width: 768px) 94vw, 1120px'
          src={processImageUrl(intent.poster, {
            width: 1280,
            height: 720,
            quality: 82,
          })}
        />
        <div className='absolute inset-0 bg-gradient-to-t from-black/70 via-black/10 to-black/10' />
      </div>

      <div
        className='absolute inset-x-0 flex flex-col items-center gap-3 px-4 text-center text-white transition-opacity'
        style={{
          top: statusTop,
          opacity: expanded && !returning ? 1 : 0,
          transitionDuration: `${duration}ms`,
        }}
      >
        <div aria-live='polite' className='contents' role='status'>
          <p className='text-base font-semibold tracking-tight sm:text-lg'>
            {intent.title}
          </p>
          <div className='flex items-center gap-2 text-sm text-white/70'>
            <span>正在准备播放</span>
          </div>
        </div>
        <button
          data-tv-back
          className='rounded-full border border-white/25 bg-black/45 px-4 py-2 text-sm text-white backdrop-blur-md transition hover:bg-black/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white'
          onClick={onCancel}
          ref={cancelButtonRef}
          type='button'
        >
          返回
        </button>
      </div>
    </div>
  );
}

export function usePlaybackPreparation(): PlaybackPreparationApi {
  return useContext(PlaybackPreparationContext);
}

export default function PlaybackPreparationProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [state, dispatch] = useReducer(
    reducePlaybackPreparationTransition,
    undefined,
    createPlaybackPreparationState
  );
  const [overlayDismissed, setOverlayDismissed] = useState(true);
  const generationRef = useRef(0);
  const stateRef = useRef(state);
  const visitedTargetRef = useRef(false);
  const cancellingGenerationRef = useRef<number | null>(null);
  const cancelledNavigationRef = useRef<{
    generation: number;
    href: string;
    expiresAt: number;
  } | null>(null);
  const finishTimerRef = useRef<number | null>(null);
  const launchTimingRef = useRef<{ href: string; startedAt: number } | null>(
    null
  );
  stateRef.current = state;

  const clearFinishTimer = useCallback(() => {
    if (finishTimerRef.current != null) {
      window.clearTimeout(finishTimerRef.current);
      finishTimerRef.current = null;
    }
  }, []);

  const finishReturn = useCallback(
    (intent: PlaybackPreparationIntent, generation: number) => {
      clearFinishTimer();
      finishTimerRef.current = window.setTimeout(
        () => {
          restoreOrigin(intent);
          dispatch({ type: 'returnComplete', generation });
          setOverlayDismissed(true);
          visitedTargetRef.current = false;
        },
        readReducedMotion() ? 100 : ENTER_DURATION_MS
      );
    },
    [clearFinishTimer]
  );

  const start = useCallback(
    (input: StartPlaybackPreparationInput) => {
      clearFinishTimer();
      launchTimingRef.current = {
        href: input.href,
        startedAt: performance.now(),
      };
      const generation = generationRef.current + 1;
      generationRef.current = generation;
      visitedTargetRef.current = false;
      cancelledNavigationRef.current = null;
      const intent: PlaybackPreparationIntent = {
        ...input,
        origin: {
          href: currentHref(),
          scrollY: window.scrollY,
        },
      };
      setOverlayDismissed(false);
      dispatch({ type: 'start', generation, intent });
      prefetchPlaybackLaunch(input.href);
      router.push(input.href);
    },
    [clearFinishTimer, router]
  );

  const finishPreparation = useCallback(
    (type: 'frameReady' | 'surfaceReady' | 'terminalFailure') => {
      const current = stateRef.current;
      if (
        !current.intent ||
        (current.phase !== 'entering' && current.phase !== 'preparing')
      )
        return;
      if (
        !hrefMatchesTarget(currentHref(), current.intent.href) &&
        pathnameOf(current.intent.origin.href) ===
          pathnameOf(current.intent.href)
      )
        return;
      dispatch({ type, generation: current.generation });
      clearFinishTimer();
      finishTimerRef.current = window.setTimeout(
        () => {
          setOverlayDismissed(true);
          finishTimerRef.current = null;
        },
        readReducedMotion() ? 80 : READY_FADE_MS
      );
    },
    [clearFinishTimer]
  );

  const markFrameReady = useCallback(
    () => finishPreparation('frameReady'),
    [finishPreparation]
  );
  const markSurfaceReady = useCallback(
    () => finishPreparation('surfaceReady'),
    [finishPreparation]
  );
  const markTerminalFailure = useCallback(
    () => finishPreparation('terminalFailure'),
    [finishPreparation]
  );

  const consumeLaunchTiming = useCallback((href: string) => {
    const timing = launchTimingRef.current;
    launchTimingRef.current = null;
    return timing && hrefMatchesTarget(href, timing.href)
      ? timing.startedAt
      : null;
  }, []);

  const cancel = useCallback(() => {
    launchTimingRef.current = null;
    cancelPlaybackLaunchPrefetch();
    const current = stateRef.current;
    if (!current.intent || current.phase === 'idle') return;
    if (cancellingGenerationRef.current === current.generation) return;
    cancellingGenerationRef.current = current.generation;
    clearFinishTimer();
    setOverlayDismissed(false);
    dispatch({ type: 'cancel', generation: current.generation });

    if (currentHref() === current.intent.origin.href) {
      if (!visitedTargetRef.current) {
        cancelledNavigationRef.current = {
          generation: current.generation,
          href: current.intent.href,
          expiresAt: Date.now() + LATE_NAVIGATION_TTL_MS,
        };
      }
      finishReturn(current.intent, current.generation);
      return;
    }
    router.back();
  }, [clearFinishTimer, finishReturn, router]);

  useEffect(() => {
    const watchesTargetEntry =
      state.phase === 'entering' || state.phase === 'preparing';
    if (!watchesTargetEntry && !cancelledNavigationRef.current) return;

    let timer: number | null = null;
    const stop = () => {
      if (timer != null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const inspectRoute = () => {
      const href = currentHref();
      const cancelledNavigation = cancelledNavigationRef.current;
      if (cancelledNavigation) {
        if (Date.now() >= cancelledNavigation.expiresAt) {
          cancelledNavigationRef.current = null;
        } else if (hrefMatchesTarget(href, cancelledNavigation.href)) {
          cancelledNavigationRef.current = null;
          stop();
          router.back();
          return;
        }
      }

      const current = stateRef.current;
      if (!current.intent || current.phase === 'idle') {
        if (!cancelledNavigationRef.current) stop();
        return;
      }
      if (hrefMatchesTarget(href, current.intent.href)) {
        visitedTargetRef.current = true;
        if (!cancelledNavigationRef.current) stop();
        return;
      }
      if (visitedTargetRef.current && href === current.intent.origin.href) {
        visitedTargetRef.current = false;
        stop();
        restoreOrigin(current.intent);
        setOverlayDismissed(false);
        dispatch({ type: 'return', generation: current.generation });
        finishReturn(current.intent, current.generation);
      }
    };

    timer = window.setInterval(inspectRoute, 50);
    inspectRoute();
    return stop;
  }, [finishReturn, router, state.generation, state.phase]);

  useEffect(() => {
    const isTvPreparing = () => {
      const current = stateRef.current;
      return (
        current.intent &&
        !overlayDismissed &&
        (current.phase === 'entering' || current.phase === 'preparing') &&
        isTvMode(
          new URL(current.intent.href, window.location.origin).searchParams
        )
      );
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const remoteBack = event.key === 'BrowserBack' || event.keyCode === 4;
      const tvPreparing = isTvPreparing();
      if (event.key !== 'Escape' && !(remoteBack && tvPreparing)) return;
      const current = stateRef.current;
      if (
        !current.intent ||
        (current.phase !== 'entering' && current.phase !== 'preparing')
      )
        return;
      if (
        !tvPreparing &&
        isTvMode(
          new URL(current.intent.href, window.location.origin).searchParams
        )
      )
        return;
      event.preventDefault();
      if (tvPreparing) event.stopImmediatePropagation();
      cancel();
    };
    const onFocus = (event: FocusEvent) => {
      if (!isTvPreparing() || !(event.target instanceof HTMLElement)) return;
      const modal = document.querySelector(
        '[data-playback-preparation-overlay][aria-modal="true"]'
      );
      if (modal && !modal.contains(event.target)) cancel();
    };
    const onPopState = () => {
      const current = stateRef.current;
      if (
        !current.intent ||
        current.phase === 'idle' ||
        currentHref() !== current.intent.origin.href
      ) {
        return;
      }
      restoreOrigin(current.intent);
      setOverlayDismissed(false);
      dispatch({ type: 'return', generation: current.generation });
      finishReturn(current.intent, current.generation);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('focusin', onFocus, true);
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('focusin', onFocus, true);
      window.removeEventListener('popstate', onPopState);
    };
  }, [cancel, finishReturn, overlayDismissed]);

  useEffect(
    () => () => {
      clearFinishTimer();
    },
    [clearFinishTimer]
  );

  const api = useMemo<PlaybackPreparationApi>(
    () => ({
      active: true,
      start,
      consumeLaunchTiming,
      markFrameReady,
      markTerminalFailure,
      cancel,
    }),
    [cancel, consumeLaunchTiming, markFrameReady, markTerminalFailure, start]
  );
  const showOverlay = Boolean(state.intent) && !overlayDismissed;

  return (
    <PlaybackPreparationContext.Provider value={api}>
      {children}
      {showOverlay && state.intent ? (
        <PlaybackPreparationOverlay
          intent={state.intent}
          onCancel={cancel}
          onSurfaceReady={markSurfaceReady}
          ready={state.phase === 'ready' || state.phase === 'failed'}
          returning={state.phase === 'returning'}
        />
      ) : null}
    </PlaybackPreparationContext.Provider>
  );
}
