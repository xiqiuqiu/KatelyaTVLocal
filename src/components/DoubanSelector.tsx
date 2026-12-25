'use client';

import CapsuleSwitch from '@/components/CapsuleSwitch';

interface SelectorOption {
  label: string;
  value: string;
}

export const DOUBAN_MOVIE_PRIMARY_OPTIONS: SelectorOption[] = [
  { label: '热门电影', value: '热门' },
  { label: '最新电影', value: '最新' },
  { label: '豆瓣高分', value: '豆瓣高分' },
  { label: '冷门佳片', value: '冷门佳片' },
];

export const DOUBAN_MOVIE_SECONDARY_OPTIONS: SelectorOption[] = [
  { label: '全部', value: '全部' },
  { label: '华语', value: '华语' },
  { label: '欧美', value: '欧美' },
  { label: '韩国', value: '韩国' },
  { label: '日本', value: '日本' },
];

export const DOUBAN_TV_OPTIONS: SelectorOption[] = [
  { label: '全部', value: 'tv' },
  { label: '国产', value: 'tv_domestic' },
  { label: '欧美', value: 'tv_american' },
  { label: '日本', value: 'tv_japanese' },
  { label: '韩国', value: 'tv_korean' },
  { label: '动漫', value: 'tv_animation' },
  { label: '纪录片', value: 'tv_documentary' },
];

export const DOUBAN_SHOW_OPTIONS: SelectorOption[] = [
  { label: '全部', value: 'show' },
  { label: '国内', value: 'show_domestic' },
  { label: '国外', value: 'show_foreign' },
];

export function resolveDoubanSelections(
  type: string,
  tagParam: string | null,
  regionParam: string | null
): { primary: string; secondary: string } {
  if (type === 'tv') {
    const valid = DOUBAN_TV_OPTIONS.some((opt) => opt.value === regionParam);
    return {
      primary: '',
      secondary: valid && regionParam ? regionParam : 'tv',
    };
  }
  if (type === 'show') {
    const valid = DOUBAN_SHOW_OPTIONS.some((opt) => opt.value === regionParam);
    return {
      primary: '',
      secondary: valid && regionParam ? regionParam : 'show',
    };
  }
  const validPrimary = DOUBAN_MOVIE_PRIMARY_OPTIONS.some(
    (opt) => opt.value === tagParam
  );
  const validSecondary = DOUBAN_MOVIE_SECONDARY_OPTIONS.some(
    (opt) => opt.value === regionParam
  );
  return {
    primary: validPrimary && tagParam ? tagParam : '热门',
    secondary: validSecondary && regionParam ? regionParam : '全部',
  };
}

interface DoubanSelectorProps {
  type: 'movie' | 'tv' | 'show';
  primarySelection?: string;
  secondarySelection?: string;
  onPrimaryChange: (value: string) => void;
  onSecondaryChange: (value: string) => void;
}
export default function DoubanSelector({
  type,
  primarySelection,
  secondarySelection,
  onPrimaryChange,
  onSecondaryChange,
}: DoubanSelectorProps) {
  const secondaryOptions =
    type === 'movie'
      ? DOUBAN_MOVIE_SECONDARY_OPTIONS
      : type === 'tv'
      ? DOUBAN_TV_OPTIONS
      : DOUBAN_SHOW_OPTIONS;
  return (
    <div className='ui-discovery-filters space-y-4'>
      {type === 'movie' && (
        <CapsuleSwitch
          aria-label='电影排序'
          options={DOUBAN_MOVIE_PRIMARY_OPTIONS}
          active={primarySelection || DOUBAN_MOVIE_PRIMARY_OPTIONS[0].value}
          onChange={onPrimaryChange}
        />
      )}
      <CapsuleSwitch
        aria-label={type === 'movie' ? '电影地区' : '节目分类'}
        options={secondaryOptions}
        active={secondarySelection || secondaryOptions[0].value}
        onChange={onSecondaryChange}
      />
    </div>
  );
}
