'use client';

import {
  Clapperboard,
  Compass,
  Film,
  Heart,
  History,
  Home,
  Popcorn,
  Search,
  Settings,
  Shield,
  SlidersHorizontal,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useLayoutEffect, useState } from 'react';

import {
  type NavigationIcon,
  type NavigationItem,
  catalogNavigationItems,
  isNavigationItemActive,
  personalNavigationItems,
  sidebarNavigationItems,
} from '@/lib/ui/navigation';
import { useCurrentUser } from '@/lib/ui/use-current-user';

interface SidebarProps {
  onToggle?: (collapsed: boolean) => void;
  activePath?: string;
  collapsed?: boolean;
}

// 在浏览器环境下通过全局变量缓存折叠状态，避免组件重新挂载时出现初始值闪烁
declare global {
  interface Window {
    __sidebarCollapsed?: boolean;
  }
}

const iconMap: Record<NavigationIcon, typeof Home> = {
  home: Home,
  search: Search,
  film: Film,
  tv: Clapperboard,
  clover: Popcorn,
  heart: Heart,
  compass: Compass,
  history: History,
  sliders: SlidersHorizontal,
};

const Sidebar = ({ onToggle, activePath = '/', collapsed }: SidebarProps) => {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { isAdmin } = useCurrentUser();

  const isControlled = typeof collapsed === 'boolean';
  const [localCollapsed, setLocalCollapsed] = useState(false);
  const isCollapsed = isControlled ? collapsed : localCollapsed;

  // 首次挂载时读取 localStorage，以便刷新后仍保持上次的折叠状态
  useLayoutEffect(() => {
    if (isControlled) return;

    const saved = localStorage.getItem('sidebarCollapsed');
    if (saved !== null) {
      const val = JSON.parse(saved);
      setLocalCollapsed(val);
      window.__sidebarCollapsed = val;
    }
  }, [isControlled]);

  // 当折叠状态变化时，同步到 <html> data 属性，供首屏 CSS 使用
  useLayoutEffect(() => {
    if (typeof document !== 'undefined') {
      if (isCollapsed) {
        document.documentElement.dataset.sidebarCollapsed = 'true';
      } else {
        delete document.documentElement.dataset.sidebarCollapsed;
      }
    }
  }, [isCollapsed]);

  const [active, setActive] = useState(activePath);

  useEffect(() => {
    if (activePath) {
      setActive(activePath);
    } else {
      const queryString = searchParams.toString();
      setActive(queryString ? `${pathname}?${queryString}` : pathname);
    }
  }, [activePath, pathname, searchParams]);

  useEffect(() => {
    onToggle?.(isCollapsed);
  }, [isCollapsed, onToggle]);

  const renderNavItem = (item: NavigationItem) => {
    const Icon = iconMap[item.icon];
    const isActive = isNavigationItemActive(active, item.href);

    return (
      <Link
        key={item.key}
        aria-label={item.label}
        href={item.href}
        onClick={() => setActive(item.href)}
        data-active={isActive}
        aria-current={isActive ? 'page' : undefined}
        title={isCollapsed ? item.label : undefined}
        className={`ui-nav-item ${isCollapsed ? 'justify-center' : ''}`}
      >
        <span className='flex h-5 w-5 items-center justify-center'>
          <Icon aria-hidden='true' className='h-5 w-5' strokeWidth={1.75} />
        </span>
        <span
          className={`truncate overflow-hidden ${
            isCollapsed ? 'hidden' : 'max-w-[9rem] opacity-100'
          }`}
        >
          {item.label}
        </span>
      </Link>
    );
  };

  const settingsActive = isNavigationItemActive(active, '/settings');
  const adminActive = isNavigationItemActive(active, '/admin');

  return (
    <div className='hidden md:flex'>
      <aside
        data-sidebar
        data-testid='desktop-sidebar'
        data-collapsed={isCollapsed}
        className='ui-sidebar hidden md:flex'
      >
        <div className='flex h-full flex-col px-3 pb-4 pt-4'>
          <nav aria-label='主导航' className='ui-sidebar-nav'>
            {renderNavItem(sidebarNavigationItems[0])}
          </nav>
          <nav
            aria-label='影片分类'
            className='ui-sidebar-nav ui-sidebar-catalog'
          >
            {catalogNavigationItems.map(renderNavItem)}
          </nav>
          <nav
            aria-label='个人内容'
            className='ui-sidebar-nav ui-sidebar-personal'
          >
            {personalNavigationItems.map(renderNavItem)}
          </nav>
          <nav
            aria-label='设置与管理'
            className='ui-sidebar-nav mt-auto border-t border-[rgb(var(--ui-border))] pt-3'
          >
            <Link
              href='/settings'
              aria-label='设置'
              data-active={settingsActive}
              aria-current={settingsActive ? 'page' : undefined}
              title={isCollapsed ? '设置' : undefined}
              onClick={() => setActive('/settings')}
              className={`ui-nav-item ${isCollapsed ? 'justify-center' : ''}`}
            >
              <Settings
                aria-hidden='true'
                className='h-5 w-5 shrink-0'
                strokeWidth={1.75}
              />
              {!isCollapsed && <span>设置</span>}
            </Link>
            {isAdmin && (
              <Link
                href='/admin'
                aria-label='站点管理'
                data-active={adminActive}
                aria-current={adminActive ? 'page' : undefined}
                title={isCollapsed ? '站点管理' : undefined}
                onClick={() => setActive('/admin')}
                className={`ui-nav-item ${isCollapsed ? 'justify-center' : ''}`}
              >
                <Shield
                  aria-hidden='true'
                  className='h-5 w-5 shrink-0'
                  strokeWidth={1.75}
                />
                {!isCollapsed && <span>站点管理</span>}
              </Link>
            )}
          </nav>
        </div>
      </aside>
    </div>
  );
};

export default Sidebar;
