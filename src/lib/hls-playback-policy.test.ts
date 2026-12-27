import {
  buildHlsPlaybackConfig,
  detectAppleDevice,
  detectPlaybackProbePlatform,
  getInitialHlsBandwidthEstimate,
  getVideoQualityLabel,
  HLS_BUFFER_PROFILES,
  HLS_TUNED_RECOVERY_CONFIG,
  isTerminalDeadHttpStatus,
  isTransientTimeoutErrorDetails,
  RECOVERY_SEEK_SETTLE_STREAMING_TIMEOUT_MS,
  RECOVERY_SEEK_SETTLE_TTFB_TIMEOUT_MS,
  resolveHlsBufferProfile,
  resolveHlsPlaybackPolicy,
  resolveRecoverySeekSettleDeadlineMs,
  TERMINAL_DEAD_HTTP_STATUSES,
} from './hls-playback-policy';

it('only seeds automatic quality with a recent browser measurement of the selected URL', () => {
  const url = 'https://media.example/one.m3u8';
  const measuredAt = 1_000_000;
  const info = {
    quality: '720p',
    loadSpeed: '976.6 KB/s',
    pingTime: 40,
    speedSource: 'browser' as const,
    browserBandwidthSample: {
      episodeUrl: url,
      bandwidthBps: 8_000_000,
      measuredAt,
    },
  };
  expect(getInitialHlsBandwidthEstimate(url, info, measuredAt + 1000)).toBe(
    5_000_000
  );
  expect(
    getInitialHlsBandwidthEstimate(url, info, measuredAt + 61_000)
  ).toBeUndefined();
  expect(
    getInitialHlsBandwidthEstimate(`${url}?other`, info, measuredAt)
  ).toBeUndefined();
  expect(
    getInitialHlsBandwidthEstimate(
      url,
      { ...info, speedSource: 'backend' },
      measuredAt
    )
  ).toBeUndefined();
});

describe('resolveHlsPlaybackPolicy', () => {
  const directUrl = 'https://media.example.com/show/index.m3u8';
  it('uses hls.js through MMS with remote playback disabled on capable Apple devices', () => {
    const result = resolveHlsPlaybackPolicy({
      directUrl,
      appleCapabilities: {
        isAppleDevice: true,
        hasManagedMediaSource: true,
        hlsJsSupported: true,
      },
    });

    expect(result.mode).toBe('direct');
    expect(result.url).toBe(directUrl);
    expect(result.runtime).toBe('hlsjs');
    expect(result.playlistFilter).toBe('skip');
    expect(result.segmentMode).toBe('direct');
    expect(result.recoveryProfile).toBe('hlsjs');
    expect(result.deviceUnsupported).toBe(false);
    expect(result.disableRemotePlayback).toBe(true);
    expect(result.reason).toBe('direct-preferred');
  });

  it('keeps direct-first playback and unifies Android/desktop hls.js on the seek-based ad skip path', () => {
    const result = resolveHlsPlaybackPolicy({
      directUrl,
      appleCapabilities: {
        isAppleDevice: false,
        hasManagedMediaSource: false,
        hlsJsSupported: true,
      },
    });

    expect(result.mode).toBe('direct');
    expect(result.url).toBe(directUrl);
    expect(result.runtime).toBe('hlsjs');
    expect(result.playlistFilter).toBe('skip');
    expect(result.segmentMode).toBe('direct');
    expect(result.recoveryProfile).toBe('hlsjs');
    expect(result.deviceUnsupported).toBe(false);
    expect(result.disableRemotePlayback).toBe(false);
    expect(result.reason).toBe('direct-preferred');
  });

  it.each([
    {
      name: 'ManagedMediaSource is unavailable',
      hasManagedMediaSource: false,
      hlsJsSupported: false,
    },
    {
      name: 'hls.js does not support the available media source',
      hasManagedMediaSource: true,
      hlsJsSupported: false,
    },
  ])('marks Apple device unsupported when $name', (capability) => {
    const result = resolveHlsPlaybackPolicy({
      directUrl,
      appleCapabilities: {
        isAppleDevice: true,
        ...capability,
      },
    });

    expect(result.runtime).toBe('hlsjs');
    expect(result.recoveryProfile).toBe('hlsjs');
    expect(result.deviceUnsupported).toBe(true);
    expect(result.disableRemotePlayback).toBe(true);
    expect(result.reason).toBe('device-unsupported');
  });
});

describe('detectAppleDevice', () => {
  it('treats iPad Chrome as an Apple device', () => {
    expect(
      detectAppleDevice({
        userAgent:
          'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/125.0.0.0 Mobile/15E148 Safari/604.1',
        platform: 'iPad',
        maxTouchPoints: 5,
      })
    ).toBe(true);
  });

  it('does not treat Android Chrome as an Apple device', () => {
    expect(
      detectAppleDevice({
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36',
        platform: 'Linux armv8l',
        maxTouchPoints: 5,
      })
    ).toBe(false);
  });

  it('treats iPhone Safari as an Apple device', () => {
    expect(
      detectAppleDevice({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
      })
    ).toBe(true);
  });

  it('treats iPod Touch as an Apple device', () => {
    expect(
      detectAppleDevice({
        userAgent:
          'Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
      })
    ).toBe(true);
  });

  it('treats MacIntel with multiple touch points as an Apple device (M-series iPad via desktop UA)', () => {
    expect(
      detectAppleDevice({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 5,
      })
    ).toBe(true);
  });

  it('prefers userAgentData platform for iPad desktop UA detection', () => {
    expect(
      detectAppleDevice({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
        platform: '',
        userAgentDataPlatform: 'MacIntel',
        maxTouchPoints: 5,
      })
    ).toBe(true);
  });

  it('does not treat a standard Mac desktop (no touch) as an Apple device', () => {
    expect(
      detectAppleDevice({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 0,
      })
    ).toBe(false);
  });

  it('does not treat a Mac with exactly 1 touch point as an Apple device', () => {
    expect(
      detectAppleDevice({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 1,
      })
    ).toBe(false);
  });

  it('does not crash and returns false when all inputs are null or undefined', () => {
    expect(
      detectAppleDevice({
        userAgent: null,
        platform: null,
        maxTouchPoints: null,
      })
    ).toBe(false);
  });
});

describe('detectPlaybackProbePlatform', () => {
  it('classifies iPad Chrome as Apple hls.js probing', () => {
    expect(
      detectPlaybackProbePlatform({
        userAgent:
          'Mozilla/5.0 (iPad; CPU OS 26_5_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/149.0.7827.137 Mobile/15E148 Safari/604.1',
        platform: 'iPad',
        maxTouchPoints: 5,
      })
    ).toBe('apple-hlsjs');
  });

  it('classifies Android Chrome separately from desktop hls.js browsers', () => {
    expect(
      detectPlaybackProbePlatform({
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36',
        platform: 'Linux armv8l',
        maxTouchPoints: 5,
      })
    ).toBe('android-hlsjs');
  });

  it('classifies desktop browsers as desktop hls.js browsers', () => {
    expect(
      detectPlaybackProbePlatform({
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        platform: 'Win32',
        maxTouchPoints: 0,
      })
    ).toBe('desktop-hlsjs');
  });
});

describe('Decision 6A buffer profiles and tuned hls.js config defaults', () => {
  it('applies mobile-unified 30s/30s/30MB buffer profile for both iOS Apple MMS and Android', () => {
    for (const platform of ['apple-hlsjs', 'android-hlsjs'] as const) {
      expect(resolveHlsBufferProfile(platform)).toEqual({
        maxBufferLength: 30,
        maxMaxBufferLength: 30,
        backBufferLength: 30,
        maxBufferSize: 30 * 1024 * 1024,
      });
    }
    expect(resolveHlsBufferProfile('desktop-hlsjs')).toEqual(
      HLS_BUFFER_PROFILES.desktop
    );
    expect(resolveHlsBufferProfile('desktop-hlsjs').maxBufferLength).toBe(60);
    expect(resolveHlsBufferProfile('desktop-hlsjs').backBufferLength).toBe(90);
  });

  it('exports tuned hls.js recovery and loader defaults via buildHlsPlaybackConfig', () => {
    const mobileConfig = buildHlsPlaybackConfig('apple-hlsjs');
    expect(mobileConfig.maxBufferLength).toBe(30);
    expect(mobileConfig.backBufferLength).toBe(30);
    expect(mobileConfig.maxBufferSize).toBe(30 * 1024 * 1024);
    expect(mobileConfig.maxBufferHole).toBe(0.3);
    expect(mobileConfig.nudgeMaxRetry).toBe(3);
    // Updated from 5000ms TTFB / 10000ms load / timeoutRetry.maxNumRetry: 1
    // because healthy CN CDNs routinely exhibit 5-7s mid-episode segment TTFB.
    expect(mobileConfig.fragLoadPolicy.default).toMatchObject({
      maxTimeToFirstByteMs: 7500,
      maxLoadTimeMs: 12000,
      timeoutRetry: {
        maxNumRetry: 2,
        retryDelayMs: 500,
        maxRetryDelayMs: 1500,
      },
      errorRetry: {
        maxNumRetry: 1,
        retryDelayMs: 500,
        maxRetryDelayMs: 1000,
      },
    });
    expect(mobileConfig.keyLoadPolicy.default.timeoutRetry.maxNumRetry).toBe(1);
    expect(mobileConfig.keyLoadPolicy.default.errorRetry.maxNumRetry).toBe(1);
    expect(HLS_TUNED_RECOVERY_CONFIG.maxBufferHole).toBe(0.3);
  });
});

describe('terminal dead HTTP status and transient timeout error classification', () => {
  it('exports the canonical terminal dead HTTP statuses', () => {
    expect(TERMINAL_DEAD_HTTP_STATUSES).toEqual([403, 404, 410, 444, 451]);
  });

  it('classifies 403/404/410/444/451 as terminal dead HTTP statuses', () => {
    for (const status of [403, 404, 410, 444, 451]) {
      expect(isTerminalDeadHttpStatus(status)).toBe(true);
    }
  });

  it('does not classify transient, healthy, or missing statuses as terminal dead', () => {
    for (const status of [
      200,
      206,
      302,
      400,
      401,
      408,
      429,
      500,
      502,
      503,
      504,
      0,
      -1,
      404.5,
      Number.NaN,
      null,
      undefined,
    ]) {
      expect(isTerminalDeadHttpStatus(status)).toBe(false);
    }
  });

  it('classifies hls.js loader timeout error details as transient timeouts', () => {
    for (const details of [
      'fragLoadTimeOut',
      'manifestLoadTimeOut',
      'levelLoadTimeOut',
      'keyLoadTimeOut',
    ]) {
      expect(isTransientTimeoutErrorDetails(details)).toBe(true);
    }
  });

  it('does not classify non-timeout or missing error details as transient timeouts', () => {
    for (const details of [
      'fragLoadError',
      'manifestLoadError',
      'levelLoadError',
      'keyLoadError',
      'bufferStalledError',
      'fragParsingError',
      '',
      null,
      undefined,
    ]) {
      expect(isTransientTimeoutErrorDetails(details)).toBe(false);
    }
  });
});

describe('getVideoQualityLabel', () => {
  it('remains backward compatible when width is omitted or non-positive', () => {
    expect(getVideoQualityLabel(2160)).toBe('4K');
    expect(getVideoQualityLabel(1440)).toBe('2K');
    expect(getVideoQualityLabel(1080)).toBe('1080p');
    expect(getVideoQualityLabel(720)).toBe('720p');
    expect(getVideoQualityLabel(480)).toBe('480p');
    expect(getVideoQualityLabel(360)).toBe('SD');
    expect(getVideoQualityLabel(720, 0)).toBe('720p');
    expect(getVideoQualityLabel(720, -1920)).toBe('720p');
    expect(getVideoQualityLabel(720, Number.NaN)).toBe('720p');
    expect(getVideoQualityLabel(720, Number.POSITIVE_INFINITY)).toBe('720p');
  });

  it('classifies widescreen streams accurately using max(height, width)', () => {
    expect(getVideoQualityLabel(1608, 3840)).toBe('4K');
    expect(getVideoQualityLabel(1080, 2560)).toBe('2K');
    expect(getVideoQualityLabel(816, 1920)).toBe('1080p');
    expect(getVideoQualityLabel(800, 1920)).toBe('1080p');
    expect(getVideoQualityLabel(1072, 1920)).toBe('1080p');
    expect(getVideoQualityLabel(536, 1280)).toBe('720p');
    expect(getVideoQualityLabel(544, 1280)).toBe('720p');
    expect(getVideoQualityLabel(360, 854)).toBe('480p');
    expect(getVideoQualityLabel(360, 640)).toBe('SD');
  });

  it('returns null when height is zero, negative, or non-finite', () => {
    expect(getVideoQualityLabel(0)).toBeNull();
    expect(getVideoQualityLabel(0, 1920)).toBeNull();
    expect(getVideoQualityLabel(-720, 1280)).toBeNull();
    expect(getVideoQualityLabel(Number.NaN, 1920)).toBeNull();
  });
});

describe('progress-coupled recovery seek-settle timeout policy (D1-C)', () => {
  it('derives TTFB and streaming settle timeouts directly from HLS_TUNED_RECOVERY_CONFIG.fragLoadPolicy', () => {
    const { maxTimeToFirstByteMs, maxLoadTimeMs } =
      HLS_TUNED_RECOVERY_CONFIG.fragLoadPolicy.default;

    expect(RECOVERY_SEEK_SETTLE_TTFB_TIMEOUT_MS).toBe(
      maxTimeToFirstByteMs + 1000
    );
    expect(RECOVERY_SEEK_SETTLE_TTFB_TIMEOUT_MS).toBe(8500);
    expect(RECOVERY_SEEK_SETTLE_STREAMING_TIMEOUT_MS).toBe(
      maxLoadTimeMs + 2000
    );
    expect(RECOVERY_SEEK_SETTLE_STREAMING_TIMEOUT_MS).toBe(14000);
  });

  it('does not prematurely expire at 3500ms while waiting for first byte', () => {
    expect(
      resolveRecoverySeekSettleDeadlineMs({
        startedAtMs: 1000,
        nowMs: 4500,
        hasActiveFragProgress: false,
      })
    ).toEqual({
      expired: false,
      remainingMs: 5000,
      limitMs: 8500,
    });
  });

  it('expires at 8500ms when 0 fragment bytes have been received', () => {
    expect(
      resolveRecoverySeekSettleDeadlineMs({
        startedAtMs: 1000,
        nowMs: 9499,
        hasActiveFragProgress: false,
      })
    ).toEqual({
      expired: false,
      remainingMs: 1,
      limitMs: 8500,
    });

    expect(
      resolveRecoverySeekSettleDeadlineMs({
        startedAtMs: 1000,
        nowMs: 9500,
        hasActiveFragProgress: false,
      })
    ).toEqual({
      expired: true,
      remainingMs: 0,
      limitMs: 8500,
    });
  });

  it('extends the settle deadline to 14000ms when active fragment progress is observed', () => {
    expect(
      resolveRecoverySeekSettleDeadlineMs({
        startedAtMs: 1000,
        nowMs: 9500,
        hasActiveFragProgress: true,
      })
    ).toEqual({
      expired: false,
      remainingMs: 5500,
      limitMs: 14000,
    });

    // 5s TTFB + 5.5s body transfer = 10.5s finishes cleanly without premature timeout
    expect(
      resolveRecoverySeekSettleDeadlineMs({
        startedAtMs: 1000,
        nowMs: 11500,
        hasActiveFragProgress: true,
      })
    ).toEqual({
      expired: false,
      remainingMs: 3500,
      limitMs: 14000,
    });
  });

  it('enforces the 14000ms hard cap even when active fragment progress is true', () => {
    expect(
      resolveRecoverySeekSettleDeadlineMs({
        startedAtMs: 1000,
        nowMs: 14999,
        hasActiveFragProgress: true,
      })
    ).toEqual({
      expired: false,
      remainingMs: 1,
      limitMs: 14000,
    });

    expect(
      resolveRecoverySeekSettleDeadlineMs({
        startedAtMs: 1000,
        nowMs: 15000,
        hasActiveFragProgress: true,
      })
    ).toEqual({
      expired: true,
      remainingMs: 0,
      limitMs: 14000,
    });

    expect(
      resolveRecoverySeekSettleDeadlineMs({
        startedAtMs: 1000,
        nowMs: 25000,
        hasActiveFragProgress: true,
      })
    ).toEqual({
      expired: true,
      remainingMs: 0,
      limitMs: 14000,
    });
  });

  it('clamps remainingMs to limitMs when nowMs precedes startedAtMs', () => {
    expect(
      resolveRecoverySeekSettleDeadlineMs({
        startedAtMs: 5000,
        nowMs: 4000,
        hasActiveFragProgress: false,
      })
    ).toEqual({
      expired: false,
      remainingMs: 8500,
      limitMs: 8500,
    });
  });
});
