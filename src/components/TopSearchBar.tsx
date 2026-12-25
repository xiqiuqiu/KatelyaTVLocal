'use client';

import { Menu, MessageSquareText, Search, Tv, User } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';

import { getRuntimeCurrentUser } from '@/lib/auth';
import { buildTvModeHref } from '@/lib/tv-interaction';
import { isTvModeSupportedRoute } from '@/lib/ui/settings';

import { useSite } from './SiteProvider';
import { ThemeToggle } from './ThemeToggle';

interface TopSearchBarProps {
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onOpenMenu?: () => void;
  menuOpen?: boolean;
  modeHref?: string;
}

const TopSearchBar = ({
  isSidebarCollapsed = false,
  onToggleSidebar,
  onOpenMenu,
  menuOpen = false,
  modeHref,
}: TopSearchBarProps) => {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { siteName } = useSite();
  const [query, setQuery] = useState('');
  const [username, setUsername] = useState<string | null>(null);
  const currentHref = modeHref || `${pathname}?${searchParams.toString()}`;
  const canEnterTvMode = isTvModeSupportedRoute(pathname);

  useEffect(() => {
    setQuery(searchParams.get('q') ?? '');
  }, [searchParams]);

  useEffect(() => {
    setUsername(getRuntimeCurrentUser()?.username ?? null);
  }, []);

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
            <Menu aria-hidden size={20} />
          </button>
          <Link href='/' className='ui-brand'>
            <span className='ui-brand-mark'>
              <Image
                src='/logo.png'
                alt=''
                width={32}
                height={32}
                aria-hidden
                className='h-8 w-8 shrink-0 object-cover'
              />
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
            <MessageSquareText aria-hidden className='h-4 w-4' />
            <span className='hidden md:inline'>AI 找片</span>
          </Link>
          <button
            type='submit'
            aria-label='提交搜索'
            className='ui-topbar-submit'
          >
            <Search aria-hidden size={16} />
            <span className='hidden sm:inline'>搜索</span>
          </button>
        </form>
        <div className='flex shrink-0 items-center gap-1'>
          {canEnterTvMode && (
            <Link
              href={buildTvModeHref(currentHref, true)}
              className='ui-topbar-pill'
              aria-label='进入电视模式'
              title='进入电视模式'
            >
              <Tv aria-hidden className='h-4 w-4 shrink-0' />
              <span className='hidden lg:inline'>电视模式</span>
            </Link>
          )}
          <ThemeToggle />
          <button
            type='button'
            onClick={onOpenMenu}
            aria-label='账号菜单'
            aria-haspopup='dialog'
            aria-expanded={menuOpen}
            className='ui-topbar-account hidden md:inline-flex'
          >
            <User
              aria-hidden
              className={`h-4 w-4 ${
                menuOpen
                  ? 'text-[rgb(var(--ui-text))]'
                  : 'text-[rgb(var(--ui-text-muted))]'
              }`}
            />
            <span className='hidden max-w-[9rem] truncate lg:inline'>
              {username || '未登录'}
            </span>
          </button>
        </div>
      </div>
    </header>
  );
};

export default TopSearchBar;
