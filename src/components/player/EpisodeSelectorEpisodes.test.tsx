import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';

import type { EpisodeWatchStatus } from '@/lib/episode-watch-status';

import EpisodeSelectorEpisodes from './EpisodeSelectorEpisodes';

describe('EpisodeSelectorEpisodes', () => {
  const defaultProps = {
    totalEpisodes: 6,
    episodesPerPage: 10,
    pageCount: 1,
    value: 2,
    currentPage: 0,
    descending: false,
    onCategoryClick: jest.fn(),
    onToggleDescending: jest.fn(),
    onEpisodeClick: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders active, watched, in-progress, and unwatched states with accessible labels', () => {
    const statusMap = new Map<number, EpisodeWatchStatus>([
      [
        1,
        {
          state: 'watched',
          progressPercent: 100,
          playTime: 2400,
          totalTime: 2400,
        },
      ],
      [
        2,
        {
          state: 'in-progress',
          progressPercent: 30,
          playTime: 720,
          totalTime: 2400,
        },
      ],
      [
        3,
        {
          state: 'watched',
          progressPercent: 100,
          playTime: 2300,
          totalTime: 2400,
        },
      ],
      [
        4,
        {
          state: 'in-progress',
          progressPercent: 45,
          playTime: 1080,
          totalTime: 2400,
        },
      ],
    ]);

    render(
      <EpisodeSelectorEpisodes
        {...defaultProps}
        episodeWatchStatusMap={statusMap}
      />
    );

    const ep1 = screen.getByRole('button', { name: '第1集，已看完' });
    expect(ep1).toHaveAttribute('data-watch-state', 'watched');
    expect(ep1).not.toHaveAttribute('aria-current');
    expect(ep1.querySelector('svg')).toBeInTheDocument();

    const ep2 = screen.getByRole('button', { name: '第2集，已看30%' });
    expect(ep2).toHaveAttribute('aria-current', 'true');
    expect(ep2).toHaveAttribute('data-watch-state', 'in-progress');
    expect(ep2.className).toContain('bg-[rgb(var(--ui-accent))]');
    expect(ep2.className).toContain('text-[rgb(var(--ui-on-accent))]');
    expect(
      screen.queryByTestId('episode-progress-bar-2')
    ).not.toBeInTheDocument();

    const ep3 = screen.getByRole('button', { name: '第3集，已看完' });
    expect(ep3).toHaveAttribute('data-watch-state', 'watched');
    expect(ep3.querySelector('svg')).toBeInTheDocument();

    const ep4 = screen.getByRole('button', { name: '第4集，已看45%' });
    expect(ep4).toHaveAttribute('data-watch-state', 'in-progress');
    const ep4Bar = screen.getByTestId('episode-progress-bar-4');
    expect(ep4Bar).toHaveStyle({ width: '45%' });

    const ep5 = screen.getByRole('button', { name: '第5集' });
    expect(ep5).toHaveAttribute('data-watch-state', 'unwatched');
    expect(ep5.querySelector('svg')).not.toBeInTheDocument();
    expect(
      screen.queryByTestId('episode-progress-bar-5')
    ).not.toBeInTheDocument();
  });

  it('invokes onEpisodeClick with the episode number when clicking watched or in-progress episodes', () => {
    const onEpisodeClick = jest.fn();
    const statusMap = new Map<number, EpisodeWatchStatus>([
      [
        1,
        {
          state: 'watched',
          progressPercent: 100,
          playTime: 2400,
          totalTime: 2400,
        },
      ],
      [
        4,
        {
          state: 'in-progress',
          progressPercent: 60,
          playTime: 1440,
          totalTime: 2400,
        },
      ],
    ]);

    render(
      <EpisodeSelectorEpisodes
        {...defaultProps}
        onEpisodeClick={onEpisodeClick}
        episodeWatchStatusMap={statusMap}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '第1集，已看完' }));
    fireEvent.click(screen.getByRole('button', { name: '第4集，已看60%' }));
    fireEvent.click(screen.getByRole('button', { name: '第5集' }));

    expect(onEpisodeClick.mock.calls).toEqual([[1], [4], [5]]);
  });

  it('works cleanly when episodeWatchStatusMap is omitted', () => {
    render(<EpisodeSelectorEpisodes {...defaultProps} />);

    const ep1 = screen.getByRole('button', { name: '第1集' });
    expect(ep1).toHaveAttribute('data-watch-state', 'unwatched');
    const ep2 = screen.getByRole('button', { name: '第2集' });
    expect(ep2).toHaveAttribute('aria-current', 'true');
  });

  it('renders formatted episodeTitles labels with tooltip and accessible names (Decision 3A)', () => {
    const onEpisodeClick = jest.fn();
    const statusMap = new Map<number, EpisodeWatchStatus>([
      [
        2,
        {
          state: 'watched',
          progressPercent: 100,
          playTime: 2400,
          totalTime: 2400,
        },
      ],
    ]);

    render(
      <EpisodeSelectorEpisodes
        {...defaultProps}
        value={1}
        onEpisodeClick={onEpisodeClick}
        episodeWatchStatusMap={statusMap}
        episodeTitles={['第219集', '总集篇上', '20261121', '番外1', '05', '']}
      />
    );

    const ep1 = screen.getByRole('button', { name: '第219集' });
    expect(ep1).toHaveTextContent('第219集');
    expect(ep1).toHaveAttribute('title', '第219集');
    expect(ep1.querySelector('span.truncate')).toBeInTheDocument();

    const ep2 = screen.getByRole('button', { name: '总集篇上，已看完' });
    expect(ep2).toHaveTextContent('总集篇上');
    expect(ep2).toHaveAttribute('title', '总集篇上');

    const ep3 = screen.getByRole('button', { name: '20261121' });
    expect(ep3).toHaveTextContent('20261121');

    const ep4 = screen.getByRole('button', { name: '番外1' });
    expect(ep4).toHaveTextContent('番外1');

    const ep5 = screen.getByRole('button', { name: '第5集' });
    expect(ep5).toHaveTextContent('5');
    expect(ep5).toHaveAttribute('title', '05');

    // Empty title slot falls back cleanly to 1-based numeric rendering
    const ep6 = screen.getByRole('button', { name: '第6集' });
    expect(ep6).toHaveTextContent('6');

    fireEvent.click(ep2);
    expect(onEpisodeClick).toHaveBeenCalledWith(2);
  });
});
