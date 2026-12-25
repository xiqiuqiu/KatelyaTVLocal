'use client';

import { useEffect, useState } from 'react';

import { getRuntimeCurrentUser } from '@/lib/auth';

export interface CurrentUserInfo {
  username?: string | null;
  role?: 'owner' | 'admin' | 'user';
}

export function useCurrentUser(): {
  user: CurrentUserInfo | null;
  storageType: string;
  isAdmin: boolean;
} {
  const [user, setUser] = useState<CurrentUserInfo | null>(() =>
    typeof window === 'undefined' ? null : getRuntimeCurrentUser()
  );
  const [storageType, setStorageType] = useState<string>(() =>
    typeof window === 'undefined'
      ? 'localstorage'
      : window.RUNTIME_CONFIG?.STORAGE_TYPE || 'localstorage'
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let active = true;

    const runtimeUser = getRuntimeCurrentUser();
    if (runtimeUser) {
      setUser(runtimeUser);
    }
    setStorageType(window.RUNTIME_CONFIG?.STORAGE_TYPE || 'localstorage');

    if (typeof fetch !== 'function') return;

    fetch('/api/session')
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (!active || !data?.authenticated) return;
        setUser(data.user);
      })
      .catch(() => {
        // Keep runtime fallback when offline or in tests without session mock.
      });

    return () => {
      active = false;
    };
  }, []);

  const isAdmin = user?.role === 'owner' || user?.role === 'admin';
  return { user, storageType, isAdmin };
}
