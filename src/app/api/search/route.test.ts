import type { AdminConfig } from '@/lib/admin.types';
import { getConfig } from '@/lib/config';
import { searchFromApi } from '@/lib/downstream';
import { invalidateSearchCache } from '@/lib/search-cache';
import type { SearchResult } from '@/lib/types';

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

  forEach(callback: (value: string, key: string) => void) {
    this.values.forEach((value, key) => callback(value, key));
  }
}

class MockRequest {
  url: string;
  method: string;
  headers: MockHeaders;
  signal?: AbortSignal;

  constructor(
    input: string,
    init?: {
      method?: string;
      headers?: Record<string, string>;
      signal?: AbortSignal;
    }
  ) {
    this.url = input;
    this.method = init?.method || 'GET';
    this.headers = new MockHeaders(init?.headers);
    this.signal = init?.signal;
  }
}

class MockResponse {
  status: number;
  headers: MockHeaders;

  constructor(
    private readonly payload: unknown,
    init?: { status?: number; headers?: Record<string, string> | MockHeaders }
  ) {
    this.status = init?.status ?? 200;
    this.headers =
      init?.headers instanceof MockHeaders
        ? init.headers
        : new MockHeaders(init?.headers);
  }

  async json(): Promise<unknown> {
    return this.payload;
  }

  static json(
    payload: unknown,
    init?: { status?: number; headers?: Record<string, string> }
  ) {
    return new MockResponse(payload, init);
  }
}

(global as unknown as { Request?: typeof MockRequest }).Request = MockRequest;
(global as unknown as { Headers?: typeof MockHeaders }).Headers = MockHeaders;
(global as unknown as { Response?: typeof MockResponse }).Response =
  MockResponse;

jest.mock(
  '@cloudflare/next-on-pages',
  () => ({
    getOptionalRequestContext: jest.fn(() => undefined),
  }),
  { virtual: true }
);

jest.mock('next/server', () => ({
  NextResponse: {
    json: (
      payload: unknown,
      init?: { status?: number; headers?: Record<string, string> }
    ) => new MockResponse(payload, init),
  },
}));

jest.mock('@/lib/config', () => {
  const actual = jest.requireActual('@/lib/config');
  return {
    ...actual,
    getConfig: jest.fn(),
  };
});

jest.mock('@/lib/downstream', () => ({
  searchFromApi: jest.fn(),
}));

import { GET, OPTIONS } from './route';

function createConfig(): AdminConfig {
  return {
    SiteConfig: {
      SiteName: 'TestTV',
      Announcement: '',
      SearchDownstreamMaxPage: 2,
      SiteInterfaceCacheTime: 7200,
      ImageProxy: '',
      DoubanProxy: '',
      PlaybackDebugEnabled: false,
    },
    UserConfig: {
      AllowRegister: false,
      Users: [],
    },
    SourceConfig: [
      {
        key: 'site-a',
        name: 'Site A',
        api: 'https://a.example/api.php',
        from: 'config',
        disabled: false,
      },
      {
        key: 'site-b',
        name: 'Site B',
        api: 'https://b.example/api.php',
        from: 'config',
        disabled: false,
      },
      {
        key: 'disabled-site',
        name: 'Disabled',
        api: 'https://disabled.example/api.php',
        from: 'config',
        disabled: true,
      },
    ],
  };
}

function makeResult(source: string, id: string): SearchResult {
  return {
    id,
    title: '三体',
    poster: '',
    episodes: [`https://${source}.example/${id}.m3u8?token=abc`],
    source,
    source_name: source,
    year: '2023',
  };
}

describe('GET /api/search', () => {
  beforeEach(() => {
    invalidateSearchCache();
    jest.clearAllMocks();
    jest.mocked(getConfig).mockResolvedValue(createConfig());
  });

  it('handles OPTIONS preflight with CORS headers', async () => {
    const response = await OPTIONS();
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('returns empty results with safe 60s+60s SWR Cache-Control when query is missing', async () => {
    const response = await GET(
      new Request('https://example.com/api/search') as unknown as Request
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ results: [] });
    expect(response.headers.get('cache-control')).toBe(
      'public, max-age=60, s-maxage=60, stale-while-revalidate=60'
    );
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(searchFromApi).not.toHaveBeenCalled();
  });

  it('keeps { results } shape, emits 60s+60s SWR cache headers (not 7200s), coalesces concurrent misses, and serves cache hits', async () => {
    let resolveA!: (value: SearchResult[]) => void;
    let markSiteAStarted!: () => void;
    const siteAStarted = new Promise<void>((resolve) => {
      markSiteAStarted = resolve;
    });

    jest.mocked(searchFromApi).mockImplementation((site) => {
      if (site.key === 'site-a') {
        markSiteAStarted();
        return new Promise<SearchResult[]>((resolve) => {
          resolveA = resolve;
        });
      }
      return Promise.resolve([makeResult('site-b', '2')]);
    });

    const req1 = new Request(
      'https://example.com/api/search?q=%E4%B8%89%E4%BD%93&v=2'
    ) as unknown as Request;
    const req2 = new Request(
      'https://example.com/api/search?q=%E4%B8%89%20%E4%BD%93&v=2'
    ) as unknown as Request;

    const p1 = GET(req1);
    const p2 = GET(req2);

    // Wait until request 1 enters searchFromApi and request 2 joins singleflight
    await siteAStarted;
    await new Promise((resolve) => setTimeout(resolve, 0));

    resolveA([makeResult('site-a', '1')]);
    const [res1, res2] = await Promise.all([p1, p2]);

    // Only 2 enabled sites queried once despite 2 concurrent requests!
    expect(searchFromApi).toHaveBeenCalledTimes(2);
    expect(await res1.json()).toEqual({
      results: [makeResult('site-a', '1'), makeResult('site-b', '2')],
    });
    expect(await res2.json()).toEqual({
      results: [makeResult('site-a', '1'), makeResult('site-b', '2')],
    });

    expect(res1.headers.get('cache-control')).toBe(
      'public, max-age=60, s-maxage=60, stale-while-revalidate=60'
    );
    expect(res1.headers.get('access-control-allow-origin')).toBe('*');
    expect(res1.headers.get('x-search-cache')).toBe('miss');
    expect(res2.headers.get('x-search-cache')).toBe('coalesced');

    // Subsequent call serves from short cache with zero extra downstream fetches
    const res3 = await GET(
      new Request(
        'https://example.com/api/search?q=%E4%B8%89%E4%BD%93&v=2'
      ) as unknown as Request
    );
    expect(searchFromApi).toHaveBeenCalledTimes(2);
    expect(res3.headers.get('x-search-cache')).toBe('hit');
  });

  it('returns 500 with CORS headers when config loading fails', async () => {
    jest.mocked(getConfig).mockRejectedValueOnce(new Error('DB down'));

    const res = await GET(
      new Request(
        'https://example.com/api/search?q=%E4%B8%89%E4%BD%93'
      ) as unknown as Request
    );

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: '搜索失败' });
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });
});
