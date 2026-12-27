import { getCacheTime } from '@/lib/config';

class MockHeaders {
  private readonly values = new Map<string, string>();

  constructor(init?: Record<string, string>) {
    Object.entries(init || {}).forEach(([key, value]) => {
      this.values.set(key.toLowerCase(), value);
    });
  }

  get(key: string) {
    return this.values.get(key.toLowerCase()) || null;
  }

  set(key: string, value: string) {
    this.values.set(key.toLowerCase(), value);
  }
}

class MockRequest {
  url: string;
  method: string;
  headers: MockHeaders;

  constructor(input: string, init?: { method?: string }) {
    this.url = input;
    this.method = init?.method || 'GET';
    this.headers = new MockHeaders();
  }
}

class MockResponse {
  status: number;
  headers: MockHeaders;

  constructor(
    private readonly payload: unknown,
    init?: { status?: number; headers?: Record<string, string> }
  ) {
    this.status = init?.status ?? 200;
    this.headers = new MockHeaders(init?.headers);
  }

  async json(): Promise<unknown> {
    return this.payload;
  }
}

(global as unknown as { Request?: typeof MockRequest }).Request = MockRequest;
(global as unknown as { Headers?: typeof MockHeaders }).Headers = MockHeaders;
(global as unknown as { Response?: typeof MockResponse }).Response =
  MockResponse;

let GET: (request: Request) => Promise<MockResponse>;

jest.mock('next/server', () => ({
  NextResponse: {
    json: (
      payload: unknown,
      init?: { status?: number; headers?: Record<string, string> }
    ) => new MockResponse(payload, init),
  },
}));

jest.mock('@/lib/config', () => ({
  getCacheTime: jest.fn(),
}));

describe('douban recommends route', () => {
  const mockedGetCacheTime = getCacheTime as jest.MockedFunction<
    typeof getCacheTime
  >;
  const originalFetch = global.fetch;

  beforeAll(() => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    ({ GET } = require('@/app/api/douban/recommends/route'));
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockedGetCacheTime.mockResolvedValue(7200);
    global.fetch = jest.fn();
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('returns genreFallback candidates and empty alsoLiked with cache headers', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({
        subjects: [
          {
            id: '100',
            title: '同题材甲',
            cover: 'https://img.example/100.jpg',
            rate: '8.1',
          },
        ],
      }),
    });

    const response = await GET(
      new MockRequest(
        'https://example.com/api/douban/recommends?title=%E5%BA%86%E4%BD%99%E5%B9%B4&class=%E5%96%9C%E5%89%A7%2C%E7%88%B1%E6%83%85&type=tv'
      ) as unknown as Request
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      code: 200,
      message: '获取成功',
      alsoLiked: [],
      genreFallback: [
        {
          id: '100',
          title: '同题材甲',
          poster: 'https://img.example/100.jpg',
          rate: '8.1',
          year: '',
        },
      ],
    });
    expect(response.headers.get('Cache-Control')).toBe(
      'public, max-age=7200, s-maxage=7200'
    );
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('tag=%E5%96%9C%E5%89%A7'),
      expect.any(Object)
    );
  });

  it('returns empty tiers when subject_suggest finds nothing and no genre is usable', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => [],
    });

    const response = await GET(
      new MockRequest(
        'https://example.com/api/douban/recommends?title=UnknownObscureTitle&class='
      ) as unknown as Request
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      code: 200,
      message: '无可推荐题材',
      alsoLiked: [],
      genreFallback: [],
    });
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/j/subject_suggest?q='),
      expect.any(Object)
    );
    expect(global.fetch).not.toHaveBeenCalledWith(
      expect.stringMatching(/\/subject\/\d+\//),
      expect.any(Object)
    );
    expect(response.headers.get('Cache-Control')).toContain('max-age=7200');
  });

  it('rejects missing title', async () => {
    const response = await GET(
      new MockRequest(
        'https://example.com/api/douban/recommends?class=%E5%96%9C%E5%89%A7'
      ) as unknown as Request
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: '缺少必要参数: title' });
  });

  it('populates alsoLiked from rexxar recommendations when doubanId is provided', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (
        String(url).includes('/rexxar/api/v2/movie/1292052/recommendations')
      ) {
        return {
          ok: true,
          json: async () => [
            {
              id: '1292720',
              title: '阿甘正传',
              pic: { normal: 'https://img.example/forrest.webp' },
              rating: { value: 9.5 },
            },
          ],
        };
      }

      return {
        ok: true,
        json: async () => ({
          subjects: [
            {
              id: '100',
              title: '同题材甲',
              cover: 'https://img.example/100.jpg',
              rate: '8.1',
            },
          ],
        }),
      };
    });

    const response = await GET(
      new MockRequest(
        'https://example.com/api/douban/recommends?title=%E8%82%96%E7%94%B3%E5%85%8B%E7%9A%84%E6%95%91%E8%B5%8E&class=%E5%89%A7%E6%83%85&type=movie&doubanId=1292052'
      ) as unknown as Request
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      code: 200,
      message: '获取成功',
      alsoLiked: [
        {
          id: '1292720',
          title: '阿甘正传',
          poster: 'https://img.example/forrest.webp',
          rate: '9.5',
          year: '',
        },
      ],
      genreFallback: [
        {
          id: '100',
          title: '同题材甲',
          poster: 'https://img.example/100.jpg',
          rate: '8.1',
          year: '',
        },
      ],
    });
    expect(response.headers.get('Cache-Control')).toBe(
      'public, max-age=7200, s-maxage=7200'
    );
    expect(global.fetch).toHaveBeenCalledWith(
      'https://m.douban.com/rexxar/api/v2/movie/1292052/recommendations',
      expect.any(Object)
    );
  });

  it('maps 真人秀 onto 综艺 for genreFallback (production play-page repro)', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (String(url).includes('/rexxar/api/v2/tv/38397649/recommendations')) {
        return {
          ok: true,
          json: async () => [
            {
              id: '38433912',
              title: '豆豆农场',
              pic: { normal: 'https://img.example/doudou.webp' },
              rating: { value: 8.4 },
              card_subtitle: '2026 / 韩国 / 真人秀',
            },
          ],
        };
      }

      if (String(url).includes('tag=%E7%BB%BC%E8%89%BA')) {
        return {
          ok: true,
          json: async () => ({
            subjects: [
              {
                id: '200',
                title: '综艺兜底甲',
                cover: 'https://img.example/200.jpg',
                rate: '7.2',
              },
            ],
          }),
        };
      }

      return { ok: true, json: async () => ({ subjects: [] }) };
    });

    const response = await GET(
      new MockRequest(
        'https://example.com/api/douban/recommends?title=%E5%AD%A4%E5%8D%95%E5%8F%88%E7%81%BF%E7%83%82%E7%9A%84%E7%A5%9E%EF%BC%9A%E9%AC%BC%E6%80%AA%E5%8D%81%E5%91%A8%E5%B9%B4%E7%89%B9%E8%BE%91&class=%E7%9C%9F%E4%BA%BA%E7%A7%80&type=tv&doubanId=38397649'
      ) as unknown as Request
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      code: 200,
      message: '获取成功',
      alsoLiked: [
        {
          id: '38433912',
          title: '豆豆农场',
          poster: 'https://img.example/doudou.webp',
          rate: '8.4',
          year: '2026',
          regions: ['韩国'],
          genres: ['真人秀'],
        },
      ],
      genreFallback: [
        {
          id: '200',
          title: '综艺兜底甲',
          poster: 'https://img.example/200.jpg',
          rate: '7.2',
          year: '',
        },
      ],
    });
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('tag=%E7%BB%BC%E8%89%BA'),
      expect.any(Object)
    );
    expect(global.fetch).not.toHaveBeenCalledWith(
      expect.stringContaining('tag=%E7%9C%9F%E4%BA%BA%E7%A7%80'),
      expect.any(Object)
    );
  });

  it('degrades to genreFallback when the rexxar recommendations fetch fails', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (String(url).includes('/rexxar/')) {
        return { ok: false, status: 503, json: async () => ({}) };
      }

      return {
        ok: true,
        json: async () => ({
          subjects: [
            {
              id: '100',
              title: '同题材甲',
              cover: 'https://img.example/100.jpg',
              rate: '8.1',
            },
          ],
        }),
      };
    });

    const response = await GET(
      new MockRequest(
        'https://example.com/api/douban/recommends?title=Foo&class=%E5%96%9C%E5%89%A7&type=movie&doubanId=999'
      ) as unknown as Request
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      code: 200,
      message: '获取成功',
      alsoLiked: [],
      genreFallback: [
        {
          id: '100',
          title: '同题材甲',
          poster: 'https://img.example/100.jpg',
          rate: '8.1',
          year: '',
        },
      ],
    });
  });

  it('resolves subject id via subject_suggest when doubanId is missing', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      const href = String(url);
      if (href.includes('/j/subject_suggest')) {
        return {
          ok: true,
          json: async () => [
            {
              title: '肖申克的救赎',
              type: 'movie',
              year: '1994',
              id: '1292052',
            },
          ],
        };
      }
      if (href.includes('/rexxar/api/v2/movie/1292052/recommendations')) {
        return {
          ok: true,
          json: async () => [
            {
              id: '1292720',
              title: '阿甘正传',
              pic: { normal: 'https://img.example/forrest.webp' },
              rating: { value: 9.5 },
            },
          ],
        };
      }
      return {
        ok: true,
        json: async () => ({
          subjects: [
            {
              id: '100',
              title: '同题材甲',
              cover: 'https://img.example/100.jpg',
              rate: '8.1',
            },
          ],
        }),
      };
    });

    const response = await GET(
      new MockRequest(
        'https://example.com/api/douban/recommends?title=%E8%82%96%E7%94%B3%E5%85%8B%E7%9A%84%E6%95%91%E8%B5%8E&class=%E5%89%A7%E6%83%85&type=movie'
      ) as unknown as Request
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      code: 200,
      message: '获取成功',
      alsoLiked: [
        {
          id: '1292720',
          title: '阿甘正传',
          poster: 'https://img.example/forrest.webp',
          rate: '9.5',
          year: '',
        },
      ],
      genreFallback: [
        {
          id: '100',
          title: '同题材甲',
          poster: 'https://img.example/100.jpg',
          rate: '8.1',
          year: '',
        },
      ],
    });
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('https://movie.douban.com/j/subject_suggest?q='),
      expect.any(Object)
    );
    expect(global.fetch).toHaveBeenCalledWith(
      'https://m.douban.com/rexxar/api/v2/movie/1292052/recommendations',
      expect.any(Object)
    );
  });

  it('skips subject_suggest when doubanId is already provided', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (
        String(url).includes('/rexxar/api/v2/movie/1292052/recommendations')
      ) {
        return {
          ok: true,
          json: async () => [
            {
              id: '1292720',
              title: '阿甘正传',
              pic: { normal: 'https://img.example/forrest.webp' },
              rating: { value: 9.5 },
            },
          ],
        };
      }
      return {
        ok: true,
        json: async () => ({ subjects: [] }),
      };
    });

    await GET(
      new MockRequest(
        'https://example.com/api/douban/recommends?title=%E8%82%96%E7%94%B3%E5%85%8B%E7%9A%84%E6%95%91%E8%B5%8E&type=movie&doubanId=1292052'
      ) as unknown as Request
    );

    expect(global.fetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/j/subject_suggest'),
      expect.any(Object)
    );
  });

  it('resolves subject metadata via rexxar search/subjects without calling subject_suggest', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      const href = String(url);
      if (href.includes('/rexxar/api/v2/search/subjects')) {
        return {
          ok: true,
          json: async () => ({
            subjects: {
              items: [
                {
                  target_type: 'tv',
                  type_name: '电视剧',
                  target: {
                    id: '35235425',
                    title: '凡人修仙传',
                    type: 'tv',
                    year: '2020',
                    card_subtitle:
                      '2020 / 中国大陆 / 动作 动画 奇幻 / 王裕仁 / 钱文青',
                    pic: { normal: 'https://img.example/fanren.jpg' },
                    rating: { value: 9.5 },
                  },
                },
              ],
            },
          }),
        };
      }
      if (href.includes('/rexxar/api/v2/tv/35235425/recommendations')) {
        return {
          ok: true,
          json: async () => [
            {
              id: '35555555',
              title: '仙逆',
              pic: { normal: 'https://img.example/xianni.jpg' },
              rating: { value: 8.6 },
              card_subtitle: '2023 / 中国大陆 / 动作 动画 奇幻',
            },
          ],
        };
      }
      return {
        ok: true,
        json: async () => ({ subjects: [] }),
      };
    });

    const response = await GET(
      new MockRequest(
        'https://example.com/api/douban/recommends?title=%E5%87%A1%E4%BA%BA%E4%BF%AE%E4%BB%99%E4%BC%A0%20%E5%B9%B4%E7%95%AA4&type=tv'
      ) as unknown as Request
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      code: 200,
      message: '获取成功',
      resolvedSubject: {
        id: '35235425',
        title: '凡人修仙传',
        kind: 'tv',
        year: '2020',
        rate: '9.5',
        poster: 'https://img.example/fanren.jpg',
        regions: ['中国大陆'],
        genres: ['动作', '动画', '奇幻'],
      },
      alsoLiked: [
        {
          id: '35555555',
          title: '仙逆',
          poster: 'https://img.example/xianni.jpg',
          rate: '8.6',
          year: '2023',
          regions: ['中国大陆'],
          genres: ['动作', '动画', '奇幻'],
        },
      ],
      genreFallback: [],
    });

    expect(global.fetch).toHaveBeenCalledWith(
      `https://m.douban.com/rexxar/api/v2/search/subjects?q=${encodeURIComponent(
        '凡人修仙传'
      )}&type=movie&start=0&count=6`,
      expect.objectContaining({
        headers: expect.objectContaining({
          Origin: 'https://movie.douban.com',
        }),
      })
    );
    expect(global.fetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/j/subject_suggest'),
      expect.any(Object)
    );
  });

  it('uses year query parameter to disambiguate rexxar search candidates', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      const href = String(url);
      if (href.includes('/rexxar/api/v2/search/subjects')) {
        return {
          ok: true,
          json: async () => ({
            subjects: {
              items: [
                {
                  target_type: 'tv',
                  target: {
                    id: '36999999',
                    title: '剑来',
                    type: 'tv',
                    year: '2027',
                    card_subtitle: '2027 / 中国大陆 / 剧情 古装',
                    rating: { value: 0 },
                    is_released: false,
                  },
                },
                {
                  target_type: 'tv',
                  target: {
                    id: '35377050',
                    title: '剑来',
                    type: 'tv',
                    year: '2024',
                    card_subtitle: '2024 / 中国大陆 / 动画 奇幻 武侠',
                    pic: { normal: 'https://img.example/jianlai.jpg' },
                    rating: { value: 8.2 },
                  },
                },
              ],
            },
          }),
        };
      }
      if (href.includes('/rexxar/api/v2/tv/35377050/recommendations')) {
        return {
          ok: true,
          json: async () => [
            {
              id: '35235425',
              title: '凡人修仙传',
              pic: { normal: 'https://img.example/fanren.jpg' },
              rating: { value: 9.5 },
              card_subtitle: '2020 / 中国大陆 / 动作 动画 奇幻',
            },
          ],
        };
      }
      return { ok: true, json: async () => ({ subjects: [] }) };
    });

    const response = await GET(
      new MockRequest(
        'https://example.com/api/douban/recommends?title=%E5%89%91%E6%9D%A5&year=2024&type=tv'
      ) as unknown as Request
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      resolvedSubject?: { id: string; year: string; genres: string[] };
      alsoLiked: Array<{ id: string; regions?: string[]; genres?: string[] }>;
    };
    expect(body.resolvedSubject?.id).toBe('35377050');
    expect(body.resolvedSubject?.year).toBe('2024');
    expect(body.resolvedSubject?.genres).toEqual(['动画', '奇幻', '武侠']);
    expect(body.alsoLiked).toEqual([
      {
        id: '35235425',
        title: '凡人修仙传',
        poster: 'https://img.example/fanren.jpg',
        rate: '9.5',
        year: '2020',
        regions: ['中国大陆'],
        genres: ['动作', '动画', '奇幻'],
      },
    ]);
  });

  it('falls back to subject_suggest when rexxar search returns non-ok', async () => {
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      const href = String(url);
      if (href.includes('/rexxar/api/v2/search/subjects')) {
        return { ok: false, status: 403, json: async () => ({}) };
      }
      if (href.includes('/j/subject_suggest')) {
        return {
          ok: true,
          json: async () => [
            {
              title: '肖申克的救赎',
              type: 'movie',
              year: '1994',
              id: '1292052',
            },
          ],
        };
      }
      if (href.includes('/rexxar/api/v2/movie/1292052/recommendations')) {
        return {
          ok: true,
          json: async () => [
            {
              id: '1292720',
              title: '阿甘正传',
              pic: { normal: 'https://img.example/forrest.webp' },
              rating: { value: 9.5 },
              card_subtitle: '1994 / 美国 / 剧情 爱情',
            },
          ],
        };
      }
      return { ok: true, json: async () => ({ subjects: [] }) };
    });

    const response = await GET(
      new MockRequest(
        'https://example.com/api/douban/recommends?title=%E8%82%96%E7%94%B3%E5%85%8B%E7%9A%84%E6%95%91%E8%B5%8E&type=movie'
      ) as unknown as Request
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      code: 200,
      message: '获取成功',
      alsoLiked: [
        {
          id: '1292720',
          title: '阿甘正传',
          poster: 'https://img.example/forrest.webp',
          rate: '9.5',
          year: '1994',
          regions: ['美国'],
          genres: ['剧情', '爱情'],
        },
      ],
      genreFallback: [],
    });
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/rexxar/api/v2/search/subjects'),
      expect.any(Object)
    );
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/j/subject_suggest'),
      expect.any(Object)
    );
  });
});
