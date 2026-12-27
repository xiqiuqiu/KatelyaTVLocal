import { savePlaybackFeedback } from '@/lib/source-ranking/feedback';

describe('source ranking feedback', () => {
  it('persists playback feedback rows with network_region for d1 aggregation', async () => {
    const run = jest.fn().mockResolvedValue({ success: true });
    const bind = jest.fn().mockReturnValue({ run });
    const prepare = jest.fn().mockReturnValue({ bind });

    const saved = await savePlaybackFeedback(
      { DB: { prepare } },
      {
        sourceKey: 'mdzy',
        platform: 'apple-hlsjs',
        networkRegion: 'cn',
        playbackDomain: 'play.modujx13.com',
        title: '庆余年',
        playbackMode: 'direct',
        startupSuccess: true,
        startupTimeMs: 820,
        browserQuality: '1080p',
        browserPingMs: 180,
        browserSpeedLabel: '2.3 MB/s',
      },
      1710000000000
    );

    expect(saved).toBe(true);
    expect(prepare).toHaveBeenCalledWith(
      expect.stringContaining('network_region')
    );
    expect(bind).toHaveBeenCalledWith(
      expect.any(String),
      'mdzy',
      'apple-hlsjs',
      'play.modujx13.com',
      '庆余年',
      'direct',
      1,
      820,
      0,
      '1080p',
      180,
      '2.3 MB/s',
      null,
      'cn',
      1710000000000
    );
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('sanitizes non-numeric placeholder browserSpeedLabel to null', async () => {
    const run = jest.fn().mockResolvedValue({ success: true });
    const bind = jest.fn().mockReturnValue({ run });
    const prepare = jest.fn().mockReturnValue({ bind });

    const saved = await savePlaybackFeedback(
      { DB: { prepare } },
      {
        sourceKey: 'ffzy-1',
        networkRegion: 'overseas',
        playbackMode: 'direct',
        startupSuccess: true,
        browserSpeedLabel: '待检测，可尝试',
      },
      1710000000000
    );

    expect(saved).toBe(true);
    expect(bind).toHaveBeenCalledWith(
      expect.any(String),
      'ffzy-1',
      null,
      null,
      null,
      'direct',
      1,
      null,
      0,
      null,
      null,
      null,
      null,
      'overseas',
      1710000000000
    );
  });

  it('falls back to legacy INSERT when unmigrated DB lacks network_region column', async () => {
    const run = jest
      .fn()
      .mockRejectedValueOnce(new Error('no such column: network_region'))
      .mockResolvedValueOnce({ success: true });
    const bind = jest.fn().mockReturnValue({ run });
    const prepare = jest.fn().mockReturnValue({ bind });

    const saved = await savePlaybackFeedback(
      { DB: { prepare } },
      {
        sourceKey: 'zy360-1',
        networkRegion: 'cn',
        playbackMode: 'direct',
        startupSuccess: true,
        browserSpeedLabel: '1.8 MB/s',
      },
      1710000000000
    );

    expect(saved).toBe(true);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(prepare).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('network_region')
    );
    expect(prepare).toHaveBeenNthCalledWith(
      2,
      expect.not.stringContaining('network_region')
    );
    expect(bind).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      'zy360-1',
      null,
      null,
      null,
      'direct',
      1,
      null,
      0,
      null,
      null,
      '1.8 MB/s',
      null,
      1710000000000
    );
  });

  it('returns false when d1 binding is unavailable', async () => {
    await expect(
      savePlaybackFeedback(
        {},
        {
          sourceKey: 'mdzy',
          playbackMode: 'direct',
          startupSuccess: true,
        }
      )
    ).resolves.toBe(false);
  });
});
