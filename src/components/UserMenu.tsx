/* eslint-disable no-console,@typescript-eslint/no-explicit-any */

'use client';

import {
  Heart,
  History,
  KeyRound,
  LogOut,
  Moon,
  Palette,
  Shield,
  Tv,
  User,
  X,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { getRuntimeCurrentUser } from '@/lib/auth';
import {
  buildTvModeHref,
  writeTvModePreferenceCookie,
} from '@/lib/tv-interaction';
import {
  playbackPreferences,
  readBooleanPreference,
  writeBooleanPreference,
} from '@/lib/ui/preferences';
import {
  isTvModeSupportedRoute,
  managementSettingsGroups,
} from '@/lib/ui/settings';

import SettingsRow from '@/components/ui/SettingsRow';
import Switch from '@/components/ui/Switch';
import ThemeSwitch from '@/components/ui/ThemeSwitch';
import useTvBrowseNavigation from '@/components/useTvBrowseNavigation';

const AdminSettings = dynamic(
  () =>
    import('@/components/admin/AdminSettings.js').then(
      (module) => module.AdminSettings
    ),
  {
    ssr: false,
    loading: () => <p role='status'>正在加载管理配置…</p>,
  }
);
type ManagementGroupId = (typeof managementSettingsGroups)[number]['id'];
type ManagementSection =
  (typeof managementSettingsGroups)[number]['items'][number]['id'];

interface AuthInfo {
  username?: string | null;
  role?: 'owner' | 'admin' | 'user';
}

const personalSettingsCategories = [
  { id: 'device', label: '外观与设备', icon: Palette },
  { id: 'library', label: '观看与收藏', icon: History },
  { id: 'account', label: '账号与安全', icon: User },
] as const;

type PersonalSettingsCategory =
  (typeof personalSettingsCategories)[number]['id'];

const iconButtonClassName = 'ui-icon-button';

const menuItemClassName =
  'flex min-h-11 w-full items-center gap-3 rounded-ui-sm px-3 py-3 text-left text-base font-medium text-[rgb(var(--ui-text-muted))] transition-colors hover:bg-[rgb(var(--ui-surface-strong))] hover:text-[rgb(var(--ui-text))]';

const inputClassName =
  'w-full rounded-ui-sm min-h-11 border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface-strong))] px-3 py-2 text-base text-[rgb(var(--ui-text))] transition-colors placeholder:text-[rgb(var(--ui-text-muted))] focus:border-[rgb(var(--ui-accent))] focus:outline-none focus:ring-2 focus:ring-[rgb(var(--ui-accent)/0.34)] disabled:cursor-not-allowed disabled:opacity-55';

interface UserMenuProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  tvMode?: boolean;
  modeHref?: string;
}

function isPersonalSettingsCategory(
  value: string | null
): value is PersonalSettingsCategory {
  return personalSettingsCategories.some((item) => item.id === value);
}

function isManagementGroupId(value: string | null): value is ManagementGroupId {
  return managementSettingsGroups.some((group) => group.id === value);
}

function UserMenuPanel({ session }: { session: UserMenuSession }) {
  const panelRef = useRef<HTMLDivElement>(null);
  useTvBrowseNavigation(
    panelRef,
    session.tvMode && session.pathname === '/play',
    '/settings',
    true
  );
  const [dashboardExpanded, setDashboardExpanded] = useState(false);
  const expandButton = useRef<HTMLButtonElement | null>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (dashboardExpanded) backButton.current?.focus();
    else if (expandButton.current) {
      expandButton.current.focus();
      expandButton.current = null;
    }
  }, [dashboardExpanded]);
  const [category, setCategory] = useState<string>(() => {
    if (session.initialManagementGroup || session.initialManagementSection) {
      return 'management';
    }
    return session.initialPersonalCategory || 'device';
  });
  const [managementGroup, setManagementGroup] = useState<ManagementGroupId>(
    session.initialManagementGroup ||
      managementSettingsGroups.find((group) =>
        group.items.some((item) => item.id === session.initialManagementSection)
      )?.id ||
      'content'
  );
  const [managementMounted, setManagementMounted] = useState(
    Boolean(session.initialManagementGroup || session.initialManagementSection)
  );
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

  const togglePreference = (definitionId: string) => {
    const definition = playbackPreferences.find(
      (item) => item.id === definitionId
    );
    if (!definition) return;
    const next = !preferenceValues[definitionId];
    setPreferenceValues((current) => ({ ...current, [definitionId]: next }));
    writeBooleanPreference(definition, next);
  };

  useEffect(() => {
    if (!session.initialPersonalCategory) return;
    setDashboardExpanded(false);
    setCategory(session.initialPersonalCategory);
  }, [session.initialPersonalCategory]);

  useEffect(() => {
    if (!session.initialManagementGroup && !session.initialManagementSection) {
      return;
    }
    setDashboardExpanded(false);
    setCategory('management');
    setManagementMounted(true);
    setManagementGroup(
      session.initialManagementGroup ||
        managementSettingsGroups.find((group) =>
          group.items.some(
            (item) => item.id === session.initialManagementSection
          )
        )?.id ||
        'content'
    );
  }, [session.initialManagementGroup, session.initialManagementSection]);

  const selectCategory = (value: string) => {
    const group = managementSettingsGroups.find((item) => item.id === value);
    if (group && session.showAdminPanel) {
      setCategory('management');
      setManagementGroup(group.id);
      setManagementMounted(true);
      session.syncSettingsUrl(group.id);
    } else if (isPersonalSettingsCategory(value)) {
      setCategory(value);
      session.syncSettingsUrl(value);
    }
    panelRef.current
      ?.querySelector('.ui-settings-content')
      ?.scrollTo?.({ top: 0 });
  };

  const displayName = session.authInfo?.username || '未登录';
  const role = session.authInfo?.role;

  return (
    <>
      {/* 背景遮罩 - 普通菜单无需模糊 */}
      <button
        type='button'
        aria-label='关闭菜单'
        tabIndex={-1}
        className='fixed inset-0 z-[1000] bg-black/50'
        onClick={session.handleCloseMenu}
      />

      {/* 菜单面板 */}
      <div
        ref={panelRef}
        role='dialog'
        aria-modal='true'
        aria-label={dashboardExpanded ? '播放质量看板' : '设置与账号'}
        data-dashboard-expanded={dashboardExpanded || undefined}
        aria-hidden={!session.isOpen}
        data-tv-mode={session.tvMode}
        data-management={category === 'management' || undefined}
        data-tv-browse={session.tvMode}
        data-open={session.isMenuVisible ? 'true' : 'false'}
        className='ui-user-menu-panel z-[1001] rounded-ui-lg border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] p-0 text-[rgb(var(--ui-text))] shadow-ui-strong transition-opacity duration-[180ms] data-[open=false]:pointer-events-none data-[open=false]:opacity-0 data-[open=true]:opacity-100'
        onKeyDown={(event) => {
          if (dashboardExpanded && event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setDashboardExpanded(false);
            return;
          }
          if (
            session.tvMode &&
            session.isChangePasswordOpen &&
            event.target instanceof HTMLInputElement &&
            (event.target.id === 'user-menu-new-password' ||
              event.target.id === 'user-menu-confirm-password')
          ) {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (
              ['Escape', 'BrowserBack'].includes(event.key) ||
              event.keyCode === 4
            ) {
              event.preventDefault();
              event.stopPropagation();
              if (session.editingPassword) {
                session.setEditingPassword(null);
              } else {
                session.handleCloseChangePassword();
              }
              return;
            }
            if (event.key === 'ArrowDown' && session.editingPassword) {
              event.preventDefault();
              session.setEditingPassword(null);
              document
                .getElementById(
                  event.target.id === 'user-menu-new-password'
                    ? 'user-menu-confirm-password'
                    : 'user-menu-password-cancel'
                )
                ?.focus();
              return;
            }
          }
          if (event.key !== 'Tab') return;
          const controls = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>(
              'button:not(:disabled), a[href], input:not(:disabled):not([type=hidden]), textarea:not(:disabled), select:not(:disabled), summary'
            )
          ).filter(
            (control) =>
              control.tabIndex !== -1 &&
              !control.closest('[hidden], [inert], [aria-hidden="true"]')
          );
          const first = controls[0];
          const last = controls[controls.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
      >
        <div className='ui-settings-header flex shrink-0 items-center justify-between gap-4'>
          <h2 className='text-lg font-semibold'>
            {dashboardExpanded ? '播放质量看板' : '设置与账号'}
          </h2>
          <button
            type='button'
            autoFocus
            data-tv-back
            ref={backButton}
            aria-label={dashboardExpanded ? '收起看板' : '关闭设置与账号'}
            className={
              dashboardExpanded
                ? 'ui-secondary-button ui-admin-compact'
                : 'ui-icon-button'
            }
            onClick={
              dashboardExpanded
                ? () => setDashboardExpanded(false)
                : session.handleCloseMenu
            }
          >
            {dashboardExpanded ? (
              '收起看板'
            ) : (
              <X aria-hidden className='h-5 w-5' />
            )}
          </button>
        </div>
        <label className='ui-settings-mobile-nav'>
          设置分类
          <select
            value={category === 'management' ? managementGroup : category}
            onChange={(event) => selectCategory(event.target.value)}
          >
            <optgroup label='个人设置'>
              {personalSettingsCategories.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </optgroup>
            {session.showAdminPanel && (
              <optgroup label='站点管理'>
                {managementSettingsGroups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.label}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        <div className='ui-settings-layout grid min-h-0'>
          <nav aria-label='设置分类' className='ui-settings-nav'>
            <div
              className='ui-settings-nav-group'
              role='group'
              aria-label='个人设置'
            >
              <p className='ui-settings-nav-label'>个人设置</p>
              {personalSettingsCategories.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type='button'
                  aria-pressed={category === id}
                  aria-controls={`user-settings-${id}`}
                  data-active={category === id || undefined}
                  className={menuItemClassName}
                  onClick={() => selectCategory(id)}
                >
                  <Icon aria-hidden className='h-5 w-5 shrink-0' />
                  {label}
                </button>
              ))}
            </div>
            {session.showAdminPanel && (
              <div
                className='ui-settings-nav-group'
                role='group'
                aria-label='站点管理分类'
              >
                <p className='ui-settings-nav-label'>站点管理</p>
                {managementSettingsGroups.map((group) => (
                  <button
                    key={group.id}
                    type='button'
                    aria-pressed={
                      category === 'management' && managementGroup === group.id
                    }
                    aria-controls='user-settings-management'
                    data-active={
                      (category === 'management' &&
                        managementGroup === group.id) ||
                      undefined
                    }
                    className={menuItemClassName}
                    onClick={() => selectCategory(group.id)}
                  >
                    <Shield aria-hidden className='h-5 w-5 shrink-0' />
                    {group.label}
                  </button>
                ))}
              </div>
            )}
          </nav>
          <div className='ui-settings-content min-h-0 min-w-0 overflow-y-auto'>
            <section
              id='user-settings-library'
              hidden={category !== 'library'}
              aria-labelledby='user-settings-library-title'
              className='ui-settings-group scroll-mt-4'
            >
              <h3
                id='user-settings-library-title'
                className='ui-settings-title'
              >
                观看与收藏
              </h3>
              <SettingsRow
                href={
                  session.tvMode
                    ? buildTvModeHref('/?tab=favorites', true)
                    : '/?tab=favorites'
                }
                icon={Heart}
                title='收藏夹'
                onClick={session.handleCloseMenu}
              />
              <SettingsRow
                href={
                  session.tvMode
                    ? buildTvModeHref('/history', true)
                    : '/history'
                }
                icon={History}
                title='播放历史'
                onClick={session.handleCloseMenu}
              />
              <p className='ui-settings-subtitle'>播放与搜索偏好</p>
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
              id='user-settings-device'
              hidden={category !== 'device'}
              aria-labelledby='user-settings-device-title'
              className='ui-settings-group'
            >
              <h3 id='user-settings-device-title' className='ui-settings-title'>
                外观与设备
              </h3>
              <SettingsRow
                icon={Moon}
                title='深色外观'
                control={<ThemeSwitch />}
              />
              <Link
                href={buildTvModeHref(
                  isTvModeSupportedRoute(session.pathname)
                    ? session.modeTarget
                    : '/',
                  !session.tvMode
                )}
                aria-label={session.tvMode ? '退出电视模式' : '进入电视模式'}
                title='放大字号并强化遥控器焦点，适合客厅大屏；切换后将在全站保持生效'
                className='ui-settings-row ui-settings-row-action'
                onClick={() => {
                  writeTvModePreferenceCookie(!session.tvMode);
                  session.handleCloseMenu();
                }}
              >
                <span className='ui-settings-row-icon' aria-hidden='true'>
                  <Tv className='h-4 w-4' />
                </span>
                <span className='ui-settings-row-copy'>
                  <span className='ui-settings-row-title'>电视模式</span>
                </span>
                <span className='ui-settings-row-control'>
                  <span className='ui-switch' data-checked={session.tvMode}>
                    <span className='ui-switch-knob' aria-hidden='true' />
                  </span>
                </span>
              </Link>
            </section>

            <section
              id='user-settings-account'
              hidden={category !== 'account'}
              aria-labelledby='user-settings-account-title'
              className='ui-settings-group'
            >
              <h3
                id='user-settings-account-title'
                className='ui-settings-title'
              >
                账号与安全
              </h3>
              <div className='ui-settings-user-card'>
                <span className='ui-settings-avatar' aria-hidden='true'>
                  {displayName.slice(0, 1).toUpperCase()}
                </span>
                <div className='ui-settings-user-meta'>
                  <div className='ui-settings-user-line'>
                    <span className='ui-settings-username'>{displayName}</span>
                    {role && (
                      <span
                        className={
                          role === 'user'
                            ? 'text-xs text-[rgb(var(--ui-text-muted))]'
                            : 'ui-settings-role-chip'
                        }
                      >
                        {session.getRoleText(role)}
                      </span>
                    )}
                  </div>
                  {session.showAdminPanel && (
                    <p className='ui-settings-user-note'>
                      数据存储：
                      {session.storageType === 'localstorage'
                        ? '本地浏览器'
                        : session.storageType}
                    </p>
                  )}
                </div>
              </div>
              {session.showChangePassword &&
                (!session.isChangePasswordOpen ? (
                  <SettingsRow
                    icon={KeyRound}
                    title='修改密码'
                    onClick={session.handleChangePassword}
                  />
                ) : (
                  <div
                    role='region'
                    aria-label='修改密码'
                    className='space-y-4 rounded-ui-md border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-bg))] p-4'
                  >
                    <div className='flex items-center justify-between gap-2'>
                      <h4 className='text-sm font-semibold text-[rgb(var(--ui-text))]'>
                        修改密码
                      </h4>
                      <button
                        type='button'
                        onClick={session.handleCloseChangePassword}
                        className='ui-icon-button'
                        aria-label='关闭修改密码'
                      >
                        <X aria-hidden className='h-4 w-4' />
                      </button>
                    </div>
                    <div className='space-y-3'>
                      <div>
                        <label
                          htmlFor='user-menu-new-password'
                          className='mb-1.5 block text-sm font-medium text-[rgb(var(--ui-text))]'
                        >
                          新密码
                        </label>
                        <input
                          id='user-menu-new-password'
                          type='password'
                          data-tv-input={session.tvMode ? '' : undefined}
                          readOnly={
                            session.tvMode && session.editingPassword !== 'new'
                          }
                          onClick={() => session.setEditingPassword('new')}
                          onBlur={() => session.setEditingPassword(null)}
                          className={inputClassName}
                          placeholder='请输入新密码'
                          value={session.newPassword}
                          onChange={(e) =>
                            session.setNewPassword(e.target.value)
                          }
                          disabled={session.passwordLoading}
                        />
                      </div>
                      <div>
                        <label
                          htmlFor='user-menu-confirm-password'
                          className='mb-1.5 block text-sm font-medium text-[rgb(var(--ui-text))]'
                        >
                          确认密码
                        </label>
                        <input
                          id='user-menu-confirm-password'
                          type='password'
                          data-tv-input={session.tvMode ? '' : undefined}
                          readOnly={
                            session.tvMode &&
                            session.editingPassword !== 'confirm'
                          }
                          onClick={() => session.setEditingPassword('confirm')}
                          onBlur={() => session.setEditingPassword(null)}
                          className={inputClassName}
                          placeholder='请再次输入新密码'
                          value={session.confirmPassword}
                          onChange={(e) =>
                            session.setConfirmPassword(e.target.value)
                          }
                          disabled={session.passwordLoading}
                        />
                      </div>
                      {session.passwordError && (
                        <div
                          role='alert'
                          className='rounded-ui-sm bg-[rgb(var(--ui-critical)/0.12)] p-3 text-sm text-[rgb(var(--ui-critical))]'
                        >
                          {session.passwordError}
                        </div>
                      )}
                    </div>
                    <div className='flex gap-3 pt-1'>
                      <button
                        id='user-menu-password-cancel'
                        type='button'
                        onClick={session.handleCloseChangePassword}
                        className='ui-secondary-button flex-1'
                        disabled={session.passwordLoading}
                      >
                        取消
                      </button>
                      <button
                        type='button'
                        onClick={session.handleSubmitChangePassword}
                        className='ui-primary-button flex-1'
                        disabled={
                          session.passwordLoading ||
                          !session.newPassword ||
                          !session.confirmPassword
                        }
                      >
                        {session.passwordLoading ? '修改中...' : '确认修改'}
                      </button>
                    </div>
                    <p className='text-xs text-[rgb(var(--ui-text-muted))]'>
                      修改密码后需要重新登录
                    </p>
                  </div>
                ))}
              <div className='ui-settings-danger'>
                <button
                  onClick={session.handleLogout}
                  className='ui-settings-logout'
                  type='button'
                >
                  <LogOut aria-hidden className='h-4 w-4' />
                  <span>退出登录</span>
                </button>
              </div>
            </section>

            {session.showAdminPanel && (
              <section
                id='user-settings-management'
                hidden={category !== 'management'}
                aria-labelledby='user-settings-management-title'
                className='ui-settings-group'
              >
                <span id='user-settings-management-title' className='sr-only'>
                  站点管理
                </span>
                {(managementMounted || category === 'management') && (
                  <AdminSettings
                    onExpandDashboard={(button) => {
                      expandButton.current = button;
                      setDashboardExpanded(true);
                    }}
                    groupId={managementGroup}
                    initialSection={
                      session.initialManagementSection || undefined
                    }
                    tvMode={session.tvMode}
                  />
                )}
              </section>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

type UserMenuSession = {
  initialPersonalCategory: PersonalSettingsCategory | null;
  initialManagementGroup: ManagementGroupId | null;
  initialManagementSection: ManagementSection | null;
  editingPassword: string | null;
  setEditingPassword: (value: string | null) => void;
  authInfo: any;
  confirmPassword: any;
  getRoleText: any;
  handleChangePassword: any;
  handleCloseChangePassword: any;
  handleCloseMenu: any;
  handleLogout: any;
  handleMenuClick: any;
  handleSubmitChangePassword: any;
  isChangePasswordOpen: any;
  isMenuMounted: any;
  isMenuVisible: any;
  isOpen: any;
  modeTarget: any;
  mounted: any;
  newPassword: any;
  open: any;
  passwordError: any;
  passwordLoading: any;
  pathname: any;
  router: any;
  setConfirmPassword: any;
  setNewPassword: any;
  showAdminPanel: any;
  showChangePassword: any;
  storageType: any;
  syncSettingsUrl: (section: string) => void;
  tvMode: any;
};

const UserMenuContent = ({
  open,
  onOpenChange,
  tvMode = false,
  modeHref,
}: UserMenuProps) => {
  const router = useRouter();
  const pathname = usePathname();
  const requestedSettings = useSearchParams().get('settings');
  const requestedPersonalCategory = isPersonalSettingsCategory(
    requestedSettings
  )
    ? requestedSettings
    : null;
  const requestedManagementGroup = isManagementGroupId(requestedSettings)
    ? requestedSettings
    : null;
  const requestedManagementSection =
    managementSettingsGroups
      .flatMap((group) => [...group.items])
      .find((item) => item.id === requestedSettings)?.id || null;
  const [initialPersonalCategory, setInitialPersonalCategory] =
    useState<PersonalSettingsCategory | null>(requestedPersonalCategory);
  const [initialManagementGroup, setInitialManagementGroup] =
    useState<ManagementGroupId | null>(null);
  const [initialManagementSection, setInitialManagementSection] =
    useState<ManagementSection | null>(null);
  const hasSyncedSettingsUrlRef = useRef(false);
  const modeTarget =
    modeHref ||
    (typeof window === 'undefined'
      ? pathname
      : `${window.location.pathname}${window.location.search}`);
  const [localOpen, setLocalOpen] = useState(false);
  const isOpen = open ?? localOpen;
  const openerRef = useRef<HTMLElement | null>(null);
  const setIsOpen = useCallback(
    (value: boolean) => {
      setLocalOpen(value);
      onOpenChange?.(value);
    },
    [onOpenChange]
  );
  const [isMenuMounted, setIsMenuMounted] = useState(false);
  const [isMenuVisible, setIsMenuVisible] = useState(false);
  const [isChangePasswordOpen, setIsChangePasswordOpen] = useState(false);
  const [authInfo, setAuthInfo] = useState<AuthInfo | null>(null);
  const [storageType, setStorageType] = useState<string>('localstorage');
  const [mounted, setMounted] = useState(false);

  // 修改密码相关状态
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [editingPassword, setEditingPassword] = useState<string | null>(null);
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [passwordError, setPasswordError] = useState('');

  // 确保组件已挂载
  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    setIsOpen(false);
  }, [pathname, setIsOpen]);

  useEffect(() => {
    if (isOpen) {
      openerRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setIsMenuMounted(true);
      const frame = requestAnimationFrame(() => setIsMenuVisible(true));
      return () => cancelAnimationFrame(frame);
    }

    setIsMenuVisible(false);
    const timer = window.setTimeout(() => {
      setIsMenuMounted(false);
      if (openerRef.current?.isConnected) openerRef.current.focus();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [isOpen]);

  // 获取认证信息和存储类型
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const auth = getRuntimeCurrentUser();
    setAuthInfo(auth);

    const type = (window as any).RUNTIME_CONFIG?.STORAGE_TYPE || 'localstorage';
    setStorageType(type);

    fetch('/api/session')
      .then((response) => response.json())
      .then((data) => {
        if (data?.authenticated) {
          setAuthInfo(data.user);
        }
      })
      .catch(() => {
        // keep runtime fallback
      });
  }, []);

  const syncSettingsUrl = useCallback(
    (section: string) => {
      if (typeof window === 'undefined') return;
      const url = new URL(window.location.href);
      if (url.searchParams.get('settings') === section) return;
      url.searchParams.set('settings', section);
      hasSyncedSettingsUrlRef.current = true;
      router.replace(`${url.pathname}${url.search}${url.hash}`, {
        scroll: false,
      });
    },
    [router]
  );

  const handleMenuClick = () => {
    setIsOpen(!isOpen);
  };

  const handleCloseChangePassword = useCallback(() => {
    setIsChangePasswordOpen(false);
    setNewPassword('');
    setConfirmPassword('');
    setPasswordError('');
    setEditingPassword(null);
  }, []);

  const handleCloseMenu = useCallback(() => {
    setIsOpen(false);
    handleCloseChangePassword();
    if (
      typeof window !== 'undefined' &&
      (requestedSettings || hasSyncedSettingsUrlRef.current)
    ) {
      const url = new URL(window.location.href);
      url.searchParams.delete('settings');
      hasSyncedSettingsUrlRef.current = false;
      router.replace(`${url.pathname}${url.search}${url.hash}`, {
        scroll: false,
      });
    }
  }, [setIsOpen, handleCloseChangePassword, requestedSettings, router]);

  const handleLogout = async () => {
    try {
      await fetch('/api/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
    } catch (error) {
      console.error('注销请求失败:', error);
    }
    window.location.href = '/';
  };

  const handleChangePassword = () => {
    setIsChangePasswordOpen(true);
    setNewPassword('');
    setConfirmPassword('');
    setPasswordError('');
    setEditingPassword(null);
  };

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handleEscape = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        document.querySelector('.swal2-container')
      ) {
        return;
      }

      if (isChangePasswordOpen) {
        handleCloseChangePassword();
      } else {
        handleCloseMenu();
      }
    };

    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [
    isOpen,
    isChangePasswordOpen,
    handleCloseChangePassword,
    handleCloseMenu,
  ]);

  const handleSubmitChangePassword = async () => {
    setPasswordError('');

    // 验证密码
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
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          newPassword,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        setPasswordError(data.error || '修改密码失败');
        return;
      }

      // 修改成功，关闭面板并登出
      setIsChangePasswordOpen(false);
      await handleLogout();
    } catch (error) {
      setPasswordError('网络错误，请稍后重试');
    } finally {
      setPasswordLoading(false);
    }
  };

  // 检查是否显示管理面板按钮
  const showAdminPanel =
    authInfo?.role === 'owner' || authInfo?.role === 'admin';

  useEffect(() => {
    if (requestedPersonalCategory) {
      setInitialPersonalCategory(requestedPersonalCategory);
      setIsOpen(true);
      return;
    }
    if (!showAdminPanel) return;
    if (requestedManagementGroup) {
      setInitialManagementGroup(requestedManagementGroup);
      setIsOpen(true);
    } else if (requestedManagementSection) {
      setInitialManagementSection(requestedManagementSection);
      setIsOpen(true);
    }
  }, [
    requestedPersonalCategory,
    requestedManagementGroup,
    requestedManagementSection,
    showAdminPanel,
    setIsOpen,
  ]);

  // 检查是否显示修改密码按钮
  const showChangePassword =
    authInfo?.role !== 'owner' && storageType !== 'localstorage';

  // 角色中文映射
  const getRoleText = (role?: string) => {
    switch (role) {
      case 'owner':
        return '站长';
      case 'admin':
        return '管理员';
      case 'user':
        return '用户';
      default:
        return '';
    }
  };

  const session: UserMenuSession = {
    editingPassword,
    setEditingPassword,
    authInfo,
    confirmPassword,
    getRoleText,
    initialPersonalCategory,
    initialManagementGroup,
    initialManagementSection,
    handleChangePassword,
    handleCloseChangePassword,
    handleCloseMenu,
    handleLogout,
    handleMenuClick,
    handleSubmitChangePassword,
    isChangePasswordOpen,
    isMenuMounted,
    isMenuVisible,
    isOpen,
    modeTarget,
    mounted,
    newPassword,
    open,
    passwordError,
    passwordLoading,
    pathname,
    router,
    setConfirmPassword,
    setNewPassword,
    showAdminPanel,
    showChangePassword,
    storageType,
    syncSettingsUrl,
    tvMode,
  };

  return (
    <>
      {open === undefined && (
        <div className='relative'>
          <button
            type='button'
            onClick={handleMenuClick}
            className={iconButtonClassName}
            aria-label='User Menu'
            aria-expanded={isOpen}
            aria-haspopup='dialog'
          >
            <User
              aria-hidden
              className={`h-full w-full ${
                isOpen
                  ? 'text-[rgb(var(--ui-text))]'
                  : 'text-[rgb(var(--ui-text-muted))]'
              }`}
            />
          </button>
        </div>
      )}

      {/* 使用 Portal 将菜单面板渲染到 document.body */}
      {isMenuMounted &&
        mounted &&
        createPortal(<UserMenuPanel session={session} />, document.body)}
    </>
  );
};

export const UserMenu = (props: UserMenuProps) => (
  <Suspense>
    <UserMenuContent {...props} />
  </Suspense>
);
