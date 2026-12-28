'use client';

import { useEffect, useRef, useState } from 'react';

import { getAllPlayRecords } from '@/lib/db.client';
import { getDoubanRecommends } from '@/lib/douban.client';
import {
  type PlayRecommendation,
  type PlayRecommendationCategory,
  CATEGORY_TO_TYPE,
  collectHeavilyWatchedTitles,
  selectPlayRecommendations,
} from '@/lib/play-recommendations';

import ScrollableRow from '@/components/ScrollableRow';
import { SkeletonPosterCard } from '@/components/ui/LoadingPrimitives';
import PosterGrid from '@/components/ui/PosterGrid';
import SectionHeader from '@/components/ui/SectionHeader';
import VideoCard from '@/components/VideoCard';

interface PlayRecommendationsProps {
  excludeTitle?: string;
  preferCategory?: PlayRecommendationCategory;
  /** Current title `vod_class` / `detail.class` for genre-fallback candidates. */
  vodClass?: string;
  /** Current title Douban id when the source provides one (forward-compatible). */
  doubanId?: number;
  className?: string;
  tvMode?: boolean;
}

function categoryToDoubanType(
  category: PlayRecommendationCategory
): 'movie' | 'tv' {
  return category === 'movie' ? 'movie' : 'tv';
}

/**
 * Play-page Related Recommendation row — content-based candidates from
 * `/api/douban/recommends`, with client-side heavily-watched filtering.
 */
export default function PlayRecommendations({
  excludeTitle,
  preferCategory = 'movie',
  vodClass,
  doubanId,
  className,
  tvMode = false,
}: PlayRecommendationsProps) {
  const [items, setItems] = useState<PlayRecommendation[]>([]);
  const [loading, setLoading] = useState(true);
  const [requested, setRequested] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  const cardWidthClass = tvMode
    ? 'w-full'
    : 'w-32 min-w-[128px] sm:w-40 sm:min-w-[160px]';
  const Row = tvMode ? PosterGrid : ScrollableRow;
  const cardType = CATEGORY_TO_TYPE[preferCategory];

  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    if (typeof IntersectionObserver === 'undefined') {
      setRequested(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          setRequested(true);
        }
      },
      tvMode ? { rootMargin: '400px 0px' } : undefined
    );
    observer.observe(section);
    return () => observer.disconnect();
  }, [tvMode]);

  useEffect(() => {
    if (!requested) return;
    let cancelled = false;

    const fetchRecommendations = async () => {
      if (!excludeTitle?.trim()) {
        if (!cancelled) {
          setItems([]);
          setLoading(false);
        }
        return;
      }

      try {
        setLoading(true);
        const [recommends, playRecords] = await Promise.all([
          getDoubanRecommends({
            title: excludeTitle.trim(),
            class: vodClass,
            type: categoryToDoubanType(preferCategory),
            doubanId,
          }),
          getAllPlayRecords(),
        ]);

        if (cancelled) return;

        const watchedTitles = collectHeavilyWatchedTitles(playRecords);
        const selected = selectPlayRecommendations({
          alsoLiked: recommends.alsoLiked || [],
          genreFallback: recommends.genreFallback || [],
          excludeTitle,
          watchedTitles,
        });

        setItems(selected.map((item) => ({ item, type: cardType })));
      } catch {
        if (!cancelled) {
          setItems([]);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void fetchRecommendations();

    return () => {
      cancelled = true;
    };
  }, [cardType, doubanId, excludeTitle, preferCategory, requested, vodClass]);

  if (!loading && items.length === 0) {
    return null;
  }

  return (
    <section
      ref={sectionRef}
      aria-label='相关推荐'
      className={`space-y-4 ${className || ''}`.trim()}
    >
      <SectionHeader title='相关推荐' />
      <Row
        className={
          tvMode
            ? 'grid-cols-2 sm:grid-cols-3 md:gap-6 lg:grid-cols-5'
            : undefined
        }
      >
        {loading
          ? Array.from({ length: tvMode ? 5 : 6 }).map((_, index) => (
              <div key={index} className={cardWidthClass}>
                <SkeletonPosterCard
                  delayIndex={index}
                  widths={['84%', '62%']}
                />
              </div>
            ))
          : items.map(({ item, type }) => (
              <div key={`${type}-${item.id}`} className={cardWidthClass}>
                <VideoCard
                  douban_id={item.id}
                  from='douban'
                  poster={item.poster}
                  rate={item.rate}
                  size={tvMode ? 'default' : 'small'}
                  title={item.title}
                  tvMode={tvMode}
                  type={type}
                  year={item.year}
                />
              </div>
            ))}
      </Row>
    </section>
  );
}
