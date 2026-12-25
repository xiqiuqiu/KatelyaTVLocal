'use client';

import {
  Clover,
  Compass,
  Film,
  Heart,
  History,
  Home,
  Search,
  Settings,
  SlidersHorizontal,
  Tv,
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

interface SidebarProps {
  onToggle?: (collapsed: boolean) => void;
  activePath?: string;
  collapsed?: boolean;
  onOpenMenu?: () => void;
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
  tv: Tv,
  clover: Clover,
  heart: Heart,
  compass: Compass,
  history: History,
  sliders: SlidersHorizontal,
};

const Sidebar = ({
  onToggle,
  activePath = '/',
  collapsed,
  onOpenMenu,
}: SidebarProps) => {
  const pathname = usePathname();
  const searchParams = useSearchParams();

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
          <Icon className='h-5 w-5' />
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

  return (
    <div className='hidden md:flex'>
      <aside
        data-sidebar
        data-testid='desktop-sidebar'
        data-collapsed={isCollapsed}
        className='ui-sidebar hidden md:flex'
      >
        <div className='flex h-full flex-col px-3 pb-4 pt-4'>
          <nav aria-label='主导航' className='ui-sidebar-nav space-y-0.5'>
            {renderNavItem(sidebarNavigationItems[0])}
          </nav>
          <nav
            aria-label='影片分类'
            className='ui-sidebar-nav ui-sidebar-catalog space-y-0.5'
          >
            {catalogNavigationItems.map(renderNavItem)}
          </nav>
          <nav
            aria-label='个人内容'
            className='ui-sidebar-nav ui-sidebar-personal space-y-0.5'
          >
            {personalNavigationItems.map(renderNavItem)}
          </nav>
          <div className='mt-auto border-t border-[rgb(var(--ui-border))] pt-3'>
            <button
              type='button'
              onClick={onOpenMenu}
              aria-label='设置'
              aria-haspopup='dialog'
              title={isCollapsed ? '设置' : undefined}
              className={`ui-nav-item w-full ${
                isCollapsed ? 'justify-center' : ''
              }`}
            >
              <Settings aria-hidden className='h-5 w-5 shrink-0' />
              {!isCollapsed && <span>设置</span>}
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
};

export default Sidebar;
