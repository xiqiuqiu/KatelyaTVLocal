/* eslint-disable @next/next/no-img-element */
import { act, fireEvent, render, screen } from '@testing-library/react';

import * as dbClient from '@/lib/db.client';
import { __resetFavoritesStoreForTests } from '@/lib/favorites-store.client';
import {
  markSeriesUpdateSeen,
  resolveSeriesContentKey,
  SERIES_DETAIL_CACHE_STORAGE_KEY,
  SERIES_UPDATE_BASELINES_STORAGE_KEY,
} from '@/lib/series-updates';

import ContinueWatching from '@/components/ContinueWatching';

const push = jest.fn();
const mockPlaybackPreparationStart = jest.fn();

jest.mock('next/image', () => ({
  __esModule: true,
  default: ({ alt, src }: { alt: string; src: string }) => (
    <img alt={alt} src={src} />
  ),
}));

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
}));

jest.mock(
  '@/components/playback-preparation/PlaybackPreparationProvider',
  () => ({
    usePlaybackPreparation: () => ({
      active: true,
      start: mockPlaybackPreparationStart,
      markFrameReady: jest.fn(),
      markTerminalFailure: jest.fn(),
      cancel: jest.fn(),
    }),
  })
);

jest.mock('@/components/ImagePlaceholder', () => ({
  ImagePlaceholder: () => <div data-testid='image-placeholder' />,
}));

jest.mock('@/components/ScrollableRow', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

jest.mock('@/lib/db.client', () => ({
  deleteFavorite: jest.fn(),
  deletePlayRecord: jest.fn(),
  deletePlayRecordByKey: jest.fn(),
  generateStorageKey: (source: string, id: string) => `${source}+${id}`,
  getAllFavorites: jest.fn(async () => ({})),
  getRecentPlayRecords: jest.fn(),
  saveFavorite: jest.fn(),
  subscribeToDataUpdates: jest.fn(() => jest.fn()),
}));

function makeRecord(
  overrides: Partial<dbClient.PlayRecord> = {}
): dbClient.PlayRecord {
  return {
    title: '热播剧',
    source_name: '测试源',
    cover: 'https://example.com/poster.jpg',
    year: '2026',
    index: 12,
    total_episodes: 12,
    play_time: 2650,
    total_time: 2700,
    save_time: 1000,
    search_title: '热播剧',
    ...overrides,
  };
}

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

describe('ContinueWatching unified series updates', () => {
  const originalFetch = globalThis.fetch;
  let mockFetch: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    __resetFavoritesStoreForTests();
    push.mockReset();
    mockPlaybackPreparationStart.mockReset();

    mockFetch = jest.fn();
    globalThis.fetch = mockFetch as unknown as typeof fetch;

    (dbClient.getAllFavorites as jest.Mock).mockResolvedValue({});
    (dbClient.subscribeToDataUpdates as jest.Mock).mockReturnValue(jest.fn());
  });

  afterEach(() => {
    jest.useRealTimers();
    globalThis.fetch = originalFetch;
    __resetFavoritesStoreForTests();
    localStorage.clear();
    jest.clearAllMocks();
  });

  it('shows no update badge for an old 39-episode show watched at episode 7', async () => {
    (dbClient.getRecentPlayRecords as jest.Mock).mockResolvedValue({
      's1+old39': makeRecord({
        title: '老完结剧',
        search_title: '老完结剧',
        year: '2020',
        index: 7,
        total_episodes: 39,
        play_time: 900,
        total_time: 2700,
      }),
    });
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ episodes: new Array(39).fill('ep') }),
    });

    render(<ContinueWatching />);

    await act(async () => {
      await flushMicrotasks();
    });

    expect(dbClient.getRecentPlayRecords).toHaveBeenCalledWith(50);
    expect(screen.getByText('老完结剧')).toBeInTheDocument();
    expect(screen.getByText('第 7 集')).toBeInTheDocument();
    expect(screen.getByText('共 39 集')).toBeInTheDocument();
    expect(mockFetch).not.toHaveBeenCalled();

    await act(async () => {
      jest.advanceTimersByTime(800);
      await flushMicrotasks();
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][0]).toBe('/api/detail?source=s1&id=old39');
    expect(screen.queryByText(/新 \+/)).not.toBeInTheDocument();
  });

  it('badges caught-up ep 12/12 when /api/detail returns 13, syncs footer to 共 13 集, navigates with ?episode=13, and marks seen', async () => {
    (dbClient.getRecentPlayRecords as jest.Mock).mockResolvedValue({
      's1+show12': makeRecord({
        title: '追平热播剧',
        search_title: '追平热播剧',
        index: 12,
        total_episodes: 12,
        play_time: 2650,
        total_time: 2700,
      }),
    });
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ episodes: new Array(13).fill('ep') }),
    });

    render(<ContinueWatching />);

    await act(async () => {
      await flushMicrotasks();
    });

    expect(screen.getByText('共 12 集')).toBeInTheDocument();
    expect(screen.queryByText('新 +1 集')).not.toBeInTheDocument();

    await act(async () => {
      jest.advanceTimersByTime(800);
      await flushMicrotasks();
    });

    const badge = screen.getByText('新 +1 集');
    expect(badge).toHaveAttribute('data-series-update-badge', 'true');
    expect(badge).toHaveAttribute('data-favorite-update-badge', 'true');
    expect(badge).toHaveAttribute('aria-label', '新增 1 集，更新至第 13 集');
    expect(screen.getByText('第 12 集')).toBeInTheDocument();
    expect(screen.getByText('共 13 集')).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: '继续播放 追平热播剧' })
    );

    expect(mockPlaybackPreparationStart).toHaveBeenCalledTimes(1);
    const href = mockPlaybackPreparationStart.mock.calls[0][0].href as string;
    const params = new URL(href, 'http://localhost').searchParams;
    expect(params.get('source')).toBe('s1');
    expect(params.get('id')).toBe('show12');
    expect(params.get('from')).toBe('playrecord');
    expect(params.get('episode')).toBe('13');

    // Marking seen advances baseline and immediately clears the badge
    const storedBaselines = JSON.parse(
      localStorage.getItem(SERIES_UPDATE_BASELINES_STORAGE_KEY) || '{}'
    ) as Record<string, number>;
    const contentKey = resolveSeriesContentKey({
      title: '追平热播剧',
      year: '2026',
    });
    expect(storedBaselines[`ck:${contentKey}`]).toBe(13);
    expect(screen.queryByText('新 +1 集')).not.toBeInTheDocument();
  });

  it('badges in-progress ep 12/12 when /api/detail returns 13 WITHOUT appending ?episode=13', async () => {
    (dbClient.getRecentPlayRecords as jest.Mock).mockResolvedValue({
      's1+inprog12': makeRecord({
        title: '未看完热播剧',
        search_title: '未看完热播剧',
        index: 12,
        total_episodes: 12,
        play_time: 900,
        total_time: 2700,
      }),
    });
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ episodes: new Array(13).fill('ep') }),
    });

    render(<ContinueWatching />);

    await act(async () => {
      await flushMicrotasks();
    });

    await act(async () => {
      jest.advanceTimersByTime(800);
      await flushMicrotasks();
    });

    expect(screen.getByText('新 +1 集')).toBeInTheDocument();
    expect(screen.getByText('共 13 集')).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: '继续播放 未看完热播剧' })
    );

    expect(mockPlaybackPreparationStart).toHaveBeenCalledTimes(1);
    const href = mockPlaybackPreparationStart.mock.calls[0][0].href as string;
    const params = new URL(href, 'http://localhost').searchParams;
    expect(params.get('source')).toBe('s1');
    expect(params.get('id')).toBe('inprog12');
    expect(params.get('from')).toBe('playrecord');
    expect(params.has('episode')).toBe(false);
  });

  it('hydrates from 30m TTL detail cache and avoids fetching /api/detail', async () => {
    const contentKey = resolveSeriesContentKey({
      title: '缓存热播剧',
      year: '2026',
    });
    localStorage.setItem(
      SERIES_DETAIL_CACHE_STORAGE_KEY,
      JSON.stringify({
        's1+cached12': {
          totalEpisodes: 14,
          fetchedAt: Date.now(),
          contentKey,
        },
      })
    );

    (dbClient.getRecentPlayRecords as jest.Mock).mockResolvedValue({
      's1+cached12': makeRecord({
        title: '缓存热播剧',
        search_title: '缓存热播剧',
        index: 12,
        total_episodes: 12,
        play_time: 2650,
        total_time: 2700,
      }),
    });

    render(<ContinueWatching />);

    await act(async () => {
      await flushMicrotasks();
    });

    // Hydrated immediately before the 800ms idle task runs
    expect(screen.getByText('新 +2 集')).toBeInTheDocument();
    expect(screen.getByText('共 14 集')).toBeInTheDocument();

    await act(async () => {
      jest.advanceTimersByTime(800);
      await flushMicrotasks();
    });

    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('skips background /api/detail refresh for single-episode movies', async () => {
    (dbClient.getRecentPlayRecords as jest.Mock).mockResolvedValue({
      's1+movie1': makeRecord({
        title: '单集电影',
        search_title: '单集电影',
        index: 1,
        total_episodes: 1,
        play_time: 1200,
        total_time: 5400,
      }),
    });

    render(<ContinueWatching />);

    await act(async () => {
      await flushMicrotasks();
    });

    await act(async () => {
      jest.advanceTimersByTime(800);
      await flushMicrotasks();
    });

    expect(screen.getByText('单集电影')).toBeInTheDocument();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(screen.queryByText(/新 \+/)).not.toBeInTheDocument();
  });

  it('clears home card badge immediately when another view marks the series seen', async () => {
    const contentKey = resolveSeriesContentKey({
      title: '同步测试剧',
      year: '2026',
    });
    localStorage.setItem(
      SERIES_DETAIL_CACHE_STORAGE_KEY,
      JSON.stringify({
        's1+sync12': {
          totalEpisodes: 13,
          fetchedAt: Date.now(),
          contentKey,
        },
      })
    );

    (dbClient.getRecentPlayRecords as jest.Mock).mockResolvedValue({
      's1+sync12': makeRecord({
        title: '同步测试剧',
        search_title: '同步测试剧',
        index: 12,
        total_episodes: 12,
        play_time: 2650,
        total_time: 2700,
      }),
    });

    render(<ContinueWatching />);

    await act(async () => {
      await flushMicrotasks();
    });

    expect(screen.getByText('新 +1 集')).toBeInTheDocument();

    act(() => {
      markSeriesUpdateSeen(
        {
          routeKey: 'other-source+999',
          title: '同步测试剧',
          year: '2026',
        },
        13
      );
    });

    expect(screen.queryByText('新 +1 集')).not.toBeInTheDocument();
  });

  it('cancels deferred idle refresh when unmounted before idle delay and ignores in-flight results after unmount', async () => {
    (dbClient.getRecentPlayRecords as jest.Mock).mockResolvedValue({
      's1+unmount1': makeRecord({
        title: '卸载前取消剧',
        search_title: '卸载前取消剧',
        index: 12,
        total_episodes: 12,
      }),
    });

    const firstRender = render(<ContinueWatching />);

    await act(async () => {
      await flushMicrotasks();
    });

    firstRender.unmount();

    await act(async () => {
      jest.advanceTimersByTime(1000);
      await flushMicrotasks();
    });

    expect(mockFetch).not.toHaveBeenCalled();

    // Now test unmount while fetch is in flight
    let resolveFetch!: (res: Response) => void;
    mockFetch.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );

    const secondRender = render(<ContinueWatching />);

    await act(async () => {
      await flushMicrotasks();
    });

    await act(async () => {
      jest.advanceTimersByTime(800);
      await flushMicrotasks();
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    secondRender.unmount();

    await act(async () => {
      resolveFetch({
        ok: true,
        json: async () => ({ episodes: new Array(15).fill('ep') }),
      } as Response);
      await flushMicrotasks();
    });

    expect(screen.queryByText('新 +3 集')).not.toBeInTheDocument();
  });
});
