import { type TmdbJsonFetcher, enrichTmdbHero } from '@/lib/tmdb/hero';

describe('enrichTmdbHero', () => {
  it('falls back to base TV series title without season year when season-suffixed search misses', async () => {
    const fetchJson: jest.MockedFunction<TmdbJsonFetcher> = jest.fn(
      async (path, params) => {
        if (path === 'search/tv' && params?.query === '武动乾坤 第二季') {
          return { results: [] };
        }
        if (path === 'search/tv' && params?.query === '武动乾坤') {
          return {
            results: [
              {
                id: 95123,
                name: '武动乾坤',
                first_air_date: '2019-01-27',
                backdrop_path: '/wudong-backdrop.jpg',
                overview: '少年林动的修炼之路。',
                vote_average: 7.8,
              },
            ],
          };
        }
        if (path === 'tv/95123') {
          return {
            id: 95123,
            backdrop_path: '/wudong-backdrop.jpg',
            overview: '少年林动的修炼之路。',
            episode_run_time: [20],
            genres: [{ name: '动画' }, { name: '奇幻' }],
            vote_average: 7.8,
          };
        }
        return { results: [] };
      }
    );

    const [enriched] = await enrichTmdbHero(
      [{ title: '武动乾坤 第二季', year: '2020', kind: 'tv' }],
      fetchJson
    );

    expect(enriched).toMatchObject({
      title: '武动乾坤 第二季',
      matched: true,
      tmdbId: 95123,
      media: 'tv',
      backdropPath: '/wudong-backdrop.jpg',
      genres: ['动画', '奇幻'],
      runtime: 20,
    });
    expect(fetchJson).toHaveBeenCalledWith('search/tv', {
      query: '武动乾坤 第二季',
      first_air_date_year: '2020',
    });
    expect(fetchJson).toHaveBeenCalledWith('search/tv', {
      query: '武动乾坤',
    });
  });
});
