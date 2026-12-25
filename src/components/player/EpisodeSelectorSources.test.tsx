import { fireEvent, render, screen } from '@testing-library/react';

import { buildSourceAvailabilityList } from '@/lib/source-availability';
import type { SearchResult } from '@/lib/types';

import EpisodeSelectorSources from './EpisodeSelectorSources';

const sources: SearchResult[] = ['backup', 'current'].map((source) => ({
  source,
  id: '1',
  source_name: source === 'current' ? '当前源' : '备用源',
  title: '测试影片',
  year: '2026',
  poster: '',
  episodes: [`https://example.com/${source}.m3u8`],
}));

const sourceAvailabilityList = buildSourceAvailabilityList({
  sources,
  currentSourceKey: 'current-1',
  currentEpisodeIndex: 0,
  statuses: new Map(
    sources.map((source) => [`${source.source}-1`, { kind: 'direct' }])
  ),
});

describe('EpisodeSelectorSources progressive discovery', () => {
  it.each([
    { loading: true, error: null, message: '正在获取更多线路...' },
    {
      loading: false,
      error: '搜索失败',
      message: '更多线路获取失败，仍可使用已有线路。',
    },
  ])(
    'keeps known sources usable while discovery is $message',
    ({ loading, error, message }) => {
      const onSourceClick = jest.fn();
      render(
        <EpisodeSelectorSources
          sourceSearchLoading={loading}
          sourceSearchError={error}
          sourceAvailabilityList={sourceAvailabilityList}
          videoTitle='测试影片'
          onSourceClick={onSourceClick}
          onSearchMismatchClick={jest.fn()}
        />
      );

      expect(screen.getByRole('status')).toHaveTextContent(message);
      const current = screen.getByRole('button', { name: '当前线路 当前源' });
      const backup = screen.getByRole('button', { name: '切换线路 备用源' });
      expect(current).toHaveAttribute('aria-current', 'true');
      expect(screen.getAllByRole('button').slice(0, 2)).toEqual([
        current,
        backup,
      ]);
      expect(backup).toBeEnabled();
      fireEvent.click(backup);
      expect(onSourceClick).toHaveBeenCalledWith(sources[0]);
      expect(screen.queryByText('暂无可用线路')).not.toBeInTheDocument();
      expect(screen.queryByText('搜索中...')).not.toBeInTheDocument();
    }
  );

  it.each([
    { loading: true, error: null, message: '搜索中...' },
    { loading: false, error: '搜索失败', message: '搜索失败' },
    { loading: false, error: null, message: '暂无可用线路' },
  ])(
    'retains the original empty-list state: $message',
    ({ loading, error, message }) => {
      render(
        <EpisodeSelectorSources
          sourceSearchLoading={loading}
          sourceSearchError={error}
          sourceAvailabilityList={[]}
          onSourceClick={jest.fn()}
          onSearchMismatchClick={jest.fn()}
        />
      );

      expect(screen.getByText(message)).toBeInTheDocument();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(screen.queryByText('正在获取更多线路...')).not.toBeInTheDocument();
      expect(
        screen.queryByText('更多线路获取失败，仍可使用已有线路。')
      ).not.toBeInTheDocument();
    }
  );
});

it('gives current media progress precedence over an unavailable probe only for that line', () => {
  const props = {
    sourceSearchLoading: false,
    sourceSearchError: null,
    sourceAvailabilityList: buildSourceAvailabilityList({
      sources,
      currentSourceKey: 'current-1',
      currentEpisodeIndex: 0,
      statuses: new Map(
        sources.map((source) => [`${source.source}-1`, { kind: 'unavailable' }])
      ),
    }),
    onSourceClick: jest.fn(),
    onSearchMismatchClick: jest.fn(),
  };
  const { rerender } = render(<EpisodeSelectorSources {...props} />);
  const current = screen.getByRole('button', { name: '当前线路 当前源' });
  const backup = screen.getByRole('button', { name: '切换线路 备用源' });
  expect(current).toHaveTextContent('不可用');

  rerender(<EpisodeSelectorSources {...props} currentPlaybackVerified />);
  expect(current).toHaveTextContent('已验证可播');
  expect(current).not.toHaveTextContent('不可用');
  expect(backup).toHaveTextContent('不可用');

  rerender(<EpisodeSelectorSources {...props} />);
  expect(current).toHaveTextContent('不可用');
});

it('progressively discloses more than 8 sources, hides duplicate titles, and omits mismatch search without title', () => {
  const manySources: SearchResult[] = Array.from({ length: 10 }, (_, idx) => ({
    source: idx === 0 ? 'current' : `alt-${idx}`,
    id: String(idx + 1),
    source_name: idx === 0 ? '当前源' : `备用源 ${idx}`,
    title: idx === 0 ? '测试影片' : `别名影片 ${idx}`,
    year: '2026',
    poster: '',
    episodes:
      idx === 1
        ? ['https://example.com/1.m3u8', 'https://example.com/2.m3u8']
        : ['https://example.com/1.m3u8'],
  }));

  const list = buildSourceAvailabilityList({
    sources: manySources,
    currentSourceKey: 'current-1',
    currentEpisodeIndex: 0,
    statuses: new Map(
      manySources.map((s) => [`${s.source}-${s.id}`, { kind: 'direct' }])
    ),
  });

  render(
    <EpisodeSelectorSources
      totalEpisodes={1}
      sourceSearchLoading={false}
      sourceSearchError={null}
      sourceAvailabilityList={list}
      videoTitle='测试影片'
      onSourceClick={jest.fn()}
      onSearchMismatchClick={jest.fn()}
    />
  );

  // Duplicate title matching videoTitle is hidden while distinct title is shown.
  expect(screen.queryByText('测试影片')).not.toBeInTheDocument();
  expect(screen.getByText('别名影片 1')).toBeInTheDocument();
  // Differing episode count (2 vs totalEpisodes=1) is shown.
  expect(screen.getByText('2 集')).toBeInTheDocument();
  // Only first 8 sources shown initially; clicking reveals remaining sources.
  expect(
    screen.queryByRole('button', { name: '切换线路 备用源 8' })
  ).not.toBeInTheDocument();
  const expandButton = screen.getByRole('button', {
    name: '显示全部线路（共 10 条）',
  });
  fireEvent.click(expandButton);
  expect(
    screen.getByRole('button', { name: '切换线路 备用源 8' })
  ).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: '切换线路 备用源 9' })
  ).toBeInTheDocument();
});

describe('EpisodeSelectorSources Decision 5A states', () => {
  it('shows "本集失败（可重试）" badge for session-failed sources while keeping them clickable', () => {
    const onSourceClick = jest.fn();
    const list = buildSourceAvailabilityList({
      sources,
      currentSourceKey: 'current-1',
      currentEpisodeIndex: 0,
      statuses: new Map(
        sources.map((s) => [`${s.source}-1`, { kind: 'direct' }])
      ),
      sessionFailedSourceKeys: new Set(['backup-1']),
    });

    render(
      <EpisodeSelectorSources
        sourceSearchLoading={false}
        sourceSearchError={null}
        sourceAvailabilityList={list}
        currentEpisodeNumber={1}
        onSourceClick={onSourceClick}
        onSearchMismatchClick={jest.fn()}
      />
    );

    const backupButton = screen.getByRole('button', {
      name: '切换线路 备用源',
    });
    expect(backupButton).toHaveTextContent('本集失败（可重试）');
    expect(backupButton).not.toHaveTextContent('推荐直连');
    expect(backupButton).toBeEnabled();

    fireEvent.click(backupButton);
    expect(onSourceClick).toHaveBeenCalledWith(sources[0]);
  });

  it('disables sources missing Episode N with an explicit "缺第 N 集" label', () => {
    const onSourceClick = jest.fn();
    const multiEpSources: SearchResult[] = [
      {
        source: 'current',
        id: '1',
        source_name: '当前源',
        title: '测试剧集',
        year: '2026',
        poster: '',
        episodes: [
          'https://example.com/1.m3u8',
          'https://example.com/2.m3u8',
          'https://example.com/3.m3u8',
        ],
      },
      {
        source: 'short',
        id: '2',
        source_name: '短集数源',
        title: '测试剧集',
        year: '2026',
        poster: '',
        episodes: ['https://example.com/s1.m3u8'],
      },
    ];

    const list = buildSourceAvailabilityList({
      sources: multiEpSources,
      currentSourceKey: 'current-1',
      currentEpisodeIndex: 2,
      statuses: new Map(
        multiEpSources.map((s) => [`${s.source}-${s.id}`, { kind: 'direct' }])
      ),
    });

    render(
      <EpisodeSelectorSources
        totalEpisodes={3}
        currentEpisodeNumber={3}
        sourceSearchLoading={false}
        sourceSearchError={null}
        sourceAvailabilityList={list}
        onSourceClick={onSourceClick}
        onSearchMismatchClick={jest.fn()}
      />
    );

    const shortButton = screen.getByRole('button', {
      name: '切换线路 短集数源',
    });
    expect(shortButton).toHaveTextContent('缺第 3 集');
    expect(shortButton).toBeDisabled();
    fireEvent.click(shortButton);
    expect(onSourceClick).not.toHaveBeenCalled();
  });
});
