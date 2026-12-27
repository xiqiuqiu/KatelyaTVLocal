import {
  HOME_AI_RECS_STORAGE_KEY,
  HOME_SEED_RECS_STORAGE_KEY,
  HOME_TASTE_META_STORAGE_KEY,
  parseCmsTasteMetadata,
  readCachedAiHomeRecs,
  readCachedSeedAlsoLiked,
  readCachedTitleMetadata,
  readLatestCachedAiHomeRecs,
  recordPlayTasteMetadata,
  writeCachedAiHomeRecs,
  writeCachedSeedAlsoLiked,
  writeCachedTitleMetadata,
} from '@/lib/home-taste-cache';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

describe('parseCmsTasteMetadata', () => {
  it('maps common Apple CMS type_name and vod_class tags accurately', () => {
    expect(parseCmsTasteMetadata('国产动漫', '奇幻,武侠/热血')).toEqual({
      regions: ['中国大陆'],
      genres: ['动画', '奇幻', '武侠', '热血'],
      category: 'tv',
    });

    expect(parseCmsTasteMetadata('日韩动漫', '冒险 治愈')).toEqual({
      regions: ['日本'],
      genres: ['动画', '冒险', '治愈'],
      category: 'tv',
    });

    expect(parseCmsTasteMetadata('欧美动漫')).toEqual({
      regions: ['美国'],
      genres: ['动画'],
      category: 'tv',
    });

    expect(parseCmsTasteMetadata('国产剧', '悬疑、犯罪')).toEqual({
      regions: ['中国大陆'],
      genres: ['悬疑', '犯罪'],
      category: 'tv',
    });

    expect(parseCmsTasteMetadata('美剧')).toEqual({
      regions: ['美国'],
      genres: [],
      category: 'tv',
    });

    expect(parseCmsTasteMetadata('韩剧')).toEqual({
      regions: ['韩国'],
      genres: [],
      category: 'tv',
    });

    expect(parseCmsTasteMetadata('日剧')).toEqual({
      regions: ['日本'],
      genres: [],
      category: 'tv',
    });

    expect(parseCmsTasteMetadata('综艺')).toEqual({
      regions: ['中国大陆'],
      genres: ['真人秀'],
      category: 'show',
    });

    expect(parseCmsTasteMetadata('大陆综艺', '音乐，搞笑')).toEqual({
      regions: ['中国大陆'],
      genres: ['真人秀', '音乐', '搞笑'],
      category: 'show',
    });

    expect(parseCmsTasteMetadata('科幻片', '美国/动作|灾难')).toEqual({
      regions: ['美国'],
      genres: ['科幻', '动作', '灾难'],
      category: 'movie',
    });

    expect(parseCmsTasteMetadata(undefined, null)).toEqual({
      regions: [],
      genres: [],
      category: undefined,
    });
  });
});

describe('home-taste-cache localStorage operations', () => {
  const NOW = Date.UTC(2026, 4, 1);

  beforeEach(() => {
    window.localStorage.clear();
    jest.restoreAllMocks();
  });

  it('records and merges play CMS metadata, respects 30d TTL and 120-entry cap', () => {
    recordPlayTasteMetadata(
      {
        title: '凡人修仙传：初入星海',
        year: '2024',
        typeName: '国产动漫',
        vodClass: '奇幻,修仙',
        doubanId: 35131346,
      },
      NOW
    );

    const cached = readCachedTitleMetadata('凡人修仙传 年番4', '2024', NOW);
    expect(cached).toMatchObject({
      doubanId: '35131346',
      regions: ['中国大陆'],
      genres: ['动画', '奇幻', '修仙'],
      category: 'tv',
      source: 'cms',
    });

    // Still readable within 30 days, expired after 31 days
    expect(
      readCachedTitleMetadata('凡人修仙传', '2024', NOW + 29 * DAY_MS)
    ).not.toBeNull();
    expect(
      readCachedTitleMetadata('凡人修仙传', '2024', NOW + 31 * DAY_MS)
    ).toBeNull();

    // Exceeding 120 entries evicts the oldest ones
    const makeTitle = (index: number) =>
      `测试作品${String.fromCharCode(
        65 + Math.floor(index / 26)
      )}${String.fromCharCode(65 + (index % 26))}`;
    for (let i = 0; i < 125; i++) {
      recordPlayTasteMetadata(
        {
          title: makeTitle(i),
          year: '2026',
          typeName: '国产剧',
        },
        NOW + i * 1000
      );
    }

    const raw = JSON.parse(
      window.localStorage.getItem(HOME_TASTE_META_STORAGE_KEY) || '{}'
    );
    expect(Object.keys(raw)).toHaveLength(120);
    expect(
      readCachedTitleMetadata(makeTitle(0), '2026', NOW + 130_000)
    ).toBeNull();
    expect(
      readCachedTitleMetadata(makeTitle(124), '2026', NOW + 130_000)
    ).not.toBeNull();
  });

  it('writes and reads Douban-resolved title metadata with 14d TTL', () => {
    writeCachedTitleMetadata(
      {
        title: '剑来',
        year: '2024',
        doubanId: '36094711',
        kind: 'tv',
        regions: ['中国大陆'],
        genres: ['动画', '奇幻', '武侠'],
      },
      NOW
    );

    const hit = readCachedTitleMetadata('剑来', '2024', NOW + 10 * DAY_MS);
    expect(hit).toMatchObject({
      doubanId: '36094711',
      kind: 'tv',
      category: 'tv',
      regions: ['中国大陆'],
      genres: ['动画', '奇幻', '武侠'],
      source: 'douban',
    });

    // Also supports 3-arg overload
    writeCachedTitleMetadata(
      '仙逆',
      '2023',
      {
        doubanId: '35588123',
        kind: 'tv',
        regions: ['中国大陆'],
        genres: ['动画', '奇幻'],
      },
      NOW
    );
    expect(readCachedTitleMetadata('仙逆', undefined, NOW)?.doubanId).toBe(
      '35588123'
    );

    // Expired after 15 days
    expect(
      readCachedTitleMetadata('剑来', '2024', NOW + 15 * DAY_MS)
    ).toBeNull();
  });

  it('caches seed alsoLiked recommendations with 24h TTL and 20-seed cap', () => {
    const items = [
      {
        id: '100',
        title: '牧神记',
        poster: 'p.jpg',
        rate: '8.5',
        year: '2024',
        regions: ['中国大陆'],
        genres: ['动画', '奇幻'],
      },
    ];

    writeCachedSeedAlsoLiked('凡人修仙传', items, NOW);
    expect(readCachedSeedAlsoLiked('凡人修仙传', NOW + 12 * HOUR_MS)).toEqual(
      items
    );
    expect(
      readCachedSeedAlsoLiked('凡人修仙传', NOW + 25 * HOUR_MS)
    ).toBeNull();

    for (let i = 0; i < 24; i++) {
      writeCachedSeedAlsoLiked(`seed-${i}`, items, NOW + i * 1000);
    }
    const stored = JSON.parse(
      window.localStorage.getItem(HOME_SEED_RECS_STORAGE_KEY) || '{}'
    );
    expect(Object.keys(stored)).toHaveLength(20);
    expect(readCachedSeedAlsoLiked('seed-0', NOW + 30_000)).toBeNull();
    expect(readCachedSeedAlsoLiked('seed-23', NOW + 30_000)).toEqual(items);
  });

  it('caches AI home recommendations with fingerprint check and stale fallback', () => {
    const aiItems = [
      {
        id: '200',
        title: '沧元图',
        poster: 'p.jpg',
        rate: '8.4',
        year: '2023',
        type: 'tv' as const,
        regions: ['中国大陆'],
        genres: ['动画', '武侠'],
        reason: '东方玄幻高燃国漫',
      },
    ];

    writeCachedAiHomeRecs('fp-v1', aiItems, NOW);

    expect(readCachedAiHomeRecs('fp-v1', NOW + 12 * HOUR_MS)).toEqual(aiItems);
    expect(readCachedAiHomeRecs('fp-v2', NOW + 12 * HOUR_MS)).toBeNull();
    expect(readCachedAiHomeRecs('fp-v1', NOW + 25 * HOUR_MS)).toBeNull();

    // Slightly stale AI recs remain readable via readLatestCachedAiHomeRecs
    const staleHit = readLatestCachedAiHomeRecs(NOW + 30 * HOUR_MS);
    expect(staleHit).toEqual({
      fingerprint: 'fp-v1',
      items: aiItems,
      updatedAt: NOW,
      stale: true,
    });

    // Too old (> 7 days) returns null
    expect(readLatestCachedAiHomeRecs(NOW + 8 * DAY_MS)).toBeNull();
  });

  it('never throws on corrupt JSON or localStorage quota errors', () => {
    window.localStorage.setItem(HOME_TASTE_META_STORAGE_KEY, '{bad-json');
    window.localStorage.setItem(HOME_SEED_RECS_STORAGE_KEY, 'not-json');
    window.localStorage.setItem(HOME_AI_RECS_STORAGE_KEY, '[]');

    expect(readCachedTitleMetadata('凡人修仙传')).toBeNull();
    expect(readCachedSeedAlsoLiked('凡人修仙传')).toBeNull();
    expect(readCachedAiHomeRecs('fp-v1')).toBeNull();
    expect(readLatestCachedAiHomeRecs()).toBeNull();

    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });

    expect(() =>
      recordPlayTasteMetadata({
        title: '凡人修仙传',
        typeName: '国产动漫',
      })
    ).not.toThrow();
    expect(() => writeCachedSeedAlsoLiked('凡人修仙传', [])).not.toThrow();
    expect(() => writeCachedAiHomeRecs('fp-v1', [])).not.toThrow();
  });
});
