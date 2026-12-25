export const TV_MODE_QUERY_PARAM = 'tv';
export const TV_MODE_PREFERENCE_COOKIE = 'katelya_tv_mode';

export function writeTvModePreferenceCookie(enabled: boolean): void {
  if (typeof document === 'undefined') return;
  document.cookie = `${TV_MODE_PREFERENCE_COOKIE}=${
    enabled ? 'tv' : 'web'
  }; Path=/; SameSite=Lax; Max-Age=31536000`;
}

export function isTvBrowser(userAgent: string): boolean {
  // Q7F Pro's WebView has no generic TV marker; use its verified device ID.
  return /\b(?:8R710_Q7FP|smart[-_ ]?tv|android[-_ ]?tv|google[-_ ]?tv|hbbtv|netcast|web0s|webos\.tv|vidaa|viera|roku|crkey|AFT[A-Z0-9]+)\b/i.test(
    userAgent
  );
}

const TV_ACTION_SELECTOR =
  'button:not(:disabled), a[href], [role="button"]:not([aria-disabled="true"]), [role="slider"]:not([aria-disabled="true"]), [data-tv-player-viewport="true"]';

const TV_PLAY_PAGE_CONTROL_SELECTOR =
  'button:not(:disabled):not([tabindex="-1"]), a[href]:not([tabindex="-1"]), [role="tab"]:not([aria-disabled="true"]):not([tabindex="-1"]), [role="button"]:not([aria-disabled="true"]):not([tabindex="-1"]), input:not([type="hidden"]):not(:disabled):not([tabindex="-1"]), textarea:not(:disabled):not([tabindex="-1"]), select:not(:disabled):not([tabindex="-1"])';

export interface TvRectLike {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export function isTvFocusableElement(
  element: HTMLElement,
  options?: { requireLayoutRect?: boolean }
): boolean {
  if (
    !element.isConnected ||
    element.tabIndex < 0 ||
    (element as HTMLButtonElement).disabled ||
    element.getAttribute('aria-disabled') === 'true' ||
    element.closest('[hidden], [inert], [aria-hidden="true"]')
  ) {
    return false;
  }
  for (
    let parent: HTMLElement | null = element;
    parent;
    parent = parent.parentElement
  ) {
    if (
      'inert' in parent &&
      (parent as HTMLElement & { inert?: boolean }).inert
    )
      return false;
    const style = getComputedStyle(parent);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.opacity === '0'
    ) {
      return false;
    }
  }
  if (options?.requireLayoutRect ?? true) {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
  }
  return true;
}

export function isTvMode(searchParams: URLSearchParams): boolean {
  return searchParams.get(TV_MODE_QUERY_PARAM) === '1';
}

export function buildTvModeHref(href: string, enabled: boolean): string {
  const url = new URL(href, 'https://tv.local');
  if (enabled) {
    url.searchParams.set(TV_MODE_QUERY_PARAM, '1');
  } else url.searchParams.set(TV_MODE_QUERY_PARAM, '0');
  return `${url.pathname}${url.search}${url.hash}`;
}

export function resolveTvBrowseFocusTarget(input: {
  current: HTMLElement;
  candidates: HTMLElement[];
  key: string;
  originRect?: TvRectLike;
  getCandidateRect?: (element: HTMLElement) => TvRectLike;
}): HTMLElement | null {
  if (!isTvDirectionalKey(input.key)) return null;
  const horizontal = input.key === 'ArrowLeft' || input.key === 'ArrowRight';
  const sign = input.key === 'ArrowLeft' || input.key === 'ArrowUp' ? -1 : 1;
  const rect = input.originRect ?? input.current.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  let verticalFallback: HTMLElement | null = null;
  let verticalFallbackScore = Infinity;

  for (const candidate of input.candidates) {
    if (candidate === input.current) continue;
    if (
      horizontal &&
      input.current.hasAttribute('data-tv-card-primary') &&
      candidate.closest('article') === input.current.closest('article')
    )
      continue;
    const next = input.getCandidateRect
      ? input.getCandidateRect(candidate)
      : candidate.getBoundingClientRect();
    if (next.width <= 0 && next.height <= 0) continue;
    const focusBand = !horizontal
      ? candidate.closest<HTMLElement>('[data-tv-focus-band="true"]')
      : null;
    const enteringBand = Boolean(
      focusBand && !focusBand.contains(input.current)
    );
    const bandRect =
      enteringBand && focusBand
        ? input.getCandidateRect
          ? input.getCandidateRect(focusBand)
          : focusBand.getBoundingClientRect()
        : null;
    const hasBandSpan = Boolean(bandRect && bandRect.width > 0);
    const spanLeft = hasBandSpan && bandRect ? bandRect.left : next.left;
    const spanRight = hasBandSpan && bandRect ? bandRect.right : next.right;
    const dx = next.left + next.width / 2 - x;
    const dy = next.top + next.height / 2 - y;
    const forward = (horizontal ? dx : dy) * sign;
    if (forward <= 1) continue;
    const directOverlaps = horizontal
      ? next.top < rect.bottom && next.bottom > rect.top
      : next.left < rect.right && next.right > rect.left;
    const overlaps = horizontal
      ? directOverlaps
      : spanLeft < rect.right && spanRight > rect.left;
    const cross = Math.abs(horizontal ? dy : dx);
    // Measure alignment to the target's span so wide inputs aren't skipped.
    const rawCrossGap = horizontal
      ? Math.max(next.top - y, y - next.bottom, 0)
      : Math.max(next.left - x, x - next.right, 0);
    const crossGap =
      enteringBand && overlaps
        ? directOverlaps
          ? rawCrossGap
          : candidate.hasAttribute('data-tv-primary')
          ? 0
          : Math.min(rawCrossGap, 40) + 12
        : rawCrossGap;

    if (!overlaps && cross > forward) {
      if (!horizontal) {
        const edgeGap =
          input.key === 'ArrowUp'
            ? rect.top - next.bottom
            : next.top - rect.bottom;
        if (edgeGap >= -2) {
          const fallbackScore = Math.max(0, edgeGap) * 4 + crossGap;
          if (fallbackScore < verticalFallbackScore) {
            verticalFallback = candidate;
            verticalFallbackScore = fallbackScore;
          }
        }
      }
      continue;
    }

    const edgeGap = horizontal
      ? input.key === 'ArrowLeft'
        ? rect.left - next.right
        : next.left - rect.right
      : input.key === 'ArrowUp'
      ? rect.top - next.bottom
      : next.top - rect.bottom;
    const preferAdjacentRow =
      !horizontal && overlaps && edgeGap >= -2 && rect.width > next.width * 2;
    const score = preferAdjacentRow
      ? Math.max(0, edgeGap) * 4 + crossGap
      : forward + crossGap * 3 + (overlaps ? 0 : 10000);
    if (score < bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best || verticalFallback;
}

export function resolveTvRemoteClickTarget(input: {
  pointerType: string;
  activeElement: Element | null;
  eventTarget: EventTarget | null;
}): HTMLElement | null {
  const { pointerType, activeElement } = input;
  if (
    pointerType !== '' ||
    !(activeElement instanceof HTMLElement) ||
    !activeElement.matches(TV_ACTION_SELECTOR)
  ) {
    return null;
  }
  return activeElement;
}

export function isTvDirectionalKey(key: string): boolean {
  return ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key);
}

export function shouldWakeTvPlayerControls(input: {
  key: string;
  isTvMode: boolean;
  isFullscreen: boolean;
  controlsVisible: boolean;
  hasFocusedControl: boolean;
}): boolean {
  if (!input.isTvMode || !isTvDirectionalKey(input.key)) {
    return false;
  }
  if (input.isFullscreen) {
    return !input.controlsVisible || !input.hasFocusedControl;
  }
  return (
    input.hasFocusedControl &&
    !input.controlsVisible &&
    (input.key === 'ArrowLeft' || input.key === 'ArrowRight')
  );
}

export type TvPlayPageFocusResult =
  | { kind: 'control'; element: HTMLElement }
  | { kind: 'player' };

export function resolveTvPlayPageFocusTarget(input: {
  current: HTMLElement | null;
  key: string;
  scope: HTMLElement;
  player: HTMLElement | null;
  playerBlocked?: boolean;
}): TvPlayPageFocusResult | null {
  if (!isTvDirectionalKey(input.key)) return null;

  const { current, key, scope, player, playerBlocked = false } = input;
  const pageControls = Array.from(
    scope.querySelectorAll<HTMLElement>(TV_PLAY_PAGE_CONTROL_SELECTOR)
  ).filter((element) => {
    if (player && element === player) return false;
    if (
      player?.contains(element) &&
      element.closest('.art-bottom, .art-settings')
    )
      return false;
    return isTvFocusableElement(element, { requireLayoutRect: true });
  });

  const playerRect =
    player && !playerBlocked && scope.contains(player)
      ? player.getBoundingClientRect()
      : null;
  const canEnterPlayer = Boolean(
    player && playerRect && playerRect.width > 0 && playerRect.height > 0
  );

  if (!current || current === document.body || !scope.contains(current)) {
    if (canEnterPlayer) return { kind: 'player' };
    return pageControls[0]
      ? { kind: 'control', element: pageControls[0] }
      : null;
  }

  const leavingPlayerToolbar = Boolean(
    player &&
      (current === player ||
        (player.contains(current) &&
          current.closest('[data-tv-player-control="true"]')))
  );

  if (leavingPlayerToolbar) {
    if (!playerRect || playerRect.width <= 0 || playerRect.height <= 0) {
      return null;
    }
    const currentRect = current.getBoundingClientRect();
    const hasCurrentHorizontal = currentRect.width > 0;
    const left = hasCurrentHorizontal ? currentRect.left : playerRect.left;
    const right = hasCurrentHorizontal ? currentRect.right : playerRect.right;
    const originRect: TvRectLike =
      key === 'ArrowUp'
        ? {
            left,
            right,
            top: playerRect.top,
            bottom: playerRect.top + 1,
            width: Math.max(1, right - left),
            height: 1,
          }
        : key === 'ArrowDown'
        ? {
            left,
            right,
            top: playerRect.bottom - 1,
            bottom: playerRect.bottom,
            width: Math.max(1, right - left),
            height: 1,
          }
        : currentRect;
    const outsideControls = pageControls.filter(
      (element) => !player?.contains(element)
    );
    const target = resolveTvBrowseFocusTarget({
      current,
      originRect,
      candidates: outsideControls,
      key,
    });
    return target ? { kind: 'control', element: target } : null;
  }

  const candidates =
    canEnterPlayer && player ? [...pageControls, player] : pageControls;
  const target = resolveTvBrowseFocusTarget({
    current,
    candidates,
    key,
  });
  if (!target) return null;
  if (player && target === player) return { kind: 'player' };
  return { kind: 'control', element: target };
}

export function resolveTvPlayerConfirmTarget(input: {
  key: string;
  eventTarget: EventTarget | null;
  activeElement?: Element | null;
}): HTMLElement | null {
  if (input.key !== 'Enter') {
    return null;
  }

  const control =
    (input.activeElement instanceof HTMLElement
      ? input.activeElement.closest<HTMLElement>(
          '[data-tv-player-control="true"]'
        )
      : null) ||
    (input.eventTarget instanceof HTMLElement
      ? input.eventTarget.closest<HTMLElement>(
          '[data-tv-player-control="true"]'
        )
      : null);
  return control?.getAttribute('role') === 'button' ? control : null;
}

export function resolveTvPlayerActivationTarget(
  control: HTMLElement
): HTMLElement {
  const visibleIcon = Array.from(control.children).find(
    (child): child is HTMLElement =>
      child instanceof HTMLElement &&
      child.classList.contains('art-icon') &&
      child.style.display !== 'none'
  );
  return visibleIcon || control;
}

export function resolveTvPlayerHorizontalControlTarget(input: {
  player: HTMLElement;
  current: HTMLElement;
  key: string;
}): HTMLElement | null {
  if (!['ArrowLeft', 'ArrowRight'].includes(input.key)) return null;

  const controls = Array.from(
    input.player.querySelectorAll<HTMLElement>(
      '.art-controls [data-tv-player-control="true"]'
    )
  ).filter(
    (control) =>
      !control.hidden &&
      control.style.display !== 'none' &&
      control.getAttribute('aria-hidden') !== 'true' &&
      control.getAttribute('aria-disabled') !== 'true'
  );
  const currentIndex = controls.indexOf(input.current);
  if (currentIndex < 0) return null;

  const nextIndex = currentIndex + (input.key === 'ArrowLeft' ? -1 : 1);
  return controls[nextIndex] || input.current;
}

export function getTvSeekTime(
  currentTime: number,
  duration: number,
  deltaSeconds: number
): number {
  const safeDuration = Number.isFinite(duration) ? Math.max(0, duration) : 0;
  const safeCurrent = Number.isFinite(currentTime) ? currentTime : 0;
  return Math.min(safeDuration, Math.max(0, safeCurrent + deltaSeconds));
}
