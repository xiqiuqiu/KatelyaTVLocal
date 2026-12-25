import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import DiscoverPage from './page';

let mockSearchParams = new URLSearchParams();
const replace = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  useSearchParams: () => mockSearchParams,
}));

jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

jest.mock('@/components/VideoCard', () => ({
  __esModule: true,
  default: ({ title }: { title: string }) => <div>{title}</div>,
}));

describe('DiscoverPage', () => {
  beforeEach(() => {
    mockSearchParams = new URLSearchParams();
    replace.mockReset();
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/tmdb/genre/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ genres: [{ id: 18, name: '剧情' }] }),
        } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [
            {
              id: 101,
              title: '星际穿越',
              release_date: '2014-11-07',
              vote_average: 8.6,
              poster_path: '/poster.jpg',
            },
          ],
          total_pages: 2,
          total_results: 12000,
        }),
      } as Response;
    }) as typeof fetch;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('reads initial filters from URL and syncs filter changes back to URL', async () => {
    mockSearchParams = new URLSearchParams(
      'media=tv&genres=18&yearRange=2010s&minRating=8&language=ja&sortBy=vote_average.desc'
    );

    render(<DiscoverPage />);

    await screen.findByText('星际穿越');
    expect(screen.queryByText(/共 .* 个结果/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '剧集' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByRole('button', { name: '8 分以上' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByRole('button', { name: '日语' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByRole('button', { name: '评分' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    fireEvent.click(screen.getByRole('button', { name: '重置筛选' }));
    expect(replace).toHaveBeenLastCalledWith('/discover?media=tv', {
      scroll: false,
    });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '人气' })).toHaveAttribute(
        'aria-pressed',
        'true'
      )
    );
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(3));
  });

  it('hides the filter panel and avoids TMDB jargon when service is disabled', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/tmdb/genre/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ genres: [] }),
        } as Response;
      }
      return {
        ok: false,
        status: 503,
        json: async () => ({}),
      } as Response;
    }) as typeof fetch;

    render(<DiscoverPage />);

    expect(await screen.findByText('筛选功能暂未开启')).toBeInTheDocument();
    expect(screen.queryByText(/TMDB/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: '筛选条件' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '浏览热门电影' })).toHaveAttribute(
      'href',
      '/douban?type=movie&tv=0'
    );
  });

  it('hides empty genre row, retries on error, and offers 重置筛选 on empty filtered results', async () => {
    let discoverCalls = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/tmdb/genre/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ genres: [] }),
        } as Response;
      }
      discoverCalls += 1;
      if (discoverCalls === 1) {
        return { ok: false, status: 500, json: async () => ({}) } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ results: [], total_pages: 1 }),
      } as Response;
    }) as typeof fetch;

    mockSearchParams = new URLSearchParams('minRating=9');
    render(<DiscoverPage />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '筛选加载失败，请稍后重试'
    );
    expect(screen.queryByText('类型')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(
      await screen.findByText('这个组合下没有找到影片。')
    ).toBeInTheDocument();
    const resetButtons = screen.getAllByRole('button', { name: '重置筛选' });
    expect(resetButtons.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(resetButtons[resetButtons.length - 1]);
    await waitFor(() =>
      expect(replace).toHaveBeenLastCalledWith('/discover', { scroll: false })
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: '重置筛选' })
      ).not.toBeInTheDocument()
    );
  });

  it('auto-loads next page in TV mode without a manual 加载更多 button when focus enters the trailing row', async () => {
    const requestedPages: number[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/tmdb/genre/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ genres: [{ id: 28, name: '动作' }] }),
        } as Response;
      }
      const parsed = new URL(url, 'https://tv.local');
      const page = Number(parsed.searchParams.get('page') || '1');
      requestedPages.push(page);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: Array.from({ length: 6 }, (_, i) => ({
            id: page * 100 + i,
            title: `筛选片-${page}-${i}`,
            poster_path: `/p-${page}-${i}.jpg`,
            release_date: '2025-01-01',
            vote_average: 8.1,
          })),
          total_pages: 3,
        }),
      } as Response;
    }) as typeof fetch;

    mockSearchParams = new URLSearchParams('tv=1');
    render(<DiscoverPage />);

    const lastCard = await screen.findByText('筛选片-1-5');
    expect(
      screen.queryByRole('button', { name: '加载更多' })
    ).not.toBeInTheDocument();

    const focusButton = document.createElement('button');
    lastCard.parentElement?.appendChild(focusButton);
    fireEvent.focusIn(focusButton);

    await waitFor(() => expect(requestedPages).toEqual([1, 2]));
    expect(await screen.findByText('筛选片-2-0')).toBeInTheDocument();
  });
});
