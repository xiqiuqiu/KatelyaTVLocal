'use client';

import { Moon, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';
import { useEffect, useState } from 'react';

import {
  applyThemeWithTransition,
  syncThemeColorMeta,
} from '@/lib/ui/preferences';

export function ThemeToggle() {
  const [mounted, setMounted] = useState(false);
  const { setTheme, resolvedTheme } = useTheme();

  useEffect(() => {
    setMounted(true);
    syncThemeColorMeta();
  }, [resolvedTheme]);

  if (!mounted) {
    return (
      <span
        aria-hidden
        className='ui-icon-button pointer-events-none invisible'
      />
    );
  }

  const toggleTheme = () => {
    const currentTheme = resolvedTheme || 'light';
    const targetTheme = currentTheme === 'dark' ? 'light' : 'dark';
    syncThemeColorMeta();
    applyThemeWithTransition(setTheme, targetTheme);
  };

  return (
    <button
      type='button'
      onClick={toggleTheme}
      className='ui-icon-button'
      aria-label={
        (resolvedTheme || 'light') === 'dark'
          ? '切换为浅色外观'
          : '切换为深色外观'
      }
    >
      {(resolvedTheme || 'light') === 'dark' ? (
        <Sun aria-hidden className='h-4 w-4' />
      ) : (
        <Moon aria-hidden className='h-4 w-4' />
      )}
    </button>
  );
}
