import {
  type HeavilyWatchedPlayRecord,
  collectHeavilyWatchedTitles,
  selectPlayRecommendations,
} from '@/lib/play-recommendations';
import type { DoubanItem } from '@/lib/types';

function playRecord(
  overrides: Partial<HeavilyWatchedPlayRecord> &
    Pick<HeavilyWatchedPlayRecord, 'title'>
): HeavilyWatchedPlayRecord {
  return {
    index: 1,
    total_episodes: 1,
    play_time: 0,
    total_time: 100,
    search_title: overrides.title,
    ...overrides,
  };
}

const item = (
  overrides: Partial<DoubanItem> & Pick<DoubanItem, 'id' | 'title'>
): DoubanItem => ({
  poster: `https://img.example/${overrides.id}.jpg`,
  rate: '8.0',
  year: '2024',
  ...overrides,
});

describe('selectPlayRecommendations', () => {
  it('orders also-liked before genre fallback', () => {
    const result = selectPlayRecommendations({
      alsoLiked: [item({ id: 'a1', title: '也喜欢甲' })],
      genreFallback: [item({ id: 'g1', title: '同题材乙' })],
    });

    expect(result.map((entry) => entry.title)).toEqual([
      '也喜欢甲',
      '同题材乙',
    ]);
  });

  it('excludes the current title by normalized match', () => {
    const result = selectPlayRecommendations({
      alsoLiked: [
        item({ id: 'a0', title: '庆余年' }),
        item({ id: 'a1', title: '也喜欢甲' }),
      ],
      genreFallback: [item({ id: 'g1', title: '庆 余 年' })],
      excludeTitle: '庆余年',
    });

    expect(result.map((entry) => entry.title)).toEqual(['也喜欢甲']);
  });

  it('excludes heavily-watched titles', () => {
    const result = selectPlayRecommendations({
      alsoLiked: [
        item({ id: 'a1', title: '已看完的剧' }),
        item({ id: 'a2', title: '新推荐' }),
      ],
      genreFallback: [],
      watchedTitles: ['已看完的剧'],
    });

    expect(result.map((entry) => entry.title)).toEqual(['新推荐']);
  });

  it('does not exclude favorites (caller keeps them out of watchedTitles)', () => {
    const result = selectPlayRecommendations({
      alsoLiked: [item({ id: 'a1', title: '想重看的收藏' })],
      genreFallback: [item({ id: 'g1', title: '同题材' })],
      // Favorites must not be placed in watchedTitles by the caller.
      watchedTitles: ['已看完的无关剧'],
    });

    expect(result.map((entry) => entry.title)).toEqual([
      '想重看的收藏',
      '同题材',
    ]);
  });

  it('drops poster-less items', () => {
    const result = selectPlayRecommendations({
      alsoLiked: [
        item({ id: 'a1', title: '无封面', poster: '  ' }),
        item({ id: 'a2', title: '有封面' }),
      ],
      genreFallback: [],
    });

    expect(result.map((entry) => entry.title)).toEqual(['有封面']);
  });

  it('de-duplicates across tiers by Douban id and normalized title', () => {
    const result = selectPlayRecommendations({
      alsoLiked: [item({ id: 'same', title: '重复片' })],
      genreFallback: [
        item({ id: 'same', title: '重复片（别名）' }),
        item({ id: 'g2', title: '重 复 片' }),
        item({ id: 'g3', title: '另一部' }),
      ],
    });

    expect(result.map((entry) => entry.title)).toEqual(['重复片', '另一部']);
  });

  it('respects limit while preserving relevance-first order', () => {
    const result = selectPlayRecommendations({
      alsoLiked: [
        item({ id: 'a1', title: '也喜欢甲' }),
        item({ id: 'a2', title: '也喜欢乙' }),
      ],
      genreFallback: [
        item({ id: 'g1', title: '题材甲' }),
        item({ id: 'g2', title: '题材乙' }),
      ],
      limit: 3,
    });

    expect(result.map((entry) => entry.title)).toEqual([
      '也喜欢甲',
      '也喜欢乙',
      '题材甲',
    ]);
  });

  it('excludes franchise arcs and seasons matching the current title', () => {
    const result = selectPlayRecommendations({
      alsoLiked: [
        item({ id: 'a1', title: '凡人修仙传：初入星海' }),
        item({ id: 'a2', title: '凡人修仙传 番外篇' }),
        item({ id: 'a3', title: '牧神记' }),
      ],
      genreFallback: [
        item({ id: 'g1', title: '凡人修仙传 第一季' }),
        item({ id: 'g2', title: '剑来' }),
      ],
      excludeTitle: '凡人修仙传 年番',
    });

    expect(result.map((entry) => entry.title)).toEqual(['牧神记', '剑来']);
  });

  it('excludes franchise variants of heavily-watched titles', () => {
    const result = selectPlayRecommendations({
      alsoLiked: [
        item({ id: 'a1', title: '凡人修仙传：初入星海' }),
        item({ id: 'a2', title: '仙逆 第一季' }),
        item({ id: 'a3', title: '遮天' }),
      ],
      genreFallback: [
        item({ id: 'g1', title: '仙逆 年番' }),
        item({ id: 'g2', title: '吞噬星空' }),
      ],
      watchedTitles: ['凡人修仙传 年番', '仙逆'],
    });

    expect(result.map((entry) => entry.title)).toEqual(['遮天', '吞噬星空']);
  });

  it('de-duplicates seasons, arcs, and spin-offs of the same franchise across tiers', () => {
    const result = selectPlayRecommendations({
      alsoLiked: [
        item({ id: 'a1', title: '沧元图2' }),
        item({ id: 'a2', title: '沧元图2 元初山番外篇' }),
        item({ id: 'a3', title: '剑来' }),
      ],
      genreFallback: [
        item({ id: 'g1', title: '沧元图' }),
        item({ id: 'g2', title: '剑来2' }),
        item({ id: 'g3', title: '师兄啊师兄' }),
      ],
    });

    expect(result.map((entry) => entry.title)).toEqual([
      '沧元图2',
      '剑来',
      '师兄啊师兄',
    ]);
  });

  it('keeps distinct all-digit titles separate', () => {
    const result = selectPlayRecommendations({
      alsoLiked: [
        item({ id: 'a1', title: '2012' }),
        item({ id: 'a2', title: '1917' }),
      ],
      genreFallback: [],
      excludeTitle: '1900',
    });

    expect(result.map((entry) => entry.title)).toEqual(['2012', '1917']);
  });

  it('returns empty output for empty input', () => {
    expect(
      selectPlayRecommendations({
        alsoLiked: [],
        genreFallback: [],
      })
    ).toEqual([]);
  });
});

describe('collectHeavilyWatchedTitles', () => {
  it('includes titles with progress at or above 80%', () => {
    const titles = collectHeavilyWatchedTitles({
      a: playRecord({ title: '快看完', play_time: 80, total_time: 100 }),
      b: playRecord({ title: '才开头', play_time: 20, total_time: 100 }),
    });

    expect(titles).toEqual(['快看完']);
  });

  it('includes multi-episode titles that reached the final episode', () => {
    const titles = collectHeavilyWatchedTitles({
      a: playRecord({
        title: '完结剧',
        index: 12,
        total_episodes: 12,
        play_time: 10,
        total_time: 100,
      }),
      b: playRecord({
        title: '追到一半',
        index: 5,
        total_episodes: 12,
        play_time: 10,
        total_time: 100,
      }),
    });

    expect(titles).toEqual(['完结剧']);
  });

  it('prefers search_title when present for Douban-title matching', () => {
    const titles = collectHeavilyWatchedTitles({
      a: playRecord({
        title: '源站标题',
        search_title: '豆瓣标题',
        play_time: 90,
        total_time: 100,
      }),
    });

    expect(titles).toEqual(['豆瓣标题']);
  });

  it('de-duplicates titles across records', () => {
    const titles = collectHeavilyWatchedTitles({
      a: playRecord({ title: '同名剧', play_time: 90, total_time: 100 }),
      b: playRecord({
        title: '同名剧',
        index: 10,
        total_episodes: 10,
        play_time: 5,
        total_time: 100,
      }),
    });

    expect(titles).toEqual(['同名剧']);
  });

  it('de-duplicates heavily-watched records belonging to the same franchise', () => {
    const titles = collectHeavilyWatchedTitles({
      a: playRecord({
        title: '凡人修仙传 年番',
        play_time: 90,
        total_time: 100,
      }),
      b: playRecord({
        title: '凡人修仙传：初入星海',
        index: 12,
        total_episodes: 12,
        play_time: 10,
        total_time: 100,
      }),
      c: playRecord({
        title: '沧元图2',
        play_time: 85,
        total_time: 100,
      }),
      d: playRecord({
        title: '沧元图2 元初山番外篇',
        play_time: 95,
        total_time: 100,
      }),
      e: playRecord({
        title: '仙逆',
        play_time: 95,
        total_time: 100,
      }),
      f: playRecord({
        title: '仙逆 第一季',
        play_time: 95,
        total_time: 100,
      }),
    });

    expect(titles).toEqual(['凡人修仙传 年番', '沧元图2', '仙逆']);
  });
});
