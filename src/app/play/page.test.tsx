import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { readFileSync } from 'fs';
import { join } from 'path';
import type { ReactNode } from 'react';

import { getPlayRecordsForContent } from '@/lib/db.client';
import {
  INTRO_OUTRO_STORAGE_KEY,
  writeSeriesIntroOutroConfig,
} from '@/lib/intro-outro-skip';
import {
  prefetchPlaybackLaunch,
  resetPlaybackLaunchPrefetchForTests,
} from '@/lib/playback-launch-prefetch';
import {
  type PlaybackQualityRecord,
  playbackQualityPayloadSchema,
} from '@/lib/playback-quality';
import { reducePlaybackSession } from '@/lib/playback-session';
import { getSourceSwitchResumePlan } from '@/lib/playback-source-switch';
import {
  computeSeriesUpdateBadge,
  SERIES_UPDATE_BASELINES_STORAGE_KEY,
} from '@/lib/series-updates';
import {
  isSessionDeadDomain,
  resetSessionDeadDomainsForTests,
} from '@/lib/session-domain-health';
import type { SearchResult, SourceStatus } from '@/lib/types';
import {
  PLAYBACK_RATE_STORAGE_KEY,
  PLAYBACK_VOLUME_STORAGE_KEY,
} from '@/lib/ui/preferences';
import { rememberSourcePlaybackQuality } from '@/lib/utils';

import PlayPage from '@/app/play/page';

let mockSearchParams = new URLSearchParams();
type MockSourceChangeHandler = (
  source: string,
  id: string,
  title: string,
  options?: {
    autoRecovery?: boolean;
    resumeTime?: number | null;
    reason?: string;
    autoPlayAfterReady?: boolean;
  }
) => Promise<boolean>;
let mockSourceChangeHandler: MockSourceChangeHandler | undefined;
let mockEpisodeChangeHandler: ((episode: number) => void) | undefined;
let mockEpisodeWatchStatusMap:
  | ReadonlyMap<number, import('@/lib/episode-watch-status').EpisodeWatchStatus>
  | undefined;
let mockRenderRealEpisodeSelectorEpisodes = false;
let mockSourceStatuses: Map<string, SourceStatus> | undefined;
let mockProbeCoordinator:
  | import('@/lib/playback-probe-coordinator').PlaybackProbeCoordinator
  | undefined;
let mockSessionFailedSourceKeys: Set<string> | undefined;
let mockArtPlayerInstance:
  | {
      currentTime: number;
      duration: number;
      fullscreen: boolean;
      fullscreenWeb: boolean;
      volume?: number;
      muted?: boolean;
      playbackRate?: number;
      emit?: (event: string) => void;
      pause: jest.Mock;
      controls: {
        isHover: boolean;
        show: boolean;
      };
      template: {
        $player: HTMLElement;
      };
      notice?: {
        show: string;
      };
      video: {
        currentTime: number;
        duration: number;
        paused: boolean;
        ended?: boolean;
        seeking?: boolean;
        playbackRate?: number;
        defaultPlaybackRate?: number;
        videoWidth?: number;
        videoHeight?: number;
        addEventListener?: jest.Mock;
        muted?: boolean;
        play: jest.Mock;
        pause: jest.Mock;
        hls?: unknown;
      };
    }
  | undefined;
const mockArtPlayerEventHandlers = new Map<
  string,
  (...args: unknown[]) => void
>();
const mockArtPlayerEventHandlerLists = new Map<
  string,
  Array<(...args: unknown[]) => void>
>();
let mockAutoFireManifestParsed = true;
let mockHlsSupported = false;
let mockDefaultPlayerDuration = 120;
let mockUseRealArtPlayer = false;
let mockUseRealMediaAdapter = false;
const mockManifestParsedHandlers: Array<() => void> = [];
const mockHlsErrorHandlers: Array<
  (event?: unknown, data?: Record<string, unknown>) => void
> = [];
const mockMarkPreparationFrameReady = jest.fn();
const mockRouterBack = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    back: mockRouterBack,
    push: jest.fn(),
  }),
  useSearchParams: () => mockSearchParams,
}));

jest.mock('@/lib/db.client', () => ({
  deleteFavorite: jest.fn(),
  deletePlayRecordByKey: jest.fn(),
  generateStorageKey: (source: string, id: string) => `${source}+${id}`,
  getAdSkipConfig: jest.fn().mockResolvedValue(null),
  getAllPlayRecords: jest.fn().mockResolvedValue({}),
  getPlayRecordsForContent: jest.fn(),
  requestPlayRecordsForContent: jest.fn().mockResolvedValue({}),
  isFavorited: jest.fn().mockResolvedValue(false),
  recordAdSkipWindowConfirmation: jest.fn().mockResolvedValue(null),
  saveFavorite: jest.fn(),
  savePlayRecord: jest.fn(),
  savePlayRecordKeys: jest.fn(),
  subscribeToDataUpdates: jest.fn(() => jest.fn()),
}));

jest.mock('@/lib/playback-source-switch', () => {
  const actual = jest.requireActual('@/lib/playback-source-switch');
  return {
    ...actual,
    getSourceSwitchResumePlan: jest.fn(actual.getSourceSwitchResumePlan),
  };
});

jest.mock('@/lib/playback-session', () => {
  const actual = jest.requireActual('@/lib/playback-session');
  return {
    ...actual,
    reducePlaybackSession: jest.fn(actual.reducePlaybackSession),
  };
});

jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({
    children,
    tvMode,
  }: {
    children: ReactNode;
    tvMode?: boolean;
  }) => (
    <div data-testid='page-layout' data-tv-mode={tvMode}>
      {tvMode && (
        <nav aria-label='电视导航' className='ui-tv-nav'>
          <a href='/?tv=1' data-tv-focus-key='nav-home'>
            首页
          </a>
        </nav>
      )}
      {children}
    </div>
  ),
}));

jest.mock(
  '@/components/playback-preparation/PlaybackPreparationProvider',
  () => ({
    usePlaybackPreparation: () => ({
      active: true,
      start: jest.fn(),
      markFrameReady: mockMarkPreparationFrameReady,
      markTerminalFailure: jest.fn(),
      cancel: jest.fn(),
    }),
  })
);

jest.mock('@/components/player/InitialLoadingOverlay', () => ({
  __esModule: true,
  default: ({ message }: { message: string }) => (
    <div data-testid='initial-loading'>{message}</div>
  ),
}));

jest.mock('@/components/player/PlayerHeader', () => ({
  __esModule: true,
  default: ({
    title,
    subtitleItems,
    actions,
  }: {
    title: string;
    subtitleItems?: string[];
    actions?: ReactNode;
  }) => (
    <div className='ui-player-header'>
      <h1>{title}</h1>
      {subtitleItems?.map((item) => (
        <span key={item}>{item}</span>
      ))}
      {actions ? (
        <div className='ui-player-header-actions'>{actions}</div>
      ) : null}
    </div>
  ),
}));

jest.mock('@/components/player/PlayerLoadingOverlay', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    const Overlay = jest.requireActual(
      '@/components/player/PlayerLoadingOverlay'
    ).default;
    return (
      <div data-testid='player-loading'>
        <Overlay {...props} />
      </div>
    );
  },
}));

jest.mock('@/components/player/PlayerSidebar', () => ({
  __esModule: true,
  default: ({
    children,
    className = '',
  }: {
    children: ReactNode;
    className?: string;
  }) => (
    <aside
      data-testid='player-sidebar'
      className={`ui-player-sidebar ${className}`}
    >
      {children}
    </aside>
  ),
}));

jest.mock('@/components/EpisodeSelector', () => ({
  __esModule: true,
  default: ({
    availableSources,
    onSourceChange,
    activeTab,
    onChange,
    currentSource,
    episodeWatchStatusMap,
    precomputedSourceStatuses,
    probeCoordinator,
    sessionFailedSourceKeys,
    totalEpisodes,
    value,
    tvMode,
  }: {
    onChange: (episode: number) => void;
    currentSource: string;
    totalEpisodes: number;
    value: number;
    episodeWatchStatusMap?: ReadonlyMap<
      number,
      import('@/lib/episode-watch-status').EpisodeWatchStatus
    >;
    precomputedSourceStatuses?: Map<string, SourceStatus>;
    probeCoordinator?: import('@/lib/playback-probe-coordinator').PlaybackProbeCoordinator;
    sessionFailedSourceKeys?: Set<string>;
    availableSources: SearchResult[];
    onSourceChange: MockSourceChangeHandler;
    activeTab?: 'episodes' | 'sources';
    tvMode?: boolean;
  }) => {
    mockSourceChangeHandler = onSourceChange;
    mockEpisodeChangeHandler = onChange;
    mockEpisodeWatchStatusMap = episodeWatchStatusMap;
    mockSourceStatuses = precomputedSourceStatuses;
    mockProbeCoordinator = probeCoordinator;
    mockSessionFailedSourceKeys = sessionFailedSourceKeys;
    const RealEpisodeSelectorEpisodes = mockRenderRealEpisodeSelectorEpisodes
      ? jest.requireActual('@/components/player/EpisodeSelectorEpisodes')
          .default
      : null;
    return (
      <div
        data-testid='episode-selector-sources'
        className='ui-player-selector'
        data-active-tab={activeTab}
        data-source={currentSource}
        data-episode={value}
      >
        {tvMode && (
          <>
            <button type='button' role='tab' aria-selected='true'>
              选集
            </button>
            <button type='button' role='tab' aria-selected='false'>
              线路
            </button>
          </>
        )}
        {RealEpisodeSelectorEpisodes && totalEpisodes > 0 ? (
          <RealEpisodeSelectorEpisodes
            totalEpisodes={totalEpisodes}
            episodesPerPage={10}
            pageCount={Math.max(1, Math.ceil(totalEpisodes / 10))}
            value={value}
            currentPage={Math.floor(Math.max(0, value - 1) / 10)}
            descending={false}
            episodeWatchStatusMap={episodeWatchStatusMap}
            onCategoryClick={() => undefined}
            onToggleDescending={() => undefined}
            onEpisodeClick={onChange}
          />
        ) : null}
        {availableSources.map((source) => source.source_name).join(',')}
      </div>
    );
  },
}));

jest.mock('@/components/ScrollableRow', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

jest.mock('@/components/VideoCard', () => ({
  __esModule: true,
  default: ({
    title,
    tvMode,
    size,
  }: {
    title: string;
    tvMode?: boolean;
    size?: string;
  }) => (
    <div data-size={size} data-tv-mode={tvMode ? 'true' : 'false'}>
      {title}
    </div>
  ),
}));

jest.mock('artplayer', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation((options) => {
    if (mockUseRealArtPlayer) {
      const Artplayer = jest.requireActual('artplayer');
      // Exercise real controls and timers without loading media in jsdom.
      const player = new Artplayer({
        ...options,
        autoplay: false,
        customType: mockUseRealMediaAdapter
          ? options.customType
          : { m3u8: () => undefined },
      });
      Object.defineProperties(player.video, {
        playing: { value: true },
        duration: { value: mockDefaultPlayerDuration },
      });
      player.video.play = jest.fn().mockResolvedValue(undefined);
      player.video.pause = jest.fn();
      player.video.load = jest.fn();
      mockArtPlayerInstance = player;
      return player;
    }
    const playerElement = document.createElement('div');
    playerElement.className = 'art-video-player';
    playerElement.innerHTML = `
      <div class="art-bottom">
        <div class="art-progress">
          <div class="art-control art-control-progress"></div>
        </div>
        <div class="art-controls">
          <div class="art-controls-left">
            <div class="art-control art-control-playAndPause">
              <i class="art-icon art-icon-play"></i>
              <i class="art-icon art-icon-pause" style="display:none"></i>
            </div>
            <div class="art-control art-control-volume">
              <i class="art-icon art-icon-volume"></i>
              <i class="art-icon art-icon-volume-close" style="display:none"></i>
            </div>
            <div class="art-control art-control-nextEpisode">
              <i class="art-icon"></i>
            </div>
          </div>
          <div class="art-controls-right">
            <div class="art-control art-control-setting">
              <i class="art-icon"></i>
            </div>
            <div class="art-control art-control-fullscreenWeb"></div>
            <div class="art-control art-control-fullscreen"></div>
          </div>
        </div>
      </div>
    `;
    options.container?.appendChild(playerElement);
    const video = {
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      canPlayType: jest.fn(() => ''),
      currentTime: 0,
      duration: mockDefaultPlayerDuration,
      paused: false,
      playbackRate: 1,
      defaultPlaybackRate: 1,
      muted: Boolean(options.muted),
      getElementsByTagName: jest.fn(() => []),
      hasAttribute: jest.fn(() => false),
      load: jest.fn(),
      pause: jest.fn(),
      play: jest.fn().mockResolvedValue(undefined),
      removeAttribute: jest.fn(),
      setAttribute: jest.fn(),
      appendChild: jest.fn(),
      src: '',
      hls: undefined as unknown,
    };
    const player = {
      option: options,
      currentTime: 0,
      duration: mockDefaultPlayerDuration,
      fullscreen: false,
      fullscreenWeb: false,
      volume: typeof options.volume === 'number' ? options.volume : 0.7,
      muted: Boolean(options.muted),
      playbackRate: 1,
      controls: { isHover: false, show: true },
      template: { $player: playerElement },
      notice: { show: '' },
      on: jest.fn((event: string, handler: () => void) => {
        mockArtPlayerEventHandlers.set(event, handler);
        const handlers = mockArtPlayerEventHandlerLists.get(event) || [];
        handlers.push(handler);
        mockArtPlayerEventHandlerLists.set(event, handlers);
      }),
      off: jest.fn(),
      pause: jest.fn(),
      destroy: jest.fn(),
      video,
    };
    Object.defineProperty(player, 'switch', {
      set(value: string) {
        options.customType?.m3u8?.(
          video as unknown as HTMLVideoElement,
          value,
          player
        );
        player.currentTime = 0;
        video.currentTime = 0;
        mockArtPlayerEventHandlers.get('video:loadedmetadata')?.();
      },
    });
    Object.defineProperty(player, 'url', {
      set(value: string) {
        options.customType?.m3u8?.(
          video as unknown as HTMLVideoElement,
          value,
          player
        );
      },
    });
    mockArtPlayerInstance = player;
    // Mirror production: ArtPlayer invokes customType for m3u8 urls on create.
    if (
      typeof options.url === 'string' &&
      options.url.includes('.m3u8') &&
      options.customType?.m3u8
    ) {
      options.customType.m3u8(
        video as unknown as HTMLVideoElement,
        options.url,
        player
      );
    }
    return player;
  }),
}));

const mockBaseHlsLoaderLoad = jest.fn();
const mockProbeLoads = new Map<
  string,
  { destroy: jest.Mock; buffered: (start: number) => void }
>();
const mockCreatedHlsInstances: Array<{
  bandwidthEstimate?: number;
  config: {
    startPosition?: number;
    abrEwmaDefaultEstimate?: number;
    maxMaxBufferLength?: number;
    maxBufferLength?: number;
    backBufferLength?: number;
    maxBufferSize?: number;
    fLoader?: unknown;
    loader?: new (config: unknown) => {
      stats?: Record<string, unknown>;
      load: (
        context: Record<string, unknown>,
        config: Record<string, unknown>,
        callbacks: {
          onSuccess?(
            response: { data: string | ArrayBuffer; url: string },
            stats: Record<string, unknown>,
            context: Record<string, unknown>,
            networkDetails?: unknown
          ): void;
          onError?(...args: unknown[]): void;
          onAbort?(...args: unknown[]): void;
        }
      ) => void;
    };
  };
  startLoad: jest.Mock;
  stopLoad: jest.Mock;
  destroy: jest.Mock;
  loadSource: jest.Mock;
}> = [];
jest.mock('hls.js', () => {
  class MockHls {
    static DefaultConfig = {
      loader: class TestHlsLoader {
        stats = {
          aborted: false,
          loaded: 0,
          retry: 0,
          total: 0,
          chunkCount: 0,
          bwEstimate: 0,
          loading: { start: 0, first: 0, end: 0 },
          parsing: { start: 0, end: 0 },
          buffering: { start: 0, first: 0, end: 0 },
        };
        load(
          context: unknown,
          config: unknown,
          callbacks: {
            onSuccess?(
              response: { data: string | ArrayBuffer; url: string },
              stats: Record<string, unknown>,
              context: Record<string, unknown>,
              networkDetails?: unknown
            ): void;
          }
        ) {
          mockBaseHlsLoaderLoad(context, config, callbacks);
        }
      },
    };
    static Events = {
      FRAG_BUFFERED: 'fragBuffered',
      FRAG_LOADED: 'fragLoaded',
      FRAG_LOADING: 'fragLoading',
      FRAG_LOAD_PROGRESS: 'fragLoadProgress',
      BUFFER_FLUSHED: 'bufferFlushed',
      DESTROYING: 'destroying',
      ERROR: 'error',
      MANIFEST_PARSED: 'manifestParsed',
      LEVEL_UPDATED: 'levelUpdated',
    };
    static isSupported = () => mockHlsSupported;
    bandwidthEstimate?: number;

    constructor(
      readonly config: {
        startPosition?: number;
        abrEwmaDefaultEstimate?: number;
        maxMaxBufferLength?: number;
        maxBufferLength?: number;
        backBufferLength?: number;
        maxBufferSize?: number;
        fLoader?: unknown;
        loader?: new (config: unknown) => {
          stats?: Record<string, unknown>;
          load: (
            context: Record<string, unknown>,
            config: Record<string, unknown>,
            callbacks: {
              onSuccess?(
                response: { data: string | ArrayBuffer; url: string },
                stats: Record<string, unknown>,
                context: Record<string, unknown>,
                networkDetails?: unknown
              ): void;
              onError?(...args: unknown[]): void;
              onAbort?(...args: unknown[]): void;
            }
          ) => void;
        };
      }
    ) {
      mockCreatedHlsInstances.push(this);
    }
    private buffered?: (
      event?: unknown,
      data?: Record<string, unknown>
    ) => void;

    attachMedia = jest.fn((media: HTMLVideoElement) => {
      if (mockUseRealMediaAdapter && 'ManagedMediaSource' in window) {
        // Mirror hls.js MMS attachment: video.src stays empty across switches.
        media.removeAttribute('src');
        media.querySelectorAll('source').forEach((source) => source.remove());
        const source = document.createElement('source');
        source.src = 'blob:mock-mms';
        media.appendChild(source);
      }
      if (!mockUseRealArtPlayer) {
        mockArtPlayerEventHandlers.get('video:loadedmetadata')?.();
      }
    });
    destroy = jest.fn();
    loadSource = jest.fn((url: string) => {
      if (this.config.maxMaxBufferLength === 1) {
        mockProbeLoads.set(url, {
          destroy: this.destroy,
          buffered: (start) =>
            this.buffered?.('fragBuffered', {
              frag: { type: 'main', sn: 1, start, duration: 4 },
            }),
        });
      }
    });
    startLoad = jest.fn();
    stopLoad = jest.fn();
    once = jest.fn();
    on = jest.fn(
      (
        event: string,
        handler: (event?: unknown, data?: Record<string, unknown>) => void
      ) => {
        if (event === MockHls.Events.FRAG_BUFFERED) this.buffered = handler;
        if (event === MockHls.Events.MANIFEST_PARSED) {
          if (mockAutoFireManifestParsed) {
            handler();
            return;
          }
          mockManifestParsedHandlers.push(() => handler());
        } else if (event === MockHls.Events.ERROR) {
          mockHlsErrorHandlers.push(handler);
        }
      }
    );
  }

  return {
    __esModule: true,
    default: MockHls,
  };
});

function createSource(overrides: Partial<SearchResult> = {}): SearchResult {
  return {
    id: 'detail-id',
    source: 'detail-source',
    title: '详情影片',
    year: '2026',
    poster: '',
    episodes: ['https://example.com/detail.m3u8'],
    source_name: '详情源',
    ...overrides,
  };
}

async function settlePlayPage() {
  await waitFor(() => {
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/detail?source=detail-source&id=detail-id&v=2',
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(
    await screen.findByTestId('episode-selector-sources')
  ).toHaveTextContent('详情源');
}

describe('PlayPage source initialization', () => {
  const mockedGetPlayRecordsForContent =
    getPlayRecordsForContent as jest.MockedFunction<
      typeof getPlayRecordsForContent
    >;

  beforeEach(() => {
    jest.useFakeTimers();
    mockHlsErrorHandlers.length = 0;
    mockSearchParams = new URLSearchParams(
      'source=detail-source&id=detail-id&title=%E8%AF%A6%E6%83%85%E5%BD%B1%E7%89%87'
    );
    mockedGetPlayRecordsForContent.mockResolvedValue({});
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return {
          ok: true,
          json: async () => ({ enabled: false }),
        } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: [] }),
        } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return {
          ok: true,
          json: async () => createSource(),
        } as Response;
      }
      return {
        ok: true,
        json: async () => ({}),
      } as Response;
    });
  });

  afterEach(() => {
    mockUseRealArtPlayer = false;
    mockUseRealMediaAdapter = false;
    mockAutoFireManifestParsed = true;
    mockHlsSupported = false;
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'jsdom',
    });
    delete (window as Window & { ManagedMediaSource?: unknown })
      .ManagedMediaSource;
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  describe('direct source critical path', () => {
    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    }
    const response = (data: unknown, ok = true) =>
      ({ ok, json: async () => data } as Response);
    const requested = () =>
      createSource({
        episodes: [
          'https://example.com/one.m3u8',
          'https://example.com/two.m3u8',
        ],
      });
    const alternate = () =>
      createSource({
        source: 'alternate',
        id: '2',
        source_name: '备用源',
        episodes: [
          'https://alternate.example/one.m3u8',
          'https://alternate.example/two.m3u8',
        ],
      });
    function requests(search: Promise<Response>, detail: Promise<Response>) {
      const original = global.fetch;
      global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (input.toString().startsWith('/api/search')) return search;
        if (input.toString().startsWith('/api/detail')) return detail;
        return original(input, init);
      });
    }
    function media() {
      return mockArtPlayerInstance?.video.hls as
        | {
            config: {
              startPosition?: number;
              fLoader?: unknown;
            };
            loadSource: jest.Mock;
            once: jest.Mock;
            startLoad: jest.Mock;
            stopLoad: jest.Mock;
          }
        | undefined;
    }
    function qualityRecords() {
      return jest
        .mocked(global.fetch)
        .mock.calls.flatMap(([url, init]) =>
          url === '/api/playback-quality' && typeof init?.body === 'string'
            ? playbackQualityPayloadSchema
                .parse(JSON.parse(init.body))
                .records.filter(
                  (record): record is PlaybackQualityRecord =>
                    record.rowKind !== 'qoe'
                )
            : []
        );
    }
    beforeEach(() => {
      window.localStorage.clear();
      window.sessionStorage.clear();
      window.localStorage.setItem('enableOptimization', 'false');
      mockHlsSupported = true;
      mockAutoFireManifestParsed = false;
      mockDefaultPlayerDuration = 240;
      mockArtPlayerInstance = undefined;
      mockManifestParsedHandlers.length = 0;
      mockArtPlayerEventHandlers.clear();
      mockArtPlayerEventHandlerLists.clear();
      window.history.replaceState(
        {},
        '',
        '/play?' + mockSearchParams.toString()
      );
    });
    afterEach(() => {
      mockDefaultPlayerDuration = 120;
      window.localStorage.clear();
      window.sessionStorage.clear();
    });

    it.each(['card', 'specified'] as const)(
      'loads the complete same-title source list from the %s entry using fresh normalized search data',
      async (entry) => {
        const sources = Array.from({ length: 30 }, (_, index) =>
          createSource({
            source: index === 0 ? 'jisu' : `source-${index}`,
            id: index === 0 ? '151407' : String(index),
            source_name: `线路${index}`,
            title: '思想验证区域第二季',
            year: '2026',
            episodes: [
              'https://video.example/one.m3u8',
              'https://video.example/two.m3u8',
            ],
          })
        );
        mockSearchParams = new URLSearchParams({
          title:
            entry === 'card' ? '思想验证区域 第二季' : '思想验证区域第二季',
          year: '2026',
        });
        if (entry === 'specified') {
          mockSearchParams.set('source', 'jisu');
          mockSearchParams.set('id', '151407');
          mockSearchParams.set('stype', 'tv');
        }
        window.history.replaceState(
          {},
          '',
          '/play?' + mockSearchParams.toString()
        );
        const original = global.fetch;
        global.fetch = jest.fn(
          (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (url.startsWith('/api/search'))
              return Promise.resolve(
                response({
                  results: new URL(url, 'https://app.example').searchParams
                    .get('q')
                    ?.includes(' ')
                    ? sources.slice(0, 3)
                    : sources,
                })
              );
            if (url.startsWith('/api/detail?'))
              return Promise.resolve(response(sources[0]));
            return original(input, init);
          }
        );
        render(<PlayPage />);
        expect(
          await screen.findByTestId('episode-selector-sources')
        ).toHaveTextContent('线路29');
        expect(media()?.loadSource).toHaveBeenCalledWith(
          'https://video.example/one.m3u8'
        );
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/search/tiered?q=' +
            encodeURIComponent('思想验证区域第二季') +
            '&tier=1&v=2',
          expect.objectContaining({ signal: expect.any(AbortSignal) })
        );
      }
    );

    it('starts on a confirmed first batch without waiting for background rankings', async () => {
      window.localStorage.setItem('enableOptimization', 'true');
      const sources = Array.from({ length: 7 }, (_, index) =>
        createSource({ source: `line-${index}`, id: String(index) })
      );
      const preference = deferred<Response>();
      const originalFetch = global.fetch;
      global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/search'))
          return Promise.resolve(response({ results: sources }));
        if (url === '/api/source-preference') {
          return JSON.parse(String(init?.body)).sources.length === 1
            ? preference.promise
            : Promise.resolve(
                response({
                  results: [{ sourceKey: 'line-1-1', kind: 'direct' }],
                })
              );
        }
        return originalFetch(input, init);
      });
      mockSearchParams = new URLSearchParams({ title: sources[0].title });
      await act(async () => {
        render(<PlayPage />);
      });
      expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
        'data-source',
        'line-1'
      );
      expect(media()?.loadSource).toHaveBeenCalledWith(sources[1].episodes[0]);
    });

    it('shows separate buffered ranges on the real ArtPlayer timeline and clears them on episode change', async () => {
      mockUseRealArtPlayer = true;
      mockUseRealMediaAdapter = true;
      mockDefaultPlayerDuration = 100;
      const source = requested();
      requests(
        Promise.resolve(response({ results: [source] })),
        Promise.resolve(response(source))
      );
      await act(async () => render(<PlayPage />));
      const player = mockArtPlayerInstance;
      if (!player?.emit) throw new Error('real player was not created');
      const loaded = player.template.$player.querySelector<HTMLElement>(
        '.art-progress-loaded'
      );
      expect(loaded).not.toBeNull();
      Object.defineProperties(player.video, {
        buffered: {
          configurable: true,
          value: {
            length: 2,
            start: (index: number) => (index === 0 ? 0 : 70),
            end: (index: number) => (index === 0 ? 20 : 80),
          },
        },
      });
      act(() => player.emit?.('video:progress'));
      expect(
        loaded?.style.getPropertyValue('--playback-buffer-progress')
      ).toContain('transparent 20% 70%');
      await act(async () => mockEpisodeChangeHandler?.(2));
      expect(loaded?.style.getPropertyValue('--playback-buffer-progress')).toBe(
        'none'
      );
    });

    describe('30 second startup choices', () => {
      const emitNative = (event: string) => {
        mockArtPlayerInstance?.video.addEventListener?.mock.calls
          .filter(([name]) => name === event)
          .forEach(([, listener]) => listener());
      };
      async function readyWithoutFrame() {
        const startedAt = performance.now();
        requests(
          Promise.resolve(response({ results: [requested(), alternate()] })),
          Promise.resolve(response(requested()))
        );
        render(<PlayPage />);
        await screen.findByTestId('episode-selector-sources');
        act(() => {
          mockManifestParsedHandlers.at(-1)?.();
          mockArtPlayerEventHandlers.get('video:canplay')?.();
        });
        return startedAt;
      }
      const expire = async (ms = 30_000) => {
        await act(async () => {
          jest.advanceTimersByTime(ms);
          await Promise.resolve();
        });
      };

      it('offers all three actions before a player exists, aborts requests and ignores late results', async () => {
        const search = deferred<Response>();
        const detail = deferred<Response>();
        requests(search.promise, detail.promise);
        render(<PlayPage />);
        await expire(29_999);
        expect(screen.queryByRole('button', { name: '继续尝试' })).toBeNull();
        await expire(1);
        expect(
          screen.getByText('这次连接已等待 30 秒，暂未开始播放。')
        ).toBeVisible();
        for (const name of ['继续尝试', '切换线路', '返回上一页'])
          expect(screen.getByRole('button', { name })).toBeEnabled();
        const startupRequests = jest
          .mocked(global.fetch)
          .mock.calls.filter(([url]) =>
            /api\/(search|detail)/.test(String(url))
          );
        expect(startupRequests).toHaveLength(2);
        expect(startupRequests.every(([, init]) => init?.signal?.aborted)).toBe(
          true
        );
        await act(async () => {
          detail.resolve(response(requested()));
          search.resolve(response({ results: [requested(), alternate()] }));
        });
        expect(media()).toBeUndefined();
        expect(screen.getByRole('button', { name: '继续尝试' })).toBeVisible();
        expect(
          qualityRecords().some(
            (r) => r.rowKind === 'round' && r.outcome === 'budget-exhausted'
          )
        ).toBe(true);
      });

      it('continues initialization in the same quality chain and grants one new 30 second round', async () => {
        const search = deferred<Response>();
        const detail = deferred<Response>();
        const original = global.fetch;
        let details = 0;
        let searches = 0;
        global.fetch = jest.fn(
          (input: RequestInfo | URL, init?: RequestInit) => {
            if (String(input).startsWith('/api/search'))
              return ++searches === 1
                ? search.promise
                : Promise.resolve(response({ results: [requested()] }));
            if (String(input).startsWith('/api/detail'))
              return ++details === 1
                ? detail.promise
                : Promise.resolve(response(requested()));
            return original(input, init);
          }
        );
        render(<PlayPage />);
        await expire();
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: '继续尝试' }));
        });
        expect(media()?.loadSource).toHaveBeenCalledWith(
          requested().episodes[0]
        );
        const rounds = qualityRecords().filter((r) => r.rowKind === 'round');
        expect(new Set(rounds.map((r) => r.sessionId)).size).toBe(1);
        expect(
          rounds.some(
            (r) =>
              r.roundId === 1 &&
              r.outcome === 'budget-exhausted' &&
              r.promptChoice === 'continue' &&
              r.nextRoundId === 2
          )
        ).toBe(true);
        expect(
          rounds.some(
            (r) =>
              r.roundId === 2 &&
              r.rootRoundId === 1 &&
              r.roundReason === 'continue'
          )
        ).toBe(true);
      });

      it('retrieves an empty manual source list without autoplay and only plays after selection', async () => {
        const pending = deferred<Response>();
        const original = global.fetch;
        let searches = 0;
        global.fetch = jest.fn(
          (input: RequestInfo | URL, init?: RequestInit) => {
            if (String(input).startsWith('/api/search'))
              return ++searches === 1
                ? pending.promise
                : Promise.resolve(response({ results: [alternate()] }));
            if (String(input).startsWith('/api/detail')) return pending.promise;
            return original(input, init);
          }
        );
        render(<PlayPage />);
        await expire();
        fireEvent.click(screen.getByRole('button', { name: '切换线路' }));
        expect(
          screen.getByText('暂未获取到线路，可重新获取线路或返回搜索。')
        ).toBeVisible();
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: '重新获取线路' }));
        });
        expect(
          screen.getByTestId('episode-selector-sources')
        ).toHaveTextContent('备用源');
        expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
          'data-source',
          ''
        );
        expect(media()).toBeUndefined();
        await act(async () => {
          await mockSourceChangeHandler?.('alternate', '2', '详情影片');
        });
        expect(media()?.loadSource).toHaveBeenCalledWith(
          alternate().episodes[0]
        );
      });

      it('stops the current media at 30 seconds after canplay without a frame and resumes only on continue', async () => {
        await readyWithoutFrame();
        const video = mockArtPlayerInstance?.video;
        const oldHls = media();
        const oldManifest = mockManifestParsedHandlers.at(-1);
        const oldPlayerError = mockArtPlayerEventHandlers.get('error');
        await expire();
        expect(screen.getByRole('button', { name: '继续尝试' })).toBeVisible();
        expect(video?.pause).toHaveBeenCalled();
        const attempts = mockManifestParsedHandlers.length;
        const rememberedBefore = JSON.stringify(window.localStorage);
        const requestsBefore = jest.mocked(global.fetch).mock.calls.length;
        await act(async () => {
          oldManifest?.();
          mockArtPlayerEventHandlers.get('video:canplay')?.();
          emitNative('playing');
          emitNative('timeupdate');
          oldPlayerError?.();
        });
        expect(JSON.stringify(window.localStorage)).toBe(rememberedBefore);
        expect(
          jest
            .mocked(global.fetch)
            .mock.calls.slice(requestsBefore)
            .some(
              ([url, init]) =>
                String(url).startsWith('/api/source-feedback') &&
                JSON.parse(String(init?.body)).startupSuccess === false
            )
        ).toBe(false);
        expect(screen.getByRole('button', { name: '继续尝试' })).toBeVisible();
        expect(mockManifestParsedHandlers).toHaveLength(attempts);
        expect(
          qualityRecords().some(
            (r) => r.rowKind === 'source' && r.outcome === 'cancelled'
          )
        ).toBe(true);
        expect(
          qualityRecords().some((r) => r.outcome === 'source-timeout')
        ).toBe(false);
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: '继续尝试' }));
        });
        expect(media()).not.toBe(oldHls);
        expect(mockManifestParsedHandlers).toHaveLength(attempts + 1);
      });

      it('recreates the player on continue if its host was lost before the first frame', async () => {
        await readyWithoutFrame();
        const oldPlayer = mockArtPlayerInstance;
        await expire();
        oldPlayer?.template.$player.remove();
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: '继续尝试' }));
        });
        expect(mockArtPlayerInstance).not.toBe(oldPlayer);
        expect(media()?.loadSource).toHaveBeenCalledWith(
          requested().episodes[0]
        );
        act(() => {
          mockManifestParsedHandlers.at(-1)?.();
          mockArtPlayerEventHandlers.get('video:canplay')?.();
          emitNative('playing');
          if (mockArtPlayerInstance)
            mockArtPlayerInstance.video.currentTime = 1;
          emitNative('timeupdate');
        });
        await expire(31_000);
        expect(screen.queryByRole('button', { name: '继续尝试' })).toBeNull();
        expect(qualityRecords()).toContainEqual(
          expect.objectContaining({
            rowKind: 'round',
            roundId: 2,
            rootRoundId: 1,
            outcome: 'frame-ready',
          })
        );
        expect(qualityRecords()).toContainEqual(
          expect.objectContaining({
            rowKind: 'source',
            roundId: 2,
            attemptId: 2,
            outcome: 'frame-ready',
          })
        );
      });

      it('explicitly reloads the interrupted current line when manually selected', async () => {
        await readyWithoutFrame();
        const previous = media();
        await expire();
        fireEvent.click(screen.getByRole('button', { name: '切换线路' }));
        expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
          'data-source',
          ''
        );
        await act(async () => {
          await mockSourceChangeHandler?.(
            'detail-source',
            'detail-id',
            '详情影片'
          );
        });
        expect(media()).not.toBe(previous);
        expect(media()?.loadSource).toHaveBeenCalledWith(
          requested().episodes[0]
        );
        act(() => {
          mockManifestParsedHandlers.at(-1)?.();
          mockArtPlayerEventHandlers.get('video:canplay')?.();
          emitNative('playing');
          if (mockArtPlayerInstance)
            mockArtPlayerInstance.video.currentTime = 1;
          emitNative('timeupdate');
        });
        await expire(31_000);
        expect(screen.queryByRole('button', { name: '继续尝试' })).toBeNull();
        expect(qualityRecords()).toContainEqual(
          expect.objectContaining({
            rowKind: 'round',
            roundId: 2,
            rootRoundId: 1,
            roundReason: 'manual-source',
            outcome: 'frame-ready',
          })
        );
      });

      it.each(['timer', 'blocked-main-thread'] as const)(
        'rejects a stale source probe across the budget boundary (%s) and a new round',
        async (boundary) => {
          const startedAt = await readyWithoutFrame();
          await expire(29_000 - (performance.now() - startedAt));
          const selected = mockSourceChangeHandler;
          const probe = deferred<void>();
          const selection = probe.promise.then(() =>
            selected?.('alternate', '2', '详情影片')
          );
          const attempts = mockManifestParsedHandlers.length;
          const clock =
            boundary === 'blocked-main-thread'
              ? jest
                  .spyOn(performance, 'now')
                  .mockReturnValue(startedAt + 31_000)
              : null;
          if (!clock) await expire(1000);
          try {
            await act(async () => {
              probe.resolve();
              await selection;
            });
          } finally {
            clock?.mockRestore();
          }
          expect(
            screen.getByRole('button', { name: '继续尝试' })
          ).toBeVisible();
          expect(mockManifestParsedHandlers).toHaveLength(attempts);
          expect(qualityRecords().every((r) => r.roundId === 1)).toBe(true);
          await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: '继续尝试' }));
          });
          const newAttempts = mockManifestParsedHandlers.length;
          await act(async () => {
            expect(await selected?.('alternate', '2', '详情影片')).toBe(false);
          });
          expect(mockManifestParsedHandlers).toHaveLength(newAttempts);
          expect(qualityRecords().every((r) => r.roundId <= 2)).toBe(true);
        }
      );

      it.each(['pause', 'hidden'] as const)(
        'preserves the last second while %s and expires only after returning',
        async (kind) => {
          const startedAt = await readyWithoutFrame();
          await expire(29_000 - (performance.now() - startedAt));
          act(() => {
            if (kind === 'hidden') {
              Object.defineProperty(document, 'visibilityState', {
                configurable: true,
                value: 'hidden',
              });
              document.dispatchEvent(new Event('visibilitychange'));
            } else {
              if (mockArtPlayerInstance)
                mockArtPlayerInstance.video.paused = true;
              mockArtPlayerEventHandlers.get('video:pause')?.();
            }
          });
          await expire(60_000);
          expect(screen.queryByRole('button', { name: '继续尝试' })).toBeNull();
          act(() => {
            if (kind === 'hidden') {
              Object.defineProperty(document, 'visibilityState', {
                configurable: true,
                value: 'visible',
              });
              document.dispatchEvent(new Event('visibilitychange'));
            } else {
              if (mockArtPlayerInstance)
                mockArtPlayerInstance.video.paused = false;
              mockArtPlayerEventHandlers.get('video:play')?.();
            }
          });
          await expire(999);
          expect(screen.queryByRole('button', { name: '继续尝试' })).toBeNull();
          await expire(1);
          expect(
            screen.getByRole('button', { name: '继续尝试' })
          ).toBeVisible();
        }
      );

      it('does not charge silent autoplay waiting, and stops the budget only after a real frame', async () => {
        await readyWithoutFrame();
        const video = mockArtPlayerInstance?.video;
        if (!video) throw new Error('video missing');
        video.paused = true;
        await act(async () => {
          emitNative('canplay');
          jest.advanceTimersByTime(0);
        });
        await expire(60_000);
        expect(screen.queryByRole('button', { name: '继续尝试' })).toBeNull();
        act(() => {
          video.paused = false;
          mockArtPlayerEventHandlers.get('video:play')?.();
          emitNative('playing');
          video.currentTime = 1;
          emitNative('timeupdate');
        });
        expect(
          qualityRecords().some(
            (r) => r.rowKind === 'round' && r.outcome === 'frame-ready'
          )
        ).toBe(true);
        await expire(60_000);
        expect(screen.queryByRole('button', { name: '继续尝试' })).toBeNull();
      });

      it('limits consecutive source attempts to the initial 30 seconds and never loads a fourth source', async () => {
        const sources = [
          requested(),
          alternate(),
          alternate(),
          alternate(),
        ].map((source, index) => ({
          ...source,
          source: `candidate-${index}`,
          id: String(index),
          episodes: [`https://candidate-${index}.example/episode.m3u8`],
        }));
        sources[0] = requested();
        requests(
          Promise.resolve(response({ results: sources })),
          Promise.resolve(response(requested()))
        );
        render(<PlayPage />);
        await screen.findByTestId('episode-selector-sources');
        await expire(10_000);
        await expire(10_000);
        await expire(10_000);
        expect(screen.getByRole('button', { name: '继续尝试' })).toBeVisible();
        expect(mockManifestParsedHandlers.length).toBeLessThanOrEqual(3);
        const attempts = mockManifestParsedHandlers.length;
        await expire(60_000);
        expect(mockManifestParsedHandlers).toHaveLength(attempts);
      });

      it('records leave once and does not start any extra source', async () => {
        const pending = deferred<Response>();
        requests(pending.promise, pending.promise);
        render(<PlayPage />);
        await expire();
        fireEvent.click(screen.getByRole('button', { name: '返回上一页' }));
        expect(mockRouterBack).toHaveBeenCalledTimes(1);
        expect(
          qualityRecords().some(
            (r) =>
              r.rowKind === 'round' &&
              r.outcome === 'budget-exhausted' &&
              r.promptChoice === 'leave'
          )
        ).toBe(true);
        expect(media()).toBeUndefined();
      });
    });

    it('starts media while search is pending, but waits for history before choosing episode and resume', async () => {
      const search = deferred<Response>();
      const detail = deferred<Response>();
      const history =
        deferred<Awaited<ReturnType<typeof getPlayRecordsForContent>>>();
      mockedGetPlayRecordsForContent.mockReturnValue(history.promise);
      requests(search.promise, detail.promise);
      render(<PlayPage />);
      expect(mockedGetPlayRecordsForContent).toHaveBeenCalled();
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/search'),
        expect.anything()
      );
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/detail'),
        expect.anything()
      );
      await act(async () => {
        detail.resolve(response(requested()));
      });
      expect(media()).toBeUndefined();
      await act(async () => {
        history.resolve({
          'detail-source+detail-id': {
            title: '详情影片',
            year: '2026',
            source_name: '详情源',
            cover: '',
            index: 2,
            total_episodes: 2,
            play_time: 96,
            total_time: 240,
            save_time: Date.now(),
            search_title: '详情影片',
          },
        });
      });
      expect(media()?.loadSource).toHaveBeenCalledWith(
        'https://example.com/two.m3u8'
      );
      act(() => {
        mockManifestParsedHandlers.at(-1)?.();
        mockArtPlayerEventHandlers.get('video:canplay')?.();
      });
      expect(mockArtPlayerInstance?.currentTime).toBe(94.5);
      expect(qualityRecords().length).toBeGreaterThan(0);
      expect(
        qualityRecords().every(
          (record) => record.policyVersion === 'startup-budget-v1'
        )
      ).toBe(true);
      const attempts = mockManifestParsedHandlers.length;
      if (mockArtPlayerInstance) mockArtPlayerInstance.currentTime = 110;
      await act(async () => {
        search.resolve(
          response({ results: [requested(), requested(), alternate()] })
        );
      });
      expect(screen.getByTestId('episode-selector-sources').textContent).toBe(
        '详情源,备用源'
      );
      expect(mockManifestParsedHandlers).toHaveLength(attempts);
      expect(mockArtPlayerInstance?.currentTime).toBe(110);
    });

    it.each([
      'default',
      'disabled',
      'position-applied',
      'position-unapplied',
      'shorter-playlist',
    ] as const)(
      'uses the requested episode history on the selected line (%s)',
      async (variant) => {
        const previous = process.env.NEXT_PUBLIC_HLS_RESUME_START_ENABLED;
        if (variant === 'default')
          delete process.env.NEXT_PUBLIC_HLS_RESUME_START_ENABLED;
        else
          process.env.NEXT_PUBLIC_HLS_RESUME_START_ENABLED =
            variant === 'disabled' ? 'false' : 'true';
        try {
          const source = requested();
          mockSearchParams.set('episode', '2');
          mockSearchParams.set('year', '2026');
          const record = {
            title: '详情影片',
            source_name: '详情源',
            year: '2026',
            cover: '',
            index: 2,
            total_episodes: 2,
            play_time: 96,
            total_time: 240,
            save_time: 1,
          };
          mockedGetPlayRecordsForContent.mockResolvedValue({
            'wp:详情影片::2026#0': {
              ...record,
              index: 1,
              play_time: 150,
              save_time: 2,
            },
            'wp:详情影片::2026#1': record,
          });
          const pending = deferred<Response>();
          requests(pending.promise, Promise.resolve(response(source)));
          await act(async () => {
            render(<PlayPage />);
          });

          expect(mockedGetPlayRecordsForContent).toHaveBeenCalledWith(
            {
              contentKey: '详情影片::2026',
              legacyRoute: { source: 'detail-source', id: 'detail-id' },
            },
            expect.any(AbortSignal)
          );
          expect(media()?.loadSource).toHaveBeenCalledWith(source.episodes[1]);
          const hls = media();
          expect(hls?.config.startPosition).toBe(
            variant === 'disabled' ? undefined : 94.5
          );
          expect(typeof hls?.config.fLoader).toBe(
            variant === 'disabled' ? 'undefined' : 'function'
          );
          const applySeek = jest.fn();
          if (variant === 'position-applied') {
            const player = mockArtPlayerInstance;
            if (!player)
              throw new Error('Expected ArtPlayer to be initialized');
            player.video.currentTime = 94.5;
            Object.defineProperty(player, 'currentTime', {
              get: () => 94.5,
              set: applySeek,
            });
          }
          if (variant === 'shorter-playlist') {
            const levelUpdated = hls?.once.mock.calls.find(
              ([name]) => name === 'levelUpdated'
            )?.[1];
            act(() => {
              levelUpdated(undefined, {
                details: { live: false, fragmentStart: 0, edge: 90 },
              });
              jest.runAllTicks();
            });
            expect(hls?.stopLoad).toHaveBeenCalledTimes(1);
            expect(hls?.startLoad).toHaveBeenCalledWith(0);
            expect(hls?.config.startPosition).toBe(-1);
            if (mockArtPlayerInstance) mockArtPlayerInstance.duration = 90;
          }
          act(() => {
            mockManifestParsedHandlers.at(-1)?.();
            mockArtPlayerEventHandlers.get('video:canplay')?.();
          });
          expect(
            screen.getByTestId('episode-selector-sources')
          ).toHaveAttribute('data-episode', '2');
          expect(mockArtPlayerInstance?.currentTime).toBe(
            variant === 'shorter-playlist' ? 85 : 94.5
          );
          if (variant === 'position-applied')
            expect(applySeek).not.toHaveBeenCalled();
        } finally {
          if (previous === undefined)
            delete process.env.NEXT_PUBLIC_HLS_RESUME_START_ENABLED;
          else process.env.NEXT_PUBLIC_HLS_RESUME_START_ENABLED = previous;
        }
      }
    );

    it.each([
      { first: 'search', fromHistory: true },
      { first: 'detail', fromHistory: true },
      { first: 'search', fromHistory: false },
      { first: 'detail', fromHistory: false },
    ])(
      'waits for the other response when $first is missing the resumed episode (history entry: $fromHistory)',
      async ({ first, fromHistory }) => {
        if (fromHistory) mockSearchParams.set('from', 'playrecord');
        mockedGetPlayRecordsForContent.mockResolvedValue({
          'detail-source+detail-id': {
            title: '详情影片',
            year: '2026',
            source_name: '详情源',
            cover: '',
            index: 2,
            total_episodes: 2,
            play_time: 96,
            total_time: 240,
            save_time: Date.now(),
            search_title: '详情影片',
          },
        });
        const incomplete = createSource({
          episodes: [requested().episodes[0]],
        });
        const pending = deferred<Response>();
        requests(
          first === 'search'
            ? Promise.resolve(response({ results: [incomplete] }))
            : pending.promise,
          first === 'detail'
            ? Promise.resolve(response(incomplete))
            : pending.promise
        );
        render(<PlayPage />);
        await act(async () => {
          for (let i = 0; i < 12; i += 1) await Promise.resolve();
        });
        expect(media()).toBeUndefined();
        await act(async () => {
          pending.resolve(
            response(
              first === 'search' ? requested() : { results: [requested()] }
            )
          );
        });
        expect(media()?.loadSource).toHaveBeenCalledWith(
          requested().episodes[1]
        );
        expect(
          screen.queryByRole('heading', { name: '历史播放源已失效' })
        ).toBeNull();
      }
    );

    it.each(['missing-episode', 'remembered-unavailable'])(
      'waits for same-episode history fallback for %s',
      async (reason) => {
        mockSearchParams.set('from', 'playrecord');
        mockedGetPlayRecordsForContent.mockResolvedValue({
          'detail-source+detail-id': {
            title: '详情影片',
            year: '2026',
            source_name: '详情源',
            cover: '',
            index: 2,
            total_episodes: 2,
            play_time: 96,
            total_time: 240,
            save_time: Date.now(),
            search_title: '详情影片',
          },
        });
        const target =
          reason === 'missing-episode'
            ? createSource({ episodes: [requested().episodes[0]] })
            : requested();
        if (reason === 'remembered-unavailable') {
          rememberSourcePlaybackQuality(
            'detail-source-detail-id',
            'example.com',
            { mode: 'unavailable', episodeUrl: requested().episodes[1] }
          );
        }
        const search = deferred<Response>();
        requests(search.promise, Promise.resolve(response(target)));
        render(<PlayPage />);
        await act(async () => {
          for (let i = 0; i < 12; i += 1) await Promise.resolve();
        });
        expect(media()).toBeUndefined();
        await act(async () => {
          search.resolve(response({ results: [alternate()] }));
        });
        expect(media()?.loadSource).toHaveBeenCalledWith(
          alternate().episodes[1]
        );
        act(() => {
          mockManifestParsedHandlers.at(-1)?.();
          mockArtPlayerEventHandlers.get('video:canplay')?.();
        });
        expect(mockArtPlayerInstance?.currentTime).toBe(94.5);
      }
    );

    it('ignores detail, history and search that resolve after leaving the page', async () => {
      const search = deferred<Response>();
      const detail = deferred<Response>();
      const history =
        deferred<Awaited<ReturnType<typeof getPlayRecordsForContent>>>();
      mockedGetPlayRecordsForContent.mockReturnValue(history.promise);
      requests(search.promise, detail.promise);
      const view = render(<PlayPage />);
      view.unmount();
      await act(async () => {
        detail.resolve(response(requested()));
        history.resolve({});
        search.resolve(response({ results: [requested(), alternate()] }));
      });
      expect(mockManifestParsedHandlers).toHaveLength(0);
      expect(media()).toBeUndefined();
    });

    it('uses a faster search match and ignores a late detail after the user changes source', async () => {
      const detail = deferred<Response>();
      requests(
        Promise.resolve(response({ results: [requested(), alternate()] })),
        detail.promise
      );
      render(<PlayPage />);
      await screen.findByTestId('episode-selector-sources');
      expect(media()?.loadSource).toHaveBeenCalledWith(requested().episodes[0]);
      await act(async () => {
        await mockSourceChangeHandler?.('alternate', '2', '详情影片');
      });
      const attempts = mockManifestParsedHandlers.length;
      await act(async () => {
        detail.resolve(response(requested()));
      });
      expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
        'data-source',
        'alternate'
      );
      expect(mockManifestParsedHandlers).toHaveLength(attempts);
      expect(new URL(window.location.href).searchParams.get('source')).toBe(
        'alternate'
      );
    });

    it.each(['search', 'detail'])(
      'keeps waiting when %s fails before the other branch succeeds',
      async (failed) => {
        const pending = deferred<Response>();
        requests(
          failed === 'search'
            ? Promise.resolve(response({}, false))
            : pending.promise,
          failed === 'detail'
            ? Promise.resolve(response({}, false))
            : pending.promise
        );
        render(<PlayPage />);
        await act(async () => {
          await Promise.resolve();
        });
        expect(media()).toBeUndefined();
        await act(async () => {
          pending.resolve(
            response(
              failed === 'search' ? requested() : { results: [requested()] }
            )
          );
        });
        expect(media()?.loadSource).toHaveBeenCalledWith(
          requested().episodes[0]
        );
      }
    );

    it('retains the playing source when the background search fails', async () => {
      const search = deferred<Response>();
      requests(search.promise, Promise.resolve(response(requested())));
      render(<PlayPage />);
      await screen.findByTestId('episode-selector-sources');
      const attempts = mockManifestParsedHandlers.length;
      await act(async () => {
        search.resolve(response({}, false));
      });
      expect(screen.getByTestId('episode-selector-sources')).toHaveTextContent(
        '详情源'
      );
      expect(mockManifestParsedHandlers).toHaveLength(attempts);
    });

    it('keeps the selected episode when candidates arrive after an episode change', async () => {
      const search = deferred<Response>();
      requests(search.promise, Promise.resolve(response(requested())));
      render(<PlayPage />);
      await screen.findByTestId('episode-selector-sources');
      await act(async () => {
        mockEpisodeChangeHandler?.(2);
      });
      const attempts = mockManifestParsedHandlers.length;
      await act(async () => {
        search.resolve(response({ results: [requested(), alternate()] }));
      });
      expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
        'data-episode',
        '2'
      );
      expect(media()?.loadSource).toHaveBeenLastCalledWith(
        requested().episodes[1]
      );
      expect(mockManifestParsedHandlers).toHaveLength(attempts);
    });

    it('preserves pending search across an internal URL rewrite and aborts it on unmount', async () => {
      const search = deferred<Response>();
      requests(
        search.promise,
        Promise.resolve(response(createSource({ title: '详情影片新版' })))
      );
      const view = render(<PlayPage />);
      await screen.findByTestId('episode-selector-sources');
      const searchCall = jest
        .mocked(global.fetch)
        .mock.calls.find(([url]) => url.toString().startsWith('/api/search'));
      const signal = searchCall?.[1]?.signal;
      mockSearchParams = new URLSearchParams(window.location.search);
      view.rerender(<PlayPage />);
      expect(signal?.aborted).toBe(false);
      await act(async () => {
        search.resolve(response({ results: [alternate()] }));
      });
      expect(screen.getByTestId('episode-selector-sources')).toHaveTextContent(
        '备用源'
      );
      view.unmount();
      expect(signal?.aborted).toBe(true);
    });

    it('ignores old search results after navigating to another title', async () => {
      const search = deferred<Response>();
      requests(search.promise, Promise.resolve(response(requested())));
      const view = render(<PlayPage />);
      await screen.findByTestId('episode-selector-sources');
      const oldSignal = jest
        .mocked(global.fetch)
        .mock.calls.find(([url]) =>
          url.toString().startsWith('/api/search')
        )?.[1]?.signal;
      mockSearchParams = new URLSearchParams('source=new&id=3&title=新片');
      requests(
        Promise.resolve(response({ results: [] })),
        Promise.resolve(
          response(
            createSource({
              source: 'new',
              id: '3',
              title: '新片',
              source_name: '新线路',
            })
          )
        )
      );
      view.rerender(<PlayPage />);
      await waitFor(() =>
        expect(
          screen.getByTestId('episode-selector-sources')
        ).toHaveTextContent('新线路')
      );
      expect(oldSignal?.aborted).toBe(true);
      await act(async () => {
        search.resolve(response({ results: [alternate()] }));
      });
      expect(
        screen.getByTestId('episode-selector-sources')
      ).not.toHaveTextContent('备用源');
    });

    it('defers exhaustion after the first timeout until late candidates can recover', async () => {
      const search = deferred<Response>();
      requests(search.promise, Promise.resolve(response(requested())));
      render(<PlayPage />);
      await screen.findByTestId('episode-selector-sources');
      await act(async () => {
        jest.advanceTimersByTime(10_000);
      });
      expect(
        screen.queryByRole('heading', { name: '当前线路无法继续恢复' })
      ).toBeNull();
      expect(
        qualityRecords().some(
          (r) => r.rowKind === 'round' && r.status === 'terminal'
        )
      ).toBe(false);
      await act(async () => {
        search.resolve(response({ results: [alternate()] }));
      });
      expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
        'data-source',
        'alternate'
      );
      expect(media()?.loadSource).toHaveBeenCalledWith(alternate().episodes[0]);
      expect(
        qualityRecords().some(
          (r) => r.rowKind === 'round' && r.outcome === 'failed'
        )
      ).toBe(false);
    });

    it('waits for full search for prefer=true and keeps its existing initial selection', async () => {
      mockSearchParams.set('prefer', 'true');
      const search = deferred<Response>();
      requests(search.promise, Promise.resolve(response(requested())));
      render(<PlayPage />);
      await act(async () => {
        await Promise.resolve();
      });
      expect(media()).toBeUndefined();
      expect(
        jest
          .mocked(global.fetch)
          .mock.calls.some(([url]) => url.toString().startsWith('/api/detail'))
      ).toBe(false);
      await act(async () => {
        search.resolve(response({ results: [requested(), alternate()] }));
      });
      expect(media()?.loadSource).toHaveBeenCalledWith(requested().episodes[0]);
    });

    it.each([true, false])(
      'shows missing-episode copy when the saved route exists: %s',
      async (detailExists) => {
        mockSearchParams.set('from', 'playrecord');
        mockedGetPlayRecordsForContent.mockResolvedValue({
          'detail-source+detail-id': {
            title: '详情影片',
            year: '2026',
            source_name: '详情源',
            cover: '',
            index: 3,
            total_episodes: 3,
            play_time: 96,
            total_time: 240,
            save_time: Date.now(),
            search_title: '详情影片',
          },
        });
        requests(
          Promise.resolve(response({ results: [alternate()] })),
          Promise.resolve(
            response(detailExists ? requested() : {}, detailExists)
          )
        );
        render(<PlayPage />);
        await screen.findByRole('heading', { name: '暂未找到这一集' });
        expect(screen.getByText('当前线路及候选暂未提供第 3 集')).toBeVisible();
        expect(
          screen.queryByRole('heading', { name: '旧播放记录暂时不可用' })
        ).toBeNull();
        expect(screen.queryByText(/资源可能已经下架/)).toBeNull();
        expect(screen.getByRole('button', { name: '重新加载' })).toBeEnabled();
        expect(screen.getByRole('button', { name: '搜索片名' })).toBeEnabled();
        expect(media()).toBeUndefined();
      }
    );

    it('retains expired-history copy when neither details nor replacement resources exist', async () => {
      mockSearchParams.set('from', 'playrecord');
      requests(
        Promise.resolve(response({ results: [] })),
        Promise.resolve(response({}, false))
      );
      render(<PlayPage />);
      await screen.findByRole('heading', { name: '旧播放记录暂时不可用' });
      expect(screen.getByText(/资源可能已经下架/)).toBeVisible();
      expect(
        screen.queryByRole('heading', { name: '暂未找到这一集' })
      ).toBeNull();
      expect(media()).toBeUndefined();
    });

    it('does not silently choose another source for an invalid non-history direct entry', async () => {
      requests(
        Promise.resolve(response({ results: [alternate()] })),
        Promise.resolve(response({}, false))
      );
      render(<PlayPage />);
      await screen.findByRole('heading', { name: '未找到匹配结果' });
      expect(media()).toBeUndefined();
    });
  });

  it('syncs available sources from detail fallback after search misses the current source', async () => {
    render(<PlayPage />);
    await settlePlayPage();
  });

  it('keeps metadata enrichment in one quality session and mints one attempt per actual source switch', async () => {
    const originalFetch = global.fetch;
    const initial = createSource();
    const alternate = createSource({
      source: 'alternate',
      id: '2',
      source_name: '备用源',
      episodes: ['https://example.com/alternate.m3u8'],
    });
    global.fetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (input.toString().startsWith('/api/search')) {
          return {
            ok: true,
            json: async () => ({ results: [initial, alternate] }),
          } as Response;
        }
        return originalFetch(input, init);
      }
    );
    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    await act(async () => {
      await Promise.resolve();
    });
    if (!mockSourceChangeHandler) throw new Error('source handler not created');
    await act(async () => {
      await mockSourceChangeHandler?.('alternate', '2', alternate.title);
      await Promise.resolve();
    });
    const records = jest
      .mocked(global.fetch)
      .mock.calls.flatMap(([url, init]) =>
        url === '/api/playback-quality' && typeof init?.body === 'string'
          ? playbackQualityPayloadSchema
              .parse(JSON.parse(init.body))
              .records.filter(
                (record): record is PlaybackQualityRecord =>
                  record.rowKind !== 'qoe'
              )
          : []
      );
    expect(new Set(records.map((record) => record.sessionId)).size).toBe(1);
    expect(
      new Set(
        records
          .filter((record) => record.rowKind === 'source')
          .map((record) => record.attemptId)
      )
    ).toEqual(new Set([1, 2]));
    expect(
      records.some(
        (record) =>
          record.status === 'terminal' && record.outcome === 'frame-ready'
      )
    ).toBe(false);
  });

  it('continues collecting when a failed startup is manually switched to another source', async () => {
    const originalFetch = global.fetch;
    const alternate = createSource({
      source: 'alternate',
      id: '2',
      source_name: '备用源',
      episodes: ['https://example.com/alternate.m3u8'],
    });
    global.fetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (input.toString().startsWith('/api/search'))
          return {
            ok: true,
            json: async () => ({ results: [createSource(), alternate] }),
          } as Response;
        return originalFetch(input, init);
      }
    );
    const reducer = jest.mocked(reducePlaybackSession);
    const actual = jest.requireActual<typeof import('@/lib/playback-session')>(
      '@/lib/playback-session'
    );
    reducer.mockImplementation((state, event) =>
      event.type === 'recovery.runtimeEvidence'
        ? {
            state,
            effects: [
              {
                type: 'showInPlayerFailure',
                reason: 'recovery-exhausted',
                actions: ['retry', 'switch-source', 'leave'],
              },
            ],
          }
        : actual.reducePlaybackSession(state, event)
    );
    try {
      render(<PlayPage />);
      await screen.findByTestId('episode-selector-sources');
      await act(async () => {
        await Promise.resolve();
        mockArtPlayerEventHandlers.get('video:canplay')?.();
      });
      await act(async () => {
        mockArtPlayerEventHandlers.get('error')?.(new Error('source failed'));
        await Promise.resolve();
      });
      await act(async () => {
        await mockSourceChangeHandler?.('alternate', '2', alternate.title);
        await Promise.resolve();
      });
      const records = jest
        .mocked(global.fetch)
        .mock.calls.flatMap(([url, init]) =>
          url === '/api/playback-quality' && typeof init?.body === 'string'
            ? playbackQualityPayloadSchema
                .parse(JSON.parse(init.body))
                .records.filter(
                  (record): record is PlaybackQualityRecord =>
                    record.rowKind !== 'qoe'
                )
            : []
        );
      expect(records).toContainEqual(
        expect.objectContaining({
          rowKind: 'round',
          roundId: 1,
          outcome: 'failed',
        })
      );
      expect(records).toContainEqual(
        expect.objectContaining({
          rowKind: 'source',
          roundId: 2,
          rootRoundId: 1,
          sourceKey: 'alternate-2',
          status: 'pending',
        })
      );
    } finally {
      reducer.mockImplementation(actual.reducePlaybackSession);
    }
  });

  it('does not count a mid-play retry as another startup after the first frame', async () => {
    const reducer = jest.mocked(reducePlaybackSession);
    const actual = jest.requireActual<typeof import('@/lib/playback-session')>(
      '@/lib/playback-session'
    );
    reducer.mockImplementation((state, event) =>
      event.type === 'recovery.runtimeEvidence'
        ? {
            state,
            effects: [
              {
                type: 'showInPlayerFailure',
                reason: 'recovery-exhausted',
                actions: ['retry', 'switch-source', 'leave'],
              },
            ],
          }
        : actual.reducePlaybackSession(state, event)
    );
    const records = () =>
      jest
        .mocked(global.fetch)
        .mock.calls.flatMap(([url, init]) =>
          url === '/api/playback-quality' && typeof init?.body === 'string'
            ? playbackQualityPayloadSchema
                .parse(JSON.parse(init.body))
                .records.filter(
                  (record): record is PlaybackQualityRecord =>
                    record.rowKind !== 'qoe'
                )
            : []
        );
    try {
      render(<PlayPage />);
      await settlePlayPage();
      await act(async () => {
        mockArtPlayerEventHandlers.get('video:canplay')?.();
      });
      const video = mockArtPlayerInstance?.video;
      if (!video) throw new Error('video not created');
      await act(async () => {
        video.addEventListener?.mock.calls
          .filter(([event]) => event === 'playing')
          .forEach(([, fn]) => fn());
        video.currentTime = 0.2;
        video.addEventListener?.mock.calls
          .filter(([event]) => event === 'timeupdate')
          .forEach(([, fn]) => fn());
        await Promise.resolve();
      });
      expect(records()).toContainEqual(
        expect.objectContaining({ rowKind: 'round', outcome: 'frame-ready' })
      );
      const pendingBefore = records().filter(
        (r) => r.status === 'pending'
      ).length;
      await act(async () => {
        mockArtPlayerEventHandlers.get('error')?.(new Error('mid-play failed'));
        await Promise.resolve();
      });
      fireEvent.click(screen.getByRole('button', { name: /重试/ }));
      await act(async () => {
        await Promise.resolve();
      });
      expect(records().filter((r) => r.status === 'pending')).toHaveLength(
        pendingBefore
      );
    } finally {
      reducer.mockImplementation(actual.reducePlaybackSession);
    }
  });

  it('ends the preparation transition when the player reaches canplay', async () => {
    render(<PlayPage />);
    await settlePlayPage();

    act(() => {
      mockArtPlayerEventHandlers.get('video:canplay')?.();
    });

    expect(mockMarkPreparationFrameReady).toHaveBeenCalledTimes(1);
  });

  it('does not pin or restore player control focus after controls become idle', async () => {
    mockSearchParams.set('tv', '1');
    render(<PlayPage />);
    await settlePlayPage();

    const player = mockArtPlayerInstance;
    if (!player) throw new Error('player was not created');
    const playControl = player.template.$player.querySelector<HTMLElement>(
      '.art-control-playAndPause'
    );
    const fullscreenControl =
      player.template.$player.querySelector<HTMLElement>(
        '.art-control-fullscreenWeb'
      );
    const volumeControl = player.template.$player.querySelector<HTMLElement>(
      '.art-control-volume'
    );
    const nextEpisodeControl =
      player.template.$player.querySelector<HTMLElement>(
        '.art-control-nextEpisode'
      );
    const settingControl = player.template.$player.querySelector<HTMLElement>(
      '.art-control-setting'
    );
    if (!playControl) throw new Error('play control was not created');
    if (!fullscreenControl)
      throw new Error('fullscreen control was not created');
    if (!volumeControl) throw new Error('volume control was not created');
    if (!nextEpisodeControl)
      throw new Error('next episode control was not created');
    if (!settingControl) throw new Error('setting control was not created');
    playControl.scrollIntoView = jest.fn();
    volumeControl.scrollIntoView = jest.fn();
    nextEpisodeControl.scrollIntoView = jest.fn();
    settingControl.scrollIntoView = jest.fn();
    fullscreenControl.scrollIntoView = jest.fn();

    act(() => {
      mockArtPlayerEventHandlers.get('ready')?.();
    });
    expect(document.activeElement).toBe(document.body);
    expect(player.controls.isHover).toBe(false);

    act(() => {
      playControl.focus();
    });
    expect(player.controls.isHover).toBe(false);

    player.controls.show = false;
    player.fullscreen = true;
    act(() => {
      playControl.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
      );
      jest.advanceTimersByTime(20);
    });
    expect(player.controls.show).toBe(true);
    expect(document.activeElement).toBe(playControl);

    const onPlayControlClick = jest.fn();
    const onVolumeControlClick = jest.fn();
    const onNextEpisodeControlClick = jest.fn();
    const onSettingControlClick = jest.fn();
    const onFullscreenControlClick = jest.fn();
    playControl
      .querySelector('.art-icon-play')
      ?.addEventListener('click', onPlayControlClick);
    volumeControl
      .querySelector('.art-icon-volume')
      ?.addEventListener('click', onVolumeControlClick);
    nextEpisodeControl.addEventListener('click', onNextEpisodeControlClick);
    settingControl.addEventListener('click', onSettingControlClick);
    fullscreenControl.addEventListener('click', onFullscreenControlClick);
    act(() => {
      player.template.$player.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      );
    });
    expect(onPlayControlClick).toHaveBeenCalledTimes(1);

    act(() => {
      fullscreenControl.dispatchEvent(
        new MouseEvent('click', { bubbles: true, detail: 0 })
      );
    });
    expect(onPlayControlClick).toHaveBeenCalledTimes(1);
    expect(onFullscreenControlClick).not.toHaveBeenCalled();

    act(() => {
      const pointerDown = new Event('pointerdown', { bubbles: true });
      Object.defineProperty(pointerDown, 'pointerType', { value: '' });
      fullscreenControl.dispatchEvent(pointerDown);
      player.template.$player.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      );
    });
    expect(onPlayControlClick).toHaveBeenCalledTimes(2);

    for (const [control, listener] of [
      [volumeControl, onVolumeControlClick],
      [nextEpisodeControl, onNextEpisodeControlClick],
      [settingControl, onSettingControlClick],
      [fullscreenControl, onFullscreenControlClick],
    ] as const) {
      act(() => {
        control.focus();
        const pointerDown = new Event('pointerdown', { bubbles: true });
        Object.defineProperty(pointerDown, 'pointerType', { value: '' });
        playControl.dispatchEvent(pointerDown);
        player.template.$player.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
        );
      });
      expect(listener).toHaveBeenCalledTimes(1);
    }

    act(() => {
      playControl.focus();
      const pointerDown = new Event('pointerdown', { bubbles: true });
      Object.defineProperty(pointerDown, 'pointerType', { value: '' });
      fullscreenControl.dispatchEvent(pointerDown);
      fullscreenControl.dispatchEvent(
        new MouseEvent('click', { bubbles: true, detail: 0 })
      );
    });
    expect(onPlayControlClick).toHaveBeenCalledTimes(3);
    expect(onFullscreenControlClick).toHaveBeenCalledTimes(1);

    act(() => {
      playControl.blur();
      mockArtPlayerEventHandlers.get('video:timeupdate')?.();
    });
    expect(document.activeElement).toBe(document.body);
  });

  it('keeps fullscreen focus visible and activates the visible control on pointer-only confirmation', async () => {
    mockSearchParams.set('tv', '1');
    render(<PlayPage />);
    await settlePlayPage();

    const player = mockArtPlayerInstance;
    if (!player) throw new Error('player was not created');
    const element = player.template.$player;
    const host = element.parentElement;
    const volume = element.querySelector<HTMLElement>('.art-control-volume');
    const next = element.querySelector<HTMLElement>('.art-control-nextEpisode');
    if (!volume || !next) throw new Error('controls were not created');
    volume.scrollIntoView = jest.fn();
    next.scrollIntoView = jest.fn();
    const onMute = jest.fn();
    const onNext = jest.fn();
    volume.querySelector('.art-icon-volume')?.addEventListener('click', onMute);
    next.addEventListener('click', onNext);
    const css = readFileSync(
      join(process.cwd(), 'src/styles/globals.css'),
      'utf8'
    );
    const style = document.createElement('style');
    style.textContent = css.slice(
      css.indexOf("  [data-tv-mode='true']"),
      css.lastIndexOf('}')
    );
    document.head.appendChild(style);

    try {
      act(() => {
        mockArtPlayerEventHandlers.get('ready')?.();
        document.body.appendChild(element);
        volume.focus();
      });
      expect(element.dataset.tvMode).toBe('true');
      expect(getComputedStyle(volume).outline).toContain('4px');
      act(() => {
        const pointerDown = new Event('pointerdown', { bubbles: true });
        Object.defineProperty(pointerDown, 'pointerType', { value: '' });
        next.dispatchEvent(pointerDown);
        next.dispatchEvent(
          new MouseEvent('click', { bubbles: true, detail: 1 })
        );
      });
      expect(onMute).toHaveBeenCalledTimes(1);
      expect(onNext).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(volume);
      act(() => {
        next.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
        );
        next.dispatchEvent(
          new MouseEvent('click', { bubbles: true, detail: 0 })
        );
      });
      expect(onMute).toHaveBeenCalledTimes(2);
      expect(onNext).not.toHaveBeenCalled();
      act(() => {
        element.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
        );
      });
      expect(document.activeElement).toBe(next);
      expect(getComputedStyle(next).outline).toContain('4px');
    } finally {
      style.remove();
      host?.appendChild(element);
    }
  });

  it('uses webpage fullscreen and lets the remote leave progress after seeking', async () => {
    mockSearchParams.set('tv', '1');
    render(<PlayPage />);
    await settlePlayPage();
    const player = mockArtPlayerInstance;
    if (!player) throw new Error('player was not created');
    const element = player.template.$player;
    const volume = element.querySelector<HTMLElement>('.art-control-volume');
    const progress = element.querySelector<HTMLElement>(
      '.art-control-progress'
    );
    const fullscreen = element.querySelector<HTMLElement>(
      '.art-control-fullscreen'
    );
    const fullscreenWeb = element.querySelector<HTMLElement>(
      '.art-control-fullscreenWeb'
    );
    const volumeIcon = volume?.querySelector<HTMLElement>('.art-icon-volume');
    if (!volume || !volumeIcon || !progress || !fullscreen || !fullscreenWeb)
      throw new Error('controls were not created');
    volume.scrollIntoView = jest.fn();
    progress.scrollIntoView = jest.fn();
    volumeIcon.scrollIntoView = jest.fn();
    fullscreenWeb.scrollIntoView = jest.fn();
    const onMute = jest.fn();
    volume.querySelector('.art-icon-volume')?.addEventListener('click', onMute);
    fullscreenWeb.addEventListener('click', () => {
      player.fullscreenWeb = true;
    });
    act(() => {
      mockArtPlayerEventHandlers.get('ready')?.();
    });
    expect(fullscreen.style.display).toBe('none');
    act(() => {
      fullscreenWeb.focus();
      fullscreenWeb.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      );
    });
    expect(player.fullscreenWeb).toBe(true);
    expect(player.fullscreen).toBe(false);
    act(() => {
      volumeIcon.tabIndex = 0;
      volumeIcon.focus();
    });
    expect(document.activeElement).toBe(volume);
    player.currentTime = 50;
    act(() => {
      volume.focus();
      volume.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })
      );
    });
    expect(document.activeElement).toBe(progress);
    act(() => {
      progress.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })
      );
    });
    expect(player.currentTime).toBe(40);
    act(() => {
      progress.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
      );
    });
    expect(document.activeElement).toBe(volume);
    act(() => {
      element.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      );
    });
    expect(onMute).toHaveBeenCalledTimes(1);
  });

  it('lets TV focus leave the non-fullscreen player vertically', async () => {
    mockSearchParams.set('tv', '1');
    render(<PlayPage />);
    await settlePlayPage();

    const player = mockArtPlayerInstance;
    if (!player) throw new Error('player was not created');
    const element = player.template.$player;
    const play = element.querySelector<HTMLElement>(
      '.art-control-playAndPause'
    );
    const progress = element.querySelector<HTMLElement>(
      '.art-control-progress'
    );
    if (!play || !progress) throw new Error('controls were not created');
    play.scrollIntoView = jest.fn();
    progress.scrollIntoView = jest.fn();
    const home = screen.getByRole('link', { name: '首页' });
    const episodes = screen.getByRole('tab', { name: '选集' });
    home.scrollIntoView = jest.fn();
    episodes.scrollIntoView = jest.fn();

    act(() => {
      mockArtPlayerEventHandlers.get('ready')?.();
      play.focus();
      play.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })
      );
    });
    expect(progress).toHaveFocus();

    act(() => {
      progress.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })
      );
    });
    expect(element).toHaveFocus();

    act(() => {
      element.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })
      );
    });
    expect(home).toHaveFocus();

    act(() => {
      play.focus();
      play.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
      );
    });
    expect(episodes).toHaveFocus();
  });

  it('moves TV focus below the player when the episode selector is collapsed', async () => {
    mockSearchParams.set('tv', '1');
    render(<PlayPage />);
    await settlePlayPage();

    fireEvent.click(screen.getByTitle('收起面板'));
    const showEpisodes = screen.getByTitle('展开线路');
    showEpisodes.scrollIntoView = jest.fn();

    const player = mockArtPlayerInstance;
    const play = player?.template.$player.querySelector<HTMLElement>(
      '.art-control-playAndPause'
    );
    if (!play) throw new Error('play control was not created');
    play.scrollIntoView = jest.fn();

    act(() => {
      mockArtPlayerEventHandlers.get('ready')?.();
      play.focus();
      play.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
      );
    });

    expect(showEpisodes).toHaveFocus();
  });

  it('lets TV focus leave hidden non-fullscreen player controls', async () => {
    mockSearchParams.set('tv', '1');
    render(<PlayPage />);
    await settlePlayPage();

    const player = mockArtPlayerInstance;
    const play = player?.template.$player.querySelector<HTMLElement>(
      '.art-control-playAndPause'
    );
    if (!player || !play) throw new Error('play control was not created');
    play.scrollIntoView = jest.fn();
    const home = screen.getByRole('link', { name: '首页' });
    const episodes = screen.getByRole('tab', { name: '选集' });
    home.scrollIntoView = jest.fn();
    episodes.scrollIntoView = jest.fn();

    act(() => {
      mockArtPlayerEventHandlers.get('ready')?.();
      play.focus();
      player.controls.show = false;
      play.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })
      );
    });
    expect(player.template.$player).toHaveFocus();

    act(() => {
      player.template.$player.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })
      );
    });
    expect(home).toHaveFocus();

    act(() => {
      play.focus();
      play.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
      );
    });
    expect(episodes).toHaveFocus();
  });

  it('wakes hidden non-fullscreen player controls on horizontal remote keys', async () => {
    mockSearchParams.set('tv', '1');
    render(<PlayPage />);
    await settlePlayPage();

    const player = mockArtPlayerInstance;
    const play = player?.template.$player.querySelector<HTMLElement>(
      '.art-control-playAndPause'
    );
    if (!player || !play) throw new Error('play control was not created');
    play.scrollIntoView = jest.fn();

    act(() => {
      mockArtPlayerEventHandlers.get('ready')?.();
      play.focus();
      player.controls.show = false;
      play.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
      );
      jest.advanceTimersByTime(20);
    });

    expect(player.controls.show).toBe(true);
    expect(play).toHaveFocus();
  });

  it('keeps hidden player undo bars out of TV focus navigation', async () => {
    mockUseRealArtPlayer = true;
    mockSearchParams.set('tv', '1');
    render(<PlayPage />);
    await settlePlayPage();

    const player = mockArtPlayerInstance;
    if (!player) throw new Error('real player was not created');
    const undoButtons = Array.from(
      player.template.$player.querySelectorAll<HTMLButtonElement>(
        '.player-undo-bar button'
      )
    );
    expect(undoButtons.length).toBeGreaterThanOrEqual(2);
    undoButtons.forEach((button) => {
      expect(button.tabIndex).toBe(-1);
      expect(button.disabled).toBe(true);
      expect(button.closest('.player-undo-bar')).toHaveAttribute(
        'aria-hidden',
        'true'
      );
    });
  });

  it('unifies TV remote navigation across nav, header actions, player viewport, toolbar, and episode panel', async () => {
    mockSearchParams.set('tv', '1');
    const originalScroll = HTMLElement.prototype.scrollIntoView;
    const scrollIntoViewMock = jest.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoViewMock;
    const view = render(<PlayPage />);
    try {
      await settlePlayPage();

      const player = mockArtPlayerInstance;
      if (!player) throw new Error('player was not created');
      const element = player.template.$player;
      const progress = element.querySelector<HTMLElement>(
        '.art-control-progress'
      );
      const play = element.querySelector<HTMLElement>(
        '.art-control-playAndPause'
      );
      const fullscreenWeb = element.querySelector<HTMLElement>(
        '.art-control-fullscreenWeb'
      );
      if (!progress || !play || !fullscreenWeb)
        throw new Error('player controls were not created');

      const home = screen.getByRole('link', { name: '首页' });
      const favorite = screen.getByRole('button', { name: /收藏/ });
      const hidePanel = screen.getByTitle('收起面板');
      const episodes = screen.getByRole('tab', { name: '选集' });
      const sources = screen.getByRole('tab', { name: '线路' });
      expect(
        screen.queryByRole('button', { name: /电视模式/ })
      ).not.toBeInTheDocument();

      const setRect = (
        el: HTMLElement,
        left: number,
        top: number,
        width: number,
        height: number
      ) => {
        el.getBoundingClientRect = () =>
          ({
            x: left,
            y: top,
            left,
            top,
            width,
            height,
            right: left + width,
            bottom: top + height,
            toJSON: () => ({}),
          } as DOMRect);
      };

      setRect(home, 120, 20, 120, 60);
      setRect(element, 40, 100, 1200, 540);
      setRect(progress, 40, 560, 1200, 24);
      setRect(play, 60, 590, 50, 40);
      setRect(fullscreenWeb, 1170, 590, 50, 40);
      setRect(favorite, 1090, 670, 130, 50);
      setRect(hidePanel, 1140, 750, 100, 44);
      setRect(episodes, 40, 810, 580, 48);
      setRect(sources, 640, 810, 580, 48);

      act(() => {
        mockArtPlayerEventHandlers.get('ready')?.();
      });

      expect(document.documentElement).toHaveClass('tv-browse-navigation');
      expect(element).toHaveAttribute('data-tv-player-viewport', 'true');
      expect(element.tabIndex).toBe(0);

      // Initial focus claims the player viewport and centers it on screen.
      act(() => {
        jest.advanceTimersByTime(150);
      });
      expect(element).toHaveFocus();
      expect(scrollIntoViewMock).toHaveBeenCalledWith({
        block: 'center',
        inline: 'nearest',
      });

      // From nav (top-left) down focuses the player viewport itself and centers it,
      // then ArrowDown steps into the progress bar and wakes controls.
      scrollIntoViewMock.mockClear();
      act(() => {
        home.focus();
        player.controls.show = false;
        home.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
        );
      });
      expect(element).toHaveFocus();
      expect(scrollIntoViewMock).toHaveBeenCalledWith({
        block: 'center',
        inline: 'nearest',
      });

      act(() => {
        element.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
        );
      });
      expect(player.controls.show).toBe(true);
      expect(progress).toHaveFocus();

      // Progress -> ArrowUp returns to the player viewport first, then ArrowUp
      // reaches the top nav directly under the cinema-first Option A layout.
      act(() => {
        progress.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })
        );
      });
      expect(element).toHaveFocus();

      act(() => {
        element.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })
        );
      });
      expect(home).toHaveFocus();

      // Pressing ArrowRight on the focused viewport wakes controls and enters the toolbar row.
      act(() => {
        element.focus();
        player.controls.show = false;
        element.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
        );
      });
      expect(player.controls.show).toBe(true);
      expect(play).toHaveFocus();

      // Leaving toolbar downward reaches header actions below the video, then the episode panel.
      act(() => {
        fullscreenWeb.focus();
        fullscreenWeb.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
        );
      });
      expect(favorite).toHaveFocus();

      act(() => {
        favorite.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
        );
      });
      expect(hidePanel).toHaveFocus();

      scrollIntoViewMock.mockClear();
      act(() => {
        episodes.focus();
        player.controls.show = false;
        episodes.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })
        );
      });
      expect(player.controls.show).toBe(true);
      expect(fullscreenWeb).toHaveFocus();
      expect(scrollIntoViewMock).toHaveBeenCalledWith({
        block: 'center',
        inline: 'nearest',
      });

      // Tabs move horizontally via unified TV spatial navigation.
      act(() => {
        episodes.focus();
        episodes.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
        );
      });
      expect(sources).toHaveFocus();

      view.unmount();
      expect(document.documentElement).not.toHaveClass('tv-browse-navigation');
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScroll;
    }
  });

  it.each([true, false])(
    'preserves real ArtPlayer idle hiding and confirmation with TV mode %s',
    async (tvMode) => {
      mockUseRealArtPlayer = true;
      if (tvMode) mockSearchParams.set('tv', '1');
      render(<PlayPage />);
      await settlePlayPage();
      const player = mockArtPlayerInstance;
      if (!player?.emit) throw new Error('real player was not created');
      const emit = player.emit.bind(player);
      const element = player.template.$player;
      const volume = element.querySelector<HTMLElement>('.art-control-volume');
      if (!volume) throw new Error('volume control was not created');
      element
        .querySelectorAll<HTMLElement>('.art-control, .art-icon')
        .forEach((control) => {
          control.scrollIntoView = jest.fn();
        });
      try {
        act(() => {
          emit('ready');
          player.fullscreenWeb = true;
          jest.advanceTimersByTime(20);
          volume.focus();
          volume.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
          const pointerDown = new Event('pointerdown', { bubbles: true });
          Object.defineProperty(pointerDown, 'pointerType', { value: '' });
          element.dispatchEvent(pointerDown);
          element.dispatchEvent(
            new MouseEvent('click', { bubbles: true, detail: 1 })
          );
        });
        expect(player.video.muted).toBe(tvMode);
        act(() => {
          jest.advanceTimersByTime(4000);
          emit('video:timeupdate');
        });
        expect(player.controls.show).toBe(!tvMode);
        if (!tvMode) return;
        expect(document.activeElement).toBe(volume);
        act(() => {
          volume.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
          );
          jest.advanceTimersByTime(20);
        });
        expect(player.controls.show).toBe(true);
        expect(document.activeElement).toBe(volume);
        act(() => {
          volume.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
          );
        });
        expect(player.video.muted).toBe(false);
        act(() => {
          element.classList.add('art-setting-show');
          jest.advanceTimersByTime(4000);
          emit('video:timeupdate');
        });
        expect(player.controls.show).toBe(true);
        act(() => {
          element.classList.remove('art-setting-show');
          emit('video:timeupdate');
        });
        expect(player.controls.show).toBe(false);
      } finally {
        act(() => {
          player.fullscreenWeb = false;
        });
      }
    }
  );

  it('navigates real settings with the remote, then returns through menu, fullscreen and page', async () => {
    mockUseRealArtPlayer = true;
    mockSearchParams.set('tv', '1');
    const view = render(<PlayPage />);
    await settlePlayPage();
    const player = mockArtPlayerInstance;
    if (!player?.emit) throw new Error('real player was not created');
    const element = player.template.$player;
    const setting = element.querySelector<HTMLElement>('.art-control-setting');
    if (!setting) throw new Error('setting control was not created');
    HTMLElement.prototype.scrollIntoView = jest.fn();
    const press = async (key: string, keyCode = 0) => {
      await act(async () => {
        (document.activeElement || element).dispatchEvent(
          new KeyboardEvent('keydown', {
            key,
            keyCode,
            bubbles: true,
            cancelable: true,
          })
        );
        await Promise.resolve();
        jest.advanceTimersByTime(20);
      });
    };
    act(() => {
      player.emit?.('ready');
      player.fullscreenWeb = true;
      jest.advanceTimersByTime(20);
      setting.focus();
    });
    await press('Enter');
    expect(element).toHaveClass('art-setting-show');
    expect(document.activeElement).toHaveClass('art-setting-item');
    act(() => {
      setting.dispatchEvent(
        new MouseEvent('click', { bubbles: true, detail: 0 })
      );
    });
    expect(document.activeElement).toHaveTextContent('播放速度');
    await press('Enter');
    expect(document.activeElement).toHaveClass('art-current');
    await press('ArrowDown');
    expect(document.activeElement).toHaveTextContent('1.3');
    await press('Enter');
    expect(
      (element.querySelector('video') as HTMLVideoElement).playbackRate
    ).toBe(1.25);
    expect(document.activeElement).toHaveTextContent('播放速度');
    await press('Enter');
    await press('BrowserBack');
    expect(element).toHaveClass('art-setting-show');
    expect(document.activeElement).toHaveTextContent('播放速度');
    await press('Escape');
    expect(element).not.toHaveClass('art-setting-show');
    expect(setting).toHaveFocus();
    expect(player.fullscreenWeb).toBe(true);
    expect(mockRouterBack).not.toHaveBeenCalled();
    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    dialog.tabIndex = 0;
    document.body.appendChild(dialog);
    act(() => {
      dialog.focus();
    });
    await press('Escape');
    expect(player.fullscreenWeb).toBe(true);
    expect(mockRouterBack).not.toHaveBeenCalled();
    dialog.remove();
    act(() => {
      setting.focus();
    });
    await press('Unidentified', 4);
    expect(player.fullscreenWeb).toBe(false);
    expect(element.querySelector('.art-control-fullscreenWeb')).toHaveFocus();
    expect(mockRouterBack).not.toHaveBeenCalled();
    act(() => {
      setting.focus();
    });
    await press('Enter');
    act(() => {
      element.querySelector<HTMLElement>('.art-control-volume')?.focus();
    });
    expect(element).not.toHaveClass('art-setting-show');
    expect(setting).toHaveFocus();
    await press('Escape');
    expect(mockRouterBack).toHaveBeenCalledTimes(1);
    act(() => {
      player.fullscreenWeb = true;
    });
    view.unmount();
    expect(element.isConnected).toBe(false);
  });

  it.each([
    [true, 'Enter', false],
    [true, 'click', false],
    [true, 'Enter', true],
    [false, 'click', false],
  ] as const)(
    'marks ad skip and dismisses undo bar without re-entering syncAdSkipPlayerChrome (tvMode=%s, trigger=%s, fullscreen=%s)',
    async (tvMode, trigger, fullscreen) => {
      mockUseRealArtPlayer = true;
      mockUseRealMediaAdapter = true;
      mockHlsSupported = true;
      if (tvMode) mockSearchParams.set('tv', '1');
      const view = render(<PlayPage />);
      await settlePlayPage();
      await act(async () => {
        jest.advanceTimersByTime(0);
      });
      const player = mockArtPlayerInstance;
      if (!player?.emit) throw new Error('real player was not created');
      const element = player.template.$player;
      const markAdSkip = element.querySelector<HTMLElement>(
        '.art-control-markAdSkip'
      );
      if (!markAdSkip) throw new Error('markAdSkip control was not created');
      const hls = player.video.hls as
        | {
            config?: {
              loader?: new (cfg: Record<string, unknown>) => {
                load: (
                  context: Record<string, unknown>,
                  config: Record<string, unknown>,
                  callbacks: {
                    onSuccess: (
                      response: { data: string; url: string },
                      stats: Record<string, unknown>,
                      context: Record<string, unknown>
                    ) => void;
                  }
                ) => void;
              };
            };
          }
        | undefined;
      const LoaderClass = hls?.config?.loader;
      if (!LoaderClass) throw new Error('CustomHlsJsLoader was not configured');
      const playlist = [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:10',
        '#EXTINF:10,',
        'main-1.ts',
        '#EXT-X-DISCONTINUITY',
        '#EXTINF:4,',
        'short-1.ts',
        '#EXT-X-DISCONTINUITY',
        '#EXTINF:10,',
        'main-2.ts',
        '#EXT-X-ENDLIST',
      ].join('\n');
      const loader = new LoaderClass({});
      const callbacks = { onSuccess: jest.fn() };
      loader.load(
        { type: 'level', url: 'https://example.com/detail.m3u8' },
        {},
        callbacks
      );
      HTMLElement.prototype.scrollIntoView = jest.fn();
      try {
        await act(async () => {
          callbacks.onSuccess(
            { data: playlist, url: 'https://example.com/detail.m3u8' },
            {},
            { type: 'level', url: 'https://example.com/detail.m3u8' }
          );
          await Promise.resolve();
          player.emit?.('ready');
          if (fullscreen) player.fullscreenWeb = true;
          player.video.currentTime = 12;
          jest.advanceTimersByTime(20);
        });
        await act(async () => {
          markAdSkip.focus();
          if (trigger === 'click') {
            markAdSkip.dispatchEvent(
              new MouseEvent('click', { bubbles: true, detail: 1 })
            );
          } else {
            markAdSkip.dispatchEvent(
              new KeyboardEvent('keydown', {
                key: 'Enter',
                bubbles: true,
                cancelable: true,
              })
            );
          }
          await Promise.resolve();
          jest.advanceTimersByTime(50);
        });

        expect(markAdSkip.style.display).toBe('none');
        const undoButton = element.querySelector<HTMLButtonElement>(
          '.player-undo-bar[data-open="true"] button[aria-label="撤销广告跳过并恢复播放位置"]'
        );
        expect(undoButton).not.toBeNull();
        if (tvMode) {
          expect(document.activeElement).not.toBe(markAdSkip);
          expect(
            element.querySelector('.art-control-playAndPause')
          ).toHaveFocus();
        }

        if (tvMode && fullscreen && undoButton) {
          await act(async () => {
            undoButton.focus();
            undoButton.click();
            await Promise.resolve();
            jest.advanceTimersByTime(50);
          });
          expect(undoButton.closest('.player-undo-bar')).toHaveAttribute(
            'data-open',
            'false'
          );
          expect(markAdSkip.style.display).toBe('');
          expect(document.activeElement).not.toBe(undoButton);
          expect(
            element.querySelector('.art-control-playAndPause')
          ).toHaveFocus();
        }
      } finally {
        act(() => {
          player.fullscreenWeb = false;
        });
        view.unmount();
      }
    }
  );

  it.each(
    [
      'episode',
      'rapid-episodes',
      'manual-source',
      'automatic-source',
      'source-then-episode',
      'episode-then-source',
    ].flatMap((operation) =>
      ['hidden-error', 'visible-error', 'no-error'].map((scenario) => [
        operation,
        scenario,
      ])
    )
  )(
    'keeps media and selected episode aligned after %s and Apple background (%s)',
    async (operation, scenario) => {
      window.localStorage.clear();
      window.sessionStorage.clear();
      mockUseRealArtPlayer = true;
      mockUseRealMediaAdapter = true;
      mockHlsSupported = true;
      mockAutoFireManifestParsed = false;
      mockManifestParsedHandlers.length = 0;
      Object.defineProperty(navigator, 'userAgent', {
        configurable: true,
        value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
      });
      Object.defineProperty(window, 'ManagedMediaSource', {
        configurable: true,
        value: class MockManagedMediaSource {},
      });
      const sources = [
        createSource({
          episodes: [1, 2, 3].map(
            (episode) => `https://example.com/${episode}.m3u8`
          ),
        }),
        createSource({
          source: 'alternate',
          id: '2',
          source_name: '备用源',
          episodes: [1, 2, 3].map(
            (episode) => `https://alternate.example/${episode}.m3u8`
          ),
        }),
      ];
      const originalFetch = global.fetch;
      global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = input.toString();
        if (url.startsWith('/api/detail') || url.startsWith('/api/search'))
          return Promise.resolve({
            ok: true,
            json: async () =>
              url.startsWith('/api/detail') ? sources[0] : { results: sources },
          } as Response);
        if (url.startsWith('/api/source-preference'))
          return Promise.resolve({
            ok: true,
            json: async () => ({
              orderedSourceKeys: [],
              results: [],
              generatedAt: Date.now(),
            }),
          } as Response);
        return originalFetch(input, init);
      });
      const view = render(<PlayPage />);
      await settlePlayPage();
      await act(async () => {
        jest.advanceTimersByTime(0);
      });
      const player = mockArtPlayerInstance;
      if (!player?.emit) throw new Error('real player was not created');
      const emit = player.emit.bind(player);
      const video = player.video as unknown as HTMLVideoElement;
      Object.defineProperties(video, {
        readyState: { configurable: true, value: 4 },
        paused: { configurable: true, value: false },
      });
      const assertIdentity = (episode: number) => {
        const selector = screen.getByTestId('episode-selector-sources');
        expect(selector).toHaveAttribute('data-episode', String(episode));
        expect(
          jest.mocked(reducePlaybackSession).mock.results.at(-1)?.value.state
            .currentEpisodeIndex
        ).toBe(episode - 1);
        const source = sources.find(
          (item) => item.source === selector.getAttribute('data-source')
        );
        expect(source).toBeDefined();
        const hls = player.video.hls as { loadSource: jest.Mock };
        expect(hls.loadSource).toHaveBeenLastCalledWith(
          source?.episodes[episode - 1]
        );
      };
      const ready = async (episode: number) => {
        await waitFor(() => assertIdentity(episode));
        await act(async () => {
          emit('video:loadedmetadata');
          mockManifestParsedHandlers.at(-1)?.();
          emit('video:canplay');
          emit('video:play');
          video.dispatchEvent(new Event('playing'));
          video.currentTime = 1;
          video.dispatchEvent(new Event('timeupdate'));
        });
      };
      await ready(1);
      const oldManifest = mockManifestParsedHandlers.at(-1);
      const oldError = mockHlsErrorHandlers.at(-1);
      await act(async () => {
        mockEpisodeChangeHandler?.(2);
        if (operation === 'rapid-episodes') mockEpisodeChangeHandler?.(3);
      });
      await ready(operation === 'rapid-episodes' ? 3 : 2);
      if (operation.includes('source')) {
        await act(async () => {
          expect(
            await mockSourceChangeHandler?.('alternate', '2', '详情影片', {
              autoRecovery: operation === 'automatic-source',
            })
          ).toBe(true);
          if (operation === 'source-then-episode')
            mockEpisodeChangeHandler?.(3);
        });
        await ready(operation === 'source-then-episode' ? 3 : 2);
        expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
          'data-source',
          'alternate'
        );
      }
      if (operation === 'episode-then-source') {
        const staleSourceChange = mockSourceChangeHandler;
        await act(async () => {
          mockEpisodeChangeHandler?.(3);
          expect(
            await staleSourceChange?.('detail-source', 'detail-id', '详情影片')
          ).toBe(false);
        });
        await ready(3);
        await act(async () => {
          expect(
            await mockSourceChangeHandler?.(
              'detail-source',
              'detail-id',
              '详情影片'
            )
          ).toBe(true);
        });
        await ready(3);
      }
      const episode = [
        'rapid-episodes',
        'source-then-episode',
        'episode-then-source',
      ].includes(operation)
        ? 3
        : 2;
      const activeHls = player.video.hls;
      expect(mockArtPlayerInstance).toBe(player);
      await act(async () => {
        oldManifest?.();
        oldError?.('error', {
          fatal: true,
          type: 'networkError',
          details: 'manifestLoadError',
        });
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          value: 'hidden',
        });
        document.dispatchEvent(new Event('visibilitychange'));
        emit('video:pause');
        if (scenario === 'hidden-error') emit('video:error');
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          value: 'visible',
        });
        document.dispatchEvent(new Event('visibilitychange'));
        if (scenario === 'visible-error') emit('video:error');
        jest.advanceTimersByTime(1000);
      });
      await act(async () => {
        jest.advanceTimersByTime(0);
      });
      if (scenario === 'no-error') expect(player.video.hls).toBe(activeHls);
      else await waitFor(() => expect(player.video.hls).not.toBe(activeHls));
      await waitFor(() => assertIdentity(episode));
      const reconnectedHls = player.video.hls;
      // An older queued URL setter must not replace the current episode's HLS.
      await act(async () => {
        Object.assign(player, { url: sources[0].episodes[0] });
        jest.advanceTimersByTime(0);
      });
      expect(player.video.hls).toBe(reconnectedHls);
      assertIdentity(episode);
      view.unmount();
      window.localStorage.clear();
      window.sessionStorage.clear();
    }
  );

  it('revives Apple MMS playback after the page returns from the background', async () => {
    mockHlsSupported = true;
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
    });
    Object.defineProperty(window, 'ManagedMediaSource', {
      configurable: true,
      value: class MockManagedMediaSource {},
    });
    render(<PlayPage />);
    await settlePlayPage();

    const player = mockArtPlayerInstance;
    if (!player) throw new Error('player was not created');
    const hls = player.video.hls as { startLoad: jest.Mock };
    player.currentTime = 120;
    player.video.currentTime = 120;

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    act(() => {
      mockArtPlayerEventHandlers.get('video:pause')?.();
    });

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    document.dispatchEvent(new Event('visibilitychange'));

    expect(hls.startLoad).toHaveBeenCalledWith(119);
    expect(player.video.play).toHaveBeenCalled();

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    act(() => {
      mockArtPlayerEventHandlers.get('video:pause')?.();
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    document.dispatchEvent(new Event('visibilitychange'));

    expect(hls.startLoad).toHaveBeenCalledTimes(2);
  });

  it('does not show a failure panel when a single-source startup error is followed by canplay', async () => {
    mockAutoFireManifestParsed = false;
    render(<PlayPage />);
    await settlePlayPage();

    await act(async () => {
      mockArtPlayerEventHandlers.get('error')?.(new Event('error'));
      await Promise.resolve();
    });

    act(() => {
      mockArtPlayerEventHandlers.get('video:canplay')?.();
    });

    expect(
      screen.queryByRole('heading', { name: '当前线路无法继续恢复' })
    ).toBeNull();
  });

  it('shows the failure panel when a single-source startup actually times out', async () => {
    mockAutoFireManifestParsed = false;
    render(<PlayPage />);
    await settlePlayPage();

    await act(async () => {
      jest.advanceTimersByTime(25_000);
      await Promise.resolve();
    });

    expect(
      screen.getByRole('heading', { name: '当前线路无法继续恢复' })
    ).toBeTruthy();
  });

  it('keeps recovery actions visible when failure arrives before loading ends', async () => {
    mockAutoFireManifestParsed = false;
    const actual = jest.requireActual<typeof import('@/lib/playback-session')>(
      '@/lib/playback-session'
    );
    const reducer = jest.mocked(reducePlaybackSession);
    render(<PlayPage />);
    await settlePlayPage();
    expect(screen.getByTestId('player-loading')).toBeVisible();
    reducer.mockImplementation((state, event) => {
      const result = actual.reducePlaybackSession(state, event);
      result.effects.push({
        type: 'showInPlayerFailure',
        reason: 'recovery-exhausted',
        actions: ['retry', 'switch-source', 'leave'],
      });
      return result;
    });
    try {
      act(() => {
        mockArtPlayerEventHandlers.get('video:timeupdate')?.();
      });
      expect(
        screen.getByRole('button', { name: '重试当前线路' })
      ).toBeVisible();
      expect(screen.queryByTestId('player-loading')).toBeNull();
    } finally {
      reducer.mockImplementation(actual.reducePlaybackSession);
    }
  });
});

describe('PlayPage failed history recovery controls', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    window.localStorage.clear();
    window.sessionStorage.clear();
    mockHlsSupported = true;
    mockAutoFireManifestParsed = false;
    mockDefaultPlayerDuration = 240;
    mockManifestParsedHandlers.length = 0;
    mockArtPlayerEventHandlers.clear();
    mockArtPlayerEventHandlerLists.clear();
    mockSearchParams = new URLSearchParams(
      'source=bfzy&id=149697&title=测试&year=2026&from=playrecord'
    );
    jest.mocked(getPlayRecordsForContent).mockResolvedValue({
      'bfzy+149697': {
        title: '测试',
        year: '2026',
        source_name: '暴风资源',
        cover: '',
        index: 16,
        total_episodes: 16,
        play_time: 120,
        total_time: 240,
        save_time: Date.now(),
        search_title: '测试',
      },
    });
    const sources = [
      createSource({
        source: 'bfzy',
        id: '149697',
        title: '测试',
        source_name: '暴风资源',
        episodes: Array.from(
          { length: 16 },
          (_, i) => `https://bad.example/${i}.m3u8`
        ),
      }),
      createSource({
        source: 'other',
        id: '1',
        title: '测试',
        source_name: '其他线路',
        episodes: Array.from(
          { length: 15 },
          (_, i) => `https://good.example/${i}.m3u8`
        ),
      }),
    ];
    global.fetch = jest.fn(
      async (input: RequestInfo | URL) =>
        ({
          ok: true,
          json: async () =>
            input.toString().startsWith('/api/search')
              ? { results: sources }
              : {},
        } as Response)
    );
  });

  afterEach(() => {
    mockHlsSupported = false;
    mockAutoFireManifestParsed = true;
    mockDefaultPlayerDuration = 120;
    window.localStorage.clear();
    window.sessionStorage.clear();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  async function showHistoryFailure() {
    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    await act(async () => {
      jest.advanceTimersByTime(26_000);
      await Promise.resolve();
    });
    expect(
      screen.getByRole('heading', { name: '当前线路无法继续恢复' })
    ).toBeVisible();
  }

  it('starts history on an alternate for the same episode when the saved route is known to have failed', async () => {
    rememberSourcePlaybackQuality('bfzy-149697', 'bad.example', {
      mode: 'unavailable',
      episodeUrl: 'https://bad.example/15.m3u8',
      lastError: 'manifestLoadError',
    });
    window.localStorage.setItem('enableOptimization', 'false');
    const fetchFixture = global.fetch;
    global.fetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await fetchFixture(input, init);
        if (!input.toString().startsWith('/api/search')) return response;
        const data = await response.json();
        data.results[1].episodes.push('https://good.example/15.m3u8');
        return { ok: true, json: async () => data } as Response;
      }
    );
    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    expect(new URL(window.location.href).searchParams.get('source')).toBe(
      'other'
    );
    act(() => {
      mockManifestParsedHandlers[mockManifestParsedHandlers.length - 1]?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
    });
    expect(mockArtPlayerInstance?.currentTime).toBe(118.5);
    expect(screen.queryByRole('button', { name: '返回上一页' })).toBeNull();
  });

  it('opens the source tab from manual recovery instead of only hiding the failure', async () => {
    await showHistoryFailure();
    fireEvent.click(screen.getByRole('button', { name: '切换线路' }));
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-active-tab',
      'sources'
    );
    expect(screen.queryByRole('button', { name: '返回上一页' })).toBeNull();
  });

  it('explains missing alternate episodes and opens an explicit episode choice', async () => {
    await showHistoryFailure();
    expect(
      screen.getByText(
        '其他线路暂未提供第 16 集。可重试当前线路，或选择其他集数后切换线路。'
      )
    ).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '选择其他集数' }));
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-active-tab',
      'episodes'
    );
  });

  it('reconnects the existing player on retry and preserves the pending history position', async () => {
    await showHistoryFailure();
    const attempts = mockManifestParsedHandlers.length;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重试当前线路' }));
      await Promise.resolve();
    });
    expect(mockManifestParsedHandlers).toHaveLength(attempts + 1);
    expect(screen.getByTestId('player-loading')).toBeVisible();
    act(() => {
      mockManifestParsedHandlers[mockManifestParsedHandlers.length - 1]?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
    });
    expect(mockArtPlayerInstance?.currentTime).toBe(118.5);
  });
});

describe('PlayPage lower detail composition', () => {
  const mockedGetPlayRecordsForContent =
    getPlayRecordsForContent as jest.MockedFunction<
      typeof getPlayRecordsForContent
    >;

  function mockPlayPageFetch(
    recommends: {
      alsoLiked?: Array<Record<string, string>>;
      genreFallback?: Array<Record<string, string>>;
    } = {
      genreFallback: [
        {
          id: 'rec-1',
          title: '推荐电影甲',
          poster: 'https://img.example/rec1.jpg',
          rate: '8.8',
          year: '2025',
        },
      ],
    },
    detailOverrides: Partial<SearchResult> = {}
  ) {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return {
          ok: true,
          json: async () => ({ enabled: false }),
        } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: [] }),
        } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return {
          ok: true,
          json: async () =>
            createSource({
              poster: 'https://img.example/detail.jpg',
              class: '剧情',
              type_name: '电视剧',
              desc: '这是一段剧情简介。',
              ...detailOverrides,
            }),
        } as Response;
      }
      if (url.startsWith('/api/douban/recommends')) {
        return {
          ok: true,
          json: async () => ({
            code: 200,
            message: 'ok',
            alsoLiked: recommends.alsoLiked ?? [],
            genreFallback: recommends.genreFallback ?? [],
          }),
        } as Response;
      }
      return {
        ok: true,
        json: async () => ({}),
      } as Response;
    });
  }

  beforeEach(() => {
    jest.useFakeTimers();
    mockSearchParams = new URLSearchParams(
      'source=detail-source&id=detail-id&title=%E8%AF%A6%E6%83%85%E5%BD%B1%E7%89%87'
    );
    mockedGetPlayRecordsForContent.mockResolvedValue({});
    mockPlayPageFetch();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it('shows Design Direction detail hierarchy and 相关推荐 below the side panel', async () => {
    const { container } = render(<PlayPage />);
    await settlePlayPage();
    jest.useRealTimers();

    expect(screen.getByTestId('player-sidebar')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /详情|讨论/ })).toBeNull();

    const header = container.querySelector('.ui-player-header');
    if (!header) {
      throw new Error('Expected player header below video');
    }
    expect(
      within(header as HTMLElement).getByRole('heading', { name: '详情影片' })
    ).toBeTruthy();
    expect(within(header as HTMLElement).getByText('2026')).toBeTruthy();
    expect(within(header as HTMLElement).getByText('电视剧')).toBeTruthy();

    const detail = await screen.findByRole('region', { name: '影片详情' });
    expect(
      within(detail).queryByRole('heading', { name: '详情影片' })
    ).toBeNull();
    expect(within(detail).getByAltText('详情影片')).toHaveAttribute(
      'src',
      expect.stringContaining('detail.jpg')
    );
    expect(within(detail).getByText('这是一段剧情简介。')).toBeTruthy();

    const recommendations = await screen.findByRole('region', {
      name: '相关推荐',
    });
    expect(
      within(recommendations).getByRole('heading', { name: '相关推荐' })
    ).toBeTruthy();
    expect(await within(recommendations).findByText('推荐电影甲')).toBeTruthy();

    const synopsisIndex =
      container.textContent?.indexOf('这是一段剧情简介。') ?? -1;
    const recommendIndex = container.textContent?.indexOf('相关推荐') ?? -1;
    expect(synopsisIndex).toBeGreaterThanOrEqual(0);
    expect(recommendIndex).toBeGreaterThan(synopsisIndex);
  });

  it('defers the recommendation history request until the section is visible', async () => {
    const original = Object.getOwnPropertyDescriptor(
      window,
      'IntersectionObserver'
    );
    const getHistory = jest.requireMock('@/lib/db.client').getAllPlayRecords;
    const disconnect = jest.fn();
    let reveal: (() => void) | undefined;
    Object.defineProperty(window, 'IntersectionObserver', {
      configurable: true,
      value: jest
        .fn()
        .mockImplementation(
          (callback: (entries: { isIntersecting: boolean }[]) => void) => ({
            observe: () => {
              reveal = () => callback([{ isIntersecting: true }]);
            },
            disconnect,
          })
        ),
    });
    try {
      render(<PlayPage />);
      await settlePlayPage();
      expect(getHistory).not.toHaveBeenCalled();
      expect(reveal).toEqual(expect.any(Function));
      await act(async () => reveal?.());
      expect(getHistory).toHaveBeenCalledTimes(1);
      expect(disconnect).toHaveBeenCalled();
    } finally {
      if (original)
        Object.defineProperty(window, 'IntersectionObserver', original);
      else Reflect.deleteProperty(window, 'IntersectionObserver');
    }
  });

  it('hides 相关推荐 when the recommends endpoint returns an empty list', async () => {
    mockPlayPageFetch({ alsoLiked: [], genreFallback: [] });
    render(<PlayPage />);
    await settlePlayPage();
    jest.useRealTimers();

    expect(
      await screen.findByRole('region', { name: '影片详情' })
    ).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: '相关推荐' })).toBeNull();
    });
    expect(screen.queryByRole('region', { name: '猜你喜欢' })).toBeNull();
  });

  it('forwards detail.douban_id and leads the row with also-liked items', async () => {
    mockPlayPageFetch(
      {
        alsoLiked: [
          {
            id: 'also-1',
            title: '也喜欢甲',
            poster: 'https://img.example/also1.jpg',
            rate: '9.0',
            year: '2024',
          },
        ],
        genreFallback: [
          {
            id: 'rec-1',
            title: '推荐电影甲',
            poster: 'https://img.example/rec1.jpg',
            rate: '8.8',
            year: '2025',
          },
        ],
      },
      { douban_id: 1292052 }
    );

    render(<PlayPage />);
    await settlePlayPage();
    jest.useRealTimers();

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/douban/recommends?')
      );
    });
    const recommendsCall = (global.fetch as jest.Mock).mock.calls
      .map(([input]) => String(input))
      .find((url) => url.startsWith('/api/douban/recommends?'));
    expect(recommendsCall).toContain('doubanId=1292052');

    const recommendations = await screen.findByRole('region', {
      name: '相关推荐',
    });
    expect(await within(recommendations).findByText('也喜欢甲')).toBeTruthy();
    const alsoLikedIndex =
      recommendations.textContent?.indexOf('也喜欢甲') ?? -1;
    const genreIndex = recommendations.textContent?.indexOf('推荐电影甲') ?? -1;
    expect(alsoLikedIndex).toBeGreaterThanOrEqual(0);
    expect(genreIndex).toBeGreaterThan(alsoLikedIndex);
  });

  it('renders 相关推荐 in TV mode with TV-sized poster grid below the episode panel', async () => {
    mockSearchParams.set('tv', '1');
    render(<PlayPage />);
    await settlePlayPage();
    jest.useRealTimers();

    const recommendations = await screen.findByRole('region', {
      name: '相关推荐',
    });
    expect(
      within(recommendations).getByRole('heading', { name: '相关推荐' })
    ).toBeTruthy();
    const card = await within(recommendations).findByText('推荐电影甲');
    expect(card).toHaveAttribute('data-tv-mode', 'true');
    expect(card).toHaveAttribute('data-size', 'default');
    expect(recommendations.querySelector('.ui-poster-grid')).toBeTruthy();
  });
});

describe('PlayPage automatic source-switch resume', () => {
  beforeEach(() => {
    resetSessionDeadDomainsForTests();
    jest.useFakeTimers();
    mockAutoFireManifestParsed = true;
    mockDefaultPlayerDuration = 120;
    mockManifestParsedHandlers.length = 0;
    mockHlsErrorHandlers.length = 0;
    mockSearchParams = new URLSearchParams(
      'source=old&id=1&title=%E6%B5%8B%E8%AF%95'
    );
    mockSourceChangeHandler = undefined;
    mockArtPlayerInstance = undefined;
    mockArtPlayerEventHandlers.clear();
    mockArtPlayerEventHandlerLists.clear();
    (
      getPlayRecordsForContent as jest.MockedFunction<
        typeof getPlayRecordsForContent
      >
    ).mockResolvedValue({});

    const oldSource = createSource({
      source: 'old',
      id: '1',
      title: '测试',
      source_name: '旧源',
      episodes: ['https://example.com/old.m3u8'],
    });
    const newSource = createSource({
      source: 'new',
      id: '2',
      title: '测试',
      source_name: '新源',
      episodes: ['https://example.com/new.m3u8'],
    });

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return {
          ok: true,
          json: async () => ({ enabled: false }),
        } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return {
          ok: true,
          json: async () => oldSource,
        } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: [oldSource, newSource] }),
        } as Response;
      }
      return {
        ok: true,
        json: async () => ({}),
      } as Response;
    });
  });

  afterEach(() => {
    mockHlsSupported = false;
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  async function settleWithSources() {
    render(<PlayPage />);
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/search/tiered?q=%E6%B5%8B%E8%AF%95&tier=1&v=2',
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    await waitFor(() => {
      expect(screen.getByTestId('episode-selector-sources')).toHaveTextContent(
        '旧源,新源'
      );
    });
  }

  it.each(['timeout', 'metadata'])(
    'keeps a late D1 rank without promoting a background probe with only %s',
    async (outcome) => {
      mockHlsSupported = true;
      const originalFetch = global.fetch;
      let sendRank: () => void = () => {
        throw new Error('source preference was not requested');
      };
      global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (input.toString() === '/api/source-preference') {
          return new Promise<Response>((resolve) => {
            sendRank = () =>
              resolve({
                ok: true,
                json: async () => ({
                  results: [
                    {
                      sourceKey: 'new-2',
                      kind: 'unknown',
                      rankScore: 91,
                      rankScoreWithoutCron: 42,
                      rankingSource: 'd1',
                    },
                  ],
                  rankingSource: 'd1',
                }),
              } as Response);
          });
        }
        return originalFetch(input, init);
      });
      await settleWithSources();
      const video = mockArtPlayerInstance?.video;
      if (!video) throw new Error('player was not created');
      Object.defineProperties(video, {
        readyState: { value: 4 },
        playbackRate: { value: 1 },
        buffered: { value: { length: 1, start: () => 0, end: () => 60 } },
      });
      await act(async () => {
        mockArtPlayerEventHandlers.get('video:canplay')?.();
        mockArtPlayerEventHandlers.get('video:playing')?.();
      });
      const created = jest.spyOn(document, 'createElement');
      await act(async () => {
        jest.advanceTimersByTime(10_000);
      });
      const probeVideo = created.mock.results
        .map((r) => r.value)
        .find((v) => v instanceof HTMLVideoElement);
      created.mockRestore();
      expect(mockSourceStatuses?.get('new-2')).toMatchObject({
        kind: 'probing',
      });
      await act(async () => sendRank());
      expect(mockSourceStatuses?.get('new-2')).toMatchObject({
        kind: 'probing',
        rankScore: 91,
      });
      await act(async () => {
        if (outcome === 'metadata')
          probeVideo.dispatchEvent(new Event('loadedmetadata'));
        jest.advanceTimersByTime(1800);
      });
      if (outcome === 'timeout') {
        // Mobile background probes stay alive past the old 1.8s cutoff.
        expect(mockSourceStatuses?.get('new-2')).toMatchObject({
          kind: 'probing',
          rankScore: 91,
        });
      }
      await act(async () => {
        jest.advanceTimersByTime(1700);
      });
      expect(mockSourceStatuses?.get('new-2')).toMatchObject({
        kind: 'idle',
        rankScore: 91,
        rankScoreWithoutCron: 42,
        rankingSource: 'd1',
      });
      expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
        'data-source',
        'old'
      );
    }
  );

  async function switchToFreshHlsSource() {
    await act(async () => {
      await mockSourceChangeHandler?.('new', '2', '测试', {
        autoRecovery: true,
        resumeTime: 115,
        reason: '自动恢复测试',
        autoPlayAfterReady: true,
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      mockArtPlayerEventHandlers.get('video:canplay')?.();
    });
  }

  it('keeps the chosen same-episode source resume instead of adopting older server progress', async () => {
    await settleWithSources();
    const history =
      jest.requireMock('@/lib/db.client').requestPlayRecordsForContent;
    history.mockResolvedValue({
      'wp:测试::2026#0': {
        index: 1,
        play_time: 115,
        total_time: 120,
        search_title: '测试',
      },
    });
    try {
      const initial = mockArtPlayerInstance;
      if (!initial) throw new Error('missing player');
      initial.currentTime = 20;
      initial.video.currentTime = 20;
      await act(async () => {
        await mockSourceChangeHandler?.('new', '2', '测试');
        await Promise.resolve();
      });
      act(() => mockArtPlayerEventHandlers.get('video:canplay')?.());
      const player = mockArtPlayerInstance;
      if (!player) throw new Error('missing switched player');
      const resume = player.currentTime;
      expect(resume).toBeGreaterThan(0);
      expect(resume).toBeLessThanOrEqual(20);
      player.video.currentTime = resume;
      await act(async () => {
        mockArtPlayerEventHandlers.get('video:play')?.();
        await Promise.resolve();
      });
      expect(player.video.currentTime).toBe(resume);
    } finally {
      history.mockReset().mockResolvedValue({});
    }
  });

  it('shows the current connection attempt throughout a long automatic switch', async () => {
    await settleWithSources();
    mockAutoFireManifestParsed = false;
    await act(async () => {
      await mockSourceChangeHandler?.('new', '2', '测试', {
        autoRecovery: true,
        resumeTime: 35.3,
      });
    });
    expect(screen.getByText('正在尝试第 1 条备用线路')).toBeVisible();
    expect(screen.getByText('当前线路：新源')).toBeVisible();
    act(() => jest.advanceTimersByTime(7_000));
    expect(screen.getByText('正在尝试第 1 条备用线路')).toBeVisible();
    await act(async () => {
      await mockSourceChangeHandler?.('old', '1', '测试', {
        autoRecovery: true,
        resumeTime: 35.3,
      });
    });
    expect(screen.getByText('正在尝试第 2 条备用线路')).toBeVisible();
    expect(screen.getByText('当前线路：旧源')).toBeVisible();
    act(() => {
      mockManifestParsedHandlers[mockManifestParsedHandlers.length - 1]?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
    });
    expect(screen.queryByTestId('player-loading')).toBeNull();
  });

  it.each(['hls', 'player'])(
    'discloses a %s failure while keeping user pause intact',
    async (runtime) => {
      mockHlsSupported = true;
      await settleWithSources();
      act(() => mockArtPlayerEventHandlers.get('video:canplay')?.());
      const player = mockArtPlayerInstance;
      if (!player) throw new Error('player was not created');
      player.video.paused = true;
      act(() => mockArtPlayerEventHandlers.get('video:pause')?.());
      player.video.play.mockClear();
      await act(async () => {
        if (runtime === 'hls') {
          mockHlsErrorHandlers[mockHlsErrorHandlers.length - 1]?.('error', {
            fatal: true,
            type: 'networkError',
            details: 'fragLoadError',
          });
        } else {
          mockArtPlayerEventHandlers.get('error')?.(new Event('error'));
        }
        await Promise.resolve();
      });
      expect(
        screen.getByRole('heading', { name: '暂停期间线路已中断' })
      ).toBeVisible();
      expect(player.video.play).not.toHaveBeenCalled();
      expect(new URL(window.location.href).searchParams.get('source')).not.toBe(
        'new'
      );
      act(() => mockArtPlayerEventHandlers.get('video:play')?.());
      expect(
        screen.queryByRole('heading', { name: '暂停期间线路已中断' })
      ).toBeNull();
    }
  );

  async function startRecoveryProbes(
    extraNames = ['second', 'third', 'fourth', 'fifth', 'sixth', 'seventh']
  ) {
    const original = global.fetch;
    const probeRequests = new Map<
      string,
      {
        signal?: AbortSignal;
        resolvePlaylist: (text?: string, status?: number) => void;
        resolveSegment: (bytes?: Uint8Array, status?: number) => void;
      }
    >();
    const samplePlaylist = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:10',
      '#EXTINF:50.0,',
      'seg0.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');
    const pendingSegResolvers = new Map<string, (res: Response) => void>();

    global.fetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input.toString();
        if (url.startsWith('/api/search')) {
          const response = await original(input, init);
          const { results } = await response.json();
          results[1].episodes = ['https://new.example/ep.m3u8'];
          const extras = extraNames.map((source, index) =>
            createSource({
              source,
              id: String(index + 3),
              title: '测试',
              source_name: source,
              episodes: ['https://' + source + '.example/ep.m3u8'],
            })
          );
          return {
            ok: true,
            json: async () => ({ results: [...results, ...extras] }),
          } as Response;
        }
        if (url.endsWith('/ep.m3u8')) {
          return new Promise<Response>((resolve, reject) => {
            const onAbort = () =>
              reject(new DOMException('Aborted', 'AbortError'));
            init?.signal?.addEventListener('abort', onAbort, { once: true });
            probeRequests.set(url, {
              signal: init?.signal ?? undefined,
              resolvePlaylist: (text = samplePlaylist, status = 200) => {
                resolve({
                  ok: status >= 200 && status < 300,
                  status,
                  url,
                  text: async () => text,
                } as unknown as Response);
              },
              resolveSegment: (
                bytes = new Uint8Array(64).fill(0x47),
                status = 200
              ) => {
                const segUrl = url.replace('/ep.m3u8', '/seg0.ts');
                const segResolve = pendingSegResolvers.get(segUrl);
                if (segResolve) {
                  pendingSegResolvers.delete(segUrl);
                  segResolve({
                    ok: status >= 200 && status < 300,
                    status,
                    url: segUrl,
                    arrayBuffer: async () => bytes.buffer.slice(0),
                  } as unknown as Response);
                }
              },
            });
          });
        }
        if (url.endsWith('/seg0.ts')) {
          return new Promise<Response>((resolve, reject) => {
            const onAbort = () =>
              reject(new DOMException('Aborted', 'AbortError'));
            init?.signal?.addEventListener('abort', onAbort, { once: true });
            pendingSegResolvers.set(url, resolve);
          });
        }
        return original(input, init);
      }
    );
    mockHlsSupported = true;
    await settleWithSources();
    act(() => mockArtPlayerEventHandlers.get('video:canplay')?.());
    const player = mockArtPlayerInstance;
    if (!player) throw new Error('No player');
    player.video.currentTime = player.currentTime = 45;
    // 4 blind unverified switches (new -> second -> third -> fourth), then 5th
    // fatal error enters lightweight 3-candidate recovery probe (fifth/sixth/seventh).
    for (const expected of ['new', 'second', 'third', 'fourth', 'fourth']) {
      await act(async () => {
        mockHlsErrorHandlers.at(-1)?.('error', {
          fatal: true,
          type: 'networkError',
          details: 'levelLoadError',
        });
        await Promise.resolve();
      });
      expect(new URL(window.location.href).searchParams.get('source')).toBe(
        expected
      );
    }
    expect(Array.from(probeRequests.keys())).toEqual([
      'https://fifth.example/ep.m3u8',
      'https://sixth.example/ep.m3u8',
      'https://seventh.example/ep.m3u8',
    ]);
    return { player, probeRequests };
  }

  it('resumes on a verified candidate in the 3-way lightweight probe after 4.5s (past old 4s cutoff) and aborts slower siblings', async () => {
    const { probeRequests } = await startRecoveryProbes();
    const fifthSignal = probeRequests.get(
      'https://fifth.example/ep.m3u8'
    )?.signal;
    const seventhSignal = probeRequests.get(
      'https://seventh.example/ep.m3u8'
    )?.signal;
    await act(async () => {
      jest.advanceTimersByTime(4500);
      const sixth = probeRequests.get('https://sixth.example/ep.m3u8');
      sixth?.resolvePlaylist();
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      sixth?.resolveSegment();
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    expect(new URL(window.location.href).searchParams.get('source')).toBe(
      'sixth'
    );
    expect(fifthSignal?.aborted).toBe(true);
    expect(seventhSignal?.aborted).toBe(true);
  });

  it('advances to a second lightweight probe batch on 5.5s timeout and switches to a verified candidate', async () => {
    const { probeRequests } = await startRecoveryProbes([
      'second',
      'third',
      'fourth',
      'fifth',
      'sixth',
      'seventh',
      'eighth',
      'ninth',
    ]);
    const batch1Signals = [
      probeRequests.get('https://fifth.example/ep.m3u8')?.signal,
      probeRequests.get('https://sixth.example/ep.m3u8')?.signal,
      probeRequests.get('https://seventh.example/ep.m3u8')?.signal,
    ];
    await act(async () => {
      jest.advanceTimersByTime(5500);
      for (let i = 0; i < 8; i += 1) await Promise.resolve();
    });
    batch1Signals.forEach((signal) => expect(signal?.aborted).toBe(true));
    expect(Array.from(probeRequests.keys())).toEqual(
      expect.arrayContaining([
        'https://fifth.example/ep.m3u8',
        'https://sixth.example/ep.m3u8',
        'https://seventh.example/ep.m3u8',
        'https://eighth.example/ep.m3u8',
        'https://ninth.example/ep.m3u8',
      ])
    );
    await act(async () => {
      const ninth = probeRequests.get('https://ninth.example/ep.m3u8');
      ninth?.resolvePlaylist();
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      ninth?.resolveSegment();
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    expect(new URL(window.location.href).searchParams.get('source')).toBe(
      'ninth'
    );
  });

  it.each(['pause', 'timeout', 'dead-444'])(
    'stops lightweight probes on %s and ignores late completions',
    async (reason) => {
      const { player, probeRequests } = await startRecoveryProbes();
      const batch1Requests = Array.from(probeRequests.values());
      const batch1Signals = batch1Requests.map((req) => req.signal);
      await act(async () => {
        if (reason === 'pause') {
          player.video.paused = true;
          mockArtPlayerEventHandlers.get('video:pause')?.();
        } else if (reason === 'timeout') {
          for (let batch = 0; batch < 4; batch += 1) {
            jest.advanceTimersByTime(5500);
            for (let i = 0; i < 6; i += 1) await Promise.resolve();
          }
        } else {
          batch1Requests.forEach((req) => req.resolvePlaylist('', 444));
        }
        for (let i = 0; i < 8; i += 1) await Promise.resolve();
      });
      if (reason === 'pause' || reason === 'timeout') {
        batch1Signals.forEach((signal) => expect(signal?.aborted).toBe(true));
      } else {
        expect(isSessionDeadDomain('fifth.example')).toBe(true);
      }
      await act(async () => {
        batch1Requests[1]?.resolvePlaylist();
        for (let i = 0; i < 6; i += 1) await Promise.resolve();
        batch1Requests[1]?.resolveSegment();
        for (let i = 0; i < 6; i += 1) await Promise.resolve();
      });
      expect(new URL(window.location.href).searchParams.get('source')).toBe(
        'fourth'
      );
    }
  );

  async function setupStarvationPlayback() {
    mockHlsSupported = true;
    await settleWithSources();
    act(() => mockArtPlayerEventHandlers.get('video:canplay')?.());
    const player = mockArtPlayerInstance;
    if (!player) throw new Error('player was not created');
    let forwardBufferSeconds = 0;
    Object.defineProperty(player.video, 'buffered', {
      get: () => ({
        length: 1,
        start: () => 0,
        end: () => player.video.currentTime + forwardBufferSeconds,
      }),
    });
    const startedAt = Date.now();
    const reduceMock = jest.mocked(reducePlaybackSession);
    reduceMock.mockClear();
    const timeupdate =
      mockArtPlayerEventHandlerLists.get('video:timeupdate')?.[0];
    expect(timeupdate).toBeDefined();
    return {
      player,
      wait(elapsed: number, position: number) {
        jest.setSystemTime(startedAt + elapsed);
        player.currentTime = player.video.currentTime = position;
        forwardBufferSeconds = 0;
        const waiting = player.video.addEventListener?.mock.calls
          .filter(([event]) => event === 'waiting')
          .at(-1)?.[1];
        act(() => waiting());
      },
      sample(elapsed: number, currentTime: number, buffer: number) {
        jest.setSystemTime(startedAt + elapsed);
        player.currentTime = currentTime;
        player.video.currentTime = currentTime;
        forwardBufferSeconds = buffer;
        act(() => timeupdate?.());
      },
      getSwitches: () =>
        reduceMock.mock.results.flatMap((result) =>
          result.type === 'return'
            ? result.value.effects.filter(
                (effect) => effect.type === 'switchSource'
              )
            : []
        ),
    };
  }

  it.each([0.5, 1, 2])(
    'keeps the current source during smooth %sx playback with repeated buffer dips',
    async (playbackRate) => {
      const playback = await setupStarvationPlayback();
      playback.player.video.playbackRate = playbackRate;
      for (let elapsed = 0; elapsed <= 12_000; elapsed += 250) {
        playback.sample(
          elapsed,
          30 + (elapsed / 1000) * playbackRate,
          elapsed % 4000 < 1000 ? 1.5 : 4
        );
      }
      expect(playback.getSwitches()).toEqual([]);
    }
  );

  it('still switches sources after repeated real playback waits', async () => {
    const playback = await setupStarvationPlayback();
    for (let index = 0; index < 3; index += 1) {
      playback.sample(index * 4000, 30 + index, 0);
      playback.sample(index * 4000 + 800, 30.1 + index, 4);
    }
    expect(playback.getSwitches()).toEqual([
      expect.objectContaining({ sourceKey: 'new-2' }),
    ]);
    expect(new URL(window.location.href).searchParams.get('source')).toBe(
      'new'
    );
  });

  it('switches once after four spaced rebuffers despite healthy progress between them', async () => {
    const playback = await setupStarvationPlayback();
    for (let index = 0; index < 4; index += 1) {
      const elapsed = index * 15_000;
      const position = 30 + index * 13.5;
      playback.sample(elapsed, position, 0);
      expect(playback.getSwitches()).toEqual([]);
      playback.sample(elapsed + 1500, position, 6);
      if (index < 3) playback.sample(elapsed + 10_000, position + 8.5, 5);
    }
    expect(playback.getSwitches()).toEqual([
      expect.objectContaining({ sourceKey: 'new-2' }),
    ]);
  });

  it.each([
    { interval: 15_000, wait: 800 },
    { interval: 21_000, wait: 1500 },
  ])(
    'keeps the source for four $wait ms waits spaced $interval ms apart',
    async ({ interval, wait }) => {
      const playback = await setupStarvationPlayback();
      for (let i = 0; i < 4; i++) {
        const position = 30 + (i * (interval - wait)) / 1000;
        playback.sample(i * interval, position, 0);
        playback.sample(i * interval + wait, position, 5);
      }
      expect(playback.getSwitches()).toEqual([]);
    }
  );

  it('counts waiting even when progress events stop until the buffer refills', async () => {
    const playback = await setupStarvationPlayback();
    playback.player.video.paused = false;
    for (let i = 0; i < 3; i++) {
      playback.sample(i * 5000, 30 + i * 4, 4);
      playback.wait(i * 5000 + 200, 30.2 + i * 4);
      playback.sample(i * 5000 + 1000, 30.2 + i * 4, 5);
    }
    expect(playback.getSwitches()).toHaveLength(1);
  });

  it('does not count background time as a playback freeze', async () => {
    const playback = await setupStarvationPlayback();
    playback.sample(0, 30, 0);
    for (const visibilityState of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: visibilityState,
      });
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    }
    playback.sample(9000, 30, 0);
    expect(playback.getSwitches()).toEqual([]);
  });

  it('switches sources when playback freezes and timeupdate stops', async () => {
    const playback = await setupStarvationPlayback();
    playback.player.currentTime = 30;
    playback.player.video.currentTime = 30;
    playback.player.video.paused = false;
    playback.player.video.seeking = false;
    playback.player.video.ended = false;
    const waiting = playback.player.video.addEventListener?.mock.calls
      .filter(([event]) => event === 'waiting')
      .at(-1)?.[1];
    expect(waiting).toEqual(expect.any(Function));
    const startedAt = Date.now();
    act(() => {
      waiting();
      playback.player.video.addEventListener?.mock.calls
        .filter(([event]) => event === 'timeupdate')
        .at(-1)?.[1]?.();
    });
    await act(async () => {
      for (let elapsed = 1_000; elapsed <= 8_000; elapsed += 1_000) {
        if (elapsed === 2_000) {
          playback.player.currentTime = 30.1;
          playback.player.video.currentTime = 30.1;
          playback.player.video.addEventListener?.mock.calls
            .filter(([event]) => event === 'timeupdate')
            .at(-1)?.[1]?.();
        }
        jest.setSystemTime(startedAt + elapsed);
        jest.advanceTimersByTime(1_000);
      }
      await Promise.resolve();
    });
    expect(playback.getSwitches()).toEqual([
      expect.objectContaining({ sourceKey: 'new-2' }),
    ]);
  });

  it.each([false, true])(
    'keeps watching a post-switch stall with a stale canplay callback: %s',
    async (staleCanplay) => {
      await settleWithSources();
      const previousCanplay =
        mockArtPlayerInstance?.video.addEventListener?.mock.calls
          .filter(([event]) => event === 'canplay')
          .at(-1)?.[1];
      expect(previousCanplay).toEqual(expect.any(Function));
      await switchToFreshHlsSource();
      const player = mockArtPlayerInstance;
      if (!player) throw new Error('player was not created');
      player.video.paused = false;
      player.video.seeking = false;
      player.video.ended = false;
      player.currentTime = 115;
      player.video.currentTime = 115;
      const waiting = player.video.addEventListener?.mock.calls
        .filter(([event]) => event === 'waiting')
        .at(-1)?.[1];
      expect(waiting).toEqual(expect.any(Function));
      // Manifest finalize is a fake-timer microtask. If it runs after waiting
      // is armed, it clears the stall watcher before the settle window ends.
      await act(async () => {
        jest.runAllTicks();
        await Promise.resolve();
      });
      const reduceMock = jest.mocked(reducePlaybackSession);
      reduceMock.mockClear();
      const switches = () =>
        reduceMock.mock.results.flatMap((result) =>
          result.type === 'return'
            ? result.value.effects.filter(
                (effect) => effect.type === 'switchSource'
              )
            : []
        );
      act(() => {
        waiting();
        if (staleCanplay) previousCanplay();
      });
      await act(async () => {
        jest.advanceTimersByTime(1_000);
      });
      expect(switches()).toEqual([]);
      await act(async () => {
        for (let elapsed = 2_000; elapsed <= 12_000; elapsed += 1_000) {
          jest.advanceTimersByTime(1_000);
        }
        await Promise.resolve();
      });
      expect(switches()).toEqual([
        expect.objectContaining({ sourceKey: 'old-1' }),
      ]);
      expect(
        reduceMock.mock.calls.map(([, event]) => event.type)
      ).not.toContain('timer.sourceChangeTimeout');
    }
  );

  it('does not carry waits across a user pause without progress callbacks', async () => {
    const playback = await setupStarvationPlayback();
    for (let index = 0; index < 2; index += 1) {
      playback.sample(index * 4000, 30 + index, 0);
      playback.sample(index * 4000 + 800, 30.1 + index, 4);
    }
    playback.sample(8000, 32, 0);
    playback.player.video.paused = true;
    playback.player.video.play.mockClear();
    act(() => mockArtPlayerEventHandlers.get('video:pause')?.());
    expect(playback.player.video.play).not.toHaveBeenCalled();
    playback.player.video.paused = false;
    act(() => mockArtPlayerEventHandlers.get('video:play')?.());
    playback.sample(15_000, 32, 0);
    playback.sample(15_800, 32.1, 4);
    expect(playback.getSwitches()).toEqual([]);
  });

  it('does not carry waits across a user seek or move their chosen playhead', async () => {
    const playback = await setupStarvationPlayback();
    for (let index = 0; index < 2; index += 1) {
      playback.sample(index * 4000, 30 + index, 0);
      playback.sample(index * 4000 + 800, 30.1 + index, 4);
    }
    playback.sample(8000, 32, 0);
    const listeners = playback.player.video.addEventListener?.mock.calls;
    const seeking = listeners?.filter(([event]) => event === 'seeking') || [];
    const seeked = listeners?.filter(([event]) => event === 'seeked') || [];
    expect(seeking.length).toBeGreaterThan(0);
    expect(seeked.length).toBeGreaterThan(0);
    playback.player.currentTime = 10;
    playback.player.video.currentTime = 10;
    playback.player.video.seeking = true;
    act(() => seeking.forEach(([, listener]) => listener()));
    playback.player.video.seeking = false;
    act(() => seeked.forEach(([, listener]) => listener()));
    for (let elapsed = 0; elapsed <= 12_000; elapsed += 250) {
      playback.sample(9000 + elapsed, 10 + elapsed / 1000, 1.5);
    }
    expect(playback.getSwitches()).toEqual([]);
    expect(playback.player.video.currentTime).toBe(22);
    expect(
      jest.mocked(reducePlaybackSession).mock.calls.map(([, event]) => event)
    ).toContainEqual(
      expect.objectContaining({
        type: 'user.seekStarted',
        confirmedUserGesture: true,
      })
    );
  });

  it('forwards fatal HLS evidence during source-switch settle while suppressing soft errors', async () => {
    mockHlsSupported = true;
    await settleWithSources();
    await switchToFreshHlsSource();

    const reduceMock = jest.mocked(reducePlaybackSession);
    reduceMock.mockClear();
    const errorHandler = mockHlsErrorHandlers[mockHlsErrorHandlers.length - 1];
    expect(errorHandler).toBeDefined();

    act(() => {
      errorHandler?.('error', {
        fatal: false,
        type: 'mediaError',
        details: 'bufferStalledError',
      });
    });
    expect(
      reduceMock.mock.calls.some(
        ([, event]) => event.type === 'recovery.runtimeEvidence'
      )
    ).toBe(false);

    act(() => {
      errorHandler?.('error', {
        fatal: true,
        type: 'mediaError',
        details: 'bufferAppendError',
      });
    });
    expect(reduceMock.mock.calls.map(([, event]) => event)).toContainEqual(
      expect.objectContaining({
        type: 'recovery.runtimeEvidence',
        evidence: expect.objectContaining({
          hls: expect.objectContaining({ fatal: true }),
        }),
      })
    );
  });

  it('forwards healthy HLS progress to Playback Session', async () => {
    mockHlsSupported = true;
    await settleWithSources();
    await switchToFreshHlsSource();
    act(() => {
      jest.advanceTimersByTime(2100);
    });

    const errorHandler = mockHlsErrorHandlers[mockHlsErrorHandlers.length - 1];
    expect(errorHandler).toBeDefined();
    act(() => {
      errorHandler?.('error', {
        fatal: false,
        type: 'mediaError',
        details: 'bufferStalledError',
      });
    });

    const reduceMock = jest.mocked(reducePlaybackSession);
    reduceMock.mockClear();
    const player = mockArtPlayerInstance;
    if (!player) throw new Error('player was not created');
    player.currentTime = 116;
    player.video.currentTime = 116;
    const timeupdateHandler =
      mockArtPlayerEventHandlerLists.get('video:timeupdate')?.[0];
    expect(timeupdateHandler).toBeDefined();
    act(() => {
      timeupdateHandler?.();
    });

    expect(reduceMock.mock.calls.map(([, event]) => event)).toContainEqual(
      expect.objectContaining({ type: 'recovery.progressHealthy' })
    );
    expect(
      reduceMock.mock.calls.some(
        ([, event]) =>
          event.type === 'recovery.runtimeEvidence' &&
          'evidence' in event &&
          event.evidence.starved === true
      )
    ).toBe(false);
  });

  it('applies an explicit R3 resume without planning it again', async () => {
    mockDefaultPlayerDuration = 300;
    await settleWithSources();

    const player = mockArtPlayerInstance;
    if (!player) throw new Error('ArtPlayer mock was not initialized');
    player.currentTime = 126;
    player.video.currentTime = 126;
    const plannerMock = jest.mocked(getSourceSwitchResumePlan);
    plannerMock.mockClear();

    await act(async () => {
      await mockSourceChangeHandler?.('new', '2', '测试', {
        autoRecovery: true,
        resumeTime: 132,
        reason: 'R3 自动恢复',
        autoPlayAfterReady: true,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(plannerMock).not.toHaveBeenCalled();
    act(() => {
      mockArtPlayerEventHandlers.get('video:canplay')?.();
    });
    await waitFor(() => {
      expect(mockArtPlayerInstance?.currentTime).toBe(132);
    });
  });

  it('keeps the queued resume for the target source when the old source emits canplay', async () => {
    mockAutoFireManifestParsed = false;
    mockManifestParsedHandlers.length = 0;

    render(<PlayPage />);
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/search/tiered?q=%E6%B5%8B%E8%AF%95&tier=1&v=2',
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    await waitFor(() => {
      expect(screen.getByTestId('episode-selector-sources')).toHaveTextContent(
        '旧源,新源'
      );
    });

    expect(mockSourceChangeHandler).toBeDefined();
    expect(mockArtPlayerInstance).toBeDefined();
    if (!mockArtPlayerInstance) {
      throw new Error('ArtPlayer mock was not initialized');
    }
    const playerBeforeSwitch = mockArtPlayerInstance;
    playerBeforeSwitch.currentTime = 120;
    playerBeforeSwitch.video.currentTime = 120;

    let switchPromise: Promise<boolean> | undefined;
    const preparationReadyCallsBeforeStaleCanplay =
      mockMarkPreparationFrameReady.mock.calls.length;
    act(() => {
      switchPromise = mockSourceChangeHandler?.('new', '2', '测试', {
        autoRecovery: true,
        resumeTime: 115,
        reason: '自动恢复测试',
        autoPlayAfterReady: true,
      });
      // Stale canplay from the old source must not consume the queued resume.
      mockArtPlayerEventHandlers.get('video:canplay')?.();
    });
    expect(mockMarkPreparationFrameReady).toHaveBeenCalledTimes(
      preparationReadyCallsBeforeStaleCanplay
    );
    await act(async () => {
      await switchPromise;
      await Promise.resolve();
      await Promise.resolve();
    });

    const playerAfterSwitch = mockArtPlayerInstance;
    if (!playerAfterSwitch) {
      throw new Error('ArtPlayer mock missing after source switch');
    }
    playerAfterSwitch.currentTime = 0;
    playerAfterSwitch.video.currentTime = 0;

    await act(async () => {
      const liveManifestHandler =
        mockManifestParsedHandlers[mockManifestParsedHandlers.length - 1];
      liveManifestHandler?.();
      jest.runAllTicks();
      await Promise.resolve();
    });
    expect(playerAfterSwitch.currentTime).toBe(0);

    act(() => {
      mockArtPlayerEventHandlers.get('video:canplay')?.();
    });
    await waitFor(() => {
      expect(mockArtPlayerInstance?.currentTime).toBe(115);
    });
  });

  it('applies queued resume after late MANIFEST_PARSED even if canplay fired early', async () => {
    mockAutoFireManifestParsed = false;
    mockManifestParsedHandlers.length = 0;

    render(<PlayPage />);
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/search/tiered?q=%E6%B5%8B%E8%AF%95&tier=1&v=2',
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    await waitFor(() => {
      expect(screen.getByTestId('episode-selector-sources')).toHaveTextContent(
        '旧源,新源'
      );
    });

    expect(mockSourceChangeHandler).toBeDefined();
    expect(mockArtPlayerInstance).toBeDefined();
    if (!mockArtPlayerInstance) {
      throw new Error('ArtPlayer mock was not initialized');
    }

    const player = mockArtPlayerInstance;
    player.currentTime = 120;
    player.video.currentTime = 120;

    let switchPromise: Promise<boolean> | undefined;
    await act(async () => {
      switchPromise = mockSourceChangeHandler?.('new', '2', '测试', {
        autoRecovery: true,
        resumeTime: 115,
        reason: '自动恢复测试',
        autoPlayAfterReady: true,
      });
      await switchPromise;
      await Promise.resolve();
      await Promise.resolve();
    });

    const playerAfterSwitch = mockArtPlayerInstance;
    if (!playerAfterSwitch) {
      throw new Error('ArtPlayer mock missing after source switch');
    }
    playerAfterSwitch.currentTime = 0;
    playerAfterSwitch.video.currentTime = 0;

    // Early canplay before the target HLS manifest is ready must not consume or
    // permanently skip the queued Recovery Resume Time.
    act(() => {
      mockArtPlayerEventHandlers.get('video:canplay')?.();
    });
    expect(playerAfterSwitch.currentTime).toBe(0);

    // Late target-manifest readiness completes the same attempt because the
    // matching canplay evidence was latched for this HLS instance.
    await act(async () => {
      const liveManifestHandler =
        mockManifestParsedHandlers[mockManifestParsedHandlers.length - 1];
      liveManifestHandler?.();
      jest.runAllTicks();
      await Promise.resolve();
    });

    expect(playerAfterSwitch.currentTime).toBe(115);
  });

  it('keeps queued resume when MANIFEST_PARSED fires before duration is known (prod 4619b870)', async () => {
    // New ArtPlayer instances report duration 0 until metadata arrives — matching
    // the prod finalize log: switch-source-resume-applied with duration: 0.
    mockDefaultPlayerDuration = 0;
    mockAutoFireManifestParsed = false;
    mockManifestParsedHandlers.length = 0;

    render(<PlayPage />);
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/search/tiered?q=%E6%B5%8B%E8%AF%95&tier=1&v=2',
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    await waitFor(() => {
      expect(screen.getByTestId('episode-selector-sources')).toHaveTextContent(
        '旧源,新源'
      );
    });

    expect(mockSourceChangeHandler).toBeDefined();
    expect(mockArtPlayerInstance).toBeDefined();
    if (!mockArtPlayerInstance) {
      throw new Error('ArtPlayer mock was not initialized');
    }

    const player = mockArtPlayerInstance;
    player.currentTime = 1887.55;
    player.video.currentTime = 1887.55;

    let switchPromise: Promise<boolean> | undefined;
    await act(async () => {
      switchPromise = mockSourceChangeHandler?.('new', '2', '测试', {
        autoRecovery: true,
        resumeTime: 1897.16,
        reason: 'HLS 播放异常',
        autoPlayAfterReady: true,
      });
      await switchPromise;
      await Promise.resolve();
      await Promise.resolve();
    });

    const playerAfterSwitch = mockArtPlayerInstance;
    if (!playerAfterSwitch) {
      throw new Error('ArtPlayer mock missing after source switch');
    }
    playerAfterSwitch.currentTime = 0;
    playerAfterSwitch.video.currentTime = 0;
    playerAfterSwitch.duration = 0;
    playerAfterSwitch.video.duration = 0;

    await act(async () => {
      const liveManifestHandler =
        mockManifestParsedHandlers[mockManifestParsedHandlers.length - 1];
      liveManifestHandler?.();
      jest.runAllTicks();
      await Promise.resolve();
    });

    // Manifest parsing alone must not complete the attempt or consume resume.
    expect(playerAfterSwitch.currentTime).toBe(0);

    act(() => {
      mockArtPlayerEventHandlers.get('video:canplay')?.();
    });

    // Duration still unknown: do not seek (Safari would collapse it) and do not
    // consume the queued Recovery Resume Time.
    expect(playerAfterSwitch.duration).toBe(0);
    expect(playerAfterSwitch.currentTime).toBe(0);

    // Later canplay with real duration must still restore the queued resume.
    playerAfterSwitch.duration = 3026.52;
    playerAfterSwitch.video.duration = 3026.52;
    act(() => {
      mockArtPlayerEventHandlers.get('video:canplay')?.();
    });

    expect(playerAfterSwitch.currentTime).toBe(1897.16);
  });
});

describe('PlayPage preparation transition completion', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockAutoFireManifestParsed = true;
    mockDefaultPlayerDuration = 120;
    mockManifestParsedHandlers.length = 0;
    mockSearchParams = new URLSearchParams(
      'source=old&id=1&title=%E6%B5%8B%E8%AF%95'
    );
    mockSourceChangeHandler = undefined;
    mockArtPlayerInstance = undefined;
    mockArtPlayerEventHandlers.clear();
    mockArtPlayerEventHandlerLists.clear();
    (
      getPlayRecordsForContent as jest.MockedFunction<
        typeof getPlayRecordsForContent
      >
    ).mockResolvedValue({});

    const oldSource = createSource({
      source: 'old',
      id: '1',
      title: '测试',
      source_name: '旧源',
      episodes: ['https://example.com/old.m3u8'],
    });
    const newSource = createSource({
      source: 'new',
      id: '2',
      title: '测试',
      source_name: '新源',
      episodes: ['https://example.com/new.m3u8'],
    });

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return {
          ok: true,
          json: async () => ({ enabled: false }),
        } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return {
          ok: true,
          json: async () => oldSource,
        } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: [oldSource, newSource] }),
        } as Response;
      }
      return {
        ok: true,
        json: async () => ({}),
      } as Response;
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  async function settleWithSources() {
    render(<PlayPage />);
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/search/tiered?q=%E6%B5%8B%E8%AF%95&tier=1&v=2',
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    await waitFor(() => {
      expect(screen.getByTestId('episode-selector-sources')).toHaveTextContent(
        '旧源,新源'
      );
    });
  }

  it('dismisses the preparation overlay once the switched source actually starts playing even if its canplay was swallowed as stale', async () => {
    // The first source never reaches canplay, so the preparation overlay is
    // still covering while an automatic/manual source switch is in flight.
    mockAutoFireManifestParsed = false;
    mockManifestParsedHandlers.length = 0;
    mockMarkPreparationFrameReady.mockClear();

    await settleWithSources();

    await act(async () => {
      await mockSourceChangeHandler?.('new', '2', '测试', {
        autoRecovery: true,
        resumeTime: 115,
        reason: '自动恢复测试',
        autoPlayAfterReady: true,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    const playerAfterSwitch = mockArtPlayerInstance;
    if (!playerAfterSwitch) {
      throw new Error('ArtPlayer mock missing after source switch');
    }

    // Load the target source's media playlist explicitly (mirrors production's
    // customType path) without auto-firing its manifest yet.
    mockAutoFireManifestParsed = false;
    await act(async () => {
      (playerAfterSwitch as { switch?: string }).switch =
        'https://example.com/new.m3u8';
      await Promise.resolve();
      await Promise.resolve();
    });

    // The target source's canplay arrives while its HLS manifest is still
    // unknown (or the target is a direct non-HLS source with no manifest at
    // all): the stale gate swallows it and markFrameReady is never reached.
    act(() => {
      mockArtPlayerEventHandlers.get('video:canplay')?.();
    });
    expect(mockMarkPreparationFrameReady).toHaveBeenCalledTimes(0);

    // The video is genuinely playing now — the overlay must not stay up while
    // playback runs behind it (user-reported stuck-poster symptom).
    act(() => {
      mockArtPlayerEventHandlers.get('video:playing')?.();
    });

    expect(mockMarkPreparationFrameReady).toHaveBeenCalledTimes(1);
  });

  it('dismisses the preparation overlay after matching canplay and manifest evidence', async () => {
    mockAutoFireManifestParsed = false;
    mockManifestParsedHandlers.length = 0;
    mockMarkPreparationFrameReady.mockClear();

    await settleWithSources();

    await act(async () => {
      await mockSourceChangeHandler?.('new', '2', '测试', {
        autoRecovery: true,
        resumeTime: 115,
        reason: '自动恢复测试',
        autoPlayAfterReady: true,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    const playerAfterSwitch = mockArtPlayerInstance;
    if (!playerAfterSwitch) {
      throw new Error('ArtPlayer mock missing after source switch');
    }

    // Early canplay is retained, but cannot close the transition by itself.
    act(() => {
      mockArtPlayerEventHandlers.get('video:canplay')?.();
    });
    expect(mockMarkPreparationFrameReady).toHaveBeenCalledTimes(0);

    // The matching manifest completes the attempt without another canplay.
    await act(async () => {
      const liveManifestHandler =
        mockManifestParsedHandlers[mockManifestParsedHandlers.length - 1];
      liveManifestHandler?.();
      jest.runAllTicks();
      await Promise.resolve();
    });

    expect(mockMarkPreparationFrameReady).toHaveBeenCalledTimes(1);
  });

  it('keeps the source timeout active when only the manifest is ready', async () => {
    mockAutoFireManifestParsed = false;
    mockManifestParsedHandlers.length = 0;
    mockMarkPreparationFrameReady.mockClear();

    await settleWithSources();
    const reduceMock = jest.mocked(reducePlaybackSession);
    reduceMock.mockClear();

    await act(async () => {
      const liveManifestHandler =
        mockManifestParsedHandlers[mockManifestParsedHandlers.length - 1];
      liveManifestHandler?.();
      jest.runAllTicks();
      await Promise.resolve();
    });

    expect(mockMarkPreparationFrameReady).toHaveBeenCalledTimes(0);
    expect(
      reduceMock.mock.calls.some(
        ([, event]) => event.type === 'sourceChange.completed'
      )
    ).toBe(false);

    act(() => {
      jest.advanceTimersByTime(25000);
    });

    expect(
      reduceMock.mock.calls.some(
        ([, event]) => event.type === 'timer.sourceChangeTimeout'
      )
    ).toBe(true);
  });
});

describe('PlayPage playback regression coverage', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    window.localStorage.clear();
    window.sessionStorage.clear();
    mockSearchParams = new URLSearchParams(
      'source=detail-source&id=detail-id&title=详情影片'
    );
    mockAutoFireManifestParsed = true;
    mockHlsSupported = true;
    mockDefaultPlayerDuration = 1000;
    mockArtPlayerEventHandlers.clear();
    mockArtPlayerEventHandlerLists.clear();
    mockManifestParsedHandlers.length = 0;
    mockHlsErrorHandlers.length = 0;
    jest.mocked(getPlayRecordsForContent).mockResolvedValue({});
    global.fetch = jest.fn(
      async (input: RequestInfo | URL) =>
        ({
          ok: true,
          json: async () =>
            input.toString().startsWith('/api/detail')
              ? createSource()
              : input.toString().startsWith('/api/search')
              ? { results: [] }
              : {},
        } as Response)
    );
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    mockDefaultPlayerDuration = 120;
    mockHlsSupported = false;
  });
  async function start() {
    render(<PlayPage />);
    await settlePlayPage();
    const player = mockArtPlayerInstance;
    if (!player) throw new Error('missing player');
    Object.assign(player.video, {
      readyState: 4,
      ended: false,
      networkState: 2,
      seeking: false,
    });
    act(() => mockArtPlayerEventHandlers.get('video:canplay')?.());
    return player;
  }
  function nativeVideoEvent(name: string) {
    const calls =
      mockArtPlayerInstance?.video.addEventListener?.mock.calls ?? [];
    const callback = calls
      .filter(([event]) => event === name)
      .slice(-1)[0]?.[1];
    if (!callback) throw new Error(`missing ${name} listener`);
    callback();
  }
  describe('episode media ownership', () => {
    afterEach(() => {
      mockUseRealArtPlayer = false;
      mockUseRealMediaAdapter = false;
      jest
        .requireMock('@/lib/db.client')
        .requestPlayRecordsForContent.mockReset()
        .mockResolvedValue({});
    });
    it.each(
      [0, 12, 1250].flatMap((h) =>
        [false, true].flatMap((e) =>
          [false, true].flatMap((d) =>
            [false, true].map((sameUrl) => [h, e, d, sameUrl] as const)
          )
        )
      )
    )(
      'real ArtPlayer history %s readinessBeforeMetadata %s delayedSave %s sameUrl %s',
      async (targetHistory, readinessBeforeMetadata, delayedSave, sameUrl) => {
        mockUseRealArtPlayer = true;
        mockUseRealMediaAdapter = true;
        let requestScopedRecords!: typeof import('@/lib/db.client').requestPlayRecordsForContent;
        const runtime = window.RUNTIME_CONFIG;
        window.RUNTIME_CONFIG = { ...runtime, STORAGE_TYPE: 'd1' };
        try {
          jest.isolateModules(() => {
            requestScopedRecords =
              jest.requireActual(
                '@/lib/db.client'
              ).requestPlayRecordsForContent;
          });
        } finally {
          window.RUNTIME_CONFIG = runtime;
        }
        jest
          .requireMock('@/lib/db.client')
          .requestPlayRecordsForContent.mockImplementation(
            requestScopedRecords
          );
        mockHlsSupported = true;
        mockDefaultPlayerDuration = 3000;
        mockSearchParams = new URLSearchParams(
          'source=zy360&id=26134&title=斗破苍穹年番&year=2022&stitle=斗破苍穹&stype=tv&from=playrecord'
        );
        const source = createSource({
          source: 'zy360',
          id: '26134',
          title: '斗破苍穹年番',
          year: '2022',
          episodes: Array.from(
            { length: 202 },
            (_, i) => `https://example.com/ep-${sameUrl ? 202 : i + 1}.m3u8`
          ),
        });
        const previous = {
          title: '斗破苍穹年番',
          source_name: '详情源',
          year: '2022',
          cover: '',
          index: 202,
          total_episodes: 202,
          play_time: 1226,
          total_time: 3000,
          save_time: 100,
          search_title: '斗破苍穹',
          route_source: 'zy360',
          route_id: '26134',
        };
        const records: Record<string, typeof previous> = {
          'zy360+26134': previous,
          'wp:斗破苍穹::2022#201': previous,
        };
        if (targetHistory) {
          records['wp:斗破苍穹::2022#196'] = {
            ...previous,
            index: 197,
            play_time: targetHistory,
            save_time: 99,
          };
          records['wp:斗破苍穹年番::2022#196'] =
            records['wp:斗破苍穹::2022#196'];
        }
        jest.mocked(getPlayRecordsForContent).mockResolvedValue(records);
        const saves = jest.requireMock('@/lib/db.client').savePlayRecordKeys;
        saves.mockReset();
        saves.mockResolvedValue(undefined);
        global.fetch = jest.fn(
          async (input: RequestInfo | URL) =>
            ({
              ok: true,
              json: async () =>
                input.toString().startsWith('/api/detail')
                  ? source
                  : input.toString().startsWith('/api/search')
                  ? { results: [] }
                  : input.toString().startsWith('/api/playrecords')
                  ? records
                  : {},
            } as Response)
        );
        const view = render(<PlayPage />);
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        await screen.findByTestId('episode-selector-sources');
        const player = mockArtPlayerInstance;
        if (!player?.emit) throw new Error('real ArtPlayer not created');
        let time = player.video.currentTime;
        const seeks: number[] = [];
        Object.defineProperties(player.video, {
          currentTime: {
            configurable: true,
            get: () => time,
            set: (v: number) => {
              seeks.push(v);
              time = v;
            },
          },
          readyState: { configurable: true, value: 4 },
          paused: { configurable: true, value: false },
          seeking: { configurable: true, value: false },
          ended: { configurable: true, value: false },
          networkState: { configurable: true, value: 2 },
          buffered: {
            configurable: true,
            value: { length: 1, start: () => 0, end: () => 3000 },
          },
        });
        await act(async () => {
          player.emit?.('video:loadedmetadata');
          player.emit?.('video:canplay');
          player.emit?.('video:playing');
          await Promise.resolve();
        });
        expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
          'data-episode',
          '202'
        );
        expect(player.currentTime).toBe(1224.5);
        act(() => {
          player.currentTime = 1226;
          player.emit?.('video:timeupdate');
        });
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        const leavingHls = player.video.hls;
        const historyReadsBeforeSwitch =
          jest.requireMock('@/lib/db.client').requestPlayRecordsForContent.mock
            .calls.length;
        seeks.length = 0;
        if (delayedSave)
          saves.mockImplementation(() => new Promise(() => undefined));
        await act(async () => {
          mockEpisodeChangeHandler?.(197);
          if (readinessBeforeMetadata) {
            // The previous resource can finish metadata before React starts
            // the new loader. This is still the old HLS instance.
            player.emit?.('video:loadedmetadata');
            player.emit?.('video:canplay');
            player.emit?.('video:playing');
            expect(player.currentTime).toBe(1226);
            expect(
              jest.requireMock('@/lib/db.client').requestPlayRecordsForContent
            ).toHaveBeenCalledTimes(historyReadsBeforeSwitch);
          }
          await Promise.resolve();
          await Promise.resolve();
        });
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        await screen.findByTestId('episode-selector-sources');
        await waitFor(() => expect(player.video.hls).not.toBe(leavingHls));
        if (readinessBeforeMetadata)
          await act(async () => {
            player.emit?.('video:canplay');
            player.emit?.('video:playing');
            player.emit?.('video:timeupdate');
            await Promise.resolve();
          });
        await act(async () => {
          player.emit?.('video:loadedmetadata');
          player.emit?.('video:canplay');
          player.emit?.('video:playing');
          await Promise.resolve();
        });
        await act(async () => {
          player.emit?.('video:play');
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });
        const afterPlay = player.currentTime;
        await act(async () => {
          player.emit?.('video:timeupdate');
          player.emit?.('pause');
          await Promise.resolve();
        });
        expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
          'data-episode',
          '197'
        );
        expect(
          (player.video.hls as { loadSource: jest.Mock }).loadSource
        ).toHaveBeenLastCalledWith(
          `https://example.com/ep-${sameUrl ? 202 : 197}.m3u8`
        );
        if (!targetHistory)
          expect(
            saves.mock.calls.filter(
              ([, r]: [unknown, typeof previous]) =>
                r.index === 197 && r.play_time >= 1226
            )
          ).toEqual([]);
        expect(seeks[0]).toBe(0);
        expect(
          seeks.every((time) => time === 0 || time === targetHistory)
        ).toBe(true);
        expect(afterPlay).toBe(targetHistory);
        // Returning to 202 may use its matching legacy record; 197 must never
        // use that same record. The title alias differs from the detail title.
        await act(async () => {
          mockEpisodeChangeHandler?.(202);
          await Promise.resolve();
          await Promise.resolve();
        });
        await waitFor(() =>
          expect(
            (player.video.hls as { loadSource: jest.Mock }).loadSource
          ).toHaveBeenLastCalledWith('https://example.com/ep-202.m3u8')
        );
        await act(async () => {
          player.emit?.('video:loadedmetadata');
          player.emit?.('video:canplay');
          player.emit?.('video:playing');
          await Promise.resolve();
        });
        expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
          'data-episode',
          '202'
        );
        expect(
          (player.video.hls as { loadSource: jest.Mock }).loadSource
        ).toHaveBeenLastCalledWith('https://example.com/ep-202.m3u8');
        expect(player.currentTime).toBe(1226);
        view.unmount();
      }
    );
  });
  describe('history response ownership', () => {
    const history = jest.mocked(
      jest.requireMock<typeof import('@/lib/db.client')>('@/lib/db.client')
        .requestPlayRecordsForContent
    );
    afterEach(() => history.mockReset().mockResolvedValue({}));
    it.each(['pause', 'rewind'])(
      'ignores a history read that finishes after user %s',
      async (action) => {
        const player = await start();
        player.currentTime = 100;
        player.video.currentTime = 100;
        act(() => mockArtPlayerEventHandlers.get('video:timeupdate')?.());
        let resolve!: (records: Record<string, unknown>) => void;
        history.mockImplementationOnce(
          () =>
            new Promise((done) => {
              resolve = done as typeof resolve;
            })
        );
        act(() => mockArtPlayerEventHandlers.get('video:play')?.());
        expect(history).toHaveBeenCalledTimes(1);
        act(() => {
          if (action === 'pause')
            mockArtPlayerEventHandlers.get('video:pause')?.();
          else {
            player.currentTime = 0;
            player.video.currentTime = 0;
            player.video.seeking = true;
            nativeVideoEvent('seeking');
            player.video.seeking = false;
            nativeVideoEvent('seeked');
          }
        });
        const position = player.video.currentTime;
        await act(async () => {
          resolve({
            'wp:详情影片::2026#0': {
              index: 1,
              play_time: 500,
              total_time: 1000,
              title: '详情影片',
              search_title: '详情影片',
              year: '2026',
              save_time: 10,
            },
          });
          await Promise.resolve();
        });
        expect(player.video.currentTime).toBe(position);
      }
    );
  });

  describe('save completion ordering', () => {
    const saves = jest.mocked(
      jest.requireMock<typeof import('@/lib/db.client')>('@/lib/db.client')
        .savePlayRecordKeys
    );
    let pending: Array<() => void>;

    beforeEach(() => {
      pending = [];
      saves.mockReset();
      saves.mockImplementation(
        () => new Promise<void>((resolve) => pending.push(resolve))
      );
      const originalFetch = global.fetch;
      global.fetch = jest.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          if (input.toString().startsWith('/api/detail')) {
            return {
              ok: true,
              json: async () =>
                createSource({
                  episodes: [
                    'https://example.com/one.m3u8',
                    'https://example.com/two.m3u8',
                  ],
                }),
            } as Response;
          }
          return originalFetch(input, init);
        }
      );
    });

    afterEach(() => saves.mockReset());

    async function pauseAt(time: number) {
      const player = mockArtPlayerInstance;
      if (!player) throw new Error('missing player');
      player.currentTime = time;
      player.video.currentTime = time;
      await act(async () => {
        mockArtPlayerEventHandlers.get('pause')?.();
        await Promise.resolve();
      });
    }

    async function finish(indices: number[]) {
      await act(async () => {
        indices.forEach((index) => pending[index]());
        await Promise.resolve();
      });
    }

    it('does not republish a completed new-episode save after leaving saves finish late', async () => {
      await start();
      await pauseAt(300);
      expect(saves).toHaveBeenCalledTimes(1);
      await act(async () => {
        mockEpisodeChangeHandler?.(2);
        await Promise.resolve();
      });
      await settlePlayPage();
      act(() => mockArtPlayerEventHandlers.get('video:canplay')?.());
      expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
        'data-episode',
        '2'
      );
      const leavingCount = saves.mock.calls.length;
      expect(leavingCount).toBeGreaterThanOrEqual(2);
      expect(
        saves.mock.calls
          .slice(0, leavingCount)
          .every(([, record]) => record.index === 1 && record.play_time === 300)
      ).toBe(true);
      await pauseAt(40);
      expect(saves.mock.calls.at(-1)?.[1]).toEqual(
        expect.objectContaining({ index: 2, play_time: 40 })
      );
      const newSave = pending.length - 1;
      await finish([newSave]);
      await finish(Array.from({ length: newSave }, (_, index) => index));
      const count = saves.mock.calls.length;
      await pauseAt(40);
      // Real page save policy must still dedupe the new episode's saved position.
      expect(saves).toHaveBeenCalledTimes(count);
    });

    it('rejects an old session completion after returning to the same episode', async () => {
      await start();
      await pauseAt(300);
      for (const episode of [2, 1]) {
        await act(async () => {
          mockEpisodeChangeHandler?.(episode);
          await Promise.resolve();
        });
        await settlePlayPage();
        act(() => mockArtPlayerEventHandlers.get('video:canplay')?.());
      }
      // Same source, episode and URL again; only the captured epoch/session
      // distinguishes this old completion. No newer save has completed yet.
      await finish([0]);
      await pauseAt(20);
      expect(saves.mock.calls.at(-1)?.[1]).toEqual(
        expect.objectContaining({ index: 1, play_time: 20 })
      );
    });

    it('keeps a later rewind intent when a pre-rewind save completes', async () => {
      const player = await start();
      await pauseAt(322);
      act(() =>
        mockArtPlayerEventHandlerLists
          .get('video:timeupdate')
          ?.forEach((handler) => handler())
      );
      const preRewindSaves = pending.length;
      act(() => {
        player.currentTime = 5;
        player.video.currentTime = 5;
        player.video.seeking = true;
        nativeVideoEvent('seeking');
        player.video.seeking = false;
        nativeVideoEvent('seeked');
      });
      await finish(Array.from({ length: preRewindSaves }, (_, index) => index));
      await pauseAt(11);
      expect(saves.mock.calls.at(-1)?.[1].play_time).toBe(11);
      expect(saves.mock.calls.at(-1)?.[2]?.userRewound).toBe(true);
      await finish([pending.length - 1]);
      await pauseAt(40);
      expect(saves.mock.calls.at(-1)?.[2]?.userRewound).toBe(false);
    });

    it.each([null, 'video:canplay', 'video:playing'])(
      'accepts a pending save across same-media readiness (%s)',
      async (event) => {
        await start();
        await pauseAt(300);
        if (event) act(() => mockArtPlayerEventHandlers.get(event)?.());
        await finish([0]);
        await pauseAt(300);
        expect(saves).toHaveBeenCalledTimes(1);
      }
    );

    it.each([null, 'video:canplay', 'video:playing'])(
      'consumes a saved rewind across same-media readiness (%s)',
      async (event) => {
        const player = await start();
        await pauseAt(322);
        act(() =>
          mockArtPlayerEventHandlerLists
            .get('video:timeupdate')
            ?.forEach((handler) => handler())
        );
        await finish(
          Array.from({ length: pending.length }, (_, index) => index)
        );
        act(() => {
          player.currentTime = 5;
          player.video.currentTime = 5;
          player.video.seeking = true;
          nativeVideoEvent('seeking');
          player.video.seeking = false;
          nativeVideoEvent('seeked');
        });
        await pauseAt(11);
        expect(saves.mock.calls.at(-1)?.[2]?.userRewound).toBe(true);
        const rewindSave = pending.length - 1;
        if (event) act(() => mockArtPlayerEventHandlers.get(event)?.());
        await finish([rewindSave]);
        await pauseAt(40);
        expect(saves.mock.calls.at(-1)?.[2]?.userRewound).toBe(false);
      }
    );

    it('retains an older successful save when the newer request fails', async () => {
      await start();
      await pauseAt(300);
      const error = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      saves.mockRejectedValueOnce(new Error('controlled persistence failure'));
      try {
        await pauseAt(400);
        await finish([0]);
        await pauseAt(300);
        expect(saves).toHaveBeenCalledTimes(2);
        expect(error).toHaveBeenCalledWith(
          '保存播放进度失败:',
          expect.any(Error)
        );
      } finally {
        error.mockRestore();
      }
    });

    it.each([false, true])(
      'keeps the newest same-episode snapshot (reverse completion: %s)',
      async (reverse) => {
        await start();
        await pauseAt(300);
        await pauseAt(400);
        expect(saves).toHaveBeenCalledTimes(2);
        await finish(reverse ? [1, 0] : [0, 1]);
        await pauseAt(400);
        expect(saves).toHaveBeenCalledTimes(2);
      }
    );
  });

  it.each(['pause', 'beforeunload'])(
    'rewind 322 to 5 then save at 11 via %s should retain 11',
    async (reason) => {
      const player = await start();
      player.currentTime = 322;
      player.video.currentTime = 322;
      act(() =>
        mockArtPlayerEventHandlerLists
          .get('video:timeupdate')
          ?.forEach((handler) => handler())
      );
      await act(async () => {
        window.dispatchEvent(new Event('beforeunload'));
        await Promise.resolve();
      });
      const saves = jest.requireMock('@/lib/db.client').savePlayRecordKeys;
      expect(saves.mock.calls.slice(-1)[0][1].play_time).toBe(322);
      saves.mockClear();
      act(() => {
        player.currentTime = 5;
        player.video.currentTime = 5;
        player.video.seeking = true;
        nativeVideoEvent('seeking');
        player.video.seeking = false;
        nativeVideoEvent('seeked');
        player.currentTime = 11;
        player.video.currentTime = 11;
        mockArtPlayerEventHandlerLists
          .get('video:timeupdate')
          ?.forEach((handler) => handler());
        jest.advanceTimersByTime(12_000);
      });
      await act(async () => {
        if (reason === 'pause') {
          player.video.paused = true;
          mockArtPlayerEventHandlers.get('video:pause')?.();
          mockArtPlayerEventHandlers.get('pause')?.();
        } else window.dispatchEvent(new Event('beforeunload'));
        await Promise.resolve();
        await Promise.resolve();
      });
      const saved = saves.mock.calls.slice(-1)[0];
      expect(saved).toBeDefined();
      expect(saved[2].userRewound).toBe(true);
      const submitted = saved[1].play_time;
      saves.mockClear();
      player.currentTime = 40;
      player.video.currentTime = 40;
      await act(async () => {
        jest.advanceTimersByTime(12_000);
        window.dispatchEvent(new Event('beforeunload'));
        await Promise.resolve();
      });
      const next = saves.mock.calls.slice(-1)[0];
      expect(next[2].userRewound).toBe(false);
      const policy = jest.requireActual('@/lib/play-record-save-policy');
      const merged = policy.mergePlayRecordProgress({
        existingPlayTime: submitted,
        existingEpisodeIndex: 0,
        incomingPlayTime: next[1].play_time,
        incomingEpisodeIndex: 0,
        userRewound: next[2].userRewound,
      });
      expect(merged).toEqual({ playTime: 40, keptFurtherProgress: false });
      expect(submitted).toBe(11);
    }
  );
  it.each([true, false])(
    'paused seek plus fatal error should disclose while video.seeking=%s',
    async (seeking) => {
      const player = await start();
      player.currentTime = 322;
      player.video.currentTime = 322;
      act(() =>
        mockArtPlayerEventHandlerLists
          .get('video:timeupdate')
          ?.forEach((handler) => handler())
      );
      act(() => {
        player.video.paused = true;
        mockArtPlayerEventHandlers.get('video:pause')?.();
        player.currentTime = 5;
        player.video.currentTime = 5;
        player.video.seeking = true;
        nativeVideoEvent('seeking');
        player.video.seeking = seeking;
        mockHlsErrorHandlers[mockHlsErrorHandlers.length - 1]?.('error', {
          fatal: true,
          type: 'networkError',
          details: 'fragLoadError',
        });
        jest.advanceTimersByTime(145_000);
      });
      expect(player.video.play).not.toHaveBeenCalled();
      expect(
        jest
          .mocked(reducePlaybackSession)
          .mock.results.flatMap((result) =>
            result.type === 'return'
              ? result.value.effects.filter(
                  (effect) => effect.type === 'switchSource'
                )
              : []
          )
      ).toEqual([]);
      const events = jest
        .mocked(reducePlaybackSession)
        .mock.calls.map(([, event]) => event);
      expect(
        events.some(
          (event) =>
            event.type === 'user.seekStarted' &&
            event.confirmedUserGesture === true
        )
      ).toBe(true);
      expect(
        screen.queryByRole('heading', { name: '暂停期间线路已中断' })
      ).toBeTruthy();
    }
  );
  it('candidate exhaustion should not cover a video that can still play 43 buffered seconds', async () => {
    const player = await start();
    player.currentTime = 100;
    player.video.currentTime = 100;
    Object.assign(player.video, {
      buffered: { length: 1, start: () => 0, end: () => 143 },
    });
    act(() => {
      mockHlsErrorHandlers[mockHlsErrorHandlers.length - 1]?.('error', {
        fatal: true,
        type: 'networkError',
        details: 'levelLoadError',
      });
    });
    expect(player.video.paused).toBe(false);
    expect(player.video.pause).not.toHaveBeenCalled();
    expect(player.pause).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('heading', { name: '当前线路无法继续恢复' })
    ).toBeNull();
    expect(
      screen.getByText('其他线路暂不可用，将继续播放已加载画面')
    ).toBeVisible();
    act(() => {
      player.currentTime = 142;
      player.video.currentTime = 142;
      mockArtPlayerEventHandlerLists
        .get('video:timeupdate')
        ?.forEach((handler) => handler());
      mockArtPlayerEventHandlers.get('video:playing')?.();
    });
    expect(
      screen.queryByRole('heading', { name: '当前线路无法继续恢复' })
    ).toBeNull();
    act(() => {
      player.currentTime = 143;
      player.video.currentTime = 143;
      mockArtPlayerEventHandlers.get('video:waiting')?.();
    });
    expect(
      screen.getByRole('heading', { name: '当前线路无法继续恢复' })
    ).toBeVisible();
  });
  it('fatal startup error shows failure before the startup watchdog', async () => {
    mockAutoFireManifestParsed = false;
    render(<PlayPage />);
    await settlePlayPage();
    act(() =>
      mockHlsErrorHandlers[mockHlsErrorHandlers.length - 1]?.('error', {
        fatal: true,
        type: 'networkError',
        details: 'manifestLoadError',
      })
    );
    expect(
      screen.getByRole('heading', { name: '当前线路无法继续恢复' })
    ).toBeVisible();
  });
  it('switches to a playable alternate after 8 seconds of silent startup failure', async () => {
    mockAutoFireManifestParsed = false;
    const alternate = createSource({
      source: 'alternate',
      id: '2',
      source_name: '备用源',
      episodes: ['https://good.example/episode.m3u8'],
    });
    rememberSourcePlaybackQuality('alternate-2', 'good.example', {
      mode: 'direct',
    });
    const fetchFixture = global.fetch;
    global.fetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (input.toString().startsWith('/api/search')) {
          return {
            ok: true,
            json: async () => ({ results: [createSource(), alternate] }),
          } as Response;
        }
        return fetchFixture(input, init);
      }
    );
    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    act(() => jest.advanceTimersByTime(7_999));
    expect(new URL(window.location.href).searchParams.get('source')).toBe(
      'detail-source'
    );
    await act(async () => {
      jest.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(new URL(window.location.href).searchParams.get('source')).toBe(
      'alternate'
    );
    expect(screen.getByText('正在尝试第 1 条备用线路')).toBeVisible();
  });
  it('silent startup failure stops waiting after 8000ms', async () => {
    mockAutoFireManifestParsed = false;
    render(<PlayPage />);
    await settlePlayPage();
    act(() => jest.advanceTimersByTime(7_999));
    expect(
      screen.queryByRole('heading', { name: '当前线路无法继续恢复' })
    ).toBeNull();
    act(() => jest.advanceTimersByTime(1));
    expect(
      screen.getByRole('heading', { name: '当前线路无法继续恢复' })
    ).toBeVisible();
  });

  it('syncs episode and tab query params to the URL without losing existing params', async () => {
    mockSearchParams.set('tab', 'sources');
    mockSearchParams.set('year', '2026');
    window.history.replaceState(
      {},
      '',
      '/play?source=detail-source&id=detail-id&title=%E8%AF%A6%E6%83%85%E5%BD%B1%E7%89%87&year=2026&tab=sources'
    );
    const originalFetch = global.fetch;
    global.fetch = jest.fn(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/detail')) {
        return {
          ok: true,
          json: async () =>
            createSource({
              episodes: [
                'https://example.com/ep1.m3u8',
                'https://example.com/ep2.m3u8',
              ],
            }),
        } as Response;
      }
      return originalFetch(input, init);
    });
    try {
      render(<PlayPage />);
      await settlePlayPage();

      expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
        'data-active-tab',
        'sources'
      );

      act(() => {
        mockEpisodeChangeHandler?.(2);
      });

      const updatedParams = new URL(window.location.href).searchParams;
      expect(updatedParams.get('episode')).toBe('2');
      expect(updatedParams.get('tab')).toBe('sources');
      expect(updatedParams.get('year')).toBe('2026');
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('places player before title in Option A layout and expands to single column when sidebar collapses', async () => {
    const view = render(<PlayPage />);
    await settlePlayPage();

    const playerEl = view.container.querySelector('.play-page-player');
    const headerEl = view.container.querySelector('.ui-player-header');
    if (!playerEl || !headerEl) {
      throw new Error('Expected player and header elements');
    }
    expect(
      playerEl.compareDocumentPosition(headerEl) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /电视模式/ })
    ).not.toBeInTheDocument();

    const layoutGrid = playerEl.closest('.grid');
    expect(layoutGrid?.className).toContain(
      'xl:grid-cols-[minmax(0,1fr)_320px]'
    );

    fireEvent.click(screen.getByTitle('收起面板'));
    expect(layoutGrid?.className).toContain('grid-cols-1');
    expect(layoutGrid?.className).not.toContain(
      'xl:grid-cols-[minmax(0,1fr)_320px]'
    );

    const expandButton = view.container.querySelector<HTMLButtonElement>(
      '.ui-player-header-actions button[data-episode-sidebar-expand="true"]'
    );
    if (!expandButton) {
      throw new Error('Expected expand button in player header actions');
    }

    fireEvent.click(expandButton);
    expect(layoutGrid?.className).toContain(
      'xl:grid-cols-[minmax(0,1fr)_320px]'
    );
  });
});

describe('PlayPage Wave 2 playback core integrations', () => {
  const mockedGetPlayRecordsForContent =
    getPlayRecordsForContent as jest.MockedFunction<
      typeof getPlayRecordsForContent
    >;

  const primarySource = createSource({
    source: 'primary',
    id: '1',
    title: '核心集成测试',
    source_name: '主线路',
    episodes: [
      'https://primary.example/ep1.m3u8',
      'https://primary.example/ep2.m3u8',
      'https://primary.example/ep3.m3u8',
    ],
  });
  const backupSource = createSource({
    source: 'backup',
    id: '2',
    title: '核心集成测试',
    source_name: '备用线路',
    episodes: [
      'https://backup.example/ep1.m3u8',
      'https://backup.example/ep2.m3u8',
      'https://backup.example/ep3.m3u8',
    ],
  });
  const shortSource = createSource({
    source: 'short',
    id: '3',
    title: '核心集成测试',
    source_name: '缺集线路',
    episodes: ['https://short.example/ep1.m3u8'],
  });

  beforeEach(() => {
    jest.useFakeTimers();
    window.localStorage.clear();
    window.sessionStorage.clear();
    mockHlsErrorHandlers.length = 0;
    mockManifestParsedHandlers.length = 0;
    mockCreatedHlsInstances.length = 0;
    mockHlsSupported = true;
    mockAutoFireManifestParsed = true;
    mockSearchParams = new URLSearchParams(
      'source=primary&id=1&title=%E6%A0%B8%E5%BF%83%E9%9B%86%E6%88%90%E6%B5%8B%E8%AF%95'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);
    mockedGetPlayRecordsForContent.mockResolvedValue({});
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return { ok: true, json: async () => primarySource } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({
            results: [primarySource, backupSource, shortSource],
          }),
        } as Response;
      }
      if (url.startsWith('/api/source-preference')) {
        return {
          ok: true,
          json: async () => ({
            orderedSourceKeys: ['primary-1', 'backup-2'],
            results: [
              { sourceKey: 'primary-1', kind: 'direct', rankScore: 95 },
              { sourceKey: 'backup-2', kind: 'direct', rankScore: 90 },
              { sourceKey: 'short-3', kind: 'direct', rankScore: 80 },
            ],
            generatedAt: Date.now(),
            rankingSource: 'd1',
            confidence: 'medium',
          }),
        } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });
  });

  afterEach(() => {
    mockHlsSupported = false;
    mockAutoFireManifestParsed = true;
    mockUseRealArtPlayer = false;
    mockUseRealMediaAdapter = false;
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'jsdom',
    });
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  async function mountAndReady() {
    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const player = mockArtPlayerInstance;
    if (!player) throw new Error('expected mock ArtPlayer');
    Object.assign(player.video, {
      readyState: 4,
      duration: 600,
      buffered: { length: 1, start: () => 0, end: () => 300 },
    });
    player.duration = 600;
    act(() => {
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
    });
    return player;
  }

  it('uses mobile-unified HLS buffer profile (30s / 30s / 30MB) on Android and desktop profile (60s / 90s) on desktop', async () => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36',
    });
    const view = render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    await act(async () => {
      await Promise.resolve();
    });
    const mobileHls = mockCreatedHlsInstances.at(-1);
    expect(mobileHls?.config.maxBufferLength).toBe(30);
    expect(mobileHls?.config.backBufferLength).toBe(30);
    expect(mobileHls?.config.maxBufferSize).toBe(30 * 1024 * 1024);
    view.unmount();
  });

  it('does not suppress Tick 2 of recovery.progressHealthy before Session ends a Stall Episode', async () => {
    const player = await mountAndReady();
    player.currentTime = 40;
    player.video.currentTime = 40;

    // Trigger R0 -> R1 via bufferStalledError across observe window.
    act(() => {
      mockHlsErrorHandlers.at(-1)?.('error', {
        fatal: false,
        type: 'mediaError',
        details: 'bufferStalledError',
      });
    });
    act(() => {
      jest.advanceTimersByTime(2_100);
      mockHlsErrorHandlers.at(-1)?.('error', {
        fatal: false,
        type: 'mediaError',
        details: 'bufferStalledError',
      });
    });

    const reduceMock = jest.mocked(reducePlaybackSession);
    const getHealthyCalls = () =>
      reduceMock.mock.calls.filter(
        ([, event]) => event.type === 'recovery.progressHealthy'
      ).length;
    const beforeTicks = getHealthyCalls();

    // Tick 1: healthy progress starts Session's sustained-healthy anchor,
    // Stall Episode is NOT ended yet.
    act(() => {
      jest.advanceTimersByTime(1_000);
      player.currentTime = 41.2;
      player.video.currentTime = 41.2;
      mockArtPlayerEventHandlers.get('video:timeupdate')?.();
    });
    expect(getHealthyCalls()).toBe(beforeTicks + 1);
    const afterTick1State = reduceMock.mock.results.at(-1)?.value.state;
    expect(afterTick1State.stallEpisodeActive).toBe(true);

    // Tick 2 (sustained progress >= 4s): MUST NOT be suppressed by an early
    // local stall-window reset; Session ends the Stall Episode cleanly.
    act(() => {
      jest.advanceTimersByTime(5_000);
      player.currentTime = 46.2;
      player.video.currentTime = 46.2;
      mockArtPlayerEventHandlers.get('video:timeupdate')?.();
    });
    expect(getHealthyCalls()).toBeGreaterThanOrEqual(beforeTicks + 2);
    const afterTick2State = reduceMock.mock.results.at(-1)?.value.state;
    expect(afterTick2State.stallEpisodeActive).toBe(false);
    expect(afterTick2State.recoveryStage).toBe('idle');
  });

  it('filters benign non-fatal HLS events so they never feed stallCandidate into R0-R1', async () => {
    const player = await mountAndReady();
    player.currentTime = 30;
    player.video.currentTime = 30;
    Object.assign(player.video, {
      buffered: { length: 1, start: () => 0, end: () => 45 },
    });

    const reduceMock = jest.mocked(reducePlaybackSession);
    reduceMock.mockClear();

    for (const details of [
      'bufferFullError',
      'bufferSeekOverHole',
      'bufferNudgeOnStall',
      'fragLoadError',
    ]) {
      act(() => {
        mockHlsErrorHandlers.at(-1)?.('error', {
          fatal: false,
          type: details === 'fragLoadError' ? 'networkError' : 'mediaError',
          details,
        });
      });
    }

    const runtimeEvidenceCalls = reduceMock.mock.calls.filter(
      ([, event]) => event.type === 'recovery.runtimeEvidence'
    );
    expect(runtimeEvidenceCalls).toHaveLength(0);
  });

  it('defers fatal prefetched fragment 404 while forward buffer >= 3s and executes R2 seek-before-startLoad on gap approach', async () => {
    const player = await mountAndReady();
    player.currentTime = 50;
    player.video.currentTime = 50;
    Object.assign(player.video, {
      buffered: { length: 1, start: () => 0, end: () => 60 },
    });
    const activeHls = player.video.hls as
      | (typeof mockCreatedHlsInstances)[number]
      | undefined;
    if (!activeHls) throw new Error('missing HLS instance');
    activeHls.startLoad.mockClear();

    // Prefetched future segment at t=60 fails fatal while 10s runway remains.
    act(() => {
      mockHlsErrorHandlers.at(-1)?.('error', {
        fatal: true,
        type: 'networkError',
        details: 'fragLoadError',
        frag: { start: 60, end: 64, duration: 4 },
      });
    });

    // Must NOT interrupt playback or call startLoad early.
    expect(activeHls.startLoad).not.toHaveBeenCalled();
    expect(player.video.currentTime).toBe(50);

    // Track ordering: video.currentTime assignment happens BEFORE microtask hls.startLoad(target).
    const order: string[] = [];
    let currentTimeVal = 59.2;
    Object.defineProperty(player.video, 'currentTime', {
      configurable: true,
      get: () => currentTimeVal,
      set: (v: number) => {
        order.push(`seek:${v}`);
        currentTimeVal = v;
      },
    });
    player.currentTime = 59.2;
    activeHls.startLoad.mockImplementation((pos?: number) => {
      order.push(`startLoad:${pos}`);
    });

    await act(async () => {
      mockArtPlayerEventHandlers.get('video:timeupdate')?.();
      jest.advanceTimersByTime(0);
      await Promise.resolve();
    });

    expect(order.length).toBeGreaterThanOrEqual(2);
    expect(order[0]).toMatch(/^seek:/);
    expect(order[1]).toMatch(/^startLoad:/);
    expect(order[0].slice(5)).toBe(order[1].slice(10));
  });

  it('breaks R2 seek deadlock via fragLoadPolicy-coupled 8.5s TTFB timeout (not premature 3.5s) and escalates to R3', async () => {
    const player = await mountAndReady();
    player.currentTime = 45;
    player.video.currentTime = 45;
    // Empty forward buffer so fatal fragLoadError enters single-segment R2 escape immediately.
    Object.assign(player.video, {
      buffered: { length: 1, start: () => 0, end: () => 45.5 },
    });

    // Single-segment fatal triggers silent R2 escape seek, which arms the 8.5s TTFB timeout.
    await act(async () => {
      mockHlsErrorHandlers.at(-1)?.('error', {
        fatal: true,
        type: 'networkError',
        details: 'fragLoadError',
      });
      await Promise.resolve();
    });
    expect(new URL(window.location.href).searchParams.get('source')).toBe(
      'primary'
    );

    // At 3.5s (old premature timeout), must STILL stay on primary waiting for TTFB.
    await act(async () => {
      jest.advanceTimersByTime(3_500);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(new URL(window.location.href).searchParams.get('source')).toBe(
      'primary'
    );

    // Advance remaining 5.0s (total 8.5s) with 0 bytes loaded: recovery.seekTimeout escalates to R3 -> backup!
    await act(async () => {
      jest.advanceTimersByTime(5_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(new URL(window.location.href).searchParams.get('source')).toBe(
      'backup'
    );
    expect(mockSessionFailedSourceKeys?.has('primary-1')).toBe(true);
  });

  it('extends R2 seek settle timeout up to 14s while active fragment bytes are streaming, and short-circuits immediately on fatal target error (D1-C)', async () => {
    const player = await mountAndReady();
    const activeHls = mockCreatedHlsInstances.at(-1) as unknown as {
      on: jest.Mock;
    };
    const fragLoadingHandler = activeHls?.on.mock.calls.find(
      ([ev]: [string]) => ev === 'fragLoading'
    )?.[1];
    const fragProgressHandler = activeHls?.on.mock.calls.find(
      ([ev]: [string]) => ev === 'fragLoadProgress'
    )?.[1];

    player.currentTime = 45;
    player.video.currentTime = 45;
    Object.assign(player.video, {
      buffered: { length: 1, start: () => 0, end: () => 45.5 },
    });

    await act(async () => {
      mockHlsErrorHandlers.at(-1)?.('error', {
        fatal: true,
        type: 'networkError',
        details: 'fragLoadError',
      });
      await Promise.resolve();
    });

    // Simulate slow TTFB (5s) then active byte streaming via FRAG_LOAD_PROGRESS.
    const activeFrag = {
      type: 'main',
      sn: 13,
      duration: 4,
      stats: { loaded: 0 },
    };
    act(() => {
      fragLoadingHandler?.('fragLoading', { frag: activeFrag });
      jest.advanceTimersByTime(5_000);
      activeFrag.stats.loaded = 64 * 1024;
      fragProgressHandler?.('fragLoadProgress', { frag: activeFrag });
    });

    // Crossing 8.5s while actively downloading bytes MUST NOT prematurely switch source!
    await act(async () => {
      jest.advanceTimersByTime(4_500); // total 9.5s
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(new URL(window.location.href).searchParams.get('source')).toBe(
      'primary'
    );

    // If the target segment suddenly emits a fatal 404 before 14s, short-circuit immediately to backup!
    await act(async () => {
      mockHlsErrorHandlers.at(-1)?.('error', {
        fatal: true,
        type: 'networkError',
        details: 'fragLoadError',
        response: { code: 404 },
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(new URL(window.location.href).searchParams.get('source')).toBe(
      'backup'
    );
  });

  it('isolates residual system <video>.seeking from user-seeking in Session mode and absorbs late seeked (D2)', async () => {
    const player = await mountAndReady();
    player.currentTime = 45;
    player.video.currentTime = 45;
    Object.assign(player.video, {
      buffered: { length: 1, start: () => 0, end: () => 45.5 },
    });

    // Start system R2 seek; native <video>.seeking becomes true.
    await act(async () => {
      mockHlsErrorHandlers.at(-1)?.('error', {
        fatal: true,
        type: 'networkError',
        details: 'fragLoadError',
      });
      await Promise.resolve();
    });
    Object.defineProperty(player.video, 'seeking', {
      value: true,
      configurable: true,
    });
    const emitVideoEvent = (name: string) => {
      const calls = (player.video.addEventListener as jest.Mock).mock.calls;
      for (const [evName, handler] of calls) {
        if (evName === name && typeof handler === 'function') {
          handler();
        }
      }
    };
    act(() => {
      emitVideoEvent('seeking');
    });

    // Clear systemSeekInFlight via R2 timeout while keeping source alive (mock backup fail or check reducer calls)
    const reduceMock = jest.mocked(reducePlaybackSession);
    reduceMock.mockClear();

    // Even while native video.seeking === true (system seek, NOT user drag),
    // non-fatal fragLoadTimeOut must NOT be ignored as user-seeking!
    await act(async () => {
      mockHlsErrorHandlers.at(-1)?.('error', {
        fatal: false,
        type: 'networkError',
        details: 'fragLoadTimeOut',
      });
      await Promise.resolve();
    });
    const evidenceCalls = reduceMock.mock.calls.filter(
      ([, ev]) => ev.type === 'recovery.runtimeEvidence'
    );
    expect(evidenceCalls.length).toBeGreaterThanOrEqual(1);
    expect(evidenceCalls[0][1]).toMatchObject({
      type: 'recovery.runtimeEvidence',
      evidence: expect.objectContaining({
        confirmedFault: false,
      }),
    });

    // Late `seeked` after system seek settles must NOT dispatch user.seekSettled.
    reduceMock.mockClear();
    Object.defineProperty(player.video, 'seeking', {
      value: false,
      configurable: true,
    });
    act(() => {
      emitVideoEvent('seeked');
    });
    expect(
      reduceMock.mock.calls.some(([, ev]) => ev.type === 'user.seekSettled')
    ).toBe(false);
  });

  it('uses single-variant empirical bitrate from FRAG_LOADED and prevents Exp 1B snap-back during active download (D3-D)', async () => {
    const player = await mountAndReady();
    const activeHls = mockCreatedHlsInstances.at(-1) as unknown as {
      on: jest.Mock;
      currentLevel?: number;
      levels?: Array<{ bitrate?: number }>;
    };
    // Single-variant m3u8 has bitrate = 0 (previously caused videoBitrateBps: null).
    activeHls.currentLevel = 0;
    activeHls.levels = [{ bitrate: 0 }];

    const fragLoadingHandler = activeHls.on.mock.calls.find(
      ([ev]) => ev === 'fragLoading'
    )?.[1];
    const fragProgressHandler = activeHls.on.mock.calls.find(
      ([ev]) => ev === 'fragLoadProgress'
    )?.[1];
    const fragLoadedHandler = activeHls.on.mock.calls.find(
      ([ev]) => ev === 'fragLoaded'
    )?.[1];

    // Feed 3 healthy 4s segments (~2.2 Mbps encoded, downloaded at ~5.5 Mbps end-to-end).
    for (let sn = 1; sn <= 3; sn++) {
      act(() => {
        fragLoadedHandler?.('fragLoaded', {
          frag: {
            type: 'main',
            sn,
            duration: 4,
            stats: {
              loaded: 1_100_000,
              loading: { start: 1000, first: 1300, end: 2600 },
            },
          },
        });
      });
    }

    // Playhead approaches empty buffer while next segment experiences slow 6.5s TTFB then streams bytes.
    player.currentTime = 50;
    player.video.currentTime = 50;
    Object.assign(player.video, {
      buffered: { length: 1, start: () => 0, end: () => 50.5 },
      readyState: 2,
    });

    const slowFrag = {
      type: 'main',
      sn: 14,
      duration: 4,
      stats: { loaded: 0 },
    };
    act(() => {
      fragLoadingHandler?.('fragLoading', { frag: slowFrag });
      const calls = (player.video.addEventListener as jest.Mock).mock.calls;
      for (const [evName, handler] of calls) {
        if (evName === 'waiting' && typeof handler === 'function') {
          handler();
        }
      }
    });

    // Advance 6.2s (past 6s STARVATION_SUSTAIN_MS while 0 bytes): Exp 1B defers using empirical bitrate!
    await act(async () => {
      jest.advanceTimersByTime(6_200);
      await Promise.resolve();
    });
    expect(new URL(window.location.href).searchParams.get('source')).toBe(
      'primary'
    );

    // At 6.5s, first byte arrives (activeFragZeroBytes flips false, activeFragInFlight stays true):
    // MUST NOT snap back to 6s and abort the active download at 7.5s!
    await act(async () => {
      slowFrag.stats.loaded = 128 * 1024;
      fragProgressHandler?.('fragLoadProgress', { frag: slowFrag });
      jest.advanceTimersByTime(1_500); // total 7.7s
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(new URL(window.location.href).searchParams.get('source')).toBe(
      'primary'
    );
  });

  it('does not pollute Bad Points on R1 soft waitingTimeout or nudge (Decision 3A)', async () => {
    const player = await mountAndReady();
    player.currentTime = 48;
    player.video.currentTime = 48;
    Object.assign(player.video, {
      buffered: { length: 1, start: () => 0, end: () => 50 },
      readyState: 2,
    });

    const reduceMock = jest.mocked(reducePlaybackSession);
    reduceMock.mockClear();

    // Trigger waiting -> 4s waitingTimeout -> R0 -> R1 nudge-playback.
    const emitVideoEvent = (name: string) => {
      const calls = (player.video.addEventListener as jest.Mock).mock.calls;
      for (const [evName, handler] of calls) {
        if (evName === name && typeof handler === 'function') {
          handler();
        }
      }
    };
    act(() => {
      emitVideoEvent('waiting');
    });
    await act(async () => {
      jest.advanceTimersByTime(4_200);
      await Promise.resolve();
    });
    await act(async () => {
      jest.advanceTimersByTime(3_000);
      await Promise.resolve();
    });

    const latestState = reduceMock.mock.results.at(-1)?.value?.state;
    expect(latestState?.badPoints ?? []).toEqual([]);
    expect(
      reduceMock.mock.calls.some(([, ev]) => ev.type === 'badPoints.remember')
    ).toBe(false);
  });

  it('allows confirmed user seek to preempt an in-flight 8.5s R2 seek and cancels the R2 timeout timer (ADR 0007/0009)', async () => {
    const player = await mountAndReady();
    player.currentTime = 45;
    player.video.currentTime = 45;
    Object.assign(player.video, {
      buffered: { length: 1, start: () => 0, end: () => 45.5 },
    });

    // Start in-flight R2 seek (8.5s TTFB timer armed).
    await act(async () => {
      mockHlsErrorHandlers.at(-1)?.('error', {
        fatal: true,
        type: 'networkError',
        details: 'fragLoadError',
      });
      await Promise.resolve();
    });

    // User presses ArrowRight (stamps pendingUserSeekGestureUntilRef) and seeks during R2!
    player.duration = 1200;
    const reduceMock = jest.mocked(reducePlaybackSession);
    reduceMock.mockClear();
    const emitVideoEvent = (name: string) => {
      const calls = (player.video.addEventListener as jest.Mock).mock.calls;
      for (const [evName, handler] of calls) {
        if (evName === name && typeof handler === 'function') {
          handler();
        }
      }
    };
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
      );
      jest.advanceTimersByTime(150);
      emitVideoEvent('seeking');
    });

    expect(
      reduceMock.mock.calls.some(
        ([, ev]) =>
          ev.type === 'user.seekStarted' && ev.confirmedUserGesture === true
      )
    ).toBe(true);

    // Advancing past 8.5s must NOT fire stale recovery.seekTimeout or auto-switch!
    await act(async () => {
      jest.advanceTimersByTime(10_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(new URL(window.location.href).searchParams.get('source')).toBe(
      'primary'
    );
  });

  it('clears stale activeFrag on fragLoadError so R2 timeout does not falsely extend to 14s', async () => {
    const player = await mountAndReady();
    const activeHls = mockCreatedHlsInstances.at(-1) as unknown as {
      on: jest.Mock;
    };
    const fragLoadingHandler = activeHls?.on.mock.calls.find(
      ([ev]: [string]) => ev === 'fragLoading'
    )?.[1];

    player.currentTime = 45;
    player.video.currentTime = 45;
    Object.assign(player.video, {
      buffered: { length: 1, start: () => 0, end: () => 45.5 },
    });

    // Start R2 seek, load partial bytes, then non-fatal fragLoadError aborts the fragment.
    await act(async () => {
      mockHlsErrorHandlers.at(-1)?.('error', {
        fatal: true,
        type: 'networkError',
        details: 'fragLoadError',
      });
      await Promise.resolve();
    });
    const staleFrag = {
      type: 'main',
      sn: 13,
      duration: 4,
      stats: { loaded: 64 * 1024 },
    };
    act(() => {
      fragLoadingHandler?.('fragLoading', { frag: staleFrag });
      mockHlsErrorHandlers.at(-1)?.('error', {
        fatal: false,
        type: 'networkError',
        details: 'fragLoadError',
        frag: staleFrag,
      });
    });

    // Because staleFrag was cleared on error, R2 seek MUST time out at 8.5s (not 14s)!
    await act(async () => {
      jest.advanceTimersByTime(8_600);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(new URL(window.location.href).searchParams.get('source')).toBe(
      'backup'
    );
  });

  it('explicitly drives video.play() after Pause -> Episode Switch (ADR 0009) and Pause -> Manual Source Switch (Decision 3A)', async () => {
    const player = await mountAndReady();
    player.currentTime = 60;
    player.video.currentTime = 60;

    // Pause first.
    player.video.paused = true;
    act(() => mockArtPlayerEventHandlers.get('video:pause')?.());
    player.video.play.mockClear();

    // Pause -> Manual Source Switch.
    await act(async () => {
      await mockSourceChangeHandler?.('backup', '2', '核心集成测试');
      await Promise.resolve();
    });
    // Direct HLS switch passes startPosition directly (no 0:00 flash).
    expect(
      mockCreatedHlsInstances.at(-1)?.config.startPosition
    ).toBeGreaterThan(50);
    act(() => mockArtPlayerEventHandlers.get('video:canplay')?.());
    expect(player.video.play).toHaveBeenCalled();

    // Pause again -> Episode Switch.
    player.video.paused = true;
    act(() => mockArtPlayerEventHandlers.get('video:pause')?.());
    player.video.play.mockClear();

    await act(async () => {
      mockEpisodeChangeHandler?.(2);
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => mockArtPlayerEventHandlers.get('video:canplay')?.());
    expect(player.video.play).toHaveBeenCalled();
  });

  it('disposes a detached ArtPlayer instance before creating a replacement player', async () => {
    const firstPlayer = (await mountAndReady()) as unknown as {
      destroy: jest.Mock;
      template: { $player: HTMLElement };
    };
    // Simulate container detachment so isArtPlayerBoundToContainer returns false.
    firstPlayer.template.$player.remove();

    await act(async () => {
      await mockSourceChangeHandler?.('backup', '2', '核心集成测试');
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(firstPlayer.destroy).toHaveBeenCalledTimes(1);
  });

  it('guards CustomHlsJsLoader onSuccess against stale source/attempt manifest responses', async () => {
    await mountAndReady();
    const firstHls = mockCreatedHlsInstances.at(-1);
    const FirstLoaderClass = firstHls?.config.loader;
    if (!FirstLoaderClass) throw new Error('expected CustomHlsJsLoader');

    // Instantiate loader for Source A (primary-1) and capture its wrapped onSuccess.
    const loader = new FirstLoaderClass({});
    const origOnSuccess = jest.fn();
    const callbacks: {
      onSuccess?: (
        response: { data: string; url: string },
        stats: Record<string, unknown>,
        context: Record<string, unknown>
      ) => void;
    } = { onSuccess: origOnSuccess };
    loader.load(
      { type: 'level', url: 'https://primary.example/ep1.m3u8' },
      {},
      callbacks
    );
    const capturedOnSuccess = callbacks.onSuccess;

    // Switch to Source B (backup-2).
    await act(async () => {
      await mockSourceChangeHandler?.('backup', '2', '核心集成测试');
      await Promise.resolve();
    });

    const getAdSkipConfigMock = jest.mocked(
      jest.requireMock<typeof import('@/lib/db.client')>('@/lib/db.client')
        .getAdSkipConfig
    );
    getAdSkipConfigMock.mockClear();

    // Late manifest response from Source A arrives with ad discontinuities.
    act(() => {
      capturedOnSuccess?.(
        {
          url: 'https://primary.example/ep1.m3u8',
          data: [
            '#EXTM3U',
            '#EXT-X-VERSION:3',
            '#EXT-X-TARGETDURATION:6',
            '#EXTINF:5.0,',
            'main0.ts',
            '#EXT-X-DISCONTINUITY',
            '#EXTINF:5.0,',
            'https://ad.cdn.example/ad0.ts',
            '#EXTINF:5.0,',
            'https://ad.cdn.example/ad1.ts',
            '#EXT-X-DISCONTINUITY',
            '#EXTINF:5.0,',
            'main1.ts',
          ].join('\n'),
        },
        {},
        { type: 'level', url: 'https://primary.example/ep1.m3u8' }
      );
    });

    // Stale Source A callback must NOT trigger ad-skip config load for Source B.
    expect(getAdSkipConfigMock).not.toHaveBeenCalled();
    expect(origOnSuccess).toHaveBeenCalledTimes(1);
  });

  it('preempts background probes via PlaybackProbeCoordinator during critical windows and resumes after', async () => {
    await mountAndReady();
    const coordinator = mockProbeCoordinator;
    if (!coordinator) throw new Error('expected probeCoordinator');

    // Clear startup window so background probe can start.
    coordinator.clearCriticalWindow();
    const abortedSignals: boolean[] = [];
    let runs = 0;
    const probePromise = coordinator.scheduleBackground(
      ({ signal }) =>
        new Promise<string>((resolve, reject) => {
          runs += 1;
          if (runs === 1) {
            signal.addEventListener('abort', () => {
              abortedSignals.push(true);
              reject(new Error('aborted'));
            });
            return;
          }
          resolve('completed-after-window');
        }),
      { id: 'test-bg-probe', requeueOnPreempt: true }
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(runs).toBe(1);

    // Entering switching critical window aborts the running background probe.
    const leave = coordinator.enterCriticalWindow('switching');
    expect(abortedSignals).toEqual([true]);

    // Leaving critical window automatically resumes the requeued probe.
    leave();
    await expect(probePromise).resolves.toBe('completed-after-window');
    expect(runs).toBe(2);
  });

  it('shows actionable missing-episode prompt instead of silently jumping to Episode 1 (Decision 5A)', async () => {
    await mountAndReady();
    await act(async () => {
      mockEpisodeChangeHandler?.(3);
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => mockArtPlayerEventHandlers.get('video:canplay')?.());

    // Manually attempt to switch to shortSource (only has Episode 1) while on Episode 3.
    let switched = true;
    await act(async () => {
      switched = Boolean(
        await mockSourceChangeHandler?.('short', '3', '核心集成测试')
      );
    });

    expect(switched).toBe(false);
    expect(
      screen.getByRole('dialog', { name: '所选线路缺少当前集' })
    ).toBeVisible();
    expect(
      screen.getByRole('button', { name: '切换其他含第 3 集的线路' })
    ).toBeVisible();
    expect(screen.getByRole('button', { name: '重选集数' })).toBeVisible();
    expect(screen.getByRole('button', { name: '从第 1 集播放' })).toBeVisible();
    // Stayed on Episode 3, did NOT silently jump to Episode 1.
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-episode',
      '3'
    );
  });

  it('resumes hls.startLoad on user seek after a deferred fatal prefetch 404 stopped loading', async () => {
    const player = await mountAndReady();
    const hls = mockCreatedHlsInstances.at(-1);
    const errorHandler = mockHlsErrorHandlers.at(-1);
    const video = player.video;
    if (!hls || !errorHandler || !video) {
      throw new Error('expected active hls, error handler, and video');
    }

    // Playhead at 60s with healthy forward buffer up to 98.88s.
    player.currentTime = 60;
    video.currentTime = 60;
    Object.defineProperty(video, 'buffered', {
      configurable: true,
      value: {
        length: 1,
        start: () => 0.06,
        end: () => 98.88,
      },
    });
    Object.defineProperty(video, 'readyState', {
      configurable: true,
      value: 4,
    });
    hls.startLoad.mockClear();

    // Fatal prefetch fragLoadError at 98.88s: deferred because forwardBuffer >= 3s.
    act(() => {
      errorHandler('hlsError', {
        type: 'networkError',
        details: 'fragLoadError',
        fatal: true,
        frag: { start: 98.88, end: 102.88, duration: 4 },
      });
    });

    // Must not prematurely startLoad or switch source while forward buffer is healthy.
    expect(hls.startLoad).not.toHaveBeenCalled();

    // User manually seeks past the deferred gap to 120s.
    await act(async () => {
      player.currentTime = 120;
      video.currentTime = 120;
      const seekingListeners = (
        player.video.addEventListener as jest.Mock
      ).mock.calls.filter(([eventName]) => eventName === 'seeking');
      seekingListeners.forEach(([, listener]) => listener());
      await Promise.resolve();
      await Promise.resolve();
    });

    // Loader must wake up at the new seek target instead of staying STOPPED.
    expect(hls.startLoad).toHaveBeenCalledWith(120);
  });

  it('clears deferred prefetch fragEnd + 0.5s on R2 escape when approaching the gap early', async () => {
    const player = await mountAndReady();
    const hls = mockCreatedHlsInstances.at(-1);
    const errorHandler = mockHlsErrorHandlers.at(-1);
    const video = player.video;
    if (!hls || !errorHandler || !video) {
      throw new Error('expected active hls, error handler, and video');
    }

    player.duration = 3297.56;
    video.duration = 3297.56;
    player.currentTime = 1012;
    video.currentTime = 1012;
    Object.defineProperty(video, 'buffered', {
      configurable: true,
      value: {
        length: 1,
        start: () => 988.54,
        end: () => 1021.38,
      },
    });
    Object.defineProperty(video, 'readyState', {
      configurable: true,
      value: 4,
    });
    hls.startLoad.mockClear();

    // Defer fatal prefetch 404 for fragment [1021.46, 1024.78] while 9.38s healthy runway remains.
    act(() => {
      errorHandler('hlsError', {
        type: 'networkError',
        details: 'fragLoadError',
        fatal: true,
        frag: { start: 1021.46, end: 1024.78, duration: 3.32 },
      });
    });
    expect(hls.startLoad).not.toHaveBeenCalled();

    // Advance playhead to 1020.5s (0.96s before fragStart) and fire video:timeupdate.
    await act(async () => {
      player.currentTime = 1020.5;
      video.currentTime = 1020.5;
      mockArtPlayerEventHandlers.get('video:timeupdate')?.();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Must jump cleanly past fragEnd (1024.78 + 0.5 = 1025.28) rather than
    // landing inside the broken fragment around 1024.45.
    expect(video.currentTime).toBeGreaterThanOrEqual(1025.28);
    expect(hls.startLoad).toHaveBeenCalledWith(expect.any(Number));
    const startLoadTarget = hls.startLoad.mock.calls.at(-1)?.[0] as number;
    expect(startLoadTarget).toBeGreaterThanOrEqual(1025.28);
  });

  it('holds the first post-selection source-preference batch until startup clears on fast-path prefer=true', async () => {
    const manySources = Array.from({ length: 8 }, (_, index) =>
      createSource({
        source: `src${index}`,
        id: String(index + 1),
        title: '核心集成测试',
        source_name: `线路${index}`,
        episodes: [`https://s${index}.example/ep1.m3u8`],
      })
    );
    mockSearchParams = new URLSearchParams(
      'title=%E6%A0%B8%E5%BF%83%E9%9B%86%E6%88%90%E6%B5%8B%E8%AF%95&prefer=true'
    );
    const preferenceCalls: Array<Record<string, unknown>> = [];
    const baseFetch = global.fetch as jest.Mock;
    global.fetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input.toString();
        if (url.startsWith('/api/search')) {
          return {
            ok: true,
            json: async () => ({ results: manySources }),
          } as Response;
        }
        if (url.startsWith('/api/source-preference')) {
          const parsed =
            init && typeof init.body === 'string'
              ? (JSON.parse(init.body) as Record<string, unknown>)
              : {};
          preferenceCalls.push(parsed);
          return {
            ok: true,
            json: async () => ({
              orderedSourceKeys: ['src0-1'],
              results: [
                {
                  sourceKey: 'src0-1',
                  kind: 'direct',
                  rankScore: 98,
                },
              ],
              generatedAt: Date.now(),
              rankingSource: 'd1',
              confidence: 'medium',
            }),
          } as Response;
        }
        return baseFetch(input, init);
      }
    );

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Batch 0 confirmed src0-1 fast; batch 1 must NOT leak through the handoff
    // gap while startup critical window is still active (before first frame).
    expect(preferenceCalls).toHaveLength(1);
    expect(preferenceCalls[0]?.startupProbe).toBe(true);
    expect(mockProbeCoordinator?.isCriticalWindowActive('startup')).toBe(true);

    // Once first-frame readiness clears startup automatically, batch 1 resumes cleanly.
    await act(async () => {
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockProbeCoordinator?.isCriticalWindowActive('startup')).toBe(false);
    expect(preferenceCalls).toHaveLength(2);
  });
});

describe('PlayPage Phase 2 tiered search and next-episode prewarm integrations', () => {
  const mockedGetPlayRecordsForContent =
    getPlayRecordsForContent as jest.MockedFunction<
      typeof getPlayRecordsForContent
    >;
  const mockedGetAdSkipConfig = jest.requireMock('@/lib/db.client')
    .getAdSkipConfig as jest.Mock;
  const mockedSavePlayRecordKeys = jest.requireMock('@/lib/db.client')
    .savePlayRecordKeys as jest.Mock;

  const masterPlaylistText = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=854x480',
    '480p/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1280x720',
    '720p/index.m3u8',
  ].join('\n');

  const mediaPlaylistText = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:6',
    '#EXT-X-KEY:METHOD=AES-128,URI="enc.key"',
    '#EXTINF:6.0,',
    'seg0.ts',
    '#EXTINF:6.0,',
    'seg1.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');

  const keyBytes = new Uint8Array(16).fill(0xab).buffer;
  const seg0Bytes = new Uint8Array(2048).fill(0xcd).buffer;

  function makeNdjsonResponse(
    events: Array<Record<string, unknown>>
  ): Response {
    const payload = events.map((e) => JSON.stringify(e)).join('\n') + '\n';
    return {
      ok: true,
      status: 200,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'content-type' ? 'application/x-ndjson' : null,
      },
      text: async () => payload,
      json: async () => JSON.parse(payload),
    } as unknown as Response;
  }

  function makeTextResponse(text: string, url: string): Response {
    return {
      ok: true,
      status: 200,
      url,
      headers: { get: () => null },
      text: async () => text,
    } as unknown as Response;
  }

  function makeBinaryResponse(buffer: ArrayBuffer, url: string): Response {
    return {
      ok: true,
      status: 200,
      url,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'content-length'
            ? String(buffer.byteLength)
            : null,
      },
      arrayBuffer: async () => buffer.slice(0),
    } as unknown as Response;
  }

  function setVideoBufferedRange(
    video: Record<string, unknown>,
    start: number,
    end: number
  ) {
    Object.defineProperty(video, 'buffered', {
      configurable: true,
      value: {
        length: 1,
        start: () => start,
        end: () => end,
      },
    });
  }

  function setNavigatorConnection(
    connection:
      | { saveData?: boolean; type?: string; effectiveType?: string }
      | undefined
  ) {
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: connection,
    });
  }

  async function flushMicrotasks(rounds = 8) {
    for (let i = 0; i < rounds; i += 1) {
      await Promise.resolve();
    }
  }

  function getVideoDomListener(
    video: { addEventListener?: jest.Mock },
    eventName: string
  ): (() => void) | undefined {
    const calls = video.addEventListener?.mock.calls ?? [];
    for (let i = calls.length - 1; i >= 0; i -= 1) {
      if (calls[i][0] === eventName) {
        return calls[i][1] as () => void;
      }
    }
    return undefined;
  }

  function requirePlayer() {
    if (!mockArtPlayerInstance) {
      throw new Error('Expected mockArtPlayerInstance');
    }
    return mockArtPlayerInstance;
  }

  function requireLatestHls() {
    const hls = mockCreatedHlsInstances.at(-1);
    if (!hls) {
      throw new Error('Expected mock Hls instance');
    }
    return hls;
  }

  async function loadViaCustomLoader(
    hlsInstance: (typeof mockCreatedHlsInstances)[number],
    context: Record<string, unknown>
  ): Promise<{
    servedByPrewarm: boolean;
    response?: { data: string | ArrayBuffer; url: string };
    stats?: Record<string, unknown>;
  }> {
    const LoaderClass = hlsInstance.config.loader;
    if (!LoaderClass) {
      throw new Error('Expected CustomHlsJsLoader on hls.config.loader');
    }
    const baseCallsBefore = mockBaseHlsLoaderLoad.mock.calls.length;
    const loader = new LoaderClass(hlsInstance.config);
    let resolvedResponse:
      | { data: string | ArrayBuffer; url: string }
      | undefined;
    let resolvedStats: Record<string, unknown> | undefined;
    loader.load(
      context,
      {},
      {
        onSuccess: (response, stats) => {
          resolvedResponse = response;
          resolvedStats = stats;
        },
      }
    );
    jest.runAllTicks();
    await flushMicrotasks(4);
    const fellBackToNetwork =
      mockBaseHlsLoaderLoad.mock.calls.length > baseCallsBefore;
    return {
      servedByPrewarm: !fellBackToNetwork && resolvedResponse !== undefined,
      response: resolvedResponse,
      stats: resolvedStats,
    };
  }

  beforeEach(() => {
    jest.useFakeTimers();
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem('enableOptimization', 'false');
    mockHlsSupported = true;
    mockAutoFireManifestParsed = false;
    mockUseRealArtPlayer = false;
    mockUseRealMediaAdapter = false;
    mockDefaultPlayerDuration = 240;
    mockManifestParsedHandlers.length = 0;
    mockHlsErrorHandlers.length = 0;
    mockCreatedHlsInstances.length = 0;
    mockArtPlayerInstance = undefined;
    mockArtPlayerEventHandlers.clear();
    mockArtPlayerEventHandlerLists.clear();
    mockSourceChangeHandler = undefined;
    mockEpisodeChangeHandler = undefined;
    mockProbeCoordinator = undefined;
    mockBaseHlsLoaderLoad.mockReset();
    mockedGetAdSkipConfig.mockReset();
    mockedGetAdSkipConfig.mockResolvedValue(null);
    mockedSavePlayRecordKeys.mockReset();
    mockedSavePlayRecordKeys.mockResolvedValue(undefined);
    mockedGetPlayRecordsForContent.mockReset();
    mockedGetPlayRecordsForContent.mockResolvedValue({});
    setNavigatorConnection(undefined);
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
  });

  afterEach(() => {
    setNavigatorConnection(undefined);
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    mockHlsSupported = false;
    mockAutoFireManifestParsed = true;
    mockDefaultPlayerDuration = 120;
    window.localStorage.clear();
    window.sessionStorage.clear();
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it('commits immediately on Tier-1 fast sites, gates Tier-2 behind startup, merges late Tier-2 silently without interrupting playback, and makes late sources available for R3 recovery', async () => {
    const fastSource = createSource({
      source: 'fast',
      id: '1',
      title: '阶段二测试',
      source_name: '极速线路',
      episodes: [
        'https://fast.example/ep1.m3u8',
        'https://fast.example/ep2.m3u8',
      ],
    });
    const slowSource1 = createSource({
      source: 'slow1',
      id: '2',
      title: '阶段二测试',
      source_name: '慢速线路一',
      episodes: [
        'https://slow1.example/ep1.m3u8',
        'https://slow1.example/ep2.m3u8',
      ],
    });
    const slowSource2 = createSource({
      source: 'slow2',
      id: '3',
      title: '阶段二测试',
      source_name: '慢速线路二',
      episodes: [
        'https://slow2.example/ep1.m3u8',
        'https://slow2.example/ep2.m3u8',
      ],
    });

    mockSearchParams = new URLSearchParams(
      'title=%E9%98%B6%E6%AE%B5%E4%BA%8C%E6%B5%8B%E8%AF%95&prefer=true'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    const requestedUrls: string[] = [];
    let resolveTier2!: (resp: Response) => void;
    const tier2Promise = new Promise<Response>((resolve) => {
      resolveTier2 = resolve;
    });

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      requestedUrls.push(url);
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.includes('/api/search/tiered') && url.includes('tier=1')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            results: [fastSource],
            tier1SiteKeys: ['fast'],
            remainingSiteKeys: ['slow1', 'slow2'],
            tier2ChunkSize: 15,
            totalSites: 3,
            timedOut: false,
            cacheStatus: 'miss',
          }),
        } as Response;
      }
      if (url.includes('/api/search/tiered') && url.includes('tier=2')) {
        return tier2Promise;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    await act(async () => {
      await flushMicrotasks();
    });

    // Tier-1 committed immediately and mounted fastSource.
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-source',
      'fast'
    );
    expect(screen.getByTestId('episode-selector-sources')).toHaveTextContent(
      '极速线路'
    );
    const initialHlsCount = mockCreatedHlsInstances.length;
    expect(initialHlsCount).toBe(1);
    expect(mockCreatedHlsInstances[0].loadSource).toHaveBeenCalledWith(
      'https://fast.example/ep1.m3u8'
    );

    // Tier-2 must NOT fire while startup critical window is still active.
    expect(mockProbeCoordinator?.isCriticalWindowActive('startup')).toBe(true);
    expect(requestedUrls.some((u) => u.includes('tier=2'))).toBe(false);

    // Complete startup readiness so startup critical window clears.
    await act(async () => {
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      await flushMicrotasks();
    });

    expect(mockProbeCoordinator?.isCriticalWindowActive('startup')).toBe(false);
    expect(requestedUrls.some((u) => u.includes('tier=2'))).toBe(true);

    // Deliver late Tier-2 NDJSON batch after committed=true.
    await act(async () => {
      resolveTier2(
        makeNdjsonResponse([
          { type: 'batch', siteKeys: ['slow1'], results: [slowSource1] },
          { type: 'batch', siteKeys: ['slow2'], results: [slowSource2] },
          {
            type: 'done',
            completedSiteKeys: ['slow1', 'slow2'],
            totalResults: 2,
          },
        ])
      );
      await flushMicrotasks();
    });

    // Silent late merge: sources appended, active source/episode/HLS untouched,
    // and episodes[] ordinals unmutated (ADR 0009).
    expect(screen.getByTestId('episode-selector-sources')).toHaveTextContent(
      '极速线路,慢速线路一,慢速线路二'
    );
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-source',
      'fast'
    );
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-episode',
      '1'
    );
    expect(mockCreatedHlsInstances).toHaveLength(initialHlsCount);
    expect(slowSource1.episodes).toEqual([
      'https://slow1.example/ep1.m3u8',
      'https://slow1.example/ep2.m3u8',
    ]);

    // Trigger fatal HLS errors on fastSource to force R3 auto-recovery into late Tier-2 pool.
    await act(async () => {
      const errorHandler = mockHlsErrorHandlers.at(-1);
      for (let i = 0; i < 4; i += 1) {
        errorHandler?.('error', {
          fatal: true,
          type: 'networkError',
          details: 'manifestLoadError',
        });
        jest.advanceTimersByTime(1000);
        await flushMicrotasks();
      }
    });

    // Late-merged slowSource1 enters the R3 auto-recovery pool and takes over cleanly.
    await waitFor(() => {
      expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
        'data-source',
        'slow1'
      );
    });
    expect(mockCreatedHlsInstances.at(-1)?.loadSource).toHaveBeenCalledWith(
      'https://slow1.example/ep1.m3u8'
    );
  });

  it.each(['tier1-empty', 'missing-requested-episode'] as const)(
    'falls through immediately to urgent Tier-2 NDJSON streaming without stalling behind startup (%s)',
    async (mode) => {
      const shortTier1 = createSource({
        source: 'fast',
        id: '1',
        title: '冷门影片',
        source_name: '缺集快线',
        episodes: [
          'https://fast.example/ep1.m3u8',
          'https://fast.example/ep2.m3u8',
        ],
      });
      const fullTier2 = createSource({
        source: 'slowfull',
        id: '9',
        title: '冷门影片',
        source_name: '全集慢线',
        episodes: [
          'https://slowfull.example/ep1.m3u8',
          'https://slowfull.example/ep2.m3u8',
          'https://slowfull.example/ep3.m3u8',
        ],
      });

      mockSearchParams = new URLSearchParams(
        mode === 'missing-requested-episode'
          ? 'title=%E5%86%B7%E9%97%A8%E5%BD%B1%E7%89%87&episode=3&prefer=true'
          : 'title=%E5%86%B7%E9%97%A8%E5%BD%B1%E7%89%87&prefer=true'
      );
      window.history.replaceState(
        {},
        '',
        `/play?${mockSearchParams.toString()}`
      );

      const requestedUrls: string[] = [];
      global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = input.toString();
        requestedUrls.push(url);
        if (url.startsWith('/api/playback-debug')) {
          return {
            ok: true,
            json: async () => ({ enabled: false }),
          } as Response;
        }
        if (url.includes('/api/search/tiered') && url.includes('tier=1')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              results: mode === 'tier1-empty' ? [] : [shortTier1],
              tier1SiteKeys: ['fast'],
              remainingSiteKeys: ['slowfull'],
              tier2ChunkSize: 15,
              totalSites: 2,
              timedOut: false,
              cacheStatus: 'miss',
            }),
          } as Response;
        }
        if (url.includes('/api/search/tiered') && url.includes('tier=2')) {
          return makeNdjsonResponse([
            { type: 'batch', siteKeys: ['slowfull'], results: [fullTier2] },
            { type: 'done', completedSiteKeys: ['slowfull'], totalResults: 1 },
          ]);
        }
        return { ok: true, json: async () => ({}) } as Response;
      });

      render(<PlayPage />);
      await screen.findByTestId('episode-selector-sources');
      await act(async () => {
        await flushMicrotasks();
      });

      // Tier-2 fired urgently without waiting for startup critical window to clear.
      expect(requestedUrls.some((u) => u.includes('tier=2'))).toBe(true);
      expect(screen.getByTestId('episode-selector-sources')).toHaveTextContent(
        '全集慢线'
      );
      expect(mockCreatedHlsInstances.at(-1)?.loadSource).toHaveBeenCalledWith(
        mode === 'missing-requested-episode'
          ? 'https://slowfull.example/ep3.m3u8'
          : 'https://slowfull.example/ep1.m3u8'
      );
    }
  );

  it('gracefully falls back to legacy /api/search when /api/search/tiered returns HTTP 404', async () => {
    const legacySource = createSource({
      source: 'legacy',
      id: '10',
      title: '降级测试',
      source_name: '兼容线路',
      episodes: ['https://legacy.example/ep1.m3u8'],
    });
    mockSearchParams = new URLSearchParams(
      'title=%E9%99%8D%E7%BA%A7%E6%B5%8B%E8%AF%95&prefer=true'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    const requestedUrls: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      requestedUrls.push(url);
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/search/tiered')) {
        return { ok: false, status: 404, json: async () => ({}) } as Response;
      }
      if (url.startsWith('/api/search?')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ results: [legacySource] }),
        } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    expect(requestedUrls.some((u) => u.startsWith('/api/search/tiered'))).toBe(
      true
    );
    expect(requestedUrls.some((u) => u.startsWith('/api/search?'))).toBe(true);
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-source',
      'legacy'
    );
  });

  it('prewarms Ep 2 L2a assets with zero QoE/history pollution, switches immediately at 0ms on video:ended without waiting on playrecords save, preserves ABR estimate, serves manifest/key/seg0 with back-dated stats, and avoids duplicate ad-skip lookup', async () => {
    const seriesSource = createSource({
      source: 'lineA',
      id: '100',
      title: '连播剧集',
      source_name: '主线A',
      episodes: [
        'https://cdn.example/ep1/master.m3u8',
        'https://cdn.example/ep2/master.m3u8',
        'https://cdn.example/ep3/master.m3u8',
      ],
    });

    mockSearchParams = new URLSearchParams(
      'source=lineA&id=100&title=%E8%BF%9E%E6%92%AD%E5%89%A7%E9%9B%86'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    let resolvePlayRecordSave!: () => void;
    const pendingSavePromise = new Promise<void>((resolve) => {
      resolvePlayRecordSave = resolve;
    });
    mockedSavePlayRecordKeys.mockImplementation(() => pendingSavePromise);

    const ep2AdSkipConfig = {
      source: 'lineA',
      id: '100',
      episodeIndex: 1,
      windows: [
        {
          startTimeSeconds: 0,
          endTimeSeconds: 18,
          source: 'manual',
          trustTier: 'confirmed',
          confirmCount: 3,
          undoCount: 0,
        },
      ],
      updated_at: Date.now(),
    };
    mockedGetAdSkipConfig.mockImplementation(
      async (_src: string, _id: string, epIdx: number) =>
        epIdx === 1 ? ep2AdSkipConfig : null
    );

    const feedbackCalls: string[] = [];
    const qualityCalls: string[] = [];
    const prewarmFetchedUrls: string[] = [];

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return { ok: true, json: async () => seriesSource } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: [seriesSource] }),
        } as Response;
      }
      if (url.startsWith('/api/source-feedback')) {
        feedbackCalls.push(url);
        return { ok: true, json: async () => ({}) } as Response;
      }
      if (url.startsWith('/api/playback-quality')) {
        qualityCalls.push(url);
        return { ok: true, json: async () => ({}) } as Response;
      }
      if (url === 'https://cdn.example/ep2/master.m3u8') {
        prewarmFetchedUrls.push(url);
        return makeTextResponse(masterPlaylistText, url);
      }
      if (url === 'https://cdn.example/ep2/720p/index.m3u8') {
        prewarmFetchedUrls.push(url);
        return makeTextResponse(mediaPlaylistText, url);
      }
      if (url === 'https://cdn.example/ep2/720p/enc.key') {
        prewarmFetchedUrls.push(url);
        return makeBinaryResponse(keyBytes, url);
      }
      if (url === 'https://cdn.example/ep2/720p/seg0.ts') {
        prewarmFetchedUrls.push(url);
        return makeBinaryResponse(seg0Bytes, url);
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    await act(async () => {
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
      await flushMicrotasks();
    });

    const player = requirePlayer();
    const ep1Hls = requireLatestHls();
    ep1Hls.bandwidthEstimate = 4_200_000;

    const qualityCallsBeforePrewarm = qualityCalls.length;
    const feedbackCallsBeforePrewarm = feedbackCalls.length;
    const adSkipCallsBeforePrewarm = mockedGetAdSkipConfig.mock.calls.length;

    // Enter <= 25s prewarm window with >= 12s forward buffer.
    player.currentTime = 222;
    player.duration = 240;
    player.video.currentTime = 222;
    player.video.duration = 240;
    player.video.paused = false;
    setVideoBufferedRange(player.video, 0, 240);

    await act(async () => {
      mockArtPlayerEventHandlers.get('video:timeupdate')?.();
      await flushMicrotasks(12);
    });

    // Prewarm fetched Ep 2 master + 720p level (matching 4.2Mbps estimate!) + key + seg0.
    expect(prewarmFetchedUrls).toEqual([
      'https://cdn.example/ep2/master.m3u8',
      'https://cdn.example/ep2/720p/index.m3u8',
      'https://cdn.example/ep2/720p/enc.key',
      'https://cdn.example/ep2/720p/seg0.ts',
    ]);
    // Prewarm fetched Ep 2 ad-skip config once, with ZERO Ep 2 history / QoE / feedback pollution.
    expect(mockedGetAdSkipConfig.mock.calls.length).toBe(
      adSkipCallsBeforePrewarm + 1
    );
    expect(mockedGetAdSkipConfig).toHaveBeenLastCalledWith('lineA', '100', 1);
    const ep2HistoryCallsDuringPrewarm =
      mockedSavePlayRecordKeys.mock.calls.filter(
        ([, record]) => (record as { index?: number })?.index === 2
      );
    expect(ep2HistoryCallsDuringPrewarm).toHaveLength(0);
    expect(qualityCalls.length).toBe(qualityCallsBeforePrewarm);
    expect(feedbackCalls.length).toBe(feedbackCallsBeforePrewarm);

    mockedSavePlayRecordKeys.mockClear();
    const adSkipCallsBeforeEnded = mockedGetAdSkipConfig.mock.calls.length;

    // Fire video:ended -> must advance immediately (0ms timer!) without waiting on playrecords POST.
    player.currentTime = 240;
    player.video.currentTime = 240;
    await act(async () => {
      mockArtPlayerEventHandlers.get('video:ended')?.();
      await flushMicrotasks(6);
    });

    // 1. Sealed Ep 1 progress once non-blocking (save promise is still unresolved!).
    expect(mockedSavePlayRecordKeys).toHaveBeenCalledTimes(1);
    expect(mockedSavePlayRecordKeys.mock.calls[0][1]).toMatchObject({
      index: 1,
      play_time: 240,
      total_time: 240,
    });

    // 2. Immediately switched to Ep 2 at 0ms (no jest.advanceTimersByTime(1000) needed!).
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-episode',
      '2'
    );
    expect(new URLSearchParams(window.location.search).get('episode')).toBe(
      '2'
    );
    const ep2Hls = requireLatestHls();
    expect(ep2Hls.loadSource).toHaveBeenCalledWith(
      'https://cdn.example/ep2/master.m3u8'
    );
    // ABR continuity preserved across same-source switch.
    expect(ep2Hls.config.abrEwmaDefaultEstimate).toBe(4_200_000);

    // 3. Zero ghost history for Ep 2 before Ep 2 reaches canplay/ready!
    await act(async () => {
      mockArtPlayerEventHandlers.get('video:timeupdate')?.();
      mockArtPlayerEventHandlers.get('pause')?.();
      await flushMicrotasks();
    });
    expect(mockedSavePlayRecordKeys).toHaveBeenCalledTimes(1);

    // 4. CustomHlsJsLoader serves master, level, key, and seg0 from prewarm with back-dated stats.
    const masterLoad = await loadViaCustomLoader(ep2Hls, {
      type: 'manifest',
      url: 'https://cdn.example/ep2/master.m3u8',
      responseType: 'text',
    });
    expect(masterLoad.servedByPrewarm).toBe(true);
    expect(masterLoad.response?.data).toBe(masterPlaylistText);

    const levelLoad = await loadViaCustomLoader(ep2Hls, {
      type: 'level',
      url: 'https://cdn.example/ep2/720p/index.m3u8',
      responseType: 'text',
    });
    expect(levelLoad.servedByPrewarm).toBe(true);
    expect(levelLoad.response?.data).toBe(mediaPlaylistText);

    const keyLoad = await loadViaCustomLoader(ep2Hls, {
      type: 'key',
      url: 'https://cdn.example/ep2/720p/enc.key',
      responseType: 'arraybuffer',
    });
    expect(keyLoad.servedByPrewarm).toBe(true);
    expect((keyLoad.response?.data as ArrayBuffer).byteLength).toBe(16);

    const seg0Load = await loadViaCustomLoader(ep2Hls, {
      type: 'fragment',
      url: 'https://cdn.example/ep2/720p/seg0.ts',
      responseType: 'arraybuffer',
    });
    expect(seg0Load.servedByPrewarm).toBe(true);
    expect((seg0Load.response?.data as ArrayBuffer).byteLength).toBe(2048);
    const loadingStats = seg0Load.stats?.loading as {
      start: number;
      first: number;
      end: number;
    };
    expect(loadingStats.start).toBeLessThanOrEqual(loadingStats.first);
    expect(loadingStats.first).toBeLessThan(loadingStats.end);
    expect(seg0Load.stats?.loaded).toBe(2048);
    expect(Number(seg0Load.stats?.bwEstimate)).toBeGreaterThan(0);

    // Single-use eviction: re-requesting seg0 falls through to network base loader.
    const seg0Repeat = await loadViaCustomLoader(ep2Hls, {
      type: 'fragment',
      url: 'https://cdn.example/ep2/720p/seg0.ts',
      responseType: 'arraybuffer',
    });
    expect(seg0Repeat.servedByPrewarm).toBe(false);

    // 5. ZERO duplicate getAdSkipConfig calls across updateVideoUrl + manifest/level load!
    expect(mockedGetAdSkipConfig.mock.calls.length).toBe(
      adSkipCallsBeforeEnded
    );

    // Cleanly resolve deferred save at end of test.
    await act(async () => {
      resolvePlayRecordSave();
      await flushMicrotasks();
    });
  });

  it('triggers prewarm early at tail Ad Skip Window boundary (effectiveRemaining <= 25s when raw remaining is 80s)', async () => {
    mockDefaultPlayerDuration = 300;
    const seriesSource = createSource({
      source: 'tailSrc',
      id: '200',
      title: '尾广告测试',
      source_name: '尾广告线',
      episodes: [
        'https://cdn.example/tail/ep1.m3u8',
        'https://cdn.example/tail/ep2.m3u8',
      ],
    });

    mockSearchParams = new URLSearchParams(
      'source=tailSrc&id=200&title=%E5%B0%BE%E5%B9%BF%E5%91%8A%E6%B5%8B%E8%AF%95'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    mockedGetAdSkipConfig.mockImplementation(
      async (_src: string, _id: string, epIdx: number) =>
        epIdx === 0
          ? {
              source: 'tailSrc',
              id: '200',
              episodeIndex: 0,
              windows: [
                {
                  startTimeSeconds: 240,
                  endTimeSeconds: 295,
                  source: 'manual',
                  trustTier: 'confirmed',
                  confirmCount: 2,
                  undoCount: 0,
                },
              ],
              updated_at: Date.now(),
            }
          : null
    );

    const ep2Fetched: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return { ok: true, json: async () => seriesSource } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: [seriesSource] }),
        } as Response;
      }
      if (url === 'https://cdn.example/tail/ep2.m3u8') {
        ep2Fetched.push(url);
        return makeTextResponse(mediaPlaylistText, url);
      }
      if (url === 'https://cdn.example/tail/enc.key') {
        ep2Fetched.push(url);
        return makeBinaryResponse(keyBytes, url);
      }
      if (url === 'https://cdn.example/tail/seg0.ts') {
        ep2Fetched.push(url);
        return makeBinaryResponse(seg0Bytes, url);
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    await act(async () => {
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
      await flushMicrotasks();
    });

    const player = requirePlayer();
    player.currentTime = 220; // raw remaining = 80s (>25s), effective remaining = 240 - 220 = 20s (<=25s)!
    player.duration = 300;
    player.video.currentTime = 220;
    player.video.duration = 300;
    player.video.paused = false;
    setVideoBufferedRange(player.video, 0, 260);

    await act(async () => {
      mockArtPlayerEventHandlers.get('video:timeupdate')?.();
      await flushMicrotasks(12);
    });

    expect(ep2Fetched).toEqual([
      'https://cdn.example/tail/ep2.m3u8',
      'https://cdn.example/tail/enc.key',
      'https://cdn.example/tail/seg0.ts',
    ]);
  });

  it.each([
    'jump-arbitrary-episode',
    'switch-source',
    'seek-back-to-start',
    'visibility-hidden',
    'waiting-buffering-preemption',
  ] as const)(
    'aborts and evicts prewarm with 0B retained on interleaved preemption: %s',
    async (interruption) => {
      const primarySource = createSource({
        source: 'primary',
        id: '1',
        title: '抢占测试',
        source_name: '主源',
        episodes: [
          'https://cdn.example/p/ep1.m3u8',
          'https://cdn.example/p/ep2.m3u8',
          'https://cdn.example/p/ep3.m3u8',
          'https://cdn.example/p/ep4.m3u8',
        ],
      });
      const backupSource = createSource({
        source: 'backup',
        id: '2',
        title: '抢占测试',
        source_name: '备源',
        episodes: [
          'https://cdn.example/b/ep1.m3u8',
          'https://cdn.example/b/ep2.m3u8',
          'https://cdn.example/b/ep3.m3u8',
          'https://cdn.example/b/ep4.m3u8',
        ],
      });

      mockSearchParams = new URLSearchParams(
        'source=primary&id=1&title=%E6%8A%A2%E5%8D%A0%E6%B5%8B%E8%AF%95'
      );
      window.history.replaceState(
        {},
        '',
        `/play?${mockSearchParams.toString()}`
      );

      let inFlightSeg0Signal: AbortSignal | undefined;
      let seg0FetchCount = 0;

      global.fetch = jest.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = input.toString();
          if (url.startsWith('/api/playback-debug')) {
            return {
              ok: true,
              json: async () => ({ enabled: false }),
            } as Response;
          }
          if (url.startsWith('/api/detail')) {
            return { ok: true, json: async () => primarySource } as Response;
          }
          if (url.startsWith('/api/search')) {
            return {
              ok: true,
              json: async () => ({ results: [primarySource, backupSource] }),
            } as Response;
          }
          if (url === 'https://cdn.example/p/ep2.m3u8') {
            return makeTextResponse(mediaPlaylistText, url);
          }
          if (url === 'https://cdn.example/p/enc.key') {
            return makeBinaryResponse(keyBytes, url);
          }
          if (url === 'https://cdn.example/p/seg0.ts') {
            seg0FetchCount += 1;
            if (interruption === 'waiting-buffering-preemption') {
              inFlightSeg0Signal = init?.signal ?? undefined;
              return new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener(
                  'abort',
                  () => reject(new DOMException('Aborted', 'AbortError')),
                  { once: true }
                );
              });
            }
            return makeBinaryResponse(seg0Bytes, url);
          }
          return { ok: true, json: async () => ({}) } as Response;
        }
      );

      render(<PlayPage />);
      await screen.findByTestId('episode-selector-sources');
      await act(async () => {
        mockManifestParsedHandlers.at(-1)?.();
        mockArtPlayerEventHandlers.get('video:canplay')?.();
        mockArtPlayerEventHandlers.get('video:playing')?.();
        await flushMicrotasks();
      });

      const player = requirePlayer();
      player.currentTime = 225;
      player.duration = 240;
      player.video.currentTime = 225;
      player.video.duration = 240;
      player.video.paused = false;
      setVideoBufferedRange(player.video, 0, 240);

      await act(async () => {
        mockArtPlayerEventHandlers.get('video:timeupdate')?.();
        await flushMicrotasks(12);
      });
      expect(seg0FetchCount).toBe(1);

      if (interruption === 'jump-arbitrary-episode') {
        await act(async () => {
          mockEpisodeChangeHandler?.(4);
          await flushMicrotasks(8);
        });
        const ep4Hls = requireLatestHls();
        expect(ep4Hls.loadSource).toHaveBeenCalledWith(
          'https://cdn.example/p/ep4.m3u8'
        );
        const ep2Check = await loadViaCustomLoader(ep4Hls, {
          type: 'manifest',
          url: 'https://cdn.example/p/ep2.m3u8',
          responseType: 'text',
        });
        expect(ep2Check.servedByPrewarm).toBe(false);
      } else if (interruption === 'switch-source') {
        await act(async () => {
          await mockSourceChangeHandler?.('backup', '2', '抢占测试', {});
          await flushMicrotasks(8);
        });
        const backupHls = requireLatestHls();
        const ep2Check = await loadViaCustomLoader(backupHls, {
          type: 'manifest',
          url: 'https://cdn.example/p/ep2.m3u8',
          responseType: 'text',
        });
        expect(ep2Check.servedByPrewarm).toBe(false);
      } else if (interruption === 'seek-back-to-start') {
        await act(async () => {
          mockArtPlayerEventHandlers.get('seek')?.();
          player.currentTime = 10;
          player.video.currentTime = 10;
          getVideoDomListener(player.video, 'seeking')?.();
          getVideoDomListener(player.video, 'seeked')?.();
          await flushMicrotasks(8);
        });
        const ep1Hls = requireLatestHls();
        const ep2Check = await loadViaCustomLoader(ep1Hls, {
          type: 'manifest',
          url: 'https://cdn.example/p/ep2.m3u8',
          responseType: 'text',
        });
        expect(ep2Check.servedByPrewarm).toBe(false);
      } else if (interruption === 'visibility-hidden') {
        await act(async () => {
          Object.defineProperty(document, 'visibilityState', {
            configurable: true,
            value: 'hidden',
          });
          document.dispatchEvent(new Event('visibilitychange'));
          await flushMicrotasks(8);
        });
        const ep1Hls = requireLatestHls();
        const ep2Check = await loadViaCustomLoader(ep1Hls, {
          type: 'manifest',
          url: 'https://cdn.example/p/ep2.m3u8',
          responseType: 'text',
        });
        expect(ep2Check.servedByPrewarm).toBe(false);
      } else if (interruption === 'waiting-buffering-preemption') {
        expect(inFlightSeg0Signal).toBeDefined();
        expect(inFlightSeg0Signal?.aborted).toBe(false);

        await act(async () => {
          mockArtPlayerEventHandlers.get('video:waiting')?.();
          await flushMicrotasks(8);
        });

        // Pre-R0 buffering critical window opened and aborted in-flight prewarm immediately.
        expect(mockProbeCoordinator?.isCriticalWindowActive('buffering')).toBe(
          true
        );
        expect(inFlightSeg0Signal?.aborted).toBe(true);

        // Clearing buffering via video:playing must NOT auto-requeue the aborted prewarm.
        await act(async () => {
          mockArtPlayerEventHandlers.get('video:playing')?.();
          await flushMicrotasks(8);
        });
        expect(mockProbeCoordinator?.isCriticalWindowActive('buffering')).toBe(
          false
        );
        expect(seg0FetchCount).toBe(1);

        // Evicted slot leaves 0B retained (manifest miss on loader).
        const ep1Hls = requireLatestHls();
        const ep2Check = await loadViaCustomLoader(ep1Hls, {
          type: 'manifest',
          url: 'https://cdn.example/p/ep2.m3u8',
          responseType: 'text',
        });
        expect(ep2Check.servedByPrewarm).toBe(false);
      }
    }
  );

  it.each(['cellular-3g', 'save-data'] as const)(
    'respects network policy downgrade for next-episode prewarm (%s)',
    async (networkProfile) => {
      if (networkProfile === 'cellular-3g') {
        setNavigatorConnection({
          type: 'cellular',
          effectiveType: '3g',
          saveData: false,
        });
      } else {
        setNavigatorConnection({
          type: 'wifi',
          effectiveType: '4g',
          saveData: true,
        });
      }

      const seriesSource = createSource({
        source: 'netSrc',
        id: '300',
        title: '网络策略测试',
        source_name: '网络线',
        episodes: [
          'https://cdn.example/net/ep1.m3u8',
          'https://cdn.example/net/ep2.m3u8',
        ],
      });
      mockSearchParams = new URLSearchParams(
        'source=netSrc&id=300&title=%E7%BD%91%E7%BB%9C%E7%AD%96%E7%95%A5%E6%B5%8B%E8%AF%95'
      );
      window.history.replaceState(
        {},
        '',
        `/play?${mockSearchParams.toString()}`
      );

      const ep2Fetched: string[] = [];
      global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = input.toString();
        if (url.startsWith('/api/playback-debug')) {
          return {
            ok: true,
            json: async () => ({ enabled: false }),
          } as Response;
        }
        if (url.startsWith('/api/detail')) {
          return { ok: true, json: async () => seriesSource } as Response;
        }
        if (url.startsWith('/api/search')) {
          return {
            ok: true,
            json: async () => ({ results: [seriesSource] }),
          } as Response;
        }
        if (url.startsWith('https://cdn.example/net/')) {
          ep2Fetched.push(url);
          if (url.endsWith('.m3u8')) {
            return makeTextResponse(mediaPlaylistText, url);
          }
          return makeBinaryResponse(seg0Bytes, url);
        }
        return { ok: true, json: async () => ({}) } as Response;
      });

      render(<PlayPage />);
      await screen.findByTestId('episode-selector-sources');
      await act(async () => {
        mockManifestParsedHandlers.at(-1)?.();
        mockArtPlayerEventHandlers.get('video:canplay')?.();
        mockArtPlayerEventHandlers.get('video:playing')?.();
        await flushMicrotasks();
      });

      const player = requirePlayer();
      player.currentTime = 225;
      player.duration = 240;
      player.video.currentTime = 225;
      player.video.duration = 240;
      player.video.paused = false;
      setVideoBufferedRange(player.video, 0, 240);

      await act(async () => {
        mockArtPlayerEventHandlers.get('video:timeupdate')?.();
        await flushMicrotasks(12);
      });

      if (networkProfile === 'cellular-3g') {
        // L1 manifest-only: playlist fetched, ZERO binary .key/.ts fetches!
        expect(ep2Fetched).toEqual(['https://cdn.example/net/ep2.m3u8']);
      } else {
        // saveData: true -> prewarm completely disabled!
        expect(ep2Fetched).toEqual([]);
      }
    }
  );

  it('preserves completed next-episode L2a prewarm across natural EOF buffer drain, EOF waiting, and ended pause before video:ended', async () => {
    const mediaPlaylistText = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:6',
      '#EXTINF:6.000,',
      'seg0.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');
    const seg0Bytes = new Uint8Array([0x47, 0x40, 0x00, 0x10]);

    const seriesSource = createSource({
      source: 'eofSrc',
      id: '301',
      title: '片尾保活测试',
      source_name: '片尾保活线',
      episodes: [
        'https://cdn.example/eof/ep1.m3u8',
        'https://cdn.example/eof/ep2.m3u8',
      ],
    });

    mockSearchParams = new URLSearchParams(
      'source=eofSrc&id=301&title=%E7%89%87%E5%B0%BE%E4%BF%9D%E6%B4%BB%E6%B5%8B%E8%AF%95'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    const ep2Fetched: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return { ok: true, json: async () => seriesSource } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: [seriesSource] }),
        } as Response;
      }
      if (url === 'https://cdn.example/eof/ep2.m3u8') {
        ep2Fetched.push(url);
        return makeTextResponse(mediaPlaylistText, url);
      }
      if (url === 'https://cdn.example/eof/seg0.ts') {
        ep2Fetched.push(url);
        return makeBinaryResponse(seg0Bytes, url);
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    await act(async () => {
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
      await flushMicrotasks();
    });

    const player = requirePlayer();
    player.currentTime = 220;
    player.duration = 240;
    player.video.currentTime = 220;
    player.video.duration = 240;
    player.video.paused = false;
    setVideoBufferedRange(player.video, 0, 240);

    await act(async () => {
      mockArtPlayerEventHandlers.get('video:timeupdate')?.();
      await flushMicrotasks(12);
    });

    expect(ep2Fetched).toEqual([
      'https://cdn.example/eof/ep2.m3u8',
      'https://cdn.example/eof/seg0.ts',
    ]);

    // Simulate the final 1.5s of Ep 1 where forwardBuffer naturally drains <= 2s,
    // followed by a browser EOF waiting tick and synthetic pause (video.ended = true).
    player.currentTime = 238.5;
    player.video.currentTime = 238.5;
    setVideoBufferedRange(player.video, 0, 240);
    await act(async () => {
      mockArtPlayerEventHandlers.get('video:timeupdate')?.();
      mockArtPlayerEventHandlers.get('video:waiting')?.();
      await flushMicrotasks(4);
    });

    player.currentTime = 240;
    player.video.currentTime = 240;
    Object.defineProperty(player.video, 'ended', {
      configurable: true,
      get: () => true,
    });
    await act(async () => {
      mockArtPlayerEventHandlers.get('video:pause')?.();
      mockArtPlayerEventHandlers.get('video:ended')?.();
      await flushMicrotasks(12);
    });

    // Ep 2's CustomHlsJsLoader must still hit the preserved prewarm slot for both manifest & seg0!
    const ep2Hls = requireLatestHls();
    const manifestHit = await loadViaCustomLoader(ep2Hls, {
      url: 'https://cdn.example/eof/ep2.m3u8',
      type: 'manifest',
    });
    const seg0Hit = await loadViaCustomLoader(ep2Hls, {
      url: 'https://cdn.example/eof/seg0.ts',
    });

    expect(manifestHit.servedByPrewarm).toBe(true);
    expect(seg0Hit.servedByPrewarm).toBe(true);
  });
});

describe('PlayPage episode watch status integration', () => {
  const mockedGetPlayRecordsForContent =
    getPlayRecordsForContent as jest.MockedFunction<
      typeof getPlayRecordsForContent
    >;
  const mockedRequestPlayRecordsForContent = jest.requireMock('@/lib/db.client')
    .requestPlayRecordsForContent as jest.Mock;
  const mockedSavePlayRecordKeys = jest.requireMock('@/lib/db.client')
    .savePlayRecordKeys as jest.Mock;
  const originalFetch = global.fetch;

  const sourceOne = createSource({
    source: 'watchSrc1',
    id: '101',
    title: '三体',
    year: '2023',
    source_name: '主线路',
    episodes: [
      'https://cdn.example/santi/ep1.m3u8',
      'https://cdn.example/santi/ep2.m3u8',
      'https://cdn.example/santi/ep3.m3u8',
      'https://cdn.example/santi/ep4.m3u8',
      'https://cdn.example/santi/ep5.m3u8',
    ],
  });

  const sourceTwo = createSource({
    source: 'watchSrc2',
    id: '202',
    title: '三体',
    year: '2023',
    source_name: '备用线路',
    episodes: [
      'https://cdn.example/santi-alt/ep1.m3u8',
      'https://cdn.example/santi-alt/ep2.m3u8',
      'https://cdn.example/santi-alt/ep3.m3u8',
      'https://cdn.example/santi-alt/ep4.m3u8',
      'https://cdn.example/santi-alt/ep5.m3u8',
    ],
  });

  const initialRecords = {
    'wp:三体::2023#0': {
      title: '三体',
      source_name: '主线路',
      cover: 'https://img.example/santi.jpg',
      year: '2023',
      index: 1,
      total_episodes: 5,
      play_time: 2400,
      total_time: 2400,
      save_time: 1000,
    },
    'wp:三体::2023#2': {
      title: '三体',
      source_name: '主线路',
      cover: 'https://img.example/santi.jpg',
      year: '2023',
      index: 3,
      total_episodes: 5,
      play_time: 1080,
      total_time: 2400,
      save_time: 1100,
    },
  };

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('enableOptimization', 'false');
    mockRenderRealEpisodeSelectorEpisodes = true;
    mockEpisodeWatchStatusMap = undefined;
    mockSourceChangeHandler = undefined;
    mockEpisodeChangeHandler = undefined;
    mockArtPlayerInstance = undefined;
    mockArtPlayerEventHandlers.clear();
    mockArtPlayerEventHandlerLists.clear();
    mockManifestParsedHandlers.length = 0;
    mockHlsErrorHandlers.length = 0;
    mockUseRealArtPlayer = false;
    mockUseRealMediaAdapter = false;
    mockDefaultPlayerDuration = 2400;
    mockedGetPlayRecordsForContent.mockReset();
    mockedGetPlayRecordsForContent.mockResolvedValue(initialRecords);
    mockedRequestPlayRecordsForContent.mockReset();
    mockedRequestPlayRecordsForContent.mockResolvedValue(initialRecords);
    mockedSavePlayRecordKeys.mockReset();
    mockedSavePlayRecordKeys.mockResolvedValue(undefined);
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/detail')) {
        if (url.includes('source=watchSrc2')) {
          return { ok: true, json: async () => sourceTwo } as Response;
        }
        return { ok: true, json: async () => sourceOne } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: [sourceOne, sourceTwo] }),
        } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });
  });

  afterEach(() => {
    mockRenderRealEpisodeSelectorEpisodes = false;
    mockEpisodeWatchStatusMap = undefined;
    global.fetch = originalFetch;
    localStorage.clear();
  });

  it('renders initial watched/in-progress states, updates live after episode switch and video:ended, and preserves status across source switch', async () => {
    mockSearchParams = new URLSearchParams(
      'source=watchSrc1&id=101&title=%E4%B8%89%E4%BD%93&year=2023&episode=2'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');

    // Initial watched (Ep 1) and in-progress (Ep 3, 45%) render immediately
    expect(
      screen.getByRole('button', { name: '第1集，已看完' })
    ).toHaveAttribute('data-watch-state', 'watched');
    expect(screen.getByRole('button', { name: '第2集' })).toHaveAttribute(
      'aria-current',
      'true'
    );
    expect(
      screen.getByRole('button', { name: '第3集，已看45%' })
    ).toHaveAttribute('data-watch-state', 'in-progress');
    expect(screen.getByTestId('episode-progress-bar-3')).toHaveStyle({
      width: '45%',
    });
    expect(screen.getByRole('button', { name: '第4集' })).toHaveAttribute(
      'data-watch-state',
      'unwatched'
    );

    const initialReadCalls = mockedGetPlayRecordsForContent.mock.calls.length;

    // Make Ep 2 ready at 600s / 2400s (25%)
    await act(async () => {
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
      await Promise.resolve();
    });
    if (!mockArtPlayerInstance) {
      throw new Error('ArtPlayer instance not initialized');
    }
    mockArtPlayerInstance.currentTime = 600;
    mockArtPlayerInstance.duration = 2400;
    mockArtPlayerInstance.video.currentTime = 600;
    mockArtPlayerInstance.video.duration = 2400;
    await act(async () => {
      mockArtPlayerEventHandlers.get('video:timeupdate')?.();
      await Promise.resolve();
    });

    // Click Ep 4 -> leaving Ep 2 saves locally and updates Ep 2 to 25% in-progress without extra network GET
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '第4集' }));
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: '第2集，已看25%' })
      ).toHaveAttribute('data-watch-state', 'in-progress');
    });
    expect(screen.getByTestId('episode-progress-bar-2')).toHaveStyle({
      width: '25%',
    });
    expect(mockedGetPlayRecordsForContent).toHaveBeenCalledTimes(
      initialReadCalls
    );

    // Ep 4 becomes ready and finishes (video:ended) -> advances to Ep 5 and marks Ep 4 watched
    await act(async () => {
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
      await Promise.resolve();
    });
    mockArtPlayerInstance.currentTime = 2400;
    mockArtPlayerInstance.duration = 2400;
    mockArtPlayerInstance.video.currentTime = 2400;
    mockArtPlayerInstance.video.duration = 2400;
    await act(async () => {
      mockArtPlayerEventHandlers.get('video:ended')?.();
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: '第4集，已看完' })
      ).toHaveAttribute('data-watch-state', 'watched');
    });
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-episode',
      '5'
    );

    // Switch source to alternate source (same contentKey) -> all watch states preserved
    await act(async () => {
      await mockSourceChangeHandler?.('watchSrc2', '202', '三体');
      await Promise.resolve();
    });

    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-source',
      'watchSrc2'
    );
    expect(
      screen.getByRole('button', { name: '第1集，已看完' })
    ).toHaveAttribute('data-watch-state', 'watched');
    expect(
      screen.getByRole('button', { name: '第2集，已看25%' })
    ).toHaveAttribute('data-watch-state', 'in-progress');
    expect(
      screen.getByRole('button', { name: '第3集，已看45%' })
    ).toHaveAttribute('data-watch-state', 'in-progress');
    expect(
      screen.getByRole('button', { name: '第4集，已看完' })
    ).toHaveAttribute('data-watch-state', 'watched');
    expect(mockEpisodeWatchStatusMap?.get(4)?.state).toBe('watched');
  });

  it('loads episode watch status once via getPlayRecordsForContent on search/Douban entry without initial source/id', async () => {
    mockSearchParams = new URLSearchParams(
      'title=%E4%B8%89%E4%BD%93&year=2023'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: '第1集，已看完' })
      ).toHaveAttribute('data-watch-state', 'watched');
    });
    expect(
      screen.getByRole('button', { name: '第3集，已看45%' })
    ).toHaveAttribute('data-watch-state', 'in-progress');
    expect(mockedGetPlayRecordsForContent).toHaveBeenCalledTimes(1);
    expect(mockedGetPlayRecordsForContent).toHaveBeenCalledWith(
      {
        contentKey: '三体::2023',
        legacyRoute: { source: 'watchSrc1', id: '101' },
      },
      expect.any(AbortSignal)
    );
  });
});

describe('PlayPage series-updates baseline seeding and 2B next-episode entry', () => {
  const mockedGetPlayRecordsForContent =
    getPlayRecordsForContent as jest.MockedFunction<
      typeof getPlayRecordsForContent
    >;
  const mockedRequestPlayRecordsForContent = jest.requireMock('@/lib/db.client')
    .requestPlayRecordsForContent as jest.Mock;
  const mockedSavePlayRecordKeys = jest.requireMock('@/lib/db.client')
    .savePlayRecordKeys as jest.Mock;
  const originalFetch = global.fetch;

  const buildOngoingSource = (episodeCount: number) =>
    createSource({
      source: 'seriesSrc',
      id: '901',
      title: '热播连载',
      year: '2026',
      source_name: '主线路',
      episodes: Array.from(
        { length: episodeCount },
        (_, i) => `https://cdn.example/ongoing/ep${i + 1}.m3u8`
      ),
    });

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('enableOptimization', 'false');
    mockRenderRealEpisodeSelectorEpisodes = false;
    mockEpisodeWatchStatusMap = undefined;
    mockSourceChangeHandler = undefined;
    mockEpisodeChangeHandler = undefined;
    mockArtPlayerInstance = undefined;
    mockArtPlayerEventHandlers.clear();
    mockArtPlayerEventHandlerLists.clear();
    mockManifestParsedHandlers.length = 0;
    mockHlsErrorHandlers.length = 0;
    mockHlsSupported = true;
    mockAutoFireManifestParsed = false;
    mockUseRealArtPlayer = false;
    mockUseRealMediaAdapter = false;
    mockDefaultPlayerDuration = 2700;
    mockedGetPlayRecordsForContent.mockReset();
    mockedGetPlayRecordsForContent.mockResolvedValue({});
    mockedRequestPlayRecordsForContent.mockReset();
    mockedRequestPlayRecordsForContent.mockResolvedValue({});
    mockedSavePlayRecordKeys.mockReset();
    mockedSavePlayRecordKeys.mockResolvedValue(undefined);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    localStorage.clear();
  });

  it('seeds canonical series-updates baseline on detail load and progress save so cron-updated ep 13 triggers 新 +1 集 with targetEpisode 13', async () => {
    const source12 = buildOngoingSource(12);
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return { ok: true, json: async () => source12 } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: [source12] }),
        } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    mockSearchParams = new URLSearchParams(
      'source=seriesSrc&id=901&title=%E7%83%AD%E6%92%AD%E8%BF%9E%E8%BD%BD&year=2026&episode=12'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');

    // 1) Detail resolution seeds canonical baseline = 12 in localStorage.
    const baselinesAfterLoad = JSON.parse(
      localStorage.getItem(SERIES_UPDATE_BASELINES_STORAGE_KEY) || '{}'
    ) as Record<string, number>;
    expect(baselinesAfterLoad['ck:热播连载::2026']).toBe(12);

    // 2) Even if baseline storage were cleared before save, a successful
    //    savePlayRecordKeys re-seeds baseline = 12.
    localStorage.removeItem(SERIES_UPDATE_BASELINES_STORAGE_KEY);

    await act(async () => {
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
      await Promise.resolve();
    });
    if (!mockArtPlayerInstance) {
      throw new Error('ArtPlayer instance not initialized');
    }
    mockArtPlayerInstance.currentTime = 2680;
    mockArtPlayerInstance.duration = 2700;
    mockArtPlayerInstance.video.currentTime = 2680;
    mockArtPlayerInstance.video.duration = 2700;
    await act(async () => {
      mockArtPlayerEventHandlers.get('video:timeupdate')?.();
      mockArtPlayerEventHandlers.get('video:pause')?.();
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(mockedSavePlayRecordKeys).toHaveBeenCalled();
    });
    const baselinesAfterSave = JSON.parse(
      localStorage.getItem(SERIES_UPDATE_BASELINES_STORAGE_KEY) || '{}'
    ) as Record<string, number>;
    expect(baselinesAfterSave['ck:热播连载::2026']).toBe(12);

    // 3) Overnight cron overwrites D1 total_episodes to 13 -> computeSeriesUpdateBadge
    //    still detects 新 +1 集 and sets 2B targetEpisode: 13.
    const badge = computeSeriesUpdateBadge({
      routeKey: 'seriesSrc+901',
      title: '热播连载',
      year: '2026',
      storedTotalEpisodes: 13,
      fetchedEpisodes: 13,
      maxWatchedEpisode: 12,
      latestRecord: { index: 12, play_time: 2680, total_time: 2700 },
    });
    expect(badge).toEqual({
      kind: 'updated',
      newCount: 1,
      latestEpisodes: 13,
      badgeText: '新 +1 集',
      ariaLabel: '新增 1 集，更新至第 13 集',
      targetEpisode: 13,
    });
  });

  it('starts episode 13 from 0:00 via ?from=playrecord&episode=13 when ep 12/12 is already watched without pulling ep 12 timestamp', async () => {
    const source13 = buildOngoingSource(13);
    const ep12Record = {
      title: '热播连载',
      source_name: '主线路',
      cover: 'https://img.example/ongoing.jpg',
      year: '2026',
      index: 12,
      total_episodes: 12,
      play_time: 2680,
      total_time: 2700,
      save_time: 1000,
      search_title: '热播连载',
      route_source: 'seriesSrc',
      route_id: '901',
    };
    const records = {
      'seriesSrc+901': ep12Record,
      'wp:热播连载::2026#11': ep12Record,
    };
    mockedGetPlayRecordsForContent.mockResolvedValue(records);
    mockedRequestPlayRecordsForContent.mockResolvedValue(records);
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return { ok: true, json: async () => source13 } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: [source13] }),
        } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    mockSearchParams = new URLSearchParams(
      'source=seriesSrc&id=901&title=%E7%83%AD%E6%92%AD%E8%BF%9E%E8%BD%BD&year=2026&from=playrecord&episode=13'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    render(<PlayPage />);
    const selector = await screen.findByTestId('episode-selector-sources');
    expect(selector).toHaveAttribute('data-episode', '13');

    await act(async () => {
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:loadedmetadata')?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
      await Promise.resolve();
      await Promise.resolve();
    });

    if (!mockArtPlayerInstance) {
      throw new Error('ArtPlayer instance not initialized');
    }
    expect(mockArtPlayerInstance.currentTime).toBe(0);
    expect(mockArtPlayerInstance.video.currentTime).toBe(0);
    expect(mockArtPlayerInstance.video.hls).toBeDefined();
    expect(
      (mockArtPlayerInstance.video.hls as { loadSource: jest.Mock }).loadSource
    ).toHaveBeenCalledWith('https://cdn.example/ongoing/ep13.m3u8');

    const baselines = JSON.parse(
      localStorage.getItem(SERIES_UPDATE_BASELINES_STORAGE_KEY) || '{}'
    ) as Record<string, number>;
    expect(baselines['ck:热播连载::2026']).toBe(13);
  });
});

describe('PlayPage automatic quality upgrade & widescreen feedback integrations', () => {
  const originalFetch = global.fetch;
  const mockedGetPlayRecordsForContent =
    getPlayRecordsForContent as jest.MockedFunction<
      typeof getPlayRecordsForContent
    >;
  const mockedRequestPlayRecordsForContent = jest.requireMock('@/lib/db.client')
    .requestPlayRecordsForContent as jest.Mock;
  const mockedSavePlayRecordKeys = jest.requireMock('@/lib/db.client')
    .savePlayRecordKeys as jest.Mock;

  const buildSevenSources = (): SearchResult[] =>
    Array.from({ length: 7 }, (_, index) => ({
      id: String(index + 1),
      title: '自动升级测试片',
      poster: 'https://img.example/upgrade.jpg',
      episodes: [
        `https://s${index}.example/ep1.m3u8`,
        `https://s${index}.example/ep2.m3u8`,
      ],
      source: `src${index}`,
      source_name: `线路${index}`,
      year: '2026',
    }));

  const flushMicrotasks = async (turns = 6) => {
    for (let i = 0; i < turns; i += 1) {
      await Promise.resolve();
    }
  };

  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    mockArtPlayerEventHandlers.clear();
    mockArtPlayerEventHandlerLists.clear();
    mockManifestParsedHandlers.length = 0;
    mockHlsErrorHandlers.length = 0;
    mockArtPlayerInstance = undefined;
    mockSourceChangeHandler = undefined;
    mockEpisodeChangeHandler = undefined;
    mockHlsSupported = true;
    mockAutoFireManifestParsed = false;
    mockUseRealArtPlayer = false;
    mockUseRealMediaAdapter = false;
    mockDefaultPlayerDuration = 2400;
    mockedGetPlayRecordsForContent.mockReset();
    mockedGetPlayRecordsForContent.mockResolvedValue({});
    mockedRequestPlayRecordsForContent.mockReset();
    mockedRequestPlayRecordsForContent.mockResolvedValue({});
    mockedSavePlayRecordKeys.mockReset();
    mockedSavePlayRecordKeys.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    global.fetch = originalFetch;
    localStorage.clear();
  });

  it('reports widescreen (videoHeight, videoWidth) quality to feedback and persists browserQuality in local source memory', async () => {
    const sources = [buildSevenSources()[0]];
    const feedbackPayloads: Array<Record<string, unknown>> = [];
    global.fetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input.toString();
        if (url.startsWith('/api/playback-debug')) {
          return {
            ok: true,
            json: async () => ({ enabled: false }),
          } as Response;
        }
        if (url.startsWith('/api/detail')) {
          return { ok: true, json: async () => sources[0] } as Response;
        }
        if (url.startsWith('/api/search')) {
          return {
            ok: true,
            json: async () => ({ results: sources }),
          } as Response;
        }
        if (url.startsWith('/api/source-feedback')) {
          if (typeof init?.body === 'string') {
            feedbackPayloads.push(
              JSON.parse(init.body) as Record<string, unknown>
            );
          }
          return { ok: true, json: async () => ({ ok: true }) } as Response;
        }
        return { ok: true, json: async () => ({}) } as Response;
      }
    );

    mockSearchParams = new URLSearchParams(
      'source=src0&id=1&title=%E8%87%AA%E5%8A%A8%E5%8D%87%E7%BA%A7%E6%B5%8B%E8%AF%95%E7%89%87&year=2026'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');

    await waitFor(() => {
      expect(mockArtPlayerInstance).toBeDefined();
    });
    if (!mockArtPlayerInstance) throw new Error('ArtPlayer not mounted');
    // Widescreen 1080p stream (1920x816) must classify as 1080p, not 720p.
    mockArtPlayerInstance.video.videoHeight = 816;
    mockArtPlayerInstance.video.videoWidth = 1920;

    await act(async () => {
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      await flushMicrotasks();
    });

    await waitFor(() => {
      expect(feedbackPayloads).toHaveLength(1);
    });
    expect(feedbackPayloads[0]).toMatchObject({
      sourceKey: 'src0-1',
      startupSuccess: true,
      browserQuality: '1080p',
    });

    const storedMemory = JSON.parse(
      localStorage.getItem('sourcePlaybackQualityPreferences') || '{}'
    ) as Record<string, { browserQuality?: string }>;
    expect(storedMemory['src0-1@@s0.example']?.browserQuality).toBe('1080p');
  });

  it('seamlessly auto-upgrades from 720p to a verified smooth direct 1080p source within the early window and preserves playhead', async () => {
    const sources = buildSevenSources();
    let preferenceCallCount = 0;
    let resolveBatch1: ((res: Response) => void) | null = null;

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: sources }),
        } as Response;
      }
      if (url.startsWith('/api/source-preference')) {
        preferenceCallCount += 1;
        if (preferenceCallCount === 1) {
          return {
            ok: true,
            json: async () => ({
              orderedSourceKeys: ['src0-1'],
              results: [
                {
                  sourceKey: 'src0-1',
                  kind: 'direct',
                  qualityLabel: '720p',
                  speedLabel: '1.5 MB/s',
                  rankScore: 80,
                },
              ],
              generatedAt: Date.now(),
              rankingSource: 'd1',
              confidence: 'medium',
            }),
          } as Response;
        }
        return new Promise<Response>((resolve) => {
          resolveBatch1 = resolve;
        });
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    mockSearchParams = new URLSearchParams(
      'title=%E8%87%AA%E5%8A%A8%E5%8D%87%E7%BA%A7%E6%B5%8B%E8%AF%95%E7%89%87&year=2026&prefer=true'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    render(<PlayPage />);
    const selector = await screen.findByTestId('episode-selector-sources');
    expect(selector).toHaveAttribute('data-source', 'src0');

    await waitFor(() => {
      expect(mockArtPlayerInstance).toBeDefined();
    });
    if (!mockArtPlayerInstance) throw new Error('ArtPlayer not mounted');
    mockArtPlayerInstance.video.videoHeight = 720;
    mockArtPlayerInstance.video.videoWidth = 1280;
    mockArtPlayerInstance.video.paused = false;

    await act(async () => {
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
      await flushMicrotasks();
    });

    // Advance playhead to 18s within the early grace window.
    mockArtPlayerInstance.currentTime = 18;
    mockArtPlayerInstance.video.currentTime = 18;

    await waitFor(() => {
      expect(resolveBatch1).not.toBeNull();
    });

    await act(async () => {
      resolveBatch1?.({
        ok: true,
        json: async () => ({
          orderedSourceKeys: ['src6-7'],
          results: [
            {
              sourceKey: 'src6-7',
              kind: 'direct',
              qualityLabel: '1080p',
              speedLabel: '2.4 MB/s',
              stabilityScore: 88,
              headroomRatio: 2.3,
              rankScore: 95,
            },
          ],
          generatedAt: Date.now(),
          rankingSource: 'd1',
          confidence: 'medium',
        }),
      } as Response);
      await flushMicrotasks(10);
    });

    // Should have seamlessly switched to src6 via direct HLS switch.
    await waitFor(() => {
      expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
        'data-source',
        'src6'
      );
    });
    const upgradedHls = mockArtPlayerInstance.video.hls as {
      loadSource: jest.Mock;
      config?: { startPosition?: number };
    };
    expect(upgradedHls.loadSource).toHaveBeenCalledWith(
      'https://s6.example/ep1.m3u8'
    );
    expect(upgradedHls.config?.startPosition).toBe(18);

    // Complete first frame on the upgraded 1080p source -> subtle notice shown.
    mockArtPlayerInstance.video.videoHeight = 1080;
    mockArtPlayerInstance.video.videoWidth = 1920;
    await act(async () => {
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      await flushMicrotasks();
    });

    expect(screen.getByRole('status')).toHaveTextContent(
      '已自动升级至 1080p 清晰度'
    );
  });

  it('pins user intent on manual source selection and suppresses auto-upgrade (ADR 0009)', async () => {
    const sources = buildSevenSources();
    let preferenceCallCount = 0;
    let resolveBatch1: ((res: Response) => void) | null = null;

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: sources }),
        } as Response;
      }
      if (url.startsWith('/api/source-preference')) {
        preferenceCallCount += 1;
        if (preferenceCallCount === 1) {
          return {
            ok: true,
            json: async () => ({
              orderedSourceKeys: ['src0-1'],
              results: [
                {
                  sourceKey: 'src0-1',
                  kind: 'direct',
                  qualityLabel: '720p',
                  speedLabel: '1.5 MB/s',
                },
              ],
              generatedAt: Date.now(),
              rankingSource: 'd1',
              confidence: 'medium',
            }),
          } as Response;
        }
        return new Promise<Response>((resolve) => {
          resolveBatch1 = resolve;
        });
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    mockSearchParams = new URLSearchParams(
      'title=%E8%87%AA%E5%8A%A8%E5%8D%87%E7%BA%A7%E6%B5%8B%E8%AF%95%E7%89%87&year=2026&prefer=true'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    await waitFor(() => {
      expect(mockArtPlayerInstance).toBeDefined();
    });
    if (!mockArtPlayerInstance) throw new Error('ArtPlayer not mounted');
    mockArtPlayerInstance.video.videoHeight = 720;
    mockArtPlayerInstance.video.videoWidth = 1280;

    await act(async () => {
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
      await flushMicrotasks();
    });

    await waitFor(() => {
      expect(resolveBatch1).not.toBeNull();
    });

    // User manually switches to src1 -> pins intent for this episode.
    await act(async () => {
      await mockSourceChangeHandler?.('src1', '2', '自动升级测试片');
      await flushMicrotasks();
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
      await flushMicrotasks();
    });
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-source',
      'src1'
    );

    // Background batch discovers a smooth 1080p direct source -> must NOT override user pin.
    await act(async () => {
      resolveBatch1?.({
        ok: true,
        json: async () => ({
          orderedSourceKeys: ['src6-7'],
          results: [
            {
              sourceKey: 'src6-7',
              kind: 'direct',
              qualityLabel: '1080p',
              speedLabel: '3.0 MB/s',
              stabilityScore: 92,
              headroomRatio: 2.8,
              rankScore: 98,
            },
          ],
          generatedAt: Date.now(),
          rankingSource: 'd1',
          confidence: 'medium',
        }),
      } as Response);
      await flushMicrotasks(10);
    });

    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-source',
      'src1'
    );
    expect(screen.queryByText(/已自动升级/)).not.toBeInTheDocument();
  });

  it('does not auto-upgrade to low-stability or low-headroom 1080p candidates', async () => {
    const sources = [
      ...buildSevenSources(),
      {
        id: '8',
        title: '自动升级测试片',
        poster: 'https://img.example/upgrade.jpg',
        episodes: [
          'https://s7.example/ep1.m3u8',
          'https://s7.example/ep2.m3u8',
        ],
        source: 'src7',
        source_name: '线路7',
        year: '2026',
      },
    ];
    let preferenceCallCount = 0;
    let resolveBatch1: ((res: Response) => void) | null = null;

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: sources }),
        } as Response;
      }
      if (url.startsWith('/api/source-preference')) {
        preferenceCallCount += 1;
        if (preferenceCallCount === 1) {
          return {
            ok: true,
            json: async () => ({
              orderedSourceKeys: ['src0-1'],
              results: [
                {
                  sourceKey: 'src0-1',
                  kind: 'direct',
                  qualityLabel: '720p',
                  speedLabel: '1.5 MB/s',
                },
              ],
              generatedAt: Date.now(),
              rankingSource: 'd1',
              confidence: 'medium',
            }),
          } as Response;
        }
        return new Promise<Response>((resolve) => {
          resolveBatch1 = resolve;
        });
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    mockSearchParams = new URLSearchParams(
      'title=%E8%87%AA%E5%8A%A8%E5%8D%87%E7%BA%A7%E6%B5%8B%E8%AF%95%E7%89%87&year=2026&prefer=true'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    await waitFor(() => {
      expect(mockArtPlayerInstance).toBeDefined();
    });
    if (!mockArtPlayerInstance) throw new Error('ArtPlayer not mounted');
    mockArtPlayerInstance.video.videoHeight = 720;
    mockArtPlayerInstance.video.videoWidth = 1280;

    await act(async () => {
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
      await flushMicrotasks();
    });

    await waitFor(() => {
      expect(resolveBatch1).not.toBeNull();
    });

    await act(async () => {
      resolveBatch1?.({
        ok: true,
        json: async () => ({
          orderedSourceKeys: ['src6-7', 'src7-8'],
          results: [
            {
              sourceKey: 'src6-7',
              kind: 'direct',
              qualityLabel: '1080p',
              speedLabel: '2.6 MB/s',
              stabilityScore: 52, // below 65 floor
              headroomRatio: 2.5,
            },
            {
              sourceKey: 'src7-8',
              kind: 'direct',
              qualityLabel: '1080p',
              speedLabel: '2.6 MB/s',
              stabilityScore: 90,
              headroomRatio: 1.15, // below 1.5 floor
            },
          ],
          generatedAt: Date.now(),
          rankingSource: 'd1',
          confidence: 'medium',
        }),
      } as Response);
      await flushMicrotasks(10);
    });

    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-source',
      'src0'
    );
    expect(screen.queryByText(/已自动升级/)).not.toBeInTheDocument();
  });

  it('rolls back cleanly to the previous working source when upgrade times out, records failedUpgradeKeys, and never loops', async () => {
    jest.useFakeTimers();
    const sources = buildSevenSources();
    let preferenceCallCount = 0;
    let resolveBatch1: ((res: Response) => void) | null = null;

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: sources }),
        } as Response;
      }
      if (url.startsWith('/api/source-preference')) {
        preferenceCallCount += 1;
        if (preferenceCallCount === 1) {
          return {
            ok: true,
            json: async () => ({
              orderedSourceKeys: ['src0-1'],
              results: [
                {
                  sourceKey: 'src0-1',
                  kind: 'direct',
                  qualityLabel: '720p',
                  speedLabel: '1.5 MB/s',
                },
              ],
              generatedAt: Date.now(),
              rankingSource: 'd1',
              confidence: 'medium',
            }),
          } as Response;
        }
        return new Promise<Response>((resolve) => {
          resolveBatch1 = resolve;
        });
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    mockSearchParams = new URLSearchParams(
      'title=%E8%87%AA%E5%8A%A8%E5%8D%87%E7%BA%A7%E6%B5%8B%E8%AF%95%E7%89%87&year=2026&prefer=true'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    render(<PlayPage />);
    await act(async () => {
      await flushMicrotasks(12);
    });
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-source',
      'src0'
    );
    if (!mockArtPlayerInstance) throw new Error('ArtPlayer not mounted');
    mockArtPlayerInstance.video.videoHeight = 720;
    mockArtPlayerInstance.video.videoWidth = 1280;
    mockArtPlayerInstance.video.paused = false;

    await act(async () => {
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
      await flushMicrotasks(10);
    });

    mockArtPlayerInstance.currentTime = 22;
    mockArtPlayerInstance.video.currentTime = 22;
    expect(resolveBatch1).not.toBeNull();

    // Trigger upgrade to src6-7, but do NOT emit canplay on src6-7.
    await act(async () => {
      resolveBatch1?.({
        ok: true,
        json: async () => ({
          orderedSourceKeys: ['src6-7'],
          results: [
            {
              sourceKey: 'src6-7',
              kind: 'direct',
              qualityLabel: '1080p',
              speedLabel: '2.5 MB/s',
              stabilityScore: 86,
              headroomRatio: 2.2,
            },
          ],
          generatedAt: Date.now(),
          rankingSource: 'd1',
          confidence: 'medium',
        }),
      } as Response);
      await flushMicrotasks(12);
    });
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-source',
      'src6'
    );

    // After 4s rollback timeout, player rolls back cleanly to src0 at 22s.
    await act(async () => {
      jest.advanceTimersByTime(4_100);
      await flushMicrotasks(12);
    });
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-source',
      'src0'
    );
    const rolledBackHls = mockArtPlayerInstance.video.hls as {
      loadSource: jest.Mock;
      config?: { startPosition?: number };
    };
    expect(rolledBackHls.loadSource).toHaveBeenCalledWith(
      'https://s0.example/ep1.m3u8'
    );
    expect(rolledBackHls.config?.startPosition).toBe(22);

    // Once rolled-back src0 resumes playing, failed src6-7 must NOT be retried (no loop).
    await act(async () => {
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
      await flushMicrotasks(10);
    });
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-source',
      'src0'
    );
    expect(screen.queryByText(/已自动升级/)).not.toBeInTheDocument();
  });

  it('ignores stale auto-upgrade rollback timer when the user switches episode while upgrade is in flight', async () => {
    jest.useFakeTimers();
    const sources = buildSevenSources();
    let preferenceCallCount = 0;
    let resolveBatch1: ((res: Response) => void) | null = null;

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: sources }),
        } as Response;
      }
      if (url.startsWith('/api/source-preference')) {
        preferenceCallCount += 1;
        if (preferenceCallCount === 1) {
          return {
            ok: true,
            json: async () => ({
              orderedSourceKeys: ['src0-1'],
              results: [
                {
                  sourceKey: 'src0-1',
                  kind: 'direct',
                  qualityLabel: '720p',
                  speedLabel: '1.5 MB/s',
                },
              ],
              generatedAt: Date.now(),
              rankingSource: 'd1',
              confidence: 'medium',
            }),
          } as Response;
        }
        return new Promise<Response>((resolve) => {
          resolveBatch1 = resolve;
        });
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    mockSearchParams = new URLSearchParams(
      'title=%E8%87%AA%E5%8A%A8%E5%8D%87%E7%BA%A7%E6%B5%8B%E8%AF%95%E7%89%87&year=2026&prefer=true'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    render(<PlayPage />);
    await act(async () => {
      await flushMicrotasks(12);
    });
    if (!mockArtPlayerInstance) throw new Error('ArtPlayer not mounted');
    mockArtPlayerInstance.video.videoHeight = 720;
    mockArtPlayerInstance.video.videoWidth = 1280;
    mockArtPlayerInstance.video.paused = false;

    await act(async () => {
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
      await flushMicrotasks(10);
    });

    // Start in-flight upgrade to src6-7 on episode 1.
    await act(async () => {
      resolveBatch1?.({
        ok: true,
        json: async () => ({
          orderedSourceKeys: ['src6-7'],
          results: [
            {
              sourceKey: 'src6-7',
              kind: 'direct',
              qualityLabel: '1080p',
              speedLabel: '2.5 MB/s',
              stabilityScore: 88,
              headroomRatio: 2.3,
            },
          ],
          generatedAt: Date.now(),
          rankingSource: 'd1',
          confidence: 'medium',
        }),
      } as Response);
      await flushMicrotasks(12);
    });
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-source',
      'src6'
    );

    // User switches to episode 2 while episode 1's upgrade is still in flight.
    await act(async () => {
      mockEpisodeChangeHandler?.(2);
      await flushMicrotasks(12);
    });
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-episode',
      '2'
    );

    // Complete episode 2 media ready, then advance past episode 1's 4s rollback timeout.
    await act(async () => {
      mockArtPlayerEventHandlers.get('video:loadedmetadata')?.();
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
      jest.advanceTimersByTime(5_000);
      await flushMicrotasks(12);
    });

    // Stale rollback from episode 1 must NOT revert source back to src0 or touch episode 2.
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-episode',
      '2'
    );
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-source',
      'src6'
    );
  });
});

describe('PlayPage Track #3 launch prefetch, direct resume, persisted prefs, and intro/outro skip', () => {
  const mockedGetPlayRecordsForContent =
    getPlayRecordsForContent as jest.MockedFunction<
      typeof getPlayRecordsForContent
    >;
  const originalFetch = global.fetch;

  const flushMicrotasks = async (rounds = 8) => {
    for (let i = 0; i < rounds; i += 1) {
      await Promise.resolve();
    }
  };

  beforeEach(() => {
    resetPlaybackLaunchPrefetchForTests();
    resetSessionDeadDomainsForTests();
    localStorage.clear();
    localStorage.setItem('enableOptimization', 'false');
    mockRenderRealEpisodeSelectorEpisodes = false;
    mockSourceChangeHandler = undefined;
    mockEpisodeChangeHandler = undefined;
    mockArtPlayerInstance = undefined;
    mockArtPlayerEventHandlers.clear();
    mockArtPlayerEventHandlerLists.clear();
    mockManifestParsedHandlers.length = 0;
    mockHlsErrorHandlers.length = 0;
    mockCreatedHlsInstances.length = 0;
    mockHlsSupported = true;
    mockAutoFireManifestParsed = false;
    mockUseRealArtPlayer = false;
    mockUseRealMediaAdapter = false;
    mockDefaultPlayerDuration = 1200;
    mockedGetPlayRecordsForContent.mockReset();
    mockedGetPlayRecordsForContent.mockResolvedValue({});
  });

  afterEach(() => {
    resetPlaybackLaunchPrefetchForTests();
    resetSessionDeadDomainsForTests();
    global.fetch = originalFetch;
    localStorage.clear();
    jest.useRealTimers();
  });

  it('reuses card-click prefetched /api/detail and /api/search/tiered?tier=1 without duplicate network calls', async () => {
    const seriesSource = createSource({
      source: 'prefSrc',
      id: '501',
      title: '预取测试剧',
      year: '2026',
      source_name: '预取主线',
      episodes: [
        'https://cdn.example/pref/ep1.m3u8',
        'https://cdn.example/pref/ep2.m3u8',
      ],
    });

    const requestedUrls: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      requestedUrls.push(url);
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return {
          ok: true,
          status: 200,
          json: async () => seriesSource,
        } as Response;
      }
      if (url.startsWith('/api/search/tiered') && url.includes('tier=1')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            results: [seriesSource],
            tier1SiteKeys: ['prefSrc'],
            completedSiteKeys: ['prefSrc'],
            totalSites: 1,
          }),
        } as Response;
      }
      if (url.startsWith('/api/search/tiered') && url.includes('tier=2')) {
        return {
          ok: true,
          status: 200,
          text: async () => '',
        } as Response;
      }
      return { ok: true, status: 200, json: async () => ({}) } as Response;
    });

    const href =
      '/play?source=prefSrc&id=501&title=%E9%A2%84%E5%8F%96%E6%B5%8B%E8%AF%95%E5%89%A7&year=2026';
    prefetchPlaybackLaunch(href, { storageType: 'localstorage' });

    mockSearchParams = new URLSearchParams(href.split('?')[1]);
    window.history.replaceState({}, '', href);

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    await act(async () => {
      await flushMicrotasks(12);
    });

    const detailCalls = requestedUrls.filter((u) =>
      u.startsWith('/api/detail?')
    );
    const tier1Calls = requestedUrls.filter(
      (u) => u.startsWith('/api/search/tiered?') && u.includes('tier=1')
    );
    expect(detailCalls).toHaveLength(1);
    expect(tier1Calls).toHaveLength(1);
  });

  it('restores global playbackRate & volume on mount and across episodes, while ignoring mute and 3x long-press', async () => {
    localStorage.setItem(PLAYBACK_RATE_STORAGE_KEY, '1.5');
    localStorage.setItem(PLAYBACK_VOLUME_STORAGE_KEY, '0.45');

    const seriesSource = createSource({
      source: 'prefRate',
      id: '502',
      title: '倍速音量测试剧',
      year: '2026',
      source_name: '测试线',
      episodes: [
        'https://cdn.example/rate/ep1.m3u8',
        'https://cdn.example/rate/ep2.m3u8',
      ],
    });
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return { ok: true, json: async () => seriesSource } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: [seriesSource] }),
        } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    mockSearchParams = new URLSearchParams(
      'source=prefRate&id=502&title=%E5%80%8D%E9%80%9F%E9%9F%B3%E9%87%8F%E6%B5%8B%E8%AF%95%E5%89%A7&year=2026'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    await waitFor(() => {
      expect(mockArtPlayerInstance).toBeDefined();
    });

    await act(async () => {
      mockArtPlayerEventHandlers.get('ready')?.();
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
      await flushMicrotasks(8);
    });

    if (!mockArtPlayerInstance) throw new Error('ArtPlayer not mounted');
    expect(mockArtPlayerInstance.volume).toBe(0.45);
    expect(mockArtPlayerInstance.playbackRate).toBe(1.5);
    expect(mockArtPlayerInstance.video.playbackRate).toBe(1.5);

    // User changes rate to 1.25x and volume to 0.6 -> persisted.
    mockArtPlayerInstance.video.playbackRate = 1.25;
    mockArtPlayerInstance.playbackRate = 1.25;
    mockArtPlayerInstance.volume = 0.6;
    mockArtPlayerInstance.muted = false;
    await act(async () => {
      mockArtPlayerEventHandlers.get('video:ratechange')?.();
      mockArtPlayerEventHandlers.get('video:volumechange')?.();
      await flushMicrotasks(4);
    });
    expect(localStorage.getItem(PLAYBACK_RATE_STORAGE_KEY)).toBe('1.25');
    expect(localStorage.getItem(PLAYBACK_VOLUME_STORAGE_KEY)).toBe('0.6');

    // Temporary 3x long-press and mute must NOT overwrite persisted values.
    mockArtPlayerInstance.video.playbackRate = 3;
    mockArtPlayerInstance.playbackRate = 3;
    mockArtPlayerInstance.muted = true;
    mockArtPlayerInstance.volume = 0;
    await act(async () => {
      mockArtPlayerEventHandlers.get('video:ratechange')?.();
      mockArtPlayerEventHandlers.get('video:volumechange')?.();
      await flushMicrotasks(4);
    });
    expect(localStorage.getItem(PLAYBACK_RATE_STORAGE_KEY)).toBe('1.25');
    expect(localStorage.getItem(PLAYBACK_VOLUME_STORAGE_KEY)).toBe('0.6');

    // Switch to episode 2 -> native reset to 1x during load must be overridden back to 1.25x.
    mockArtPlayerInstance.video.playbackRate = 1;
    mockArtPlayerInstance.playbackRate = 1;
    await act(async () => {
      mockEpisodeChangeHandler?.(2);
      await flushMicrotasks(8);
    });
    expect(mockArtPlayerInstance.playbackRate).toBe(1.25);
    expect(mockArtPlayerInstance.video.playbackRate).toBe(1.25);
  });

  it('auto-skips intro once with ADR 0009 undo suppression, feeds outroStartSec into L2a prewarm, and runs dismissible 5s outro countdown', async () => {
    const mediaPlaylistText = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:6',
      '#EXTINF:6.000,',
      'seg0.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');
    const seg0Bytes = new Uint8Array([0x47, 0x40, 0x00, 0x10]);

    writeSeriesIntroOutroConfig('片头片尾剧::2026', {
      enabled: true,
      introSec: 90,
      outroSec: 120,
    });
    expect(localStorage.getItem(INTRO_OUTRO_STORAGE_KEY)).toBeTruthy();

    const seriesSource = createSource({
      source: 'skipSrc',
      id: '503',
      title: '片头片尾剧',
      year: '2026',
      source_name: '主线',
      episodes: [
        'https://cdn.example/skip/ep1.m3u8',
        'https://cdn.example/skip/ep2.m3u8',
      ],
    });
    const ep2Fetched: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return { ok: true, json: async () => seriesSource } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: [seriesSource] }),
        } as Response;
      }
      if (url === 'https://cdn.example/skip/ep2.m3u8') {
        ep2Fetched.push(url);
        return {
          ok: true,
          status: 200,
          url,
          headers: new Headers({
            'content-type': 'application/vnd.apple.mpegurl',
          }),
          text: async () => mediaPlaylistText,
        } as unknown as Response;
      }
      if (url === 'https://cdn.example/skip/seg0.ts') {
        ep2Fetched.push(url);
        return {
          ok: true,
          status: 200,
          url,
          headers: new Headers({
            'content-length': String(seg0Bytes.byteLength),
          }),
          arrayBuffer: async () => seg0Bytes.buffer.slice(0),
        } as unknown as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    mockSearchParams = new URLSearchParams(
      'source=skipSrc&id=503&title=%E7%89%87%E5%A4%B4%E7%89%87%E5%B0%BE%E5%89%A7&year=2026'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');

    // Multi-episode series exposes the IntroOutroSkipPopover button in PlayerHeader.
    expect(
      screen.getByRole('button', { name: /片头|跳过片头尾/ })
    ).toBeInTheDocument();

    await act(async () => {
      mockManifestParsedHandlers.at(-1)?.();
      mockArtPlayerEventHandlers.get('video:canplay')?.();
      mockArtPlayerEventHandlers.get('video:playing')?.();
      await flushMicrotasks(8);
    });

    if (!mockArtPlayerInstance) throw new Error('ArtPlayer not mounted');
    const player = mockArtPlayerInstance;
    player.duration = 1200;
    player.video.duration = 1200;
    player.currentTime = 2;
    player.video.currentTime = 2;
    player.video.paused = false;

    // 1) Auto-skip intro at t=2 -> jumps to t=90 and shows undo toast.
    await act(async () => {
      mockArtPlayerEventHandlers.get('video:timeupdate')?.();
      await flushMicrotasks(4);
    });
    expect(player.currentTime).toBe(90);
    expect(screen.getByText('已跳过片头')).toBeInTheDocument();

    // Clicking "撤销" jumps back to t=2 and suppresses re-skip on subsequent timeupdate!
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '撤销' }));
      await flushMicrotasks(4);
    });
    expect(player.currentTime).toBe(2);
    player.video.currentTime = 2;
    await act(async () => {
      mockArtPlayerEventHandlers.get('video:timeupdate')?.();
      await flushMicrotasks(4);
    });
    expect(player.currentTime).toBe(2);

    // 2) outroStartSec = 1200 - 120 = 1080 -> at t=1060 (20s before outro, 140s before EOF),
    //    next-episode L2a prewarm triggers early!
    Object.defineProperty(player.video, 'buffered', {
      configurable: true,
      value: {
        length: 1,
        start: () => 0,
        end: () => 1120,
      },
    });
    player.currentTime = 1060;
    player.video.currentTime = 1060;
    await act(async () => {
      mockArtPlayerEventHandlers.get('video:timeupdate')?.();
      await flushMicrotasks(12);
    });
    expect(ep2Fetched).toEqual([
      'https://cdn.example/skip/ep2.m3u8',
      'https://cdn.example/skip/seg0.ts',
    ]);

    // 3) Reaching outroStartSec (t=1081) starts 5s countdown toast; clicking 取消 stops it.
    player.currentTime = 1081;
    player.video.currentTime = 1081;
    await act(async () => {
      mockArtPlayerEventHandlers.get('video:timeupdate')?.();
      await flushMicrotasks(4);
    });
    expect(screen.getByText(/即将跳过片尾进入第 2 集/)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '取消' }));
      await flushMicrotasks(4);
    });
    expect(
      screen.queryByText(/即将跳过片尾进入第 2 集/)
    ).not.toBeInTheDocument();
    // Stays on episode 1 even after further timeupdates.
    player.currentTime = 1090;
    player.video.currentTime = 1090;
    await act(async () => {
      mockArtPlayerEventHandlers.get('video:timeupdate')?.();
      await flushMicrotasks(4);
    });
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-episode',
      '1'
    );
  });

  it('passes startPosition directly to Hls on Android card-click resume (non-directEntry), while excluding apple-hlsjs', async () => {
    const originalUserAgent = navigator.userAgent;
    const setUserAgent = (ua: string) => {
      Object.defineProperty(navigator, 'userAgent', {
        configurable: true,
        value: ua,
      });
    };
    const seriesSource = createSource({
      source: 'resumeSrc',
      id: '504',
      title: '续播直起剧',
      year: '2026',
      source_name: '直起线',
      episodes: [
        'https://cdn.example/resume/ep1.m3u8',
        'https://cdn.example/resume/ep2.m3u8',
      ],
    });
    mockedGetPlayRecordsForContent.mockResolvedValue({
      'wp:续播直起剧::2026#1': {
        title: '续播直起剧',
        source_name: '直起线',
        cover: 'https://img.example/resume.jpg',
        year: '2026',
        index: 2,
        total_episodes: 2,
        play_time: 320,
        total_time: 1200,
        save_time: Date.now(),
      },
    });
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return { ok: true, json: async () => seriesSource } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: [seriesSource] }),
        } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    try {
      // Android Chrome + card-click entry with prefer=true (directEntry === false)
      setUserAgent(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'
      );
      mockSearchParams = new URLSearchParams(
        'source=resumeSrc&id=504&title=%E7%BB%AD%E6%92%AD%E7%9B%B4%E8%B5%B7%E5%89%A7&year=2026&prefer=true'
      );
      window.history.replaceState(
        {},
        '',
        `/play?${mockSearchParams.toString()}`
      );

      const { unmount } = render(<PlayPage />);
      await screen.findByTestId('episode-selector-sources');
      await act(async () => {
        await flushMicrotasks(12);
      });

      const androidHls = mockCreatedHlsInstances.at(-1);
      // 320s minus the 1.5s resume back-roll margin = 318.5s direct startPosition (not -1)
      expect(androidHls?.config.startPosition).toBe(318.5);
      unmount();

      // Apple iOS (apple-hlsjs + MMS) stays conservatively excluded from direct startPosition (ADR 0006)
      mockCreatedHlsInstances.length = 0;
      const originalManagedMediaSource = (
        window as unknown as { ManagedMediaSource?: unknown }
      ).ManagedMediaSource;
      (
        window as unknown as { ManagedMediaSource?: unknown }
      ).ManagedMediaSource = { isTypeSupported: () => true };
      try {
        setUserAgent(
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
        );
        const { unmount: unmountIos } = render(<PlayPage />);
        await screen.findByTestId('episode-selector-sources');
        await waitFor(() => {
          expect(mockCreatedHlsInstances.length).toBeGreaterThan(0);
        });
        const iosHls = mockCreatedHlsInstances.at(-1);
        expect(iosHls).toBeDefined();
        expect(
          iosHls?.config.startPosition === undefined ||
            iosHls?.config.startPosition === -1
        ).toBe(true);
        unmountIos();
      } finally {
        if (originalManagedMediaSource === undefined) {
          delete (window as unknown as { ManagedMediaSource?: unknown })
            .ManagedMediaSource;
        } else {
          (
            window as unknown as { ManagedMediaSource?: unknown }
          ).ManagedMediaSource = originalManagedMediaSource;
        }
      }
    } finally {
      setUserAgent(originalUserAgent);
    }
  });

  it('retries once in-place (R1) on transient startup fragLoadTimeOut (7ce095e4) instead of popping recovery-exhausted', async () => {
    const singleSource = createSource({
      source: 'ruyiSingle',
      id: '79375',
      title: '凡人修仙传单源',
      year: '2026',
      source_name: '如意主线',
      episodes: ['https://cdn.ryplay12.com/ep29.m3u8'],
    });
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return { ok: true, json: async () => singleSource } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: [singleSource] }),
        } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    mockSearchParams = new URLSearchParams(
      'source=ruyiSingle&id=79375&title=%E5%87%A1%E4%BA%BA%E4%BF%AE%E4%BB%99%E4%BC%A0%E5%8D%95%E6%BA%90&year=2026'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    await waitFor(() => {
      expect(mockCreatedHlsInstances.length).toBeGreaterThan(0);
    });

    const hlsInstance = mockCreatedHlsInstances.at(-1);
    hlsInstance?.startLoad.mockClear();

    // Transient fatal fragLoadTimeOut at t=0 must perform 1 in-place R1 reload, NOT pop failure modal!
    await act(async () => {
      mockHlsErrorHandlers.at(-1)?.('error', {
        fatal: true,
        type: 'networkError',
        details: 'fragLoadTimeOut',
      });
      await flushMicrotasks(8);
    });

    expect(hlsInstance?.startLoad).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole('heading', { name: '当前线路无法继续恢复' })
    ).toBeNull();
  });

  it('fails fast on HTTP 444 manifestLoadError, records dead domain in 10m session memory, and switches directly to healthy domain over dead-domain sibling', async () => {
    const deadPrimary = createSource({
      source: 'jisu1',
      id: '101',
      title: '死链绕过剧',
      year: '2026',
      source_name: '极速1',
      episodes: ['https://vv.jisuzyv.com/play/a/index.m3u8'],
    });
    const deadSibling = createSource({
      source: 'jisu2',
      id: '102',
      title: '死链绕过剧',
      year: '2026',
      source_name: '极速2',
      episodes: ['https://vv.jisuzyv.com/play/b/index.m3u8'],
    });
    const healthyBackup = createSource({
      source: 'ruyiOk',
      id: '103',
      title: '死链绕过剧',
      year: '2026',
      source_name: '如意健康',
      episodes: ['https://cdn.ryplay12.com/play/ok/index.m3u8'],
    });
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return { ok: true, json: async () => deadPrimary } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({
            results: [deadPrimary, deadSibling, healthyBackup],
          }),
        } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    mockSearchParams = new URLSearchParams(
      'source=jisu1&id=101&title=%E6%AD%BB%E9%93%BE%E7%BB%95%E8%BF%87%E5%89%A7&year=2026'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    await waitFor(() => {
      expect(mockCreatedHlsInstances.length).toBeGreaterThan(0);
    });

    // Non-fatal HTTP 444 on manifestLoadError triggers immediate fail-fast + records dead domain + skips jisu2!
    await act(async () => {
      mockHlsErrorHandlers.at(-1)?.('error', {
        fatal: false,
        type: 'networkError',
        details: 'manifestLoadError',
        response: { code: 444 },
      });
      await flushMicrotasks(12);
    });

    expect(isSessionDeadDomain('vv.jisuzyv.com')).toBe(true);
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-source',
      'ruyiOk'
    );
  });

  it('P3: switches across index-shifted sources using episode_titles alignment and syncs URL episode param', async () => {
    const zy360Source = createSource({
      source: 'zy360',
      id: '26134',
      title: '斗破苍穹年番',
      year: '2022',
      source_name: '360资源',
      episodes: [
        'https://vod1.maowushi.com/ep1/index.m3u8',
        'https://vod1.maowushi.com/ep2a/index.m3u8',
        'https://vod1.maowushi.com/ep2b/index.m3u8',
        'https://vod1.maowushi.com/ep3/index.m3u8',
      ],
      episode_titles: ['第01集', '第02话', '第02集', '第03集'],
    });
    const ruyiSource = createSource({
      source: 'ruyi',
      id: '20803',
      title: '斗破苍穹年番',
      year: '2022',
      source_name: '如意资源',
      episodes: [
        'https://cdn.ryplay12.com/ep1/index.m3u8',
        'https://cdn.ryplay12.com/ep2/index.m3u8',
        'https://cdn.ryplay12.com/ep3/index.m3u8',
      ],
      episode_titles: ['第01集', '第02集', '第03集'],
    });
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return { ok: true, json: async () => zy360Source } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: [zy360Source, ruyiSource] }),
        } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    mockSearchParams = new URLSearchParams(
      'source=zy360&id=26134&title=%E6%96%97%E7%A0%B4%E8%8B%8D%E7%A9%B9%E5%B9%B4%E7%95%AA&year=2022&episode=4'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    await waitFor(() => {
      expect(mockCreatedHlsInstances.length).toBeGreaterThan(0);
    });

    await act(async () => {
      mockHlsErrorHandlers.at(-1)?.('error', {
        fatal: false,
        type: 'networkError',
        details: 'manifestLoadError',
        response: { code: 444 },
      });
      await flushMicrotasks(12);
    });

    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-source',
      'ruyi'
    );
    expect(new URLSearchParams(window.location.search).get('episode')).toBe(
      '3'
    );
  });

  it('P2: jumps past an entire dead alternate-host discontinuity block in one step instead of landing on segment #2', async () => {
    const zy360Source = createSource({
      source: 'zy360',
      id: '26135',
      title: '死链广告测试',
      year: '2026',
      source_name: '360资源',
      episodes: ['https://vod1.maowushi.com/ep224/index.m3u8'],
    });
    const mediaPlaylistWithDeadAltBlock = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:5',
      '#EXTINF:100,',
      '/ep224/seg0.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:5,',
      'https://vod.360zyx.vip/ad/1.ts',
      '#EXTINF:5,',
      'https://vod.360zyx.vip/ad/2.ts',
      '#EXTINF:5,',
      'https://vod.360zyx.vip/ad/3.ts',
      '#EXTINF:2.567,',
      'https://vod.360zyx.vip/ad/4.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:100,',
      '/ep224/seg1.ts',
    ].join('\n');

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.startsWith('/api/playback-debug')) {
        return { ok: true, json: async () => ({ enabled: false }) } as Response;
      }
      if (url.startsWith('/api/detail')) {
        return { ok: true, json: async () => zy360Source } as Response;
      }
      if (url.startsWith('/api/search')) {
        return {
          ok: true,
          json: async () => ({ results: [zy360Source] }),
        } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });

    mockSearchParams = new URLSearchParams(
      'source=zy360&id=26135&title=%E6%AD%BB%E9%93%BE%E5%B9%BF%E5%91%8A%E6%B5%8B%E8%AF%95&year=2026'
    );
    window.history.replaceState({}, '', `/play?${mockSearchParams.toString()}`);

    render(<PlayPage />);
    await screen.findByTestId('episode-selector-sources');
    await waitFor(() => {
      expect(mockCreatedHlsInstances.length).toBeGreaterThan(0);
    });

    const hlsInstance = mockCreatedHlsInstances.at(-1);
    const loaderCtor = hlsInstance?.config?.loader;
    expect(loaderCtor).toBeDefined();

    const video = mockArtPlayerInstance?.video;
    expect(video).toBeDefined();
    if (!video || !loaderCtor) return;
    Object.defineProperty(video, 'duration', {
      value: 217.567,
      configurable: true,
    });
    Object.defineProperty(video, 'buffered', {
      value: { length: 1, start: () => 0, end: () => 100 },
      configurable: true,
    });
    video.currentTime = 99.2;

    // Feed media playlist through loader so latestMediaPlaylistRef & adSkipWindows populate,
    // then trigger fatal fragLoadTimeOut on the 1st dead ad segment.
    await act(async () => {
      const loaderInstance = new loaderCtor(hlsInstance?.config || {});
      const callbacks: {
        onSuccess: (
          response: { data: string; url: string },
          stats: Record<string, unknown>,
          context: Record<string, unknown>
        ) => void;
      } = { onSuccess: jest.fn() };
      loaderInstance.load(
        { type: 'level', url: 'https://vod1.maowushi.com/ep224/index.m3u8' },
        {},
        callbacks
      );
      callbacks.onSuccess(
        {
          url: 'https://vod1.maowushi.com/ep224/index.m3u8',
          data: mediaPlaylistWithDeadAltBlock,
        },
        {},
        {
          type: 'level',
          url: 'https://vod1.maowushi.com/ep224/index.m3u8',
        }
      );
      await flushMicrotasks(8);

      mockHlsErrorHandlers.at(-1)?.('error', {
        fatal: true,
        type: 'networkError',
        details: 'fragLoadTimeOut',
        frag: {
          start: 100,
          end: 105,
          duration: 5,
          url: 'https://vod.360zyx.vip/ad/1.ts',
        },
      });
      await flushMicrotasks(8);
    });

    // Cleared the entire 17.567s dead ad block (100..117.567 -> ~117.92s) in ONE jump!
    expect(video.currentTime).toBeGreaterThanOrEqual(117.5);
    expect(hlsInstance?.startLoad).toHaveBeenCalledWith(expect.any(Number));
    expect(screen.getByTestId('episode-selector-sources')).toHaveAttribute(
      'data-source',
      'zy360'
    );
  });
});
