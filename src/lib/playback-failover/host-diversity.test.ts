import { selectDistinctHostBoost } from '@/lib/playback-failover/host-diversity';

describe('distinct playback host', () => {
  it('prefers a different host when the leader shares a CDN with a close line', () => {
    expect(
      selectDistinctHostBoost([
        { key: 'b1', host: 'b.cdn', score: 90 },
        { key: 'b2', host: 'b.cdn', score: 86 },
        { key: 'good', host: 'c.cdn', score: 82 },
      ])
    ).toEqual({ key: 'good', score: 90.01 });
  });

  it('leaves a unique leading host alone', () => {
    expect(
      selectDistinctHostBoost([
        { key: 'good', host: 'b.cdn', score: 90 },
        { key: 'worse', host: 'c.cdn', score: 84 },
      ])
    ).toBeNull();
  });

  it('does not jump to a host that is clearly worse', () => {
    expect(
      selectDistinctHostBoost([
        { key: 'b1', host: 'b.cdn', score: 90 },
        { key: 'b2', host: 'b.cdn', score: 86 },
        { key: 'far', host: 'c.cdn', score: 70 },
      ])
    ).toBeNull();
  });
});
