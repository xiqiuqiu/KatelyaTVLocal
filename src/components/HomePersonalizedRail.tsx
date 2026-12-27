'use client';

import type {
  HomeRecommendation,
  HomeRecommendationType,
} from '@/lib/home-recommendations';
import { getHomeRecommendationKey } from '@/lib/home-recommendations';

import ScrollableRow from '@/components/ScrollableRow';
import PosterGrid from '@/components/ui/PosterGrid';
import SectionHeader from '@/components/ui/SectionHeader';
import VideoCard from '@/components/VideoCard';

interface HomePersonalizedRailProps {
  items: HomeRecommendation[];
  tasteSummary?: string;
  tvMode?: boolean;
}

const MEDIA_TYPE_NAME: Record<HomeRecommendationType, string> = {
  movie: '电影',
  tv: '剧集',
  show: '综艺',
};

export default function HomePersonalizedRail({
  items,
  tasteSummary,
  tvMode = false,
}: HomePersonalizedRailProps) {
  if (items.length === 0) return null;

  const Row = tvMode ? PosterGrid : ScrollableRow;
  const trimmedSummary = tasteSummary?.trim();

  return (
    <section aria-label='猜你喜欢' className='space-y-4'>
      <SectionHeader
        subtitle={trimmedSummary ? `常看${trimmedSummary}` : undefined}
        title='猜你喜欢'
      />
      <Row
        className={
          tvMode
            ? 'grid-cols-2 gap-6 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5'
            : '[&>div:first-child]:pb-2'
        }
      >
        {items.map((entry) => (
          <div
            className={
              tvMode ? 'w-full' : 'w-[46vw] max-w-40 shrink-0 sm:w-36 xl:w-40'
            }
            key={getHomeRecommendationKey(entry)}
          >
            <VideoCard
              douban_id={entry.item.id}
              from='douban'
              poster={entry.item.poster}
              rate={entry.item.rate}
              size={tvMode ? 'default' : 'small'}
              title={entry.item.title}
              tvMode={tvMode}
              type={entry.type}
              typeName={MEDIA_TYPE_NAME[entry.type]}
              year={entry.item.year}
            />
          </div>
        ))}
      </Row>
    </section>
  );
}
