'use client';

import { Menu, Search, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';

import BrandMark from '@/components/ui/BrandMark';

import { useSite } from './SiteProvider';
import { ThemeToggle } from './ThemeToggle';

interface TopSearchBarProps {
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
}

const TopSearchBar = ({
  isSidebarCollapsed = false,
  onToggleSidebar,
}: TopSearchBarProps) => {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { siteName } = useSite();
  const [query, setQuery] = useState('');

  useEffect(() => {
    setQuery(searchParams.get('q') ?? '');
  }, [searchParams]);

  const handleSearch = (event: React.FormEvent) => {
    event.preventDefault();
    if (query.trim()) {
      router.push(`/search?q=${encodeURIComponent(query.trim())}`);
    }
  };

  return (
    <header
      className='ui-topbar-glass fixed inset-x-0 top-0 z-50'
      style={{ paddingTop: 'env(safe-area-inset-top)' }}
    >
      <div className='ui-topbar-content'>
        <div className='flex min-w-0 items-center gap-2'>
          <button
            type='button'
            onClick={onToggleSidebar}
            aria-pressed={!isSidebarCollapsed}
            aria-label={isSidebarCollapsed ? '展开侧边栏' : '折叠侧边栏'}
            className='ui-icon-button hidden md:inline-flex'
          >
            <Menu aria-hidden='true' className='h-5 w-5' strokeWidth={1.75} />
          </button>
          <Link href='/' className='ui-brand'>
            <span className='ui-brand-mark'>
              <BrandMark className='h-5 w-5' />
            </span>
            <span className='truncate'>{siteName}</span>
          </Link>
        </div>
        <form
          role='search'
          aria-label='全站搜索'
          onSubmit={handleSearch}
          className='ui-topbar-search'
        >
          <input
            type='search'
            aria-label='搜索影片、剧集、综艺'
            placeholder='搜索影片、剧集、综艺'
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className='h-9 min-w-0 flex-1 rounded-ui-sm border-0 bg-transparent px-3 text-sm text-[rgb(var(--ui-text))] placeholder:text-[rgb(var(--ui-text-muted))] focus:outline-none focus:ring-0 sm:h-10'
          />
          <Link
            href={`/search?mode=ai${
              query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ''
            }`}
            aria-label='AI 找片'
            title='AI 找片'
            className='ui-topbar-ai'
          >
            <Sparkles
              aria-hidden='true'
              className='h-4 w-4'
              strokeWidth={1.75}
            />
            <span className='hidden md:inline'>AI 找片</span>
          </Link>
          <button
            type='submit'
            aria-label='提交搜索'
            className='ui-topbar-submit'
          >
            <Search aria-hidden='true' className='h-4 w-4' strokeWidth={1.75} />
            <span className='hidden sm:inline'>搜索</span>
          </button>
        </form>
        <div className='flex shrink-0 items-center gap-1'>
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
};

export default TopSearchBar;
