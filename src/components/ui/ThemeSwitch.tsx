'use client';

import { useTheme } from 'next-themes';
import { useEffect, useState } from 'react';

import {
  applyThemeWithTransition,
  syncThemeColorMeta,
} from '@/lib/ui/preferences';

import Switch from '@/components/ui/Switch';

/**
 * 深色外观开关：与顶栏 ThemeToggle 共用 next-themes 与主题过渡逻辑。
 */
export default function ThemeSwitch() {
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    syncThemeColorMeta();
  }, [resolvedTheme]);

  const isDark = mounted ? resolvedTheme === 'dark' : true;

  const handleChange = (next: boolean) => {
    const target = next ? 'dark' : 'light';
    syncThemeColorMeta();
    applyThemeWithTransition(setTheme, target);
  };

  return (
    <Switch checked={isDark} label='深色外观' onCheckedChange={handleChange} />
  );
}
