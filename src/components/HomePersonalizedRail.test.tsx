import { render, screen, within } from '@testing-library/react';

import type { HomeRecommendation } from '@/lib/home-recommendations';

import HomePersonalizedRail from '@/components/HomePersonalizedRail';

jest.mock('@/components/ScrollableRow', () => ({
  __esModule: true,
  default: ({
    children,
    className,
  }: {
    children: React.ReactNode;
    className?: string;
  }) => (
    <div data-testid='scrollable-row' data-class={className}>
      {children}
    </div>
  ),
}));

jest.mock('@/components/ui/PosterGrid', () => ({
  __esModule: true,
  default: ({
    children,
    className,
  }: {
    children: React.ReactNode;
    className?: string;
  }) => (
    <div data-testid='poster-grid' data-class={className}>
      {children}
    </div>
  ),
}));

jest.mock('@/components/VideoCard', () => ({
  __esModule: true,
  default: ({
    douban_id,
    from,
    poster,
    rate,
    size,
    title,
    tvMode,
    type,
    typeName,
    year,
  }: {
    douban_id?: string;
    from: string;
    poster?: string;
    rate?: string;
    size?: string;
    title?: string;
    tvMode?: boolean;
    type?: string;
    typeName?: string;
    year?: string;
  }) => (
    <div
      data-douban-id={douban_id}
      data-from={from}
      data-poster={poster}
      data-rate={rate}
      data-size={size}
      data-tv-mode={String(Boolean(tvMode))}
      data-type={type}
      data-type-name={typeName}
      data-year={year}
    >
      {title}
    </div>
  ),
}));

const SAMPLE_ITEMS: HomeRecommendation[] = [
  {
    item: {
      id: '101',
      title: '牧神记',
      poster: 'https://img.example/101.jpg',
      rate: '8.7',
      year: '2024',
    },
    type: 'tv',
    reason: '看过《凡人修仙传》的人也喜欢',
    score: 12.1,
  },
  {
    item: {
      id: '102',
      title: '长安三万里',
      poster: 'https://img.example/102.jpg',
      rate: '8.3',
      year: '2023',
    },
    type: 'movie',
    reason: '你常看国产动画，优先推荐',
    score: 11.4,
  },
  {
    item: {
      id: '103',
      title: '大侦探',
      poster: 'https://img.example/103.jpg',
      rate: '8.8',
      year: '2024',
    },
    type: 'show',
    reason: '结合近期观影为你精选',
    score: 10.9,
  },
];

describe('HomePersonalizedRail', () => {
  it('returns null when items is empty', () => {
    const { container } = render(
      <HomePersonalizedRail items={[]} tasteSummary='国产动画' />
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders 猜你喜欢 rail with compact tasteSummary subtitle and ScrollableRow in normal mode', () => {
    render(
      <HomePersonalizedRail items={SAMPLE_ITEMS} tasteSummary='国产动画' />
    );

    const section = screen.getByRole('region', { name: '猜你喜欢' });
    expect(
      within(section).getByRole('heading', { name: '猜你喜欢' })
    ).toBeInTheDocument();
    expect(within(section).getByText('常看国产动画')).toBeInTheDocument();

    const row = within(section).getByTestId('scrollable-row');
    expect(row).toBeInTheDocument();
    expect(
      within(section).queryByTestId('poster-grid')
    ).not.toBeInTheDocument();

    const tvCard = within(row).getByText('牧神记');
    expect(tvCard).toHaveAttribute('data-from', 'douban');
    expect(tvCard).toHaveAttribute('data-douban-id', '101');
    expect(tvCard).toHaveAttribute('data-type', 'tv');
    expect(tvCard).toHaveAttribute('data-type-name', '剧集');
    expect(tvCard).toHaveAttribute('data-size', 'small');
    expect(tvCard).toHaveAttribute('data-tv-mode', 'false');
    expect(tvCard.parentElement).toHaveClass(
      'w-[46vw]',
      'max-w-40',
      'shrink-0',
      'sm:w-36',
      'xl:w-40'
    );

    expect(within(row).getByText('长安三万里')).toHaveAttribute(
      'data-type-name',
      '电影'
    );
    expect(within(row).getByText('大侦探')).toHaveAttribute(
      'data-type-name',
      '综艺'
    );
  });

  it('omits subtitle when tasteSummary is absent', () => {
    render(<HomePersonalizedRail items={SAMPLE_ITEMS} />);

    const section = screen.getByRole('region', { name: '猜你喜欢' });
    expect(
      within(section).getByRole('heading', { name: '猜你喜欢' })
    ).toBeInTheDocument();
    expect(within(section).queryByText(/^常看/)).not.toBeInTheDocument();
  });

  it('switches to PosterGrid with tvMode card sizing when tvMode is true', () => {
    render(
      <HomePersonalizedRail
        items={SAMPLE_ITEMS}
        tasteSummary='国产动画'
        tvMode
      />
    );

    const section = screen.getByRole('region', { name: '猜你喜欢' });
    const grid = within(section).getByTestId('poster-grid');
    expect(grid).toBeInTheDocument();
    expect(
      within(section).queryByTestId('scrollable-row')
    ).not.toBeInTheDocument();

    const card = within(grid).getByText('牧神记');
    expect(card).toHaveAttribute('data-size', 'default');
    expect(card).toHaveAttribute('data-tv-mode', 'true');
    expect(card.parentElement).toHaveClass('w-full');
  });
});
