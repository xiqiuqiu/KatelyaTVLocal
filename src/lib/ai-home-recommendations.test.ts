import {
  type AiHomeDoubanFetcher,
  type AiHomeHistorySeed,
  type AiHomeRecommendationCandidate,
  buildAiHomeHistoryFingerprint,
  buildAiHomeRecommendationMessages,
  normalizeAiHomeFranchiseTitle,
  parseAiHomeRecommendationResponse,
  verifyAiCandidatesWithDouban,
} from '@/lib/ai-home-recommendations';

describe('normalizeAiHomeFranchiseTitle', () => {
  it('collapses season, arc, and special-edition suffixes to the franchise base', () => {
    expect(normalizeAiHomeFranchiseTitle('凡人修仙传 年番4')).toBe(
      '凡人修仙传'
    );
    expect(normalizeAiHomeFranchiseTitle('凡人修仙传：初入星海')).toBe(
      '凡人修仙传'
    );
    expect(normalizeAiHomeFranchiseTitle('仙逆 年番2')).toBe('仙逆');
    expect(normalizeAiHomeFranchiseTitle('雾山五行·犀川幻紫林')).toBe(
      '雾山五行'
    );
    expect(normalizeAiHomeFranchiseTitle('庆余年 第二季')).toBe('庆余年');
    expect(normalizeAiHomeFranchiseTitle('庆余年2')).toBe('庆余年');
    expect(normalizeAiHomeFranchiseTitle('【国漫】灵笼 特别篇')).toBe('灵笼');
    expect(normalizeAiHomeFranchiseTitle('2012')).toBe('2012');
  });
});

describe('buildAiHomeHistoryFingerprint', () => {
  it('produces a deterministic compact fingerprint independent of seed order and franchise suffix', () => {
    const seedsA: AiHomeHistorySeed[] = [
      { title: '凡人修仙传 年番4', year: '2024' },
      { title: '仙逆', year: '2023' },
      { title: '雾山五行·犀川幻紫林' },
    ];
    const seedsB: AiHomeHistorySeed[] = [
      { title: '雾山五行' },
      { title: '凡人修仙传：初入星海' },
      { title: '仙逆 年番2' },
    ];

    const fpA = buildAiHomeHistoryFingerprint(seedsA);
    const fpB = buildAiHomeHistoryFingerprint(seedsB);

    expect(fpA).toBeTruthy();
    expect(fpA.length).toBeLessThanOrEqual(32);
    expect(fpA).toBe(fpB);
  });

  it('changes when seeds change and returns empty string for empty input', () => {
    expect(buildAiHomeHistoryFingerprint([])).toBe('');
    const fp1 = buildAiHomeHistoryFingerprint([{ title: '凡人修仙传' }]);
    const fp2 = buildAiHomeHistoryFingerprint([
      { title: '凡人修仙传' },
      { title: '吞噬星空' },
    ]);
    expect(fp1).not.toBe(fp2);
  });
});

describe('buildAiHomeRecommendationMessages', () => {
  it('builds concise system and user messages with strict JSON rules and seed context', () => {
    const messages = buildAiHomeRecommendationMessages(
      [
        {
          title: '凡人修仙传',
          year: '2020',
          regions: ['中国大陆'],
          genres: ['动画', '奇幻'],
          episodesWatched: 86,
          isFavorite: true,
        },
        {
          title: '仙逆',
          regions: ['中国大陆'],
          genres: ['动画', '修仙'],
        },
      ],
      2026
    );

    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('"items"');
    expect(messages[0].content).toContain('8');
    expect(messages[0].content).toContain('18');
    expect(messages[1].role).toBe('user');
    expect(messages[1].content).toContain('2026');
    expect(messages[1].content).toContain('《凡人修仙传》');
    expect(messages[1].content).toContain('已看86集');
    expect(messages[1].content).toContain('已收藏');
    expect(messages[1].content).toContain('《仙逆》');
  });
});

describe('parseAiHomeRecommendationResponse', () => {
  it('strips markdown fences, filters excluded franchises, deduplicates, truncates reason, and caps at 6', () => {
    const raw = `好的，这是为您整理的推荐列表：
\`\`\`json
{
  "items": [
    { "title": "凡人修仙传：初入星海", "year": "2024", "type": "tv", "reason": "同系列续集应被过滤" },
    { "title": "凡人修仙传之星海飞驰", "year": "2024", "type": "tv", "reason": "同系列衍生应被过滤" },
    { "title": "《吞噬星空》", "year": "2020", "type": "donghua", "reason": "顶级国产科幻修真升级流，打斗燃爆、世界观宏大非常上头的一部高口碑长篇国漫" },
    { "title": "吞噬星空 第二季", "year": "2022", "type": "tv", "reason": "重复系列应去重" },
    { "title": "剑来", "year": 2024, "type": "tv", "reason": "水墨国风仙侠群像佳作" },
    { "title": "沧元图", "year": "2023", "type": "tv", "reason": "热血国漫高燃特效" },
    { "title": "牧神记", "year": "2024", "type": "tv", "reason": "诡谲东方奇幻成长史" },
    { "title": "灵笼", "year": "2019", "type": "tv", "reason": "国产末世科幻神作" },
    { "title": "深海", "year": "2023", "type": "film", "reason": "粒子水墨国漫电影" },
    { "title": "哪吒之魔童降世", "year": "2019", "type": "movie", "reason": "第7条应被上限截断" }
  ]
}
\`\`\`
希望您喜欢！`;

    const parsed = parseAiHomeRecommendationResponse(raw, ['凡人修仙传 年番4']);

    expect(parsed).toHaveLength(6);
    expect(parsed.map((item) => item.title)).toEqual([
      '吞噬星空',
      '剑来',
      '沧元图',
      '牧神记',
      '灵笼',
      '深海',
    ]);
    expect(parsed[0].type).toBe('tv');
    expect(Array.from(parsed[0].reason).length).toBeLessThanOrEqual(22);
    expect(parsed[1].year).toBe('2024');
    expect(parsed[5].type).toBe('movie');
  });

  it('extracts JSON wrapped in prose without fences and returns [] for malformed text', () => {
    const prose =
      '推荐结果如下 {"items":[{"title":"漫长的季节","year":"2023","type":"tv","reason":""}]} 以上。';
    const parsed = parseAiHomeRecommendationResponse(prose, []);
    expect(parsed).toEqual([
      {
        title: '漫长的季节',
        year: '2023',
        type: 'tv',
        reason: '贴合你的近期观影口味',
      },
    ]);

    expect(parseAiHomeRecommendationResponse('not json at all', [])).toEqual(
      []
    );
    expect(parseAiHomeRecommendationResponse('', [])).toEqual([]);
  });
});

describe('verifyAiCandidatesWithDouban', () => {
  it('resolves valid released matches, extracts card_subtitle metadata, and drops unreleased/hallucinated/no-poster entries', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const fetcher: AiHomeDoubanFetcher = async (url, init) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      calls.push({
        url,
        headers: (init?.headers as Record<string, string>) || {},
      });

      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;

      const parsedUrl = new URL(url);
      const query = parsedUrl.searchParams.get('q') || '';

      if (query === '剑来') {
        return {
          ok: true,
          json: async () => ({
            subjects: {
              items: [
                {
                  target_type: 'tv',
                  target: {
                    id: '99999999',
                    title: '剑来',
                    card_subtitle: '2027 / 中国大陆 / 剧情 古装 奇幻 / 真人版',
                    pic: {
                      normal: 'https://img1.doubanio.com/view/photo/future.jpg',
                    },
                    rating: { value: 0 },
                    is_released: false,
                  },
                },
                {
                  target_type: 'tv',
                  target: {
                    id: '36446367',
                    title: '剑来',
                    card_subtitle:
                      '2024 / 中国大陆 / 动作 动画 奇幻 武侠 / 阿都沁 / 陈张太康',
                    pic: {
                      normal: 'http://img1.doubanio.com/view/photo/jianlai.jpg',
                    },
                    rating: { value: 8.6 },
                    is_released: true,
                  },
                },
              ],
            },
          }),
        };
      }

      if (query === '不存在的幻觉神作') {
        return {
          ok: true,
          json: async () => ({
            subjects: {
              items: [
                {
                  target_type: 'movie',
                  target: {
                    id: '1111111',
                    title: '不存在',
                    card_subtitle: '2020 / 美国 / 悬疑',
                    pic: {
                      normal: 'https://img1.doubanio.com/view/photo/other.jpg',
                    },
                    rating: { value: 7.1 },
                  },
                },
              ],
            },
          }),
        };
      }

      if (query === '无海报测试片') {
        return {
          ok: true,
          json: async () => ({
            subjects: {
              items: [
                {
                  target_type: 'movie',
                  target: {
                    id: '2222222',
                    title: '无海报测试片',
                    card_subtitle: '2022 / 中国大陆 / 剧情',
                    pic: {},
                    rating: { value: 7.5 },
                  },
                },
              ],
            },
          }),
        };
      }

      if (query === '豆豆农场') {
        return {
          ok: true,
          json: async () => ({
            subjects: {
              items: [
                {
                  target_type: 'tv',
                  target: {
                    id: '38433912',
                    title: '豆豆农场',
                    card_subtitle: '2025 / 韩国 / 真人秀',
                    pic: {
                      large: 'https://img1.doubanio.com/view/photo/farm.jpg',
                    },
                    rating: { value: 8.4 },
                  },
                },
              ],
            },
          }),
        };
      }

      if (query === '网络失败片') {
        throw new Error('network error');
      }

      return {
        ok: true,
        json: async () => ({
          subjects: {
            items: [
              {
                target_type: 'movie',
                target: {
                  id: '35202793',
                  title: '奥本海默',
                  card_subtitle:
                    '2023 / 美国 英国 / 剧情 传记 历史 / 克里斯托弗·诺兰',
                  pic: {
                    normal: 'https://img1.doubanio.com/view/photo/opp.jpg',
                  },
                  rating: { value: 8.8 },
                },
              },
            ],
          },
        }),
      };
    };

    const candidates: AiHomeRecommendationCandidate[] = [
      { title: '剑来', year: '2024', type: 'tv', reason: '水墨仙侠国漫佳作' },
      {
        title: '不存在的幻觉神作',
        year: '2024',
        type: 'movie',
        reason: '模型编造片名',
      },
      {
        title: '无海报测试片',
        year: '2022',
        type: 'movie',
        reason: '缺少封面',
      },
      { title: '豆豆农场', year: '2025', type: 'show', reason: '治愈慢综推荐' },
      { title: '网络失败片', year: '2023', type: 'tv', reason: '上游超时测试' },
      {
        title: '奥本海默',
        year: '2023',
        type: 'movie',
        reason: '高分传记史诗片',
      },
      {
        title: '第7个候选不应请求豆瓣',
        year: '2024',
        type: 'tv',
        reason: '超出6条上限',
      },
    ];

    const verified = await verifyAiCandidatesWithDouban(candidates, fetcher, {
      currentYear: 2026,
      concurrency: 2,
    });

    expect(calls).toHaveLength(6);
    expect(maxInFlight).toBeLessThanOrEqual(2);
    expect(calls[0].url).toBe(
      `https://m.douban.com/rexxar/api/v2/search/subjects?q=${encodeURIComponent(
        '剑来'
      )}&type=movie&start=0&count=5`
    );
    expect(calls[0].headers.Referer).toBe('https://movie.douban.com/');
    expect(calls[0].headers.Origin).toBe('https://movie.douban.com');

    expect(verified).toEqual([
      {
        id: '36446367',
        title: '剑来',
        poster: 'https://img1.doubanio.com/view/photo/jianlai.jpg',
        rate: '8.6',
        year: '2024',
        type: 'tv',
        regions: ['中国大陆'],
        genres: ['动作', '动画', '奇幻', '武侠'],
        reason: '水墨仙侠国漫佳作',
      },
      {
        id: '38433912',
        title: '豆豆农场',
        poster: 'https://img1.doubanio.com/view/photo/farm.jpg',
        rate: '8.4',
        year: '2025',
        type: 'show',
        regions: ['韩国'],
        genres: ['真人秀'],
        reason: '治愈慢综推荐',
      },
      {
        id: '35202793',
        title: '奥本海默',
        poster: 'https://img1.doubanio.com/view/photo/opp.jpg',
        rate: '8.8',
        year: '2023',
        type: 'movie',
        regions: ['美国', '英国'],
        genres: ['剧情', '传记', '历史'],
        reason: '高分传记史诗片',
      },
    ]);
  });

  it('drops resolved items whose canonical Douban title overlaps excluded watch history', async () => {
    const fetcher: AiHomeDoubanFetcher = async () => ({
      ok: true,
      json: async () => ({
        subjects: {
          items: [
            {
              target_type: 'tv',
              target: {
                id: '35202793',
                title: '凡人修仙传',
                card_subtitle: '2020 / 中国大陆 / 动画 奇幻',
                pic: {
                  normal: 'https://img1.doubanio.com/view/photo/fanren.jpg',
                },
                rating: { value: 9.4 },
              },
            },
          ],
        },
      }),
    });

    const verified = await verifyAiCandidatesWithDouban(
      [{ title: '凡人修仙传', type: 'tv', reason: '修仙口碑作' }],
      fetcher,
      {
        currentYear: 2026,
        excludedTitles: ['凡人修仙传 年番4'],
      }
    );

    expect(verified).toEqual([]);
  });
});
