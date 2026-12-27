import {
  parseDoubanAlsoLiked,
  parseDoubanRexxarRecommendations,
} from '@/lib/douban-also-liked';

/** Representative subject-page snippet for 「喜欢这部电影的人也喜欢」. */
const REPRESENTATIVE_SUBJECT_HTML = `
<div id="recommendations">
  <h2>
    <i>喜欢这部电影的人也喜欢</i>
          · · · · · ·
  </h2>
  <div class="recommendations-bd">
    <dl>
      <dt>
        <a href="https://movie.douban.com/subject/1292720/?from=subject-page">
          <img src="https://img3.doubanio.com/view/photo/s_ratio_poster/public/p2500944103.webp" alt="阿甘正传">
        </a>
      </dt>
      <dd>
        <a href="https://movie.douban.com/subject/1292720/?from=subject-page">阿甘正传</a>
        <span class="subject-rate">9.5</span>
      </dd>
    </dl>
    <dl>
      <dt>
        <a href="http://movie.douban.com/subject/1292064/?from=subject-page">
          <img src="http://img3.doubanio.com/view/photo/s_ratio_poster/public/p479682972.webp" alt="楚门的世界">
        </a>
      </dt>
      <dd>
        <a href="http://movie.douban.com/subject/1292064/?from=subject-page">楚门的世界</a>
        <span class="subject-rate">9.4</span>
      </dd>
    </dl>
  </div>
</div>
`;

describe('parseDoubanRexxarRecommendations', () => {
  it('maps rexxar recommendation entries into DoubanItem[]', () => {
    expect(
      parseDoubanRexxarRecommendations([
        {
          id: '38433912',
          title: '豆豆农场',
          pic: {
            large:
              'https://img1.doubanio.com/view/photo/m_ratio_poster/public/p2932866148.jpg',
            normal:
              'https://img1.doubanio.com/view/photo/s_ratio_poster/public/p2932866148.jpg',
          },
          rating: { value: 8.4 },
          card_subtitle: '2026 / 韩国 / 真人秀',
        },
        {
          id: 1292720,
          title: '阿甘正传',
          pic: {
            normal:
              'http://img3.doubanio.com/view/photo/s_ratio_poster/public/p2500944103.jpg',
          },
          rating: { value: 9.5 },
        },
      ])
    ).toEqual([
      {
        id: '38433912',
        title: '豆豆农场',
        poster:
          'https://img1.doubanio.com/view/photo/s_ratio_poster/public/p2932866148.jpg',
        rate: '8.4',
        year: '2026',
        regions: ['韩国'],
        genres: ['真人秀'],
      },
      {
        id: '1292720',
        title: '阿甘正传',
        poster:
          'https://img3.doubanio.com/view/photo/s_ratio_poster/public/p2500944103.jpg',
        rate: '9.5',
        year: '',
      },
    ]);
  });

  it('attaches regions and genres from full and yearless card_subtitle values', () => {
    expect(
      parseDoubanRexxarRecommendations([
        {
          id: '35235425',
          title: '凡人修仙传',
          pic: { normal: 'https://img.example/fanren.jpg' },
          rating: { value: 9.5 },
          card_subtitle: '2020 / 中国大陆 / 动作 动画 奇幻 / 王裕仁 / 钱文青',
        },
        {
          id: '35555555',
          title: '仙逆',
          pic: { normal: 'https://img.example/xianni.jpg' },
          rating: { value: 8.6 },
          card_subtitle: '中国大陆 / 动画 奇幻 / 导演',
        },
      ])
    ).toEqual([
      {
        id: '35235425',
        title: '凡人修仙传',
        poster: 'https://img.example/fanren.jpg',
        rate: '9.5',
        year: '2020',
        regions: ['中国大陆'],
        genres: ['动作', '动画', '奇幻'],
      },
      {
        id: '35555555',
        title: '仙逆',
        poster: 'https://img.example/xianni.jpg',
        rate: '8.6',
        year: '',
        regions: ['中国大陆'],
        genres: ['动画', '奇幻'],
      },
    ]);
  });

  it('returns [] for non-arrays and skips incomplete entries', () => {
    expect(parseDoubanRexxarRecommendations(null)).toEqual([]);
    expect(parseDoubanRexxarRecommendations({})).toEqual([]);
    expect(
      parseDoubanRexxarRecommendations([
        { id: '1', title: '无海报', pic: {} },
        { title: '无 id', pic: { normal: 'https://img.example/a.jpg' } },
      ])
    ).toEqual([]);
  });
});

describe('parseDoubanAlsoLiked', () => {
  it('extracts also-liked items from a representative subject-page block', () => {
    expect(parseDoubanAlsoLiked(REPRESENTATIVE_SUBJECT_HTML)).toEqual([
      {
        id: '1292720',
        title: '阿甘正传',
        poster:
          'https://img3.doubanio.com/view/photo/s_ratio_poster/public/p2500944103.webp',
        rate: '9.5',
        year: '',
      },
      {
        id: '1292064',
        title: '楚门的世界',
        poster:
          'https://img3.doubanio.com/view/photo/s_ratio_poster/public/p479682972.webp',
        rate: '9.4',
        year: '',
      },
    ]);
  });

  it('returns [] when the also-liked block is missing or markup changed', () => {
    expect(
      parseDoubanAlsoLiked('<html><body>no recommendations</body></html>')
    ).toEqual([]);
    expect(
      parseDoubanAlsoLiked(
        '<div class="recommendations-bd"><p>unexpected markup</p></div>'
      )
    ).toEqual([]);
  });

  it('falls back to the dd title link when img alt is empty', () => {
    const html = `
      <div class="recommendations-bd">
        <dl>
          <dt>
            <a href="https://movie.douban.com/subject/1292720/?from=subject-page">
              <img src="https://img.example/forrest.webp" alt="">
            </a>
          </dt>
          <dd>
            <a href="https://movie.douban.com/subject/1292720/?from=subject-page">阿甘正传</a>
            <span class="subject-rate">9.5</span>
          </dd>
        </dl>
      </div>
    `;

    expect(parseDoubanAlsoLiked(html)).toEqual([
      {
        id: '1292720',
        title: '阿甘正传',
        poster: 'https://img.example/forrest.webp',
        rate: '9.5',
        year: '',
      },
    ]);
  });
});
