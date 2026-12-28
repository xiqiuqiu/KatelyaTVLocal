'use client';

import {
  Heart,
  History,
  KeyRound,
  LogOut,
  Moon,
  Shield,
  Tv,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';

import {
  buildTvModeHref,
  isTvMode,
  writeTvModePreferenceCookie,
} from '@/lib/tv-interaction';
import {
  playbackPreferences,
  readBooleanPreference,
  writeBooleanPreference,
} from '@/lib/ui/preferences';
import { useCurrentUser } from '@/lib/ui/use-current-user';

import PageLayout from '@/components/PageLayout';
import PageHeader from '@/components/ui/PageHeader';
import SettingsRow from '@/components/ui/SettingsRow';
import Switch from '@/components/ui/Switch';
import ThemeSwitch from '@/components/ui/ThemeSwitch';

export const runtime = 'edge';

const inputClassName =
  'w-full rounded-ui-sm min-h-11 border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-bg))] px-3 py-2 text-sm text-[rgb(var(--ui-text))] transition-colors placeholder:text-[rgb(var(--ui-text-muted))] focus:border-[rgb(var(--ui-accent))] focus:outline-none disabled:cursor-not-allowed disabled:opacity-55';

function getRoleText(role?: string): string {
  switch (role) {
    case 'owner':
      return '站长';
    case 'admin':
      return '管理员';
    case 'user':
      return '普通用户';
    default:
      return '';
  }
}

function SettingsPageContent() {
  const searchParams = useSearchParams();
  const tvMode = isTvMode(searchParams);
  const modeHref = tvMode ? '/settings?tv=1' : '/settings';
  const { user, storageType, isAdmin } = useCurrentUser();

  const [preferenceValues, setPreferenceValues] = useState<
    Record<string, boolean>
  >(() =>
    Object.fromEntries(
      playbackPreferences.map((definition) => [
        definition.id,
        readBooleanPreference(definition),
      ])
    )
  );

  const [isChangePasswordOpen, setIsChangePasswordOpen] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [editingPassword, setEditingPassword] = useState<string | null>(null);
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [passwordError, setPasswordError] = useState('');

  const togglePreference = (definitionId: string) => {
    const definition = playbackPreferences.find(
      (item) => item.id === definitionId
    );
    if (!definition) return;
    const next = !preferenceValues[definitionId];
    setPreferenceValues((current) => ({ ...current, [definitionId]: next }));
    writeBooleanPreference(definition, next);
  };

  const handleCloseChangePassword = useCallback(() => {
    setIsChangePasswordOpen(false);
    setNewPassword('');
    setConfirmPassword('');
    setPasswordError('');
    setEditingPassword(null);
  }, []);

  useEffect(() => {
    if (!isChangePasswordOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      handleCloseChangePassword();
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isChangePasswordOpen, handleCloseChangePassword]);

  const handleLogout = async () => {
    try {
      await fetch('/api/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
    } catch {
      // Redirect even if network call fails.
    }
    window.location.href = '/';
  };

  const handleSubmitChangePassword = async () => {
    setPasswordError('');
    if (!newPassword) {
      setPasswordError('新密码不得为空');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('两次输入的密码不一致');
      return;
    }

    setPasswordLoading(true);
    try {
      const response = await fetch('/api/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setPasswordError(data.error || '修改密码失败');
        return;
      }
      setIsChangePasswordOpen(false);
      await handleLogout();
    } catch {
      setPasswordError('网络错误，请稍后重试');
    } finally {
      setPasswordLoading(false);
    }
  };

  const handlePasswordKeyDown = (
    event: React.KeyboardEvent<HTMLInputElement>,
    field: 'new' | 'confirm'
  ) => {
    if (!tvMode) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (['Escape', 'BrowserBack'].includes(event.key) || event.keyCode === 4) {
      event.preventDefault();
      event.stopPropagation();
      if (editingPassword) {
        setEditingPassword(null);
      } else {
        handleCloseChangePassword();
      }
      return;
    }
    if (event.key === 'ArrowDown' && editingPassword) {
      event.preventDefault();
      setEditingPassword(null);
      document
        .getElementById(
          field === 'new'
            ? 'settings-confirm-password'
            : 'settings-password-cancel'
        )
        ?.focus();
    }
  };

  const displayName = user?.username || '未登录';
  const roleLabel = getRoleText(user?.role);
  const showChangePassword =
    user?.role !== 'owner' && storageType !== 'localstorage';

  return (
    <PageLayout activePath='/settings' tvMode={tvMode} modeHref={modeHref}>
      <div className='ui-settings-page'>
        <PageHeader title='设置' className='mb-6' />

        <div className='ui-settings-sections'>
          <section
            aria-labelledby='settings-device-title'
            className='ui-settings-group'
          >
            <h2 id='settings-device-title' className='ui-settings-title'>
              外观与设备
            </h2>
            <SettingsRow
              icon={Moon}
              title='深色外观'
              control={<ThemeSwitch />}
            />
            <Link
              href={buildTvModeHref('/settings', !tvMode)}
              aria-label={tvMode ? '退出电视模式' : '进入电视模式'}
              title='放大字号并强化遥控器焦点，切换后将在全站保持生效'
              className='ui-settings-row ui-settings-row-action'
              onClick={() => writeTvModePreferenceCookie(!tvMode)}
            >
              <span className='ui-settings-row-icon' aria-hidden='true'>
                <Tv className='h-4 w-4' />
              </span>
              <span className='ui-settings-row-copy'>
                <span className='ui-settings-row-title'>电视模式</span>
              </span>
              <span className='ui-settings-row-control'>
                <span className='ui-switch' data-checked={tvMode}>
                  <span className='ui-switch-knob' aria-hidden='true' />
                </span>
              </span>
            </Link>
          </section>

          <section
            aria-labelledby='settings-preferences-title'
            className='ui-settings-group'
          >
            <h2 id='settings-preferences-title' className='ui-settings-title'>
              观看与偏好
            </h2>
            {!tvMode && (
              <>
                <SettingsRow
                  className='ui-settings-mobile-only md:hidden'
                  href='/?tab=favorites'
                  icon={Heart}
                  title='收藏夹'
                />
                <SettingsRow
                  className='ui-settings-mobile-only md:hidden'
                  href='/history'
                  icon={History}
                  title='播放历史'
                />
              </>
            )}
            {playbackPreferences.map((definition) => (
              <SettingsRow
                key={definition.id}
                title={definition.label}
                description={definition.description}
                control={
                  <Switch
                    checked={Boolean(preferenceValues[definition.id])}
                    label={definition.label}
                    onCheckedChange={() => togglePreference(definition.id)}
                  />
                }
              />
            ))}
          </section>

          <section
            aria-labelledby='settings-account-title'
            className='ui-settings-group'
          >
            <h2 id='settings-account-title' className='ui-settings-title'>
              账号与安全
            </h2>
            <div className='ui-settings-user-card'>
              <span className='ui-settings-avatar' aria-hidden='true'>
                {displayName.slice(0, 1).toUpperCase()}
              </span>
              <div className='ui-settings-user-meta'>
                <div className='ui-settings-user-line'>
                  <span className='ui-settings-username'>{displayName}</span>
                  {roleLabel && (
                    <span className='text-xs text-[rgb(var(--ui-text-muted))]'>
                      {roleLabel}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {showChangePassword &&
              (!isChangePasswordOpen ? (
                <SettingsRow
                  icon={KeyRound}
                  title='修改密码'
                  onClick={() => {
                    setIsChangePasswordOpen(true);
                    setNewPassword('');
                    setConfirmPassword('');
                    setPasswordError('');
                    setEditingPassword(null);
                  }}
                />
              ) : (
                <div
                  role='region'
                  aria-label='修改密码'
                  className='my-3 space-y-4 rounded-ui-md border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] p-4'
                >
                  <div className='flex items-center justify-between gap-2'>
                    <h3 className='text-sm font-medium text-[rgb(var(--ui-text))]'>
                      修改密码
                    </h3>
                    <button
                      type='button'
                      onClick={handleCloseChangePassword}
                      className='ui-icon-button'
                      aria-label='关闭修改密码'
                    >
                      <X aria-hidden className='h-4 w-4' />
                    </button>
                  </div>
                  <div className='space-y-3'>
                    <div>
                      <label
                        htmlFor='settings-new-password'
                        className='mb-1.5 block text-sm font-medium text-[rgb(var(--ui-text))]'
                      >
                        新密码
                      </label>
                      <input
                        id='settings-new-password'
                        type='password'
                        data-tv-input={tvMode ? '' : undefined}
                        readOnly={tvMode && editingPassword !== 'new'}
                        onClick={() => setEditingPassword('new')}
                        onBlur={() => setEditingPassword(null)}
                        onKeyDown={(e) => handlePasswordKeyDown(e, 'new')}
                        className={inputClassName}
                        placeholder='输入新密码'
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        disabled={passwordLoading}
                      />
                    </div>
                    <div>
                      <label
                        htmlFor='settings-confirm-password'
                        className='mb-1.5 block text-sm font-medium text-[rgb(var(--ui-text))]'
                      >
                        确认新密码
                      </label>
                      <input
                        id='settings-confirm-password'
                        type='password'
                        data-tv-input={tvMode ? '' : undefined}
                        readOnly={tvMode && editingPassword !== 'confirm'}
                        onClick={() => setEditingPassword('confirm')}
                        onBlur={() => setEditingPassword(null)}
                        onKeyDown={(e) => handlePasswordKeyDown(e, 'confirm')}
                        className={inputClassName}
                        placeholder='再次输入新密码'
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        disabled={passwordLoading}
                      />
                    </div>
                    {passwordError && (
                      <div
                        role='alert'
                        className='rounded-ui-sm border border-[rgb(var(--ui-critical)/0.3)] bg-[rgb(var(--ui-critical)/0.12)] p-3 text-sm text-[rgb(var(--ui-critical))]'
                      >
                        {passwordError}
                      </div>
                    )}
                  </div>
                  <div className='flex justify-end gap-3 pt-1'>
                    <button
                      id='settings-password-cancel'
                      type='button'
                      onClick={handleCloseChangePassword}
                      className='ui-secondary-button'
                      disabled={passwordLoading}
                    >
                      取消
                    </button>
                    <button
                      type='button'
                      onClick={handleSubmitChangePassword}
                      className='ui-primary-button'
                      disabled={
                        passwordLoading || !newPassword || !confirmPassword
                      }
                    >
                      {passwordLoading ? '修改中…' : '修改密码'}
                    </button>
                  </div>
                </div>
              ))}

            {isAdmin && (
              <SettingsRow
                href={tvMode ? buildTvModeHref('/admin', true) : '/admin'}
                icon={Shield}
                title='站点管理'
              />
            )}

            <div className='ui-settings-danger'>
              <button
                onClick={handleLogout}
                className='ui-settings-logout'
                type='button'
              >
                <LogOut aria-hidden className='h-4 w-4' />
                <span>退出登录</span>
              </button>
            </div>
          </section>
        </div>
      </div>
    </PageLayout>
  );
}

export default function SettingsPage() {
  return (
    <Suspense>
      <SettingsPageContent />
    </Suspense>
  );
}
