import {
  createPlayableSourceStatus,
  getRememberedSourceStatus,
  getRememberedSourceStatusForSource,
  getSourceStatusDescription,
  getSourceStatusLabel,
  isSourceStatusClickable,
  probeSourcePlayback,
  processImageUrl,
  rememberSourcePlaybackQuality,
} from '@/lib/utils';

describe('source status behavior', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    window.localStorage.clear();
    window.RUNTIME_CONFIG = undefined;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('ignores cached unavailable status caused by browser probe failures', () => {
    window.localStorage.setItem(
      'sourceDomainPreferences',
      JSON.stringify({
        'media.example.com': {
          mode: 'unavailable',
          failCount: 1,
          updatedAt: Date.now(),
          lastError: 'Timeout loading video metadata',
        },
      })
    );

    expect(
      getRememberedSourceStatus([
        'https://media.example.com/20250508/demo/index.m3u8',
      ])
    ).toBeNull();
  });

  it('keeps real upstream unavailable results cached', () => {
    window.localStorage.setItem(
      'sourceDomainPreferences',
      JSON.stringify({
        'media.example.com': {
          mode: 'unavailable',
          failCount: 1,
          updatedAt: Date.now(),
          lastError: '上游响应失败: 503',
        },
      })
    );

    const status = getRememberedSourceStatus([
      'https://media.example.com/20250508/demo/index.m3u8',
    ]);

    expect(status?.kind).toBe('unavailable');
    expect(status?.reason).toBe('上游响应失败: 503');
  });

  it('ignores legacy source-specific and domain playback preferences', () => {
    const legacy = { mode: 'proxy', failCount: 0, updatedAt: Date.now() };
    localStorage.setItem(
      'sourceDomainPreferences',
      JSON.stringify({ 'media.example.com': legacy })
    );
    localStorage.setItem(
      'sourcePlaybackQualityPreferences',
      JSON.stringify({ 'slow-1@@media.example.com': legacy })
    );
    expect(
      getRememberedSourceStatusForSource('slow-1', [
        'https://media.example.com/1.m3u8',
      ])
    ).toBeNull();
  });

  it('keeps source-specific playback failures from affecting another source on the same domain', () => {
    rememberSourcePlaybackQuality('slow-1', 'media.example.com', {
      mode: 'unavailable',
      episodeUrl: 'https://media.example.com/20250508/demo/index.m3u8',
      lastError: 'manifestLoadError',
    });

    expect(
      getRememberedSourceStatusForSource('slow-1', [
        'https://media.example.com/20250508/demo/index.m3u8',
      ])?.kind
    ).toBe('unavailable');
    expect(
      getRememberedSourceStatusForSource('fast-2', [
        'https://media.example.com/20250508/demo/index.m3u8',
      ])
    ).toBeNull();
  });

  it('restores source-specific successful playback memory with measured speed and browser quality', () => {
    rememberSourcePlaybackQuality('fast-2', 'media.example.com', {
      mode: 'direct',
      episodeUrl: 'https://media.example.com/20250508/demo/index.m3u8',
      startupTimeMs: 1200,
      browserQuality: '1080p',
      browserSpeedLabel: '2.5 MB/s',
      confidence: 'high',
    });

    const status = getRememberedSourceStatusForSource('fast-2', [
      'https://media.example.com/20250508/demo/index.m3u8',
    ]);

    expect(status?.kind).toBe('direct');
    expect(status?.fromMemory).toBe(true);
    expect(status?.measured?.quality).toBe('1080p');
    expect(status?.measured?.loadSpeed).toBe('2.5 MB/s');
    expect(status?.reason).toBe('本机近期播放流畅');
  });

  it('preserves previous browserQuality on same-episode updates when omitted', () => {
    const episodeUrl = 'https://media.example.com/20250508/demo/index.m3u8';
    rememberSourcePlaybackQuality('fast-2', 'media.example.com', {
      mode: 'direct',
      episodeUrl,
      browserQuality: '4K',
      browserSpeedLabel: '4.0 MB/s',
    });
    rememberSourcePlaybackQuality('fast-2', 'media.example.com', {
      mode: 'direct',
      episodeUrl,
      browserSpeedLabel: '4.2 MB/s',
    });

    const status = getRememberedSourceStatusForSource('fast-2', [episodeUrl]);
    expect(status?.measured?.quality).toBe('4K');
    expect(status?.measured?.loadSpeed).toBe('4.2 MB/s');
  });

  it('uses playback memory for another episode on the same CDN only as a ranking hint', () => {
    const episodes = [
      'https://media.example.com/1.m3u8',
      'https://media.example.com/2.m3u8',
      'https://other.example.com/3.m3u8',
    ];
    rememberSourcePlaybackQuality('fast-2', 'media.example.com', {
      mode: 'direct',
      episodeUrl: episodes[0],
    });
    expect(
      getRememberedSourceStatusForSource('fast-2', episodes, 0)?.kind
    ).toBe('direct');
    expect(
      getRememberedSourceStatusForSource('fast-2', episodes, 1)
    ).toMatchObject({ kind: 'idle', fromMemory: true });
    expect(
      getRememberedSourceStatusForSource('fast-2', episodes, 2)
    ).toBeNull();
  });

  it('clears source-specific unavailable memory for transient browser probe errors', () => {
    rememberSourcePlaybackQuality('slow-1', 'media.example.com', {
      mode: 'unavailable',
      episodeUrl: 'https://media.example.com/20250508/demo/index.m3u8',
      lastError: 'Timeout loading video metadata',
    });

    expect(
      getRememberedSourceStatusForSource('slow-1', [
        'https://media.example.com/20250508/demo/index.m3u8',
      ])
    ).toBeNull();
    expect(
      window.localStorage.getItem('sourcePlaybackQualityPreferences')
    ).toBe('{}');
  });

  it('clears source-specific unavailable memory for aborted browser probes', () => {
    rememberSourcePlaybackQuality('slow-1', 'media.example.com', {
      mode: 'unavailable',
      episodeUrl: 'https://media.example.com/20250508/demo/index.m3u8',
      lastError: 'The operation was aborted',
      confidence: 'medium',
    });

    expect(
      getRememberedSourceStatusForSource('slow-1', [
        'https://media.example.com/20250508/demo/index.m3u8',
      ])
    ).toBeNull();
    expect(
      window.localStorage.getItem('sourcePlaybackQualityPreferences')
    ).toBe('{}');
  });

  it('does not restore low-confidence browser speed-test failures as unavailable', () => {
    rememberSourcePlaybackQuality('slow-1', 'media.example.com', {
      mode: 'unavailable',
      episodeUrl: 'https://media.example.com/20250508/demo/index.m3u8',
      lastError: 'metadata probe failed',
      confidence: 'low',
    });

    expect(
      getRememberedSourceStatusForSource('slow-1', [
        'https://media.example.com/20250508/demo/index.m3u8',
      ])
    ).toBeNull();
    expect(
      window.localStorage.getItem('sourcePlaybackQualityPreferences')
    ).toBe('{}');
  });

  it('marks browser speed-test failures as playable instead of unavailable', () => {
    const status = createPlayableSourceStatus({
      reason: '测速失败，可尝试播放',
      playbackMode: 'direct',
    });

    expect(status.kind).toBe('playable');
    expect(getSourceStatusLabel(status)).toBe('可尝试');
    expect(getSourceStatusDescription(status)).toBe(
      '可尝试播放，失败时可切换线路'
    );
    expect(isSourceStatusClickable(status)).toBe(true);
  });

  it('allows users to switch away from a source while probing is still running', () => {
    expect(isSourceStatusClickable({ kind: 'probing' })).toBe(true);
  });

  it('prefers probing status over stale video measurements', () => {
    expect(
      getSourceStatusDescription(
        { kind: 'probing' },
        {
          quality: '1080p',
          loadSpeed: '1.2 MB/s',
          pingTime: 120,
        }
      )
    ).toBe('正在检测当前线路');
  });

  it('uses user-facing source status labels and hides raw unavailable reasons', () => {
    expect(
      getSourceStatusLabel({
        kind: 'direct',
      })
    ).toBe('推荐直连');
    expect(
      getSourceStatusDescription({
        kind: 'unavailable',
        reason: '服务端探测失败: 403',
      })
    ).toBe('该线路当前不可用');
  });

  it('does not show speed metrics while the status badge remains unavailable', () => {
    const status = {
      kind: 'unavailable' as const,
      reason: '该源近期在本机不可用',
    };
    const videoInfo = {
      quality: '1080p',
      loadSpeed: '2.1 MB/s',
      pingTime: 180,
      speedSource: 'browser' as const,
      hasError: false,
    };

    expect(getSourceStatusLabel(status)).toBe('不可用');
    expect(getSourceStatusDescription(status, videoInfo)).toBe(
      '该线路当前不可用'
    );
  });

  it.each(['network error', 'legacy response'])(
    'falls back to the local probe endpoint after %s',
    async (failure) => {
      window.RUNTIME_CONFIG = {
        SOURCE_PROBE: 'https://worker.example.com/api/source-probe?url=',
      };

      const fetchMock = jest.fn();
      if (failure === 'legacy response') {
        fetchMock.mockResolvedValueOnce({
          ok: true,
          json: async () => ({ kind: 'proxy' }),
        });
      } else {
        fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      }
      global.fetch = fetchMock.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          kind: 'direct',
          reason: '播放列表和首个媒体片段都支持浏览器直连',
          domain: 'media.example.com',
        }),
      } as Response);

      const result = await probeSourcePlayback(
        'https://media.example.com/20250508/demo/index.m3u8'
      );

      expect(global.fetch).toHaveBeenCalledTimes(2);
      expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe(
        'https://worker.example.com/api/source-probe?url=https%3A%2F%2Fmedia.example.com%2F20250508%2Fdemo%2Findex.m3u8'
      );
      expect((global.fetch as jest.Mock).mock.calls[1][0]).toBe(
        '/api/source-probe?url=https%3A%2F%2Fmedia.example.com%2F20250508%2Fdemo%2Findex.m3u8'
      );
      expect(result.kind).toBe('direct');
    }
  );

  it('forwards AbortSignal to fetch and stops immediately without trying fallback endpoints', async () => {
    window.RUNTIME_CONFIG = {
      SOURCE_PROBE: 'https://worker.example.com/api/source-probe?url=',
    };
    const controller = new AbortController();
    const fetchMock = jest.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const pending = probeSourcePlayback(
      'https://media.example.com/20250508/demo/index.m3u8',
      { signal: controller.signal }
    );
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
  });

  it('rejects immediately when probeSourcePlayback receives a pre-aborted AbortSignal', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      probeSourcePlayback(
        'https://media.example.com/20250508/demo/index.m3u8',
        controller.signal
      )
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('adds bounded card image options to proxied image URLs', () => {
    window.RUNTIME_CONFIG = {
      IMAGE_PROXY: '/api/image-proxy?url=',
    };

    expect(
      processImageUrl('https://images.example.com/poster.jpg', {
        height: 360,
        quality: 76,
        width: 240,
      })
    ).toBe(
      '/api/image-proxy?url=https%3A%2F%2Fimages.example.com%2Fposter.jpg&w=240&h=360&q=76'
    );
  });
});
