import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import Swal from 'sweetalert2';

import * as dbClient from '@/lib/db.client';
import {
  markSeriesUpdateSeen,
  resolveSeriesContentKey,
  SERIES_DETAIL_CACHE_STORAGE_KEY,
} from '@/lib/series-updates';

import HistoryPage from './page';

const push = jest.fn();
let mockSearchParams = new URLSearchParams();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => mockSearchParams,
}));

jest.mock('sweetalert2', () => ({
  fire: jest.fn(),
}));

jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

jest.mock('@/lib/db.client', () => ({
  clearAllPlayRecords: jest.fn(),
  deletePlayRecordByKey: jest.fn(),
  getAllPlayRecords: jest.fn(),
  subscribeToDataUpdates: jest.fn(() => jest.fn()),
}));

function mockRecords() {
  return {
    'cdp-src+keep+id&hash#eq=1': {
      title: '特殊记录',
      source_name: 'CDP测试源',
      year: '2026',
      cover: '',
      index: 2,
      total_episodes: 12,
      play_time: 90,
      total_time: 1800,
      save_time: 2,
      search_title: '特殊记录',
    },
    'source-b+2': {
      title: '普通记录',
      source_name: '测试源',
      year: '2025',
      cover: '',
      index: 1,
      total_episodes: 1,
      play_time: 30,
      total_time: 300,
      save_time: 1,
      search_title: '普通记录',
    },
  };
}

describe('HistoryPage', () => {
  beforeEach(() => {
    localStorage.clear();
    mockSearchParams = new URLSearchParams();
    push.mockReset();
    (Swal.fire as jest.Mock).mockResolvedValue({ isConfirmed: true });
    (dbClient.getAllPlayRecords as jest.Mock).mockResolvedValue(mockRecords());
    (dbClient.deletePlayRecordByKey as jest.Mock).mockResolvedValue(undefined);
    (dbClient.clearAllPlayRecords as jest.Mock).mockResolvedValue(undefined);
    (dbClient.subscribeToDataUpdates as jest.Mock).mockReturnValue(jest.fn());
  });

  afterEach(() => {
    delete (global as { fetch?: typeof fetch }).fetch;
    jest.clearAllMocks();
  });

  it('renders whole-row clickable records with natural Chinese episode metadata and no primary row buttons', async () => {
    const { container } = render(<HistoryPage />);

    await screen.findAllByText('特殊记录');
    expect(container.querySelector('button button')).toBeNull();
    expect(container.querySelector('.ui-primary-button')).toBeNull();
    expect(screen.queryByRole('link', { name: '返回首页' })).toBeNull();
    expect(screen.queryByText('CDP测试源')).not.toBeInTheDocument();
    expect(screen.queryByText('共 2 条')).not.toBeInTheDocument();
    expect(screen.getByText('第 2 集')).toBeInTheDocument();
    expect(screen.getByText('共 12 集')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '继续播放 特殊记录' }));

    expect(push).toHaveBeenCalledTimes(1);
    const href = push.mock.calls[0][0] as string;
    const params = new URLSearchParams(href.split('?')[1]);
    expect(params.get('source')).toBe('cdp-src');
    expect(params.get('id')).toBe('keep+id&hash#eq=1');
    expect(params.get('from')).toBe('playrecord');
  });

  it('groups records by local date and toggles row selection in management mode', async () => {
    const records = mockRecords();
    const now = Date.now();
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    (dbClient.getAllPlayRecords as jest.Mock).mockResolvedValue({
      'source-today+1': {
        ...records['source-b+2'],
        title: '今天的影片',
        search_title: '今天的影片',
        save_time: now,
      },
      'source-yesterday+2': {
        ...records['source-b+2'],
        title: '昨天的影片',
        search_title: '昨天的影片',
        save_time: yesterday.getTime(),
      },
      'source-b+2': records['source-b+2'],
    });
    render(<HistoryPage />);
    expect(
      await screen.findByRole('region', { name: '今天' })
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: '昨天' })).getByText(
        '昨天的影片',
        { selector: 'span.line-clamp-2' }
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '更早' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '清空全部历史' })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '管理记录' }));
    expect(
      screen.getByRole('button', { name: '清空全部历史' })
    ).toBeInTheDocument();

    const rowButton = screen.getByRole('button', {
      name: '选择播放记录 今天的影片',
    });
    fireEvent.click(rowButton);
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByText('已选 1 条')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '完成管理' }));
    expect(
      screen.queryByRole('button', { name: '清空全部历史' })
    ).not.toBeInTheDocument();
  });

  it('cancels desktop deletion and deletes all grouped source keys only after confirmation without navigating', async () => {
    const records = mockRecords();
    (dbClient.getAllPlayRecords as jest.Mock).mockResolvedValue({
      ...records,
      'other-source+legacy': {
        ...records['cdp-src+keep+id&hash#eq=1'],
        save_time: 1,
      },
    });
    render(<HistoryPage />);
    await screen.findAllByText('特殊记录');
    (Swal.fire as jest.Mock).mockResolvedValueOnce({ isConfirmed: false });
    fireEvent.click(screen.getByRole('button', { name: '删除 特殊记录' }));
    await waitFor(() =>
      expect(Swal.fire).toHaveBeenCalledWith(
        expect.objectContaining({ focusCancel: true })
      )
    );
    expect(push).not.toHaveBeenCalled();
    expect(dbClient.deletePlayRecordByKey).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '删除 特殊记录' }));
    await waitFor(() =>
      expect(dbClient.deletePlayRecordByKey).toHaveBeenCalledWith(
        'other-source+legacy'
      )
    );
    expect(dbClient.deletePlayRecordByKey).toHaveBeenCalledWith(
      'cdp-src+keep+id&hash#eq=1'
    );
    expect(push).not.toHaveBeenCalled();
  });

  it('deletes one record through the single-record API path', async () => {
    render(<HistoryPage />);

    await screen.findAllByText('特殊记录');
    fireEvent.click(screen.getByRole('button', { name: '删除 特殊记录' }));

    await waitFor(() => {
      expect(dbClient.deletePlayRecordByKey).toHaveBeenCalledWith(
        'cdp-src+keep+id&hash#eq=1'
      );
    });
    expect(dbClient.clearAllPlayRecords).not.toHaveBeenCalled();
  });

  it('keeps TV mode on every resume route and defaults destructive confirmation to cancel', async () => {
    mockSearchParams.set('tv', '1');
    render(<HistoryPage />);
    await screen.findAllByText('特殊记录');
    fireEvent.click(screen.getByRole('button', { name: '继续播放 特殊记录' }));
    for (const [href] of push.mock.calls) {
      const params = new URLSearchParams(href.split('?')[1]);
      expect(params.get('tv')).toBe('1');
      expect(params.get('id')).toBe('keep+id&hash#eq=1');
    }
    (Swal.fire as jest.Mock).mockResolvedValueOnce({ isConfirmed: false });
    fireEvent.click(screen.getByRole('button', { name: '删除 特殊记录' }));
    await waitFor(() =>
      expect(Swal.fire).toHaveBeenCalledWith(
        expect.objectContaining({ focusCancel: true })
      )
    );
    expect(dbClient.deletePlayRecordByKey).not.toHaveBeenCalled();
  });

  it('deletes selected records one by one and keeps clear-all separate', async () => {
    render(<HistoryPage />);

    await screen.findAllByText('特殊记录');
    fireEvent.click(screen.getByRole('button', { name: '管理记录' }));
    fireEvent.click(screen.getByRole('button', { name: '全选' }));
    fireEvent.click(screen.getByRole('button', { name: /删除已选/ }));

    await waitFor(() => {
      expect(dbClient.deletePlayRecordByKey).toHaveBeenCalledTimes(2);
    });
    expect(dbClient.deletePlayRecordByKey).toHaveBeenCalledWith(
      'cdp-src+keep+id&hash#eq=1'
    );
    expect(dbClient.deletePlayRecordByKey).toHaveBeenCalledWith('source-b+2');
    expect(dbClient.clearAllPlayRecords).not.toHaveBeenCalled();
  });

  it('uses clear-all only from the explicit clear-all action', async () => {
    render(<HistoryPage />);

    await screen.findAllByText('特殊记录');
    fireEvent.click(screen.getByRole('button', { name: '管理记录' }));
    fireEvent.click(screen.getByRole('button', { name: '清空全部历史' }));

    await waitFor(() => {
      expect(dbClient.clearAllPlayRecords).toHaveBeenCalledTimes(1);
    });
    expect(dbClient.deletePlayRecordByKey).not.toHaveBeenCalled();
  });

  it('caps initial history rows at 20 and reveals more on demand', async () => {
    const manyRecords: Record<string, dbClient.PlayRecord> = {};
    for (let i = 1; i <= 24; i += 1) {
      manyRecords[`source-a+${i}`] = {
        title: `影片记录${i}`,
        source_name: '测试源',
        year: '2026',
        cover: '',
        index: 1,
        total_episodes: 1,
        play_time: 100,
        total_time: 1000,
        save_time: 100 - i,
        search_title: `影片记录${i}`,
      };
    }
    (dbClient.getAllPlayRecords as jest.Mock).mockResolvedValue(manyRecords);

    render(<HistoryPage />);

    expect(
      await screen.findByRole('button', { name: '继续播放 影片记录1' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '继续播放 影片记录20' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '继续播放 影片记录21' })
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '显示更多历史' }));
    expect(
      screen.getByRole('button', { name: '继续播放 影片记录21' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '继续播放 影片记录24' })
    ).toBeInTheDocument();
  });

  it('auto-loads remaining history rows in TV mode when focus reaches the trailing rows without a manual button', async () => {
    mockSearchParams.set('tv', '1');
    const manyRecords: Record<string, dbClient.PlayRecord> = {};
    for (let i = 1; i <= 24; i += 1) {
      manyRecords[`source-a+${i}`] = {
        title: `电视记录${i}`,
        source_name: '测试源',
        year: '2026',
        cover: '',
        index: 1,
        total_episodes: 1,
        play_time: 100,
        total_time: 1000,
        save_time: 100 - i,
        search_title: `电视记录${i}`,
      };
    }
    (dbClient.getAllPlayRecords as jest.Mock).mockResolvedValue(manyRecords);

    render(<HistoryPage />);

    const row20 = await screen.findByRole('button', {
      name: '继续播放 电视记录20',
    });
    expect(
      screen.queryByRole('button', { name: '显示更多历史' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '继续播放 电视记录21' })
    ).not.toBeInTheDocument();

    fireEvent.focusIn(row20);

    expect(
      await screen.findByRole('button', { name: '继续播放 电视记录21' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '继续播放 电视记录24' })
    ).toBeInTheDocument();
  });

  it('keeps TV mode history rows in flex layout without trapping row content in a narrow grid column or overlaying the delete button', async () => {
    mockSearchParams.set('tv', '1');
    const { container } = render(<HistoryPage />);

    await screen.findAllByText('特殊记录');
    const row = container.querySelector('.ui-history-row');
    expect(row).not.toBeNull();
    expect(row?.children).toHaveLength(2);
    expect(row?.children[0]).toHaveClass('ui-history-main');
    expect(row?.children[1]).toHaveClass('ui-icon-button');

    const themeCss = fs.readFileSync(
      path.join(process.cwd(), 'src/styles/ui-theme.css'),
      'utf8'
    );
    const historyRowBlocks =
      themeCss.match(/[^{}]*\.ui-history-row[^{]*\{[^}]*\}/g) ?? [];
    expect(historyRowBlocks.length).toBeGreaterThan(0);
    for (const block of historyRowBlocks) {
      expect(block).not.toMatch(/grid-template-columns/);
      expect(block).not.toMatch(/position:\s*absolute/);
    }
  });

  it('never badges an old completed show being watched mid-way', async () => {
    (dbClient.getAllPlayRecords as jest.Mock).mockResolvedValue({
      'source-a+old39': {
        title: '老完结剧',
        source_name: '测试源',
        year: '2020',
        cover: '',
        index: 7,
        total_episodes: 39,
        play_time: 900,
        total_time: 2700,
        save_time: 100,
        search_title: '老完结剧',
      },
    });

    (global as { fetch?: typeof fetch }).fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ episodes: new Array(39).fill('ep') }),
    })) as unknown as typeof fetch;

    render(<HistoryPage />);

    await screen.findByRole('button', { name: '继续播放 老完结剧' });
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText('第 7 集')).toBeInTheDocument();
    expect(screen.getByText('共 39 集')).toBeInTheDocument();
    expect(screen.queryByText(/新 \+/)).not.toBeInTheDocument();
  });

  it('shows badge + synced total for caught-up 12/12 growing to 13, navigates with episode=13, and marks seen', async () => {
    (dbClient.getAllPlayRecords as jest.Mock).mockResolvedValue({
      'source-a+caughtup': {
        title: '追平热播剧',
        source_name: '测试源',
        year: '2026',
        cover: '',
        index: 12,
        total_episodes: 12,
        play_time: 2300,
        total_time: 2400,
        save_time: 200,
        search_title: '追平热播剧',
      },
    });

    (global as { fetch?: typeof fetch }).fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ episodes: new Array(13).fill('ep') }),
    })) as unknown as typeof fetch;

    render(<HistoryPage />);

    const badge = await screen.findByText('新 +1 集');
    expect(badge).toHaveAttribute('data-series-update-badge', 'true');
    expect(badge).toHaveAttribute('data-favorite-update-badge', 'true');
    expect(badge).toHaveAttribute('aria-label', '新增 1 集，更新至第 13 集');
    expect(screen.getByText('第 12 集')).toBeInTheDocument();
    expect(screen.getByText('共 13 集')).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: '继续播放 追平热播剧' })
    );

    expect(push).toHaveBeenCalledTimes(1);
    const href = push.mock.calls[0][0] as string;
    const params = new URLSearchParams(href.split('?')[1]);
    expect(params.get('source')).toBe('source-a');
    expect(params.get('id')).toBe('caughtup');
    expect(params.get('episode')).toBe('13');
    expect(params.get('from')).toBe('playrecord');

    await waitFor(() => {
      expect(screen.queryByText('新 +1 集')).not.toBeInTheDocument();
    });
  });

  it('shows badge for in-progress 12/12 growing to 13 and navigates without episode=13', async () => {
    (dbClient.getAllPlayRecords as jest.Mock).mockResolvedValue({
      'source-a+inprogress': {
        title: '在看热播剧',
        source_name: '测试源',
        year: '2026',
        cover: '',
        index: 12,
        total_episodes: 12,
        play_time: 600,
        total_time: 2400,
        save_time: 200,
        search_title: '在看热播剧',
      },
    });

    (global as { fetch?: typeof fetch }).fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ episodes: new Array(13).fill('ep') }),
    })) as unknown as typeof fetch;

    render(<HistoryPage />);

    expect(await screen.findByText('新 +1 集')).toBeInTheDocument();
    expect(screen.getByText('共 13 集')).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: '继续播放 在看热播剧' })
    );

    expect(push).toHaveBeenCalledTimes(1);
    const href = push.mock.calls[0][0] as string;
    const params = new URLSearchParams(href.split('?')[1]);
    expect(params.get('source')).toBe('source-a');
    expect(params.get('id')).toBe('inprogress');
    expect(params.get('episode')).toBeNull();
    expect(params.get('from')).toBe('playrecord');

    await waitFor(() => {
      expect(screen.queryByText('新 +1 集')).not.toBeInTheDocument();
    });
  });

  it('hydrates cached episode counts from shared cache with zero fetch calls and syncs external markSeriesUpdateSeen', async () => {
    const contentKey = resolveSeriesContentKey({
      title: '共享缓存历史剧',
      year: '2026',
    });
    localStorage.setItem(
      SERIES_DETAIL_CACHE_STORAGE_KEY,
      JSON.stringify({
        'source-home+999': {
          totalEpisodes: 14,
          fetchedAt: Date.now(),
          contentKey,
        },
      })
    );

    (dbClient.getAllPlayRecords as jest.Mock).mockResolvedValue({
      'source-history+1': {
        title: '共享缓存历史剧',
        source_name: '测试源',
        year: '2026',
        cover: '',
        index: 12,
        total_episodes: 12,
        play_time: 2300,
        total_time: 2400,
        save_time: 300,
        search_title: '共享缓存历史剧',
      },
    });

    const mockFetch = jest.fn();
    (global as { fetch?: typeof fetch }).fetch =
      mockFetch as unknown as typeof fetch;

    render(<HistoryPage />);

    expect(await screen.findByText('新 +2 集')).toBeInTheDocument();
    expect(screen.getByText('共 14 集')).toBeInTheDocument();
    expect(mockFetch).not.toHaveBeenCalled();

    act(() => {
      markSeriesUpdateSeen(
        { routeKey: 'source-home+999', title: '共享缓存历史剧', year: '2026' },
        14
      );
    });

    await waitFor(() => {
      expect(screen.queryByText('新 +2 集')).not.toBeInTheDocument();
    });
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
