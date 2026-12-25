import {
  episodeMediaKey,
  sharesEpisodeMediaKeyWithDifferentToken,
} from './episode-media-key';

describe('episodeMediaKey', () => {
  it('normalizes http and https schemes to the same canonical key', () => {
    expect(episodeMediaKey('http://cdn.example.com/ep1/index.m3u8')).toBe(
      episodeMediaKey('https://cdn.example.com/ep1/index.m3u8')
    );
  });

  it('strips volatile signing and token query parameters while preserving selectors', () => {
    const base =
      'https://cdn.example.com/play.m3u8?id=42&quality=1080p&url=stream-a';
    const signedA =
      'https://cdn.example.com/play.m3u8?quality=1080p&token=abc&sign=111&signature=222&expires=999&expire=888&exp=777&auth_key=k1&auth=a1&wsSecret=s1&wsTime=t1&X-Amz-Signature=amz1&X-Amz-Date=20260101&X-Amz-Expires=60&id=42&url=stream-a#frag';
    const signedB =
      'http://cdn.example.com/play.m3u8?id=42&key=k2&t=1&ts=2&time=3&e=4&md5=5&hash=6&txSecret=sec&txTime=99&verify=v1&url=stream-a&quality=1080p';

    expect(episodeMediaKey(signedA)).toBe(episodeMediaKey(base));
    expect(episodeMediaKey(signedB)).toBe(episodeMediaKey(base));
    expect(episodeMediaKey(signedA)).toContain('id=42');
    expect(episodeMediaKey(signedA)).toContain('quality=1080p');
    expect(episodeMediaKey(signedA)).toContain('url=stream-a');
  });

  it('keeps distinct episode selectors distinct', () => {
    expect(
      episodeMediaKey('https://cdn.example.com/play.m3u8?id=1&token=aaa')
    ).not.toBe(
      episodeMediaKey('https://cdn.example.com/play.m3u8?id=2&token=aaa')
    );
  });
});

describe('sharesEpisodeMediaKeyWithDifferentToken', () => {
  it('returns true when two URLs share canonical media key with different volatile tokens', () => {
    expect(
      sharesEpisodeMediaKeyWithDifferentToken(
        'https://cdn.example.com/ep1.m3u8?id=1&token=expired&t=100',
        'https://cdn.example.com/ep1.m3u8?id=1&token=fresh&t=200'
      )
    ).toBe(true);
    expect(
      sharesEpisodeMediaKeyWithDifferentToken(
        'http://cdn.example.com/ep1.m3u8?txSecret=old&txTime=1',
        'https://cdn.example.com/ep1.m3u8?txSecret=new&txTime=2'
      )
    ).toBe(true);
    expect(
      sharesEpisodeMediaKeyWithDifferentToken(
        'https://cdn.example.com/ep1.m3u8?token=expired',
        'https://cdn.example.com/ep1.m3u8'
      )
    ).toBe(true);
  });

  it('returns false when volatile tokens are identical (even if reordered) or both absent', () => {
    expect(
      sharesEpisodeMediaKeyWithDifferentToken(
        'https://cdn.example.com/ep1.m3u8?id=1&token=same&t=100',
        'https://cdn.example.com/ep1.m3u8?t=100&token=same&id=1'
      )
    ).toBe(false);
    expect(
      sharesEpisodeMediaKeyWithDifferentToken(
        'https://cdn.example.com/ep1.m3u8?id=1',
        'http://cdn.example.com/ep1.m3u8?id=1'
      )
    ).toBe(false);
  });

  it('returns false when URLs have different canonical media keys', () => {
    expect(
      sharesEpisodeMediaKeyWithDifferentToken(
        'https://cdn.example.com/ep1.m3u8?token=a',
        'https://cdn.example.com/ep2.m3u8?token=b'
      )
    ).toBe(false);
  });
});
