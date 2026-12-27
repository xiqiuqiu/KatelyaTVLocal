import {
  type EnrichedDoubanItem,
  buildHomePersonalization,
  buildHomeRecommendations,
  computeSignalWeight,
  getHomeRecommendationKey,
  normalizeFranchiseKey,
  selectTopRecommendationSeeds,
} from '@/lib/home-recommendations';
import type { DoubanItem } from '@/lib/types';

function movie(id: string, title: string, rate: string, poster = 'p.jpg') {
  return { id, title, rate, poster, year: '2026' } as DoubanItem;
}

function enriched(
  id: string,
  title: string,
  rate: string,
  extra?: Partial<EnrichedDoubanItem>
): EnrichedDoubanItem {
  return {
    id,
    title,
    rate,
    poster: 'https://img.example.com/p.jpg',
    year: '2026',
    ...extra,
  };
}

describe('buildHomeRecommendations', () => {
  it('ranks by rating without personal signals', () => {
    const result = buildHomeRecommendations({
      movies: [
        movie('1', '低分片', '6.2'),
        movie('2', '高分片', '9.1'),
        movie('3', '中分片', '7.8'),
      ],
    });

    expect(result.map((entry) => entry.item.title)).toEqual([
      '高分片',
      '中分片',
      '低分片',
    ]);
    expect(result[0].reason).toBe('本周口碑高分');
    expect(result[2].reason).toBe('本周电影热榜');
  });

  it('boosts the media type the viewer keeps watching', () => {
    const result = buildHomeRecommendations({
      movies: [movie('1', '热门电影', '8.4')],
      tvShows: [movie('2', '热门剧集', '8.4')],
      playRecords: [
        { title: '已看剧集 A', category: 'tv' },
        { title: '已看剧集 B', category: 'tv' },
        { title: '已看剧集 C', category: 'tv' },
      ],
    });

    expect(result[0].item.title).toBe('热门剧集');
    expect(result[0].reason).toBe('你常看剧集，优先推荐');
    expect(result[1].reason).toBe('本周电影热榜');
  });

  it('classifies a multi-episode show from the catalog and counts it once', () => {
    const history = { title: '已看综艺', year: '2026', episodes: 12 };
    const result = buildHomeRecommendations({
      movies: [movie('1', '电影', '9.4')],
      tvShows: [movie('2', '剧集', '6.0')],
      varietyShows: [
        movie('3', history.title, '8.0'),
        movie('4', '新综艺', '8.0'),
      ],
      playRecords: [history, { ...history, title: '榜外作品' }],
      favorites: [history],
    });
    expect(result.map(({ type, score }) => [type, score])).toEqual([
      ['movie', 9.4],
      ['show', 9],
      ['tv', 6],
    ]);
    expect(result[1].reason).not.toContain('常看');
  });

  it('ignores ambiguous or mismatched catalog titles', () => {
    const result = buildHomeRecommendations({
      movies: [movie('1', '电影', '8.2')],
      tvShows: [
        movie('2', '同名', '9'),
        movie('3', '旧版', '9'),
        movie('4', '剧集', '8'),
      ],
      varietyShows: [movie('5', '同名', '9')],
      playRecords: [{ title: '同名' }, { title: '旧版', year: '1999' }],
    });
    expect(result.map(({ score }) => score)).toEqual([8.2, 8]);
  });

  it('never recommends what the viewer already watched or favorited', () => {
    const result = buildHomeRecommendations({
      movies: [movie('1', '看过了', '9.5'), movie('2', '没看过', '7.0')],
      tvShows: [movie('3', '收藏过', '9.0')],
      playRecords: [{ title: '看过了', category: 'movie' }],
      favorites: [{ title: '收藏过', category: 'tv' }],
    });

    expect(result.map((entry) => entry.item.title)).toEqual(['没看过']);
  });

  it('caps one media type at three entries so the hero still varies', () => {
    const result = buildHomeRecommendations({
      movies: [
        movie('1', '电影一', '9.6'),
        movie('2', '电影二', '9.5'),
        movie('3', '电影三', '9.4'),
        movie('4', '电影四', '9.3'),
      ],
      tvShows: [
        movie('5', '剧集一', '9.2'),
        movie('6', '剧集二', '9.1'),
        movie('7', '剧集三', '9.0'),
      ],
      limit: 5,
    });

    const titles = result.map((entry) => entry.item.title);
    expect(titles).toHaveLength(5);
    expect(titles.filter((title) => title.startsWith('电影'))).toHaveLength(3);
    expect(titles.filter((title) => title.startsWith('剧集'))).toHaveLength(2);
  });

  it('skips entries without a poster and returns an empty list when nothing is usable', () => {
    expect(
      buildHomeRecommendations({
        movies: [movie('1', '无海报', '9.9', ''), movie('2', '有海报', '7.2')],
      }).map((entry) => entry.item.title)
    ).toEqual(['有海报']);

    expect(buildHomeRecommendations({ movies: [] })).toEqual([]);
  });

  it('exposes a stable key per recommendation', () => {
    const [recommendation] = buildHomeRecommendations({
      movies: [movie('id-9', '有海报', '8.0')],
    });

    expect(getHomeRecommendationKey(recommendation)).toBe('movie:id-9');
  });
});

describe('normalizeFranchiseKey', () => {
  it('collapses arc subtitles, season markers, 年番, spin-offs, brackets, and trailing digits', () => {
    expect(normalizeFranchiseKey('凡人修仙传：初入星海')).toBe('凡人修仙传');
    expect(normalizeFranchiseKey('凡人修仙传 年番4')).toBe('凡人修仙传');
    expect(normalizeFranchiseKey('凡人修仙传(2020)')).toBe('凡人修仙传');
    expect(normalizeFranchiseKey('凡人修仙传 特别篇之再别天南')).toBe(
      '凡人修仙传'
    );
    expect(normalizeFranchiseKey('仙逆 年番2')).toBe('仙逆');
    expect(normalizeFranchiseKey('雾山五行·犀川幻紫林')).toBe('雾山五行');
    expect(normalizeFranchiseKey('庆余年 第二季')).toBe('庆余年');
    expect(normalizeFranchiseKey('庆余年2')).toBe('庆余年');
    expect(normalizeFranchiseKey('Stranger Things Season 4')).toBe(
      'strangerthings'
    );
    expect(normalizeFranchiseKey('咒术回战 剧场版 0')).toBe('咒术回战');
    expect(normalizeFranchiseKey('长安十二时辰 前传')).toBe('长安十二时辰');
    expect(normalizeFranchiseKey('剑来 番外篇')).toBe('剑来');
    expect(normalizeFranchiseKey('2012')).toBe('2012');
    expect(normalizeFranchiseKey('')).toBe('');
    expect(normalizeFranchiseKey(undefined)).toBe('');
  });
});

describe('computeSignalWeight', () => {
  const NOW = Date.UTC(2026, 4, 1);
  const DAY = 24 * 60 * 60 * 1000;

  it('gives near-zero weight to 30s accidental bounces on episode 1', () => {
    const bounceWeight = computeSignalWeight(
      {
        title: '误点剧集',
        index: 1,
        totalEpisodes: 24,
        playTime: 30,
        totalTime: 2400,
        saveTime: NOW,
        sourceKind: 'play',
      },
      NOW
    );

    expect(bounceWeight).toBeCloseTo(0.05, 5);
  });

  it('rewards deep multi-episode binging and decays with 21-day half-life', () => {
    const recentBinge = computeSignalWeight(
      {
        title: '凡人修仙传',
        index: 50,
        totalEpisodes: 120,
        playTime: 600,
        totalTime: 1200,
        saveTime: NOW,
        sourceKind: 'play',
      },
      NOW
    );
    const oldBinge = computeSignalWeight(
      {
        title: '凡人修仙传',
        index: 50,
        totalEpisodes: 120,
        playTime: 600,
        totalTime: 1200,
        saveTime: NOW - 21 * DAY,
        sourceKind: 'play',
      },
      NOW
    );

    expect(recentBinge).toBeCloseTo(2.2, 5);
    expect(oldBinge).toBeCloseTo(2.2 * (0.35 + 0.65 * 0.5), 5);
    expect(recentBinge).toBeGreaterThan(oldBinge);
  });

  it('weights favorites and handles missing saveTime or movie timing gracefully', () => {
    const favRecent = computeSignalWeight(
      {
        title: '收藏作品',
        saveTime: NOW,
        sourceKind: 'favorite',
      },
      NOW
    );
    const favUntimed = computeSignalWeight(
      {
        title: '旧收藏',
        sourceKind: 'favorite',
      },
      NOW
    );
    const movieCompleted = computeSignalWeight(
      {
        title: '看完的电影',
        totalEpisodes: 1,
        playTime: 6800,
        totalTime: 7200,
        saveTime: NOW,
      },
      NOW
    );
    const movieUntimed = computeSignalWeight({ title: '无进度电影' }, NOW);

    expect(favRecent).toBeCloseTo(1.2, 5);
    expect(favUntimed).toBeCloseTo(1.2 * (0.4 + 0.6 * 0.7), 5);
    expect(movieCompleted).toBeGreaterThan(1.3);
    expect(movieUntimed).toBeCloseTo(0.85 * (0.35 + 0.65 * 0.7), 5);
  });
});

describe('selectTopRecommendationSeeds', () => {
  const NOW = Date.UTC(2026, 4, 1);

  it('deduplicates by franchise, combines play+favorite capped at 2.5, filters bounces, and infers preferredKind', () => {
    const seeds = selectTopRecommendationSeeds(
      [
        {
          title: '凡人修仙传：初入星海',
          index: 40,
          totalEpisodes: 120,
          playTime: 900,
          totalTime: 1200,
          saveTime: NOW,
          sourceKind: 'play',
        },
        {
          title: '凡人修仙传 年番4',
          totalEpisodes: 120,
          saveTime: NOW,
          sourceKind: 'favorite',
        },
        {
          title: '流浪地球2',
          category: 'movie',
          totalEpisodes: 1,
          playTime: 6000,
          totalTime: 7000,
          saveTime: NOW,
          sourceKind: 'play',
        },
        {
          title: '误点三十秒',
          index: 1,
          totalEpisodes: 24,
          playTime: 30,
          totalTime: 2400,
          saveTime: NOW,
          sourceKind: 'play',
        },
        {
          title: '仙逆',
          index: 10,
          totalEpisodes: 52,
          playTime: 600,
          totalTime: 1200,
          saveTime: NOW,
          sourceKind: 'play',
        },
      ],
      { nowMs: NOW, limit: 3 }
    );

    expect(seeds).toHaveLength(3);
    expect(seeds[0].franchiseKey).toBe('凡人修仙传');
    expect(seeds[0].weight).toBe(2.5);
    expect(seeds[0].preferredKind).toBe('tv');
    expect(seeds.map((s) => s.franchiseKey)).not.toContain('误点三十秒');

    const movieSeed = seeds.find((s) => s.franchiseKey === '流浪地球');
    expect(movieSeed?.preferredKind).toBe('movie');
  });
});

describe('buildHomePersonalization', () => {
  const NOW = Date.UTC(2026, 4, 1);

  it('returns empty rail and mainstream hero for cold-start or bounce-only users', () => {
    const result = buildHomePersonalization({
      movies: [
        enriched('m1', '口碑电影A', '9.2', {
          regions: ['美国'],
          genres: ['科幻'],
        }),
        enriched('m2', '口碑电影B', '8.8', {
          regions: ['日本'],
          genres: ['剧情'],
        }),
      ],
      tvShows: [
        enriched('t1', '热门剧集A', '8.6', {
          regions: ['中国大陆'],
          genres: ['悬疑'],
        }),
      ],
      playRecords: [
        {
          title: '误点动漫',
          index: 1,
          totalEpisodes: 50,
          playTime: 25,
          totalTime: 1200,
          saveTime: NOW,
          regions: ['中国大陆'],
          genres: ['动画', '奇幻'],
          sourceKind: 'play',
        },
      ],
      nowMs: NOW,
      currentYear: 2026,
    });

    expect(result.personalizedHeroCount).toBe(0);
    expect(result.rail).toEqual([]);
    expect(result.tasteSummary).toBeUndefined();
    expect(result.hero.map((h) => h.item.title)).toEqual([
      '口碑电影A',
      '口碑电影B',
      '热门剧集A',
    ]);
    expect(result.hero[0].reason).toBe('本周口碑高分');
  });

  it('enforces 3+2 Hero diversity, franchise dedup, unreleased filtering, and fills 猜你喜欢 rail', () => {
    const result = buildHomePersonalization({
      movies: [
        enriched('m1', '星际穿越重映', '9.4', {
          regions: ['美国'],
          genres: ['科幻'],
        }),
        enriched('m2', '奥本海默', '8.9', {
          regions: ['美国'],
          genres: ['传记'],
        }),
      ],
      tvShows: [
        enriched('t1', '凡人修仙传 年番4', '9.5', {
          regions: ['中国大陆'],
          genres: ['动画', '奇幻'],
        }),
        enriched('t2', '吞噬星空', '8.6', {
          regions: ['中国大陆'],
          genres: ['动画', '科幻'],
        }),
        enriched('t3', '剑来（2027真人剧）', '9.9', {
          year: '2027',
          regions: ['中国大陆'],
          genres: ['奇幻'],
        }),
        enriched('t4', '未评分无关热剧', '', {
          regions: ['英国'],
          genres: ['爱情'],
        }),
      ],
      varietyShows: [
        enriched('s1', '高分综艺', '9.1', {
          regions: ['中国大陆'],
          genres: ['真人秀'],
        }),
      ],
      playRecords: [
        {
          title: '凡人修仙传：初入星海',
          category: 'tv',
          index: 80,
          totalEpisodes: 120,
          playTime: 900,
          totalTime: 1200,
          saveTime: NOW,
          regions: ['中国大陆'],
          genres: ['动画', '奇幻', '剧情'],
          sourceKind: 'play',
        },
        {
          title: '仙逆',
          category: 'tv',
          index: 30,
          totalEpisodes: 52,
          playTime: 800,
          totalTime: 1200,
          saveTime: NOW,
          regions: ['中国大陆'],
          genres: ['动画', '奇幻'],
          sourceKind: 'play',
        },
      ],
      seedGroups: [
        {
          seedTitle: '凡人修仙传：初入星海',
          seedWeight: 2.2,
          source: 'douban-also-liked',
          items: [
            enriched('a1', '完美世界', '8.1', {
              regions: ['中国大陆'],
              genres: ['动画', '奇幻'],
            }),
            enriched('a2', '完美世界：火灵儿篇', '7.4', {
              regions: ['中国大陆'],
              genres: ['动画', '奇幻'],
            }),
            enriched('a3', '牧神记', '8.5', {
              regions: ['中国大陆'],
              genres: ['动画', '奇幻'],
            }),
            enriched('a4', '遮天', '', {
              regions: ['中国大陆'],
              genres: ['动画', '奇幻'],
            }),
          ],
        },
      ],
      aiCandidates: [
        {
          item: enriched('ai1', '沧元图', '8.4', {
            regions: ['中国大陆'],
            genres: ['动画', '武侠'],
          }),
          type: 'tv',
          reason: '同属东方玄幻修仙国漫',
        },
      ],
      nowMs: NOW,
      currentYear: 2026,
      limit: 5,
      maxPersonalizedHero: 3,
      railLimit: 12,
    });

    expect(result.tasteSummary).toBe('国产动画');
    expect(result.hero).toHaveLength(5);
    expect(result.personalizedHeroCount).toBe(3);

    const allTitles = [...result.hero, ...result.rail].map((r) => r.item.title);
    // Seen franchise excluded (凡人修仙传：初入星海 blocks 凡人修仙传 年番4)
    expect(allTitles).not.toContain('凡人修仙传 年番4');
    // Unreleased 2027 entry excluded
    expect(allTitles).not.toContain('剑来（2027真人剧）');
    // Franchise dedup keeps highest rated 完美世界 (8.1) and drops 完美世界：火灵儿篇 (7.4)
    expect(allTitles).toContain('完美世界');
    expect(allTitles).not.toContain('完美世界：火灵儿篇');

    // Hero slots 4-5 must be mainstream discovery (non-personalized high-rated movies/shows)
    const discoveryHeroTitles = result.hero.slice(3).map((h) => h.item.title);
    expect(discoveryHeroTitles).toContain('星际穿越重映');
    expect(result.hero[3].reason).toBe('本周口碑高分');
    expect(discoveryHeroTitles).not.toContain('未评分无关热剧');

    // Remaining personalized picks flow into rail (no overlap with hero)
    const heroKeys = new Set(
      result.hero.map((h) => normalizeFranchiseKey(h.item.title))
    );
    expect(result.rail.length).toBeGreaterThanOrEqual(2);
    for (const entry of result.rail) {
      expect(heroKeys.has(normalizeFranchiseKey(entry.item.title))).toBe(false);
    }

    // Seed reason and AI reason formatting
    const seedRec = [...result.hero, ...result.rail].find(
      (r) => r.item.title === '牧神记'
    );
    expect(seedRec?.reason).toBe('看过《凡人修仙传》的人也喜欢');

    const aiRec = [...result.hero, ...result.rail].find(
      (r) => r.item.title === '沧元图'
    );
    expect(aiRec?.reason).toBe('同属东方玄幻修仙国漫');

    // Unrated personalized seed candidate (遮天) gets neutral prior (6.8) and survives in rail
    const unratedDonghua = [...result.hero, ...result.rail].find(
      (r) => r.item.title === '遮天'
    );
    expect(unratedDonghua?.score).toBeGreaterThan(8);
  });

  it('down-weights generic 剧情 so specific genres like 悬疑 lead tasteSummary and reason copy', () => {
    const result = buildHomePersonalization({
      movies: [
        enriched('m1', '普通剧情片', '8.2', {
          regions: ['中国大陆'],
          genres: ['剧情'],
        }),
        enriched('m2', '国产悬疑佳作', '8.2', {
          regions: ['中国大陆'],
          genres: ['悬疑', '剧情'],
        }),
      ],
      playRecords: [
        {
          title: '漫长的季节',
          category: 'tv',
          index: 12,
          totalEpisodes: 12,
          playTime: 3000,
          totalTime: 3600,
          saveTime: NOW,
          regions: ['中国大陆'],
          genres: ['剧情', '悬疑'],
        },
        {
          title: '隐秘的角落',
          category: 'tv',
          index: 12,
          totalEpisodes: 12,
          playTime: 3000,
          totalTime: 3600,
          saveTime: NOW,
          regions: ['中国大陆'],
          genres: ['剧情', '悬疑'],
        },
      ],
      nowMs: NOW,
      currentYear: 2026,
    });

    expect(result.tasteSummary).toBe('国产悬疑');
    expect(result.hero[0].item.title).toBe('国产悬疑佳作');
    expect(result.hero[0].reason).toBe('你常看国产悬疑，优先推荐');
  });

  it('accumulates seedVotes across multiple seeds and falls back cleanly for AI items without reason', () => {
    const result = buildHomePersonalization({
      movies: [
        enriched('m1', '热门大片一', '9.0'),
        enriched('m2', '热门大片二', '8.7'),
      ],
      playRecords: [
        {
          title: '凡人修仙传',
          category: 'tv',
          index: 40,
          totalEpisodes: 120,
          playTime: 600,
          totalTime: 1200,
          saveTime: NOW,
          regions: ['中国大陆'],
          genres: ['动画', '奇幻'],
        },
        {
          title: '仙逆',
          category: 'tv',
          index: 25,
          totalEpisodes: 52,
          playTime: 600,
          totalTime: 1200,
          saveTime: NOW,
          regions: ['中国大陆'],
          genres: ['动画', '奇幻'],
        },
      ],
      seedGroups: [
        {
          seedTitle: '凡人修仙传',
          seedWeight: 2.2,
          source: 'douban-also-liked',
          items: [
            enriched('c1', '双种子共同命中', '8.0', {
              regions: ['中国大陆'],
              genres: ['动画', '奇幻'],
            }),
            enriched('c2', '单种子命中', '8.2', {
              regions: ['中国大陆'],
              genres: ['动画', '奇幻'],
            }),
          ],
        },
        {
          seedTitle: '仙逆',
          seedWeight: 1.9,
          source: 'douban-also-liked',
          items: [
            enriched('c1b', '双种子共同命中 年番2', '7.6', {
              regions: ['中国大陆'],
              genres: ['动画', '奇幻'],
            }),
          ],
        },
      ],
      aiCandidates: [
        {
          item: enriched('ai-empty', '无理由AI推荐', '8.1', {
            regions: ['中国大陆'],
            genres: ['动画'],
          }),
          type: 'tv',
          reason: '   ',
        },
      ],
      nowMs: NOW,
      currentYear: 2026,
    });

    const combined = [...result.hero, ...result.rail];
    const dualSeed = combined.find((r) => r.item.title === '双种子共同命中');
    const singleSeed = combined.find((r) => r.item.title === '单种子命中');
    const aiFallback = combined.find((r) => r.item.title === '无理由AI推荐');

    expect(dualSeed).toBeDefined();
    expect(singleSeed).toBeDefined();
    expect(dualSeed?.score ?? 0).toBeGreaterThan(singleSeed?.score ?? 0);
    // Dedup keeps higher-rated 8.0 entry, dropping 年番2
    expect(combined.map((r) => r.item.title)).not.toContain(
      '双种子共同命中 年番2'
    );
    expect(aiFallback?.reason).toBe('结合近期观影为你精选');
  });
});
