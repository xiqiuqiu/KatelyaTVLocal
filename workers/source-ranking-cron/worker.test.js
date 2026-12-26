/* eslint-env jest */
import worker from './worker';

describe('scheduled Pages invocations', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });
  it.each([
    ['0 3 * * *', ['ranking', 'maintenance']],
    ['0 11,19 * * *', ['ranking']],
  ])('isolates subrequest budgets for %s', async (cron, expected) => {
    global.fetch = jest
      .fn()
      .mockResolvedValue({ ok: true, status: 200, text: async () => '' });
    const ctx = { waitUntil: jest.fn() };
    await worker.scheduled(
      { cron },
      { CRON_TARGET_URL: 'https://example.test/api/cron' },
      ctx
    );
    await ctx.waitUntil.mock.calls[0][0];
    expect(
      global.fetch.mock.calls.map(([url]) =>
        new URL(url).searchParams.get('mode')
      )
    ).toEqual(expected);
  });

  it('rejects unauthenticated manual fetch triggers with 401', async () => {
    const originalResponse = global.Response;
    global.Response = class MockResponse {
      constructor(body, init) {
        this.body = body;
        this.status = init?.status ?? 200;
        this.headers = init?.headers;
      }
    };
    global.fetch = jest.fn();
    try {
      const response = await worker.fetch(
        {
          url: 'https://cron.example.test/?mode=ranking',
          headers: new Headers(),
        },
        {
          CRON_TARGET_URL: 'https://movie.sigclr.com/api/cron',
          CRON_API_TOKEN: 'secret-token',
        }
      );

      expect(response.status).toBe(401);
      expect(global.fetch).not.toHaveBeenCalled();
    } finally {
      global.Response = originalResponse;
    }
  });

  it('allows manual fetch triggers when x-cron-token matches', async () => {
    const originalResponse = global.Response;
    global.Response = class MockResponse {
      constructor(body, init) {
        this.body = body;
        this.status = init?.status ?? 200;
        this.headers = init?.headers;
      }
    };
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => '{"success":true}',
    });
    try {
      const response = await worker.fetch(
        {
          url: 'https://cron.example.test/?mode=ranking',
          headers: new Headers({ 'x-cron-token': 'secret-token' }),
        },
        {
          CRON_TARGET_URL: 'https://movie.sigclr.com/api/cron',
          CRON_API_TOKEN: 'secret-token',
        }
      );

      expect(response.status).toBe(200);
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(global.fetch.mock.calls[0][0]).toBe(
        'https://movie.sigclr.com/api/cron?mode=ranking'
      );
    } finally {
      global.Response = originalResponse;
    }
  });
});
