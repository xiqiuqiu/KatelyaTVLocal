import { getAiFindConfig } from '@/lib/ai-find/config';
import { callOpenAiCompatibleChat } from '@/lib/ai-find/openai-compatible';
import { enforceAiFindRequestGuard } from '@/lib/ai-find/request-guard';
import type { AiFindConfig } from '@/lib/ai-find/types';
import { verifyAiCandidatesWithDouban } from '@/lib/ai-home-recommendations';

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
  private readonly bodyText: string;

  constructor(
    input: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string }
  ) {
    this.url = input;
    this.method = init?.method || 'GET';
    this.headers = new MockHeaders(init?.headers);
    this.bodyText = init?.body || '';
  }

  async json(): Promise<unknown> {
    return JSON.parse(this.bodyText || '');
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

let POST: (request: Request) => Promise<MockResponse>;
let runtime: string;

jest.mock('next/server', () => ({
  NextResponse: {
    json: (
      payload: unknown,
      init?: { status?: number; headers?: Record<string, string> }
    ) => new MockResponse(payload, init),
  },
}));

jest.mock('@/lib/ai-find/config', () => ({
  getAiFindConfig: jest.fn(),
  getAiFindConfigError: jest.fn((config: AiFindConfig) => {
    if (!config.enabled) {
      return 'AI find assistant is disabled';
    }
    if (!config.apiKey) {
      return 'AI_API_KEY is required when AI find assistant is enabled';
    }
    if (!config.model) {
      return 'AI_MODEL is required when AI find assistant is enabled';
    }
    return null;
  }),
}));

jest.mock('@/lib/ai-find/request-guard', () => ({
  enforceAiFindRequestGuard: jest.fn(),
}));

jest.mock('@/lib/ai-find/openai-compatible', () => ({
  callOpenAiCompatibleChat: jest.fn(),
}));

jest.mock('@/lib/ai-home-recommendations', () => {
  const actual = jest.requireActual('@/lib/ai-home-recommendations');
  return {
    ...actual,
    verifyAiCandidatesWithDouban: jest.fn(),
  };
});

jest.mock('@/lib/cors', () => ({
  addCorsHeaders: (response: MockResponse) => response,
  handleOptionsRequest: jest.fn(),
}));

function buildConfig(overrides?: Partial<AiFindConfig>): AiFindConfig {
  return {
    enabled: true,
    baseUrl: 'https://ai.example/v1',
    apiKey: 'test-key',
    model: 'gpt-4o-mini',
    debug: false,
    temperature: 0.2,
    maxToolRounds: 4,
    requestTimeoutMs: 20000,
    maxTokens: 1200,
    thinkingMode: 'auto',
    maxResults: 5,
    webSearchEnabled: false,
    webSearchProvider: 'none',
    webSearchEndpoint: '',
    webSearchApiKey: '',
    dailyLimitPerUser: 20,
    dailyLimitPerIp: 60,
    dailyLimitGlobal: 500,
    groupDailyLimitPerUser: 100,
    groupDailyLimitPerIp: 300,
    groupDailyLimitGlobal: 2500,
    cacheTtlSeconds: 1800,
    ...overrides,
  };
}

function makeRequest(body: unknown): Request {
  return new Request('https://app.example.com/api/ai/home-recommendations', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('AI home recommendations route', () => {
  const mockedGetAiFindConfig = getAiFindConfig as jest.MockedFunction<
    typeof getAiFindConfig
  >;
  const mockedEnforceAiFindRequestGuard =
    enforceAiFindRequestGuard as jest.MockedFunction<
      typeof enforceAiFindRequestGuard
    >;
  const mockedCallOpenAiCompatibleChat =
    callOpenAiCompatibleChat as jest.MockedFunction<
      typeof callOpenAiCompatibleChat
    >;
  const mockedVerifyAiCandidatesWithDouban =
    verifyAiCandidatesWithDouban as jest.MockedFunction<
      typeof verifyAiCandidatesWithDouban
    >;

  beforeAll(() => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    ({ POST, runtime } = require('@/app/api/ai/home-recommendations/route'));
  });

  beforeEach(() => {
    mockedGetAiFindConfig.mockReturnValue(buildConfig());
    mockedEnforceAiFindRequestGuard.mockResolvedValue({
      ok: true,
      username: 'alice',
      ip: '203.0.113.10',
    });
    mockedVerifyAiCandidatesWithDouban.mockResolvedValue([]);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('declares edge runtime', () => {
    expect(runtime).toBe('edge');
  });

  it('returns 400 for invalid JSON or malformed seeds payload', async () => {
    const invalidJson = await POST(makeRequest('{invalid'));
    expect(invalidJson.status).toBe(400);

    const emptySeeds = await POST(makeRequest({ seeds: [] }));
    expect(emptySeeds.status).toBe(400);

    const tooManySeeds = await POST(
      makeRequest({
        seeds: Array.from({ length: 11 }, (_, idx) => ({
          title: `剧集${idx + 1}`,
        })),
      })
    );
    expect(tooManySeeds.status).toBe(400);

    const blankTitle = await POST(
      makeRequest({
        seeds: [{ title: '   ' }],
      })
    );
    expect(blankTitle.status).toBe(400);

    expect(mockedEnforceAiFindRequestGuard).not.toHaveBeenCalled();
    expect(mockedCallOpenAiCompatibleChat).not.toHaveBeenCalled();
  });

  it('returns 200 { enabled: false, items: [] } when AI is disabled or unconfigured', async () => {
    mockedGetAiFindConfig.mockReturnValue(
      buildConfig({ enabled: false, apiKey: '', model: '' })
    );

    const response = await POST(
      makeRequest({ seeds: [{ title: '凡人修仙传' }] })
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    await expect(response.json()).resolves.toEqual({
      enabled: false,
      items: [],
    });
    expect(mockedEnforceAiFindRequestGuard).not.toHaveBeenCalled();
    expect(mockedCallOpenAiCompatibleChat).not.toHaveBeenCalled();
  });

  it('returns 401 when request is unauthenticated', async () => {
    mockedEnforceAiFindRequestGuard.mockResolvedValue({
      ok: false,
      ip: '203.0.113.10',
      status: 401,
      error: '请先登录后再使用 AI 找片',
    });

    const response = await POST(
      makeRequest({ seeds: [{ title: '凡人修仙传' }] })
    );

    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    await expect(response.json()).resolves.toEqual({
      error: '请先登录后再使用 AI 找片',
    });
    expect(mockedCallOpenAiCompatibleChat).not.toHaveBeenCalled();
  });

  it('silently degrades to 200 rateLimited when quota is exhausted', async () => {
    mockedEnforceAiFindRequestGuard.mockResolvedValue({
      ok: false,
      username: 'alice',
      ip: '203.0.113.10',
      status: 429,
      error: 'AI 找片次数已达到今日上限',
      resetAt: 1779292800000,
    });

    const response = await POST(
      makeRequest({ seeds: [{ title: '凡人修仙传' }] })
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    await expect(response.json()).resolves.toEqual({
      enabled: true,
      rateLimited: true,
      items: [],
    });
    expect(mockedCallOpenAiCompatibleChat).not.toHaveBeenCalled();
  });

  it('calls LLM with capped config, verifies candidates with Douban, and returns verified items', async () => {
    mockedCallOpenAiCompatibleChat.mockResolvedValue({
      role: 'assistant',
      content: JSON.stringify({
        items: [
          {
            title: '凡人修仙传：初入星海',
            year: '2024',
            type: 'tv',
            reason: '同系列应被过滤',
          },
          {
            title: '剑来',
            year: '2024',
            type: 'tv',
            reason: '水墨仙侠国漫佳作',
          },
        ],
      }),
    });

    const verifiedItems = [
      {
        id: '36446367',
        title: '剑来',
        poster: 'https://img1.doubanio.com/view/photo/jianlai.jpg',
        rate: '8.6',
        year: '2024',
        type: 'tv' as const,
        regions: ['中国大陆'],
        genres: ['动画', '奇幻'],
        reason: '水墨仙侠国漫佳作',
      },
    ];
    mockedVerifyAiCandidatesWithDouban.mockResolvedValue(verifiedItems);

    const response = await POST(
      makeRequest({
        seeds: [
          {
            title: '凡人修仙传 年番4',
            year: '2024',
            regions: ['中国大陆'],
            genres: ['动画', '奇幻'],
            episodesWatched: 50,
            isFavorite: true,
          },
        ],
      })
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    await expect(response.json()).resolves.toEqual({
      enabled: true,
      items: verifiedItems,
    });

    expect(mockedCallOpenAiCompatibleChat).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          maxTokens: 600,
          requestTimeoutMs: 12000,
          temperature: 0.3,
        }),
      })
    );
    expect(mockedVerifyAiCandidatesWithDouban).toHaveBeenCalledWith(
      [
        {
          title: '剑来',
          year: '2024',
          type: 'tv',
          reason: '水墨仙侠国漫佳作',
        },
      ],
      undefined,
      { excludedTitles: ['凡人修仙传 年番4'] }
    );
  });

  it('degrades cleanly to 200 { enabled: true, degraded: true, items: [] } on upstream LLM errors', async () => {
    mockedCallOpenAiCompatibleChat.mockRejectedValue(
      new Error('Upstream timeout')
    );

    const response = await POST(
      makeRequest({ seeds: [{ title: '凡人修仙传' }] })
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    await expect(response.json()).resolves.toEqual({
      enabled: true,
      degraded: true,
      items: [],
    });
  });
});
