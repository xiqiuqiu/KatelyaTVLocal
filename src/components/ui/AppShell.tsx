'use client';

import {
  Compass,
  Heart,
  History,
  Home,
  Search,
  Settings,
  SlidersHorizontal,
} from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import {
  buildTvModeHref,
  writeTvModePreferenceCookie,
} from '@/lib/tv-interaction';
import {
  catalogNavigationItems,
  isNavigationItemActive,
} from '@/lib/ui/navigation';
import {
  isLegacyPersonalSettingsKey,
  resolveAdminSection,
} from '@/lib/ui/settings';

import MobileBottomNav from '@/components/MobileBottomNav';
import Sidebar from '@/components/Sidebar';
import { useSite } from '@/components/SiteProvider';
import TopSearchBar from '@/components/TopSearchBar';
import useTvBrowseNavigation from '@/components/useTvBrowseNavigation';

interface AppShellProps {
  activePath?: string;
  children: React.ReactNode;
  tvMode?: boolean;
  modeHref?: string;
}

const tvNavigation = [
  { href: '/', label: '首页', key: 'home', icon: Home },
  { href: '/douban?type=movie', label: '发现', key: 'discover', icon: Compass },
  { href: '/discover', label: '筛选', key: 'filter', icon: SlidersHorizontal },
  { href: '/search', label: '搜索', key: 'search', icon: Search },
  { href: '/?tab=favorites', label: '收藏夹', key: 'favorites', icon: Heart },
  { href: '/history', label: '播放历史', key: 'history', icon: History },
];

export default function AppShell({
  children,
  activePath = '/',
  tvMode = false,
  modeHref,
}: AppShellProps) {
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const { siteName } = useSite();
  const browsePage =
    [
      '/',
      '/?tab=favorites',
      '/history',
      '/search',
      '/settings',
      '/admin',
      '/discover',
    ].includes(activePath) || activePath.startsWith('/douban');
  useTvBrowseNavigation(
    rootRef,
    tvMode && browsePage,
    activePath,
    activePath === '/admin' || activePath === '/settings'
  );

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('tv');
    if (mode === '0' || mode === '1') {
      writeTvModePreferenceCookie(mode === '1');
    }

    // 兼容历史 /?settings=... 书签链接，自动跳转到独立 /settings 或 /admin 页面
    const legacySettings = params.get('settings');
    if (legacySettings && window.location.pathname === '/') {
      const targetTv = mode === '1' || tvMode;
      const adminSection = resolveAdminSection(legacySettings);
      if (adminSection) {
        const target = buildTvModeHref(
          `/admin?section=${adminSection}`,
          targetTv
        );
        window.location.replace(target);
      } else if (isLegacyPersonalSettingsKey(legacySettings)) {
        const target = buildTvModeHref('/settings', targetTv);
        window.location.replace(target);
      }
    }
  }, [tvMode, modeHref]);

  useEffect(() => {
    if (typeof window.__sidebarCollapsed === 'boolean') {
      setIsSidebarCollapsed(window.__sidebarCollapsed);
      return;
    }
    const saved = window.localStorage.getItem('sidebarCollapsed');
    if (saved === null) return;
    try {
      const parsed = JSON.parse(saved);
      if (typeof parsed === 'boolean') {
        window.__sidebarCollapsed = parsed;
        setIsSidebarCollapsed(parsed);
      }
    } catch {
      window.localStorage.removeItem('sidebarCollapsed');
    }
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (activePath !== '/play') {
      root.classList.remove('play-overscroll-lock');
      return;
    }
    root.classList.add('play-overscroll-lock');
    return () => {
      root.classList.remove('play-overscroll-lock');
    };
  }, [activePath]);

  const handleToggleSidebar = () => {
    const next = !isSidebarCollapsed;
    window.__sidebarCollapsed = next;
    window.localStorage.setItem('sidebarCollapsed', JSON.stringify(next));
    setIsSidebarCollapsed(next);
  };

  const tvSettingsActive =
    isNavigationItemActive(activePath, '/settings') ||
    isNavigationItemActive(activePath, '/admin');

  return (
    <div
      ref={rootRef}
      data-tv-mode={tvMode}
      data-tv-browse={tvMode && browsePage}
      className='ui-app-bg min-h-dvh text-[rgb(var(--ui-text))]'
    >
      {!tvMode && (
        <TopSearchBar
          isSidebarCollapsed={isSidebarCollapsed}
          onToggleSidebar={handleToggleSidebar}
        />
      )}
      <div className={`relative min-h-dvh ${tvMode ? '' : 'ui-shell-body'}`}>
        {!tvMode && (
          <div className='hidden md:block'>
            <Sidebar
              activePath={activePath}
              onToggle={setIsSidebarCollapsed}
              collapsed={isSidebarCollapsed}
            />
          </div>
        )}
        <main
          id='main-content'
          className={`min-w-0 ${
            tvMode ? '' : isSidebarCollapsed ? 'md:pl-[72px]' : 'md:pl-56'
          }`}
        >
          <div
            className='ui-shell-content'
            data-home={activePath === '/'}
            data-play={activePath === '/play' || undefined}
          >
            {tvMode && (
              <nav aria-label='电视导航' className='ui-tv-nav'>
                <span className='ui-brand'>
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
                  <span>{siteName}</span>
                </span>
                {tvNavigation.map(({ href, label, key, icon: Icon }) => (
                  <Link
                    key={key}
                    href={buildTvModeHref(href, true)}
                    data-tv-focus-key={`nav-${key}`}
                    data-tv-back={
                      (key === 'home' && browsePage && activePath !== '/') ||
                      undefined
                    }
                    aria-current={
                      isNavigationItemActive(activePath, href)
                        ? 'page'
                        : undefined
                    }
                    data-active={isNavigationItemActive(activePath, href)}
                    className='ui-nav-item'
                  >
                    <Icon aria-hidden className='h-6 w-6' />
                    {label}
                  </Link>
                ))}
                <Link
                  href={buildTvModeHref('/settings', true)}
                  className='ui-nav-item ml-auto'
                  data-tv-focus-key='nav-settings'
                  data-active={tvSettingsActive}
                  aria-current={tvSettingsActive ? 'page' : undefined}
                >
                  <Settings aria-hidden className='h-6 w-6' />
                  设置
                </Link>
              </nav>
            )}
            {/* 电视模式保留顶部分类导航：10-foot 界面焦点路径依赖它 */}
            {tvMode && activePath.startsWith('/douban') && (
              <nav aria-label='影片分类' className='mb-6 flex flex-wrap gap-2'>
                {catalogNavigationItems.map((item) => (
                  <Link
                    key={item.key}
                    href={buildTvModeHref(item.href, tvMode)}
                    data-active={isNavigationItemActive(activePath, item.href)}
                    aria-current={
                      isNavigationItemActive(activePath, item.href)
                        ? 'page'
                        : undefined
                    }
                    className='ui-nav-item'
                  >
                    {item.label}
                  </Link>
                ))}
              </nav>
            )}
            {children}
          </div>
        </main>
      </div>
      {!tvMode && (
        <div className='md:hidden'>
          <MobileBottomNav activePath={activePath} />
        </div>
      )}
    </div>
  );
}
