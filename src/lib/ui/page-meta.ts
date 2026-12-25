export interface PageMetaEntry {
  subtitle: string;
  title: string;
}

export const pageMeta = {
  '/': {
    title: '首页',
    subtitle: '',
  },
  '/search': {
    title: '搜索',
    subtitle: '',
  },
  '/douban?type=movie': {
    title: '电影',
    subtitle: '',
  },
  '/douban?type=tv': {
    title: '剧集',
    subtitle: '',
  },
  '/douban?type=show': {
    title: '综艺',
    subtitle: '',
  },
  '/play': {
    title: '播放',
    subtitle: '',
  },
} as const satisfies Record<string, PageMetaEntry>;

export const homeTabMeta = {
  favorites: {
    title: '收藏夹',
    subtitle: '',
  },
  home: pageMeta['/'],
} as const;

export const pageSectionLabels = {
  continueWatching: '继续观看',
  doubanCatalog: '精选片单',
  doubanFilters: '筛选内容',
  favoriteItems: '我的收藏',
  popularMovies: '热门电影',
  popularShows: '热门剧集',
  popularVariety: '热门综艺',
  searchResults: '搜索结果',
  searchHistory: '搜索历史',
  viewMore: '查看更多',
} as const;

export function getDoubanPageMeta(type: string) {
  switch (type) {
    case 'tv':
      return pageMeta['/douban?type=tv'];
    case 'show':
      return pageMeta['/douban?type=show'];
    case 'movie':
    default:
      return pageMeta['/douban?type=movie'];
  }
}
