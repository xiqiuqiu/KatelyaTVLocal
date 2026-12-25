import {
  buildTvModeHref,
  getTvSeekTime,
  isTvBrowser,
  isTvDirectionalKey,
  isTvFocusableElement,
  isTvMode,
  resolveTvBrowseFocusTarget,
  resolveTvPlayerActivationTarget,
  resolveTvPlayerConfirmTarget,
  resolveTvPlayerHorizontalControlTarget,
  resolveTvRemoteClickTarget,
  shouldWakeTvPlayerControls,
} from '@/lib/tv-interaction';

describe('TV interaction baseline', () => {
  it('uses an explicit tv=1 entry without losing playback parameters', () => {
    const href = buildTvModeHref(
      'https://example.com/play?source=a&id=1#player',
      true
    );

    expect(href).toBe('/play?source=a&id=1&tv=1#player');
    expect(isTvMode(new URLSearchParams('source=a&tv=1'))).toBe(true);
    expect(buildTvModeHref(`https://example.com${href}`, false)).toBe(
      '/play?source=a&id=1&tv=0#player'
    );
  });

  it.each([
    [
      'Mozilla/5.0 (Linux; Android 13; 8R710_Q7FP Build/TQ1A.230205.002; wv) Chrome/101.0.4951.61',
      true,
    ],
    ['Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0) AppleWebKit/537.36', true],
    ['Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36', true],
    ['Mozilla/5.0 (Linux; Android 12; Android TV) Chrome/101.0', true],
    [
      'Mozilla/5.0 (Linux; Android 13; SAMSUNG SM-S9180) Chrome/120.0 Mobile Safari/537.36',
      false,
    ],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140.0', false],
    ['', false],
  ])('detects television markers conservatively: %s', (ua, expected) => {
    expect(isTvBrowser(ua)).toBe(expected);
  });

  it('redirects an empty-pointerType virtual click to the focused control', () => {
    const focused = document.createElement('button');
    const fixedCoordinateTarget = document.createElement('button');

    expect(
      resolveTvRemoteClickTarget({
        pointerType: '',
        activeElement: focused,
        eventTarget: fixedCoordinateTarget,
      })
    ).toBe(focused);
    expect(
      resolveTvRemoteClickTarget({
        pointerType: 'mouse',
        activeElement: focused,
        eventTarget: fixedCoordinateTarget,
      })
    ).toBeNull();
  });

  it('keeps virtual confirmation on a focused player slider', () => {
    const focused = document.createElement('div');
    const fixedCoordinateTarget = document.createElement('button');
    focused.setAttribute('role', 'slider');

    expect(
      resolveTvRemoteClickTarget({
        pointerType: '',
        activeElement: focused,
        eventTarget: fixedCoordinateTarget,
      })
    ).toBe(focused);
    expect(
      resolveTvRemoteClickTarget({
        pointerType: '',
        activeElement: focused,
        eventTarget: focused,
      })
    ).toBe(focused);
  });

  it('redirects remote virtual confirmation to a focused player viewport', () => {
    const viewport = document.createElement('div');
    viewport.dataset.tvPlayerViewport = 'true';
    const other = document.createElement('button');

    expect(
      resolveTvRemoteClickTarget({
        pointerType: '',
        activeElement: viewport,
        eventTarget: other,
      })
    ).toBe(viewport);
  });

  it('leaves directional keys to television focus navigation', () => {
    expect(isTvDirectionalKey('ArrowLeft')).toBe(true);
    expect(isTvDirectionalKey('Enter')).toBe(false);
  });

  it('clamps focused progress seeking to the playable timeline', () => {
    expect(getTvSeekTime(5, 100, -10)).toBe(0);
    expect(getTvSeekTime(95, 100, 10)).toBe(100);
    expect(getTvSeekTime(50, 100, 10)).toBe(60);
  });

  it('wakes hidden native controls on the first fullscreen direction key', () => {
    expect(
      shouldWakeTvPlayerControls({
        key: 'ArrowUp',
        isTvMode: true,
        isFullscreen: true,
        controlsVisible: false,
        hasFocusedControl: false,
      })
    ).toBe(true);
    expect(
      shouldWakeTvPlayerControls({
        key: 'ArrowRight',
        isTvMode: true,
        isFullscreen: true,
        controlsVisible: true,
        hasFocusedControl: true,
      })
    ).toBe(false);
    expect(
      shouldWakeTvPlayerControls({
        key: 'ArrowDown',
        isTvMode: true,
        isFullscreen: false,
        controlsVisible: false,
        hasFocusedControl: false,
      })
    ).toBe(false);
    expect(
      shouldWakeTvPlayerControls({
        key: 'ArrowRight',
        isTvMode: true,
        isFullscreen: false,
        controlsVisible: false,
        hasFocusedControl: true,
      })
    ).toBe(true);
    expect(
      shouldWakeTvPlayerControls({
        key: 'ArrowLeft',
        isTvMode: true,
        isFullscreen: false,
        controlsVisible: false,
        hasFocusedControl: true,
      })
    ).toBe(true);
    expect(
      shouldWakeTvPlayerControls({
        key: 'ArrowUp',
        isTvMode: true,
        isFullscreen: false,
        controlsVisible: false,
        hasFocusedControl: true,
      })
    ).toBe(false);
  });

  it('falls back to the nearest vertical row when asymmetric controls do not overlap horizontally', () => {
    const makeButton = (
      label: string,
      rect: { left: number; top: number; width: number; height: number }
    ) => {
      const btn = document.createElement('button');
      btn.textContent = label;
      btn.getBoundingClientRect = () =>
        ({
          x: rect.left,
          y: rect.top,
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          right: rect.left + rect.width,
          bottom: rect.top + rect.height,
          toJSON: () => ({}),
        } as DOMRect);
      return btn;
    };

    const navHome = makeButton('首页', {
      left: 160,
      top: 20,
      width: 100,
      height: 60,
    });
    const navHistory = makeButton('播放历史', {
      left: 720,
      top: 20,
      width: 140,
      height: 60,
    });
    const favorite = makeButton('收藏', {
      left: 1120,
      top: 100,
      width: 100,
      height: 50,
    });

    expect(
      resolveTvBrowseFocusTarget({
        current: favorite,
        candidates: [navHome, navHistory, favorite],
        key: 'ArrowUp',
      })
    ).toBe(navHistory);
  });

  it('never skips a full-width TV focus band such as HomeHero when moving vertically from any column', () => {
    const makeEl = <T extends HTMLElement>(
      tag: string,
      rect: { left: number; top: number; width: number; height: number }
    ) => {
      const el = document.createElement(tag) as T;
      el.getBoundingClientRect = () =>
        ({
          x: rect.left,
          y: rect.top,
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          right: rect.left + rect.width,
          bottom: rect.top + rect.height,
          toJSON: () => ({}),
        } as DOMRect);
      return el;
    };

    const navSearch = makeEl<HTMLAnchorElement>('a', {
      left: 760,
      top: 40,
      width: 120,
      height: 64,
    });
    const heroBand = makeEl<HTMLDivElement>('div', {
      left: 64,
      top: 136,
      width: 1280,
      height: 296,
    });
    heroBand.dataset.tvFocusBand = 'true';
    const heroPlay = makeEl<HTMLAnchorElement>('a', {
      left: 96,
      top: 344,
      width: 160,
      height: 64,
    });
    heroPlay.dataset.tvPrimary = 'true';
    const heroNext = makeEl<HTMLButtonElement>('button', {
      left: 360,
      top: 344,
      width: 64,
      height: 64,
    });
    heroBand.append(heroPlay, heroNext);

    const lowerCardRight = makeEl<HTMLButtonElement>('button', {
      left: 720,
      top: 520,
      width: 240,
      height: 160,
    });

    const candidates = [navSearch, heroPlay, heroNext, lowerCardRight];

    expect(
      resolveTvBrowseFocusTarget({
        current: navSearch,
        candidates,
        key: 'ArrowDown',
      })
    ).toBe(heroPlay);

    expect(
      resolveTvBrowseFocusTarget({
        current: lowerCardRight,
        candidates,
        key: 'ArrowUp',
      })
    ).toBe(heroPlay);
  });

  it('rejects hidden, inert, disabled, and negative-tabindex elements as TV focus candidates', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    try {
      const visible = document.createElement('button');
      const hiddenOpacity = document.createElement('div');
      hiddenOpacity.style.opacity = '0';
      const opacityButton = document.createElement('button');
      hiddenOpacity.appendChild(opacityButton);

      const ariaHidden = document.createElement('div');
      ariaHidden.setAttribute('aria-hidden', 'true');
      const ariaHiddenButton = document.createElement('button');
      ariaHidden.appendChild(ariaHiddenButton);

      const negTab = document.createElement('button');
      negTab.tabIndex = -1;

      const disabled = document.createElement('button');
      disabled.disabled = true;

      container.append(visible, hiddenOpacity, ariaHidden, negTab, disabled);

      expect(isTvFocusableElement(visible, { requireLayoutRect: false })).toBe(
        true
      );
      expect(
        isTvFocusableElement(opacityButton, { requireLayoutRect: false })
      ).toBe(false);
      expect(
        isTvFocusableElement(ariaHiddenButton, { requireLayoutRect: false })
      ).toBe(false);
      expect(isTvFocusableElement(negTab, { requireLayoutRect: false })).toBe(
        false
      );
      expect(isTvFocusableElement(disabled, { requireLayoutRect: false })).toBe(
        false
      );
    } finally {
      container.remove();
    }
  });

  it('moves horizontally across ArtPlayer left and right control groups', () => {
    const player = document.createElement('div');
    player.innerHTML = `
      <div class="art-controls">
        <div class="art-controls-left">
          <div data-tv-player-control="true" aria-label="播放"></div>
          <div data-tv-player-control="true" aria-label="下一集"></div>
        </div>
        <div class="art-controls-right">
          <div data-tv-player-control="true" aria-label="跳广告" style="display:none"></div>
          <div data-tv-player-control="true" aria-label="投屏"></div>
          <div data-tv-player-control="true" aria-label="设置"></div>
          <div data-tv-player-control="true" aria-label="全屏"></div>
        </div>
      </div>
    `;

    const controls = player.querySelectorAll<HTMLElement>(
      '[data-tv-player-control="true"]'
    );

    expect(
      resolveTvPlayerHorizontalControlTarget({
        player,
        current: controls[1],
        key: 'ArrowRight',
      })?.getAttribute('aria-label')
    ).toBe('投屏');
    expect(
      resolveTvPlayerHorizontalControlTarget({
        player,
        current: controls[3],
        key: 'ArrowRight',
      })?.getAttribute('aria-label')
    ).toBe('设置');
    expect(
      resolveTvPlayerHorizontalControlTarget({
        player,
        current: controls[3],
        key: 'ArrowLeft',
      })?.getAttribute('aria-label')
    ).toBe('下一集');
  });

  it('activates the focused ArtPlayer control with the remote confirm key', () => {
    const control = document.createElement('div');
    const player = document.createElement('div');
    control.dataset.tvPlayerControl = 'true';
    control.setAttribute('role', 'button');
    player.appendChild(control);
    const onClick = jest.fn();
    control.addEventListener('click', onClick);

    resolveTvPlayerConfirmTarget({
      key: 'Enter',
      eventTarget: control,
    })?.click();

    expect(onClick).toHaveBeenCalledTimes(1);

    resolveTvPlayerConfirmTarget({
      key: 'Enter',
      eventTarget: player,
      activeElement: control,
    })?.click();

    expect(onClick).toHaveBeenCalledTimes(2);
    const staleTarget = document.createElement('div');
    staleTarget.dataset.tvPlayerControl = 'true';
    staleTarget.setAttribute('role', 'button');
    player.appendChild(staleTarget);
    expect(
      resolveTvPlayerConfirmTarget({
        key: 'Enter',
        eventTarget: staleTarget,
        activeElement: control,
      })
    ).toBe(control);
  });

  it('activates the visible native icon inside an ArtPlayer control', () => {
    const control = document.createElement('div');
    control.innerHTML = `
      <i class="art-icon art-icon-volume" style="display:none"></i>
      <i class="art-icon art-icon-volume-close"></i>
    `;

    expect(
      resolveTvPlayerActivationTarget(control).classList.contains(
        'art-icon-volume-close'
      )
    ).toBe(true);
    const customControl = document.createElement('div');
    expect(resolveTvPlayerActivationTarget(customControl)).toBe(customControl);
  });
});
