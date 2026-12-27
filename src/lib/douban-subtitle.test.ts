import {
  normalizeDoubanFranchiseTitle,
  parseDoubanCardSubtitle,
  pickBestDoubanSearchSubject,
  stripDoubanQuerySuffix,
} from '@/lib/douban-subtitle';

describe('parseDoubanCardSubtitle', () => {
  it('parses standard year / region / genres / cast subtitle', () => {
    expect(
      parseDoubanCardSubtitle(
        '2026 / 中国大陆 / 动作 动画 奇幻 / 王裕仁 / 钱文青 杨天翔'
      )
    ).toEqual({
      year: '2026',
      regions: ['中国大陆'],
      genres: ['动作', '动画', '奇幻'],
    });
  });

  it('handles missing year using known regions', () => {
    expect(
      parseDoubanCardSubtitle('中国大陆 / 动画 奇幻 / 导演 / 主演')
    ).toEqual({
      year: '',
      regions: ['中国大陆'],
      genres: ['动画', '奇幻'],
    });
  });

  it('handles multiple regions and international regions including 冰岛/法罗群岛', () => {
    expect(
      parseDoubanCardSubtitle('2024 / 中国大陆 中国香港 / 剧情 动作 / 导演')
    ).toEqual({
      year: '2024',
      regions: ['中国大陆', '中国香港'],
      genres: ['剧情', '动作'],
    });

    expect(parseDoubanCardSubtitle('2023 / 冰岛 法罗群岛 / 剧情 悬疑')).toEqual(
      {
        year: '2023',
        regions: ['冰岛', '法罗群岛'],
        genres: ['剧情', '悬疑'],
      }
    );
  });

  it('handles omitted region with year and empty genre slot', () => {
    expect(parseDoubanCardSubtitle('2026 / 动画 奇幻')).toEqual({
      year: '2026',
      regions: [],
      genres: ['动画', '奇幻'],
    });

    expect(parseDoubanCardSubtitle('2024 / 中国大陆 / / 王裕仁')).toEqual({
      year: '2024',
      regions: ['中国大陆'],
      genres: [],
    });
  });

  it('returns empty fields for missing or blank subtitle', () => {
    expect(parseDoubanCardSubtitle(null)).toEqual({
      year: '',
      regions: [],
      genres: [],
    });
    expect(parseDoubanCardSubtitle(undefined)).toEqual({
      year: '',
      regions: [],
      genres: [],
    });
    expect(parseDoubanCardSubtitle('   ')).toEqual({
      year: '',
      regions: [],
      genres: [],
    });
  });
});

describe('normalizeDoubanFranchiseTitle', () => {
  it('collapses arc, season, 年番, and edition suffixes to base franchise', () => {
    expect(normalizeDoubanFranchiseTitle('凡人修仙传 年番4')).toBe(
      '凡人修仙传'
    );
    expect(normalizeDoubanFranchiseTitle('凡人修仙传：初入星海')).toBe(
      '凡人修仙传'
    );
    expect(normalizeDoubanFranchiseTitle('仙逆 年番2')).toBe('仙逆');
    expect(normalizeDoubanFranchiseTitle('雾山五行·犀川幻紫林')).toBe(
      '雾山五行'
    );
    expect(normalizeDoubanFranchiseTitle('雾山五行・犀川幻紫林')).toBe(
      '雾山五行'
    );
    expect(normalizeDoubanFranchiseTitle('庆余年 第二季')).toBe('庆余年');
    expect(normalizeDoubanFranchiseTitle('庆余年 Season 2')).toBe('庆余年');
  });

  it('strips bracketed annotations, spin-off suffixes, and trailing sequel digits', () => {
    expect(
      normalizeDoubanFranchiseTitle('凡人修仙传（重制版）(2020) [国语]【4K】')
    ).toBe('凡人修仙传');
    expect(normalizeDoubanFranchiseTitle('凡人修仙传 前传之魔道')).toBe(
      '凡人修仙传'
    );
    expect(normalizeDoubanFranchiseTitle('庆余年 番外篇')).toBe('庆余年');
    expect(normalizeDoubanFranchiseTitle('斗破苍穹 特别篇3')).toBe('斗破苍穹');
    expect(normalizeDoubanFranchiseTitle('鬼灭之刃 剧场版 无限列车')).toBe(
      '鬼灭之刃'
    );
    expect(normalizeDoubanFranchiseTitle('剑来2')).toBe('剑来');
  });

  it('preserves all-digit titles and single-char colon prefixes', () => {
    expect(normalizeDoubanFranchiseTitle('2012')).toBe('2012');
    expect(normalizeDoubanFranchiseTitle('1917')).toBe('1917');
    expect(normalizeDoubanFranchiseTitle('X:特工')).toBe('x特工');
    expect(normalizeDoubanFranchiseTitle('')).toBe('');
    expect(normalizeDoubanFranchiseTitle(null)).toBe('');
  });
});

describe('stripDoubanQuerySuffix', () => {
  it('strips bracketed text and trailing season/年番 suffixes cleanly', () => {
    expect(stripDoubanQuerySuffix('凡人修仙传 年番4')).toBe('凡人修仙传');
    expect(stripDoubanQuerySuffix('仙逆 年番2 (2024)')).toBe('仙逆');
    expect(stripDoubanQuerySuffix('庆余年 第二季 [国语]')).toBe('庆余年');
    expect(stripDoubanQuerySuffix('Dark Season 2 (HD)')).toBe('Dark');
    expect(stripDoubanQuerySuffix('剑来【4K】')).toBe('剑来');
    expect(stripDoubanQuerySuffix('凡人修仙传：初入星海')).toBe(
      '凡人修仙传：初入星海'
    );
    expect(stripDoubanQuerySuffix('')).toBe('');
    expect(stripDoubanQuerySuffix(undefined)).toBe('');
  });
});

describe('pickBestDoubanSearchSubject', () => {
  it('prefers released rated 2024 animated 剑来 over unreleased 2027 live-action 剑来', () => {
    const payload = {
      subjects: {
        items: [
          {
            target_type: 'tv',
            type_name: '电视剧',
            target: {
              id: '36999999',
              title: '剑来',
              year: '2027',
              card_subtitle: '2027 / 中国大陆 / 剧情 古装 武侠 / 导演 / 主演',
              cover_url: 'https://img.example/jianlai-2027.jpg',
              rating: { value: 0 },
              type: 'tv',
              is_released: false,
            },
          },
          {
            target_type: 'tv',
            type_name: '电视剧',
            target: {
              id: '35377050',
              title: '剑来',
              year: '2024',
              card_subtitle:
                '2024 / 中国大陆 / 动画 奇幻 武侠 / 阿都沁 / 陈张太康',
              pic: { normal: 'http://img.example/jianlai-2024.jpg' },
              rating: { value: 8.2 },
              type: 'tv',
              is_released: true,
            },
          },
        ],
      },
    };

    expect(
      pickBestDoubanSearchSubject(payload, {
        title: '剑来',
        preferKind: 'tv',
        currentYear: 2026,
      })
    ).toEqual({
      id: '35377050',
      title: '剑来',
      kind: 'tv',
      year: '2024',
      rate: '8.2',
      poster: 'https://img.example/jianlai-2024.jpg',
      regions: ['中国大陆'],
      genres: ['动画', '奇幻', '武侠'],
    });
  });

  it('matches donghua franchise queries and supports direct items without .target', () => {
    const payload = {
      subjects: {
        items: [
          {
            id: '35235425',
            title: '凡人修仙传',
            type: 'tv',
            year: '2020',
            card_subtitle: '2020 / 中国大陆 / 动作 动画 奇幻 / 王裕仁 / 钱文青',
            pic: { normal: 'https://img.example/fanren.jpg' },
            rating: { value: 9.5 },
          },
          {
            id: '36000001',
            title: '凡人修仙传',
            type: 'tv',
            year: '2027',
            card_subtitle: '2027 / 中国大陆 / 剧情 古装 / 导演',
            pic: { normal: 'https://img.example/fanren-future.jpg' },
            rating: { value: 0 },
          },
        ],
      },
    };

    expect(
      pickBestDoubanSearchSubject(payload, {
        title: '凡人修仙传 年番4',
        preferKind: 'tv',
        currentYear: 2026,
      })
    ).toEqual({
      id: '35235425',
      title: '凡人修仙传',
      kind: 'tv',
      year: '2020',
      rate: '9.5',
      poster: 'https://img.example/fanren.jpg',
      regions: ['中国大陆'],
      genres: ['动作', '动画', '奇幻'],
    });
  });

  it('disambiguates candidates by year proximity and preferKind', () => {
    const payload = {
      subjects: {
        items: [
          {
            target_type: 'movie',
            target: {
              id: '1111111',
              title: '三体',
              type: 'movie',
              year: '2023',
              card_subtitle: '2023 / 中国大陆 / 科幻',
              rating: { value: 8.5 },
            },
          },
          {
            target_type: 'tv',
            target: {
              id: '2222222',
              title: '三体',
              type: 'tv',
              year: '2023',
              card_subtitle: '2023 / 中国大陆 / 剧情 科幻',
              rating: { value: 8.5 },
            },
          },
          {
            target_type: 'tv',
            target: {
              id: '3333333',
              title: '三体',
              type: 'tv',
              year: '2024',
              card_subtitle: '2024 / 美国 / 剧情 科幻',
              rating: { value: 8.5 },
            },
          },
        ],
      },
    };

    expect(
      pickBestDoubanSearchSubject(payload, {
        title: '三体',
        year: '2023',
        preferKind: 'tv',
        currentYear: 2026,
      })?.id
    ).toBe('2222222');

    expect(
      pickBestDoubanSearchSubject(payload, {
        title: '三体',
        year: '2024',
        preferKind: 'tv',
        currentYear: 2026,
      })?.id
    ).toBe('3333333');

    expect(
      pickBestDoubanSearchSubject(payload, {
        title: '三体',
        year: '2023',
        preferKind: 'movie',
        currentYear: 2026,
      })?.id
    ).toBe('1111111');
  });

  it('ignores non-video items and returns null when no title matches', () => {
    const payload = {
      subjects: {
        items: [
          {
            target_type: 'book',
            type_name: '图书',
            target: {
              id: '999999',
              title: '剑来',
              year: '2018',
              rating: { value: 9.0 },
            },
          },
          {
            target_type: 'movie',
            target: {
              id: '1292052',
              title: '肖申克的救赎',
              year: '1994',
              rating: { value: 9.7 },
            },
          },
        ],
      },
    };

    expect(
      pickBestDoubanSearchSubject(payload, {
        title: '剑来',
        currentYear: 2026,
      })
    ).toBeNull();
    expect(pickBestDoubanSearchSubject(null, { title: '剑来' })).toBeNull();
    expect(pickBestDoubanSearchSubject({}, { title: '' })).toBeNull();
  });
});
