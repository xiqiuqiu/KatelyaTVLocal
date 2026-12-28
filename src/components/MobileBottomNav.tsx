'use client';

import { Compass, Home, Search, User } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import {
  isNavigationItemActive,
  primaryNavigationItems,
} from '@/lib/ui/navigation';

interface MobileBottomNavProps {
  activePath?: string;
}

const icons: Record<string, typeof Home> = {
  home: Home,
  discover: Compass,
  search: Search,
};

export default function MobileBottomNav({ activePath }: MobileBottomNavProps) {
  const pathname = usePathname();
  const currentActive = activePath ?? pathname;
  const personalActive =
    isNavigationItemActive(currentActive, '/?tab=favorites') ||
    ['/history', '/settings', '/admin'].includes(pathname) ||
    ['/history', '/settings', '/admin'].includes(currentActive);
  const itemClass =
    'flex min-h-14 w-full flex-col items-center justify-center gap-1 rounded-ui-sm text-[11px] font-medium transition-colors';

  return (
    <nav aria-label='手机导航' className='ui-mobile-nav md:hidden'>
      <ul className='grid grid-cols-4 px-2'>
        {primaryNavigationItems.map((item) => {
          const Icon = icons[item.key];
          const active =
            isNavigationItemActive(currentActive, item.href) ||
            (item.key === 'discover' &&
              (currentActive.startsWith('/douban') ||
                currentActive.startsWith('/discover')));
          return (
            <li key={item.key}>
              <Link
                href={item.href}
                data-active={active}
                aria-current={active ? 'page' : undefined}
                className={itemClass}
              >
                <Icon
                  aria-hidden='true'
                  className='h-5 w-5'
                  strokeWidth={active ? 2.2 : 1.75}
                />
                <span>{item.label}</span>
              </Link>
            </li>
          );
        })}
        <li>
          <Link
            href='/settings'
            data-active={personalActive}
            aria-current={personalActive ? 'page' : undefined}
            className={itemClass}
          >
            <User
              aria-hidden='true'
              className='h-5 w-5'
              strokeWidth={personalActive ? 2.2 : 1.75}
            />
            <span>我的</span>
          </Link>
        </li>
      </ul>
    </nav>
  );
}
