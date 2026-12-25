/* eslint-disable @typescript-eslint/no-explicit-any, no-console */

'use client';

import {
  closestCenter,
  DndContext,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  restrictToParentElement,
  restrictToVerticalAxis,
} from '@dnd-kit/modifiers';
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ChevronDown, ChevronUp, Copy, GripVertical } from 'lucide-react';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import { AdminConfig, AdminConfigResult } from '@/lib/admin.types';
import { getRuntimeCurrentUser } from '@/lib/auth';
import { playbackQoeMessages } from '@/lib/playback-qoe.client';
import { buildRegistrationInviteLink } from '@/lib/registration/invite-link';
import { managementSettingsGroups } from '@/lib/ui/settings';

import PlaybackQualityMetrics from '@/components/admin/PlaybackQualityMetrics';
import Switch from '@/components/ui/Switch';

function useRuntimeStorageType(): string | null {
  return useSyncExternalStore(
    () => () => undefined,
    () => window.RUNTIME_CONFIG?.STORAGE_TYPE ?? null,
    () => null
  );
}

function useStableNow(): number {
  return useSyncExternalStore(
    () => () => undefined,
    () => Date.now(),
    () => 0
  );
}

type FeedbackState = {
  tone: 'success' | 'error';
  message: string;
  details?: string[];
} | null;

const InlineFeedback = ({
  feedback,
  onDismiss,
}: {
  feedback: FeedbackState;
  onDismiss: () => void;
}) => {
  if (!feedback) return null;
  const isError = feedback.tone === 'error';
  return (
    <div
      role={isError ? 'alert' : 'status'}
      className={`rounded-lg border px-4 py-3 text-sm ${
        isError
          ? 'border-[rgb(var(--ui-critical)/0.5)] bg-[rgb(var(--ui-critical)/0.1)] text-[rgb(var(--ui-critical))]'
          : 'border-[rgb(var(--ui-success)/0.45)] bg-[rgb(var(--ui-success)/0.1)] text-[rgb(var(--ui-success))]'
      }`}
    >
      <div className='flex items-start justify-between gap-3'>
        <div className='min-w-0 flex-1 space-y-1'>
          <p>{feedback.message}</p>
          {feedback.details && feedback.details.length > 0 && (
            <details className='text-xs text-[rgb(var(--ui-text-muted))]'>
              <summary className='cursor-pointer'>
                查看错误详情（{feedback.details.length} 条）
              </summary>
              <ul className='mt-2 max-h-32 space-y-1 overflow-y-auto'>
                {feedback.details.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
        <button
          type='button'
          aria-label='关闭提示'
          onClick={onDismiss}
          className='ui-secondary-button ui-admin-compact shrink-0'
        >
          关闭
        </button>
      </div>
    </div>
  );
};

const InlineConfirmBar = ({
  title,
  description,
  confirmLabel,
  confirmVariant = 'danger',
  busy = false,
  onConfirm,
  onCancel,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  confirmVariant?: 'danger' | 'primary';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) => (
  <div
    role='region'
    aria-label={title}
    className='flex flex-col gap-3 rounded-lg border border-[rgb(var(--ui-critical)/0.45)] bg-[rgb(var(--ui-critical)/0.08)] p-4 sm:flex-row sm:items-center sm:justify-between'
  >
    <div className='space-y-1 text-sm'>
      <p className='font-medium text-[rgb(var(--ui-text))]'>{title}</p>
      <p className='text-xs text-[rgb(var(--ui-text-muted))]'>{description}</p>
    </div>
    <div className='flex shrink-0 items-center gap-2'>
      <button
        type='button'
        disabled={busy}
        onClick={onCancel}
        className='ui-secondary-button ui-admin-compact'
      >
        取消
      </button>
      <button
        type='button'
        disabled={busy}
        onClick={onConfirm}
        className={
          confirmVariant === 'danger'
            ? 'ui-admin-compact ui-admin-danger-button'
            : 'ui-primary-button ui-admin-compact'
        }
      >
        {confirmLabel}
      </button>
    </div>
  </div>
);

// 新增站点配置类型
interface SiteConfig {
  SiteName: string;
  Announcement: string;
  SearchDownstreamMaxPage: number;
  SiteInterfaceCacheTime: number;
  ImageProxy: string;
  DoubanProxy: string;
  PlaybackDebugEnabled?: boolean;
}

// 视频源数据类型
interface DataSource {
  name: string;
  key: string;
  api: string;
  detail?: string;
  disabled?: boolean;
  from: 'config' | 'custom';
}

interface AiUsageSummary {
  dayKey: string;
  find: number;
  group: number;
  total: number;
}

interface AiUsageSubject {
  subject: string;
  scope: 'user' | 'ip' | 'global';
  endpoint: 'find' | 'group';
  count: number;
  updatedAt: number;
}

interface AiUsageReport {
  generatedAt: number;
  days: AiUsageSummary[];
  today: {
    dayKey: string;
    find: {
      total: number;
      global: number;
    };
    group: {
      total: number;
      global: number;
    };
  };
  topSubjects: AiUsageSubject[];
  topUsers: AiUsageSubject[];
  topIps: AiUsageSubject[];
}

interface PlaybackDebugLogEntry {
  id: string;
  sessionId: string;
  eventType: string;
  sourceKey: string | null;
  playbackUrl: string | null;
  playbackDomain: string | null;
  title: string | null;
  runtime: string | null;
  playlistFilter: string | null;
  segmentMode: string | null;
  recoveryProfile: string | null;
  currentTime: number | null;
  duration: number | null;
  readyState: number | null;
  networkState: number | null;
  paused: boolean | null;
  ended: boolean | null;
  details: unknown;
  userAgent: string | null;
  createdAt: number;
}

interface PlaybackDebugLogResponse {
  enabled: boolean;
  logs: PlaybackDebugLogEntry[];
}

interface RegistrationInvite {
  code: string;
  maxUses: number;
  usedCount: number;
  disabled: boolean;
  expiresAt: number | null;
  createdAt: number;
  updatedAt: number;
}

// 用户配置组件
interface UserConfigProps {
  config: AdminConfig | null;
  role: 'owner' | 'admin' | null;
  refreshConfig: () => Promise<void>;
}

const UserConfig = ({ config, role, refreshConfig }: UserConfigProps) => {
  const [userSettings, setUserSettings] = useState({
    enableRegistration: false,
  });
  const [showAddUserForm, setShowAddUserForm] = useState(false);
  const [showChangePasswordForm, setShowChangePasswordForm] = useState(false);
  const [newUser, setNewUser] = useState({
    username: '',
    password: '',
  });
  const [changePasswordUser, setChangePasswordUser] = useState({
    username: '',
    password: '',
  });
  const [feedback, setFeedback] = useState<FeedbackState>(null);
  const [pendingAction, setPendingAction] = useState<{
    type: 'deleteUser' | 'ban';
    username: string;
  } | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  // 当前登录用户名
  const currentUsername = getRuntimeCurrentUser()?.username || null;

  const storageType = useRuntimeStorageType();
  const isD1Storage = storageType === 'd1';
  const isUpstashStorage = storageType === 'upstash';

  useEffect(() => {
    if (config?.UserConfig) {
      setUserSettings({
        enableRegistration: config.UserConfig.AllowRegister,
      });
    }
  }, [config]);

  // 切换允许注册设置
  const toggleAllowRegister = async (value: boolean) => {
    try {
      setFeedback(null);
      // 先更新本地 UI
      setUserSettings((prev) => ({ ...prev, enableRegistration: value }));

      const res = await fetch('/api/admin/user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'setAllowRegister',
          allowRegister: value,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `操作失败: ${res.status}`);
      }

      await refreshConfig();
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : '操作失败',
      });
      // revert toggle UI
      setUserSettings((prev) => ({ ...prev, enableRegistration: !value }));
    }
  };

  const handleBanUser = (uname: string) => {
    setFeedback(null);
    setPendingAction({ type: 'ban', username: uname });
  };

  const handleUnbanUser = async (uname: string) => {
    await handleUserAction('unban', uname);
  };

  const handleSetAdmin = async (uname: string) => {
    await handleUserAction('setAdmin', uname);
  };

  const handleRemoveAdmin = async (uname: string) => {
    await handleUserAction('cancelAdmin', uname);
  };

  const handleAddUser = async () => {
    if (!newUser.username || !newUser.password) return;
    await handleUserAction('add', newUser.username, newUser.password);
    setNewUser({ username: '', password: '' });
    setShowAddUserForm(false);
  };

  const handleChangePassword = async () => {
    if (!changePasswordUser.username || !changePasswordUser.password) return;
    await handleUserAction(
      'changePassword',
      changePasswordUser.username,
      changePasswordUser.password
    );
    setChangePasswordUser({ username: '', password: '' });
    setShowChangePasswordForm(false);
  };

  const handleShowChangePasswordForm = (username: string) => {
    setChangePasswordUser({ username, password: '' });
    setShowChangePasswordForm(true);
    setShowAddUserForm(false); // 关闭添加用户表单
  };

  const handleDeleteUser = (username: string) => {
    setFeedback(null);
    setPendingAction({ type: 'deleteUser', username });
  };

  const handleConfirmPendingAction = async () => {
    if (!pendingAction) return;
    const { type, username } = pendingAction;
    setActionBusy(true);
    try {
      await handleUserAction(type, username);
      setPendingAction(null);
    } finally {
      setActionBusy(false);
    }
  };

  // 通用请求函数
  const handleUserAction = async (
    action:
      | 'add'
      | 'ban'
      | 'unban'
      | 'setAdmin'
      | 'cancelAdmin'
      | 'changePassword'
      | 'deleteUser',
    targetUsername: string,
    targetPassword?: string
  ) => {
    try {
      setFeedback(null);
      const res = await fetch('/api/admin/user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetUsername,
          ...(targetPassword ? { targetPassword } : {}),
          action,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `操作失败: ${res.status}`);
      }

      // 成功后刷新配置（无需整页刷新）
      await refreshConfig();
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : '操作失败',
      });
    }
  };

  if (!config) {
    return (
      <div className='text-center text-[rgb(var(--ui-text-muted))]'>
        加载中...
      </div>
    );
  }

  return (
    <div className='space-y-6'>
      <InlineFeedback feedback={feedback} onDismiss={() => setFeedback(null)} />

      {/* 注册设置 */}
      <div>
        <h4 className='text-sm font-medium text-[rgb(var(--ui-text))] mb-3'>
          注册设置
        </h4>
        <div className='flex items-center justify-between'>
          <label
            htmlFor='admin-allow-register'
            className={`text-[rgb(var(--ui-text))]  ${
              isD1Storage || isUpstashStorage ? 'opacity-50' : ''
            }`}
          >
            允许新用户注册
            {isD1Storage && (
              <span className='ml-2 text-xs text-[rgb(var(--ui-text-muted))]'>
                (D1 环境下请通过环境变量修改)
              </span>
            )}
            {isUpstashStorage && (
              <span className='ml-2 text-xs text-[rgb(var(--ui-text-muted))]'>
                (Upstash 环境下请通过环境变量修改)
              </span>
            )}
          </label>
          <Switch
            checked={userSettings.enableRegistration}
            disabled={isD1Storage || isUpstashStorage}
            id='admin-allow-register'
            label='允许注册'
            onCheckedChange={() =>
              toggleAllowRegister(!userSettings.enableRegistration)
            }
          />
        </div>
      </div>

      {/* 用户列表 */}
      <div>
        <div className='flex items-center justify-between mb-3'>
          <h4 className='text-sm font-medium text-[rgb(var(--ui-text))]'>
            用户列表
          </h4>
          <button
            type='button'
            onClick={() => {
              setShowAddUserForm(!showAddUserForm);
              if (showChangePasswordForm) {
                setShowChangePasswordForm(false);
                setChangePasswordUser({ username: '', password: '' });
              }
            }}
            className='ui-secondary-button ui-admin-compact'
          >
            {showAddUserForm ? '取消' : '添加用户'}
          </button>
        </div>

        {pendingAction && (
          <div className='mb-4'>
            <InlineConfirmBar
              title={
                pendingAction.type === 'deleteUser'
                  ? '确认删除用户'
                  : '确认封禁用户'
              }
              description={
                pendingAction.type === 'deleteUser'
                  ? `删除用户 ${pendingAction.username} 将同时删除其搜索历史、播放记录和收藏夹，此操作不可恢复。`
                  : `封禁用户 ${pendingAction.username} 后，该账号将无法继续登录。`
              }
              confirmLabel={
                pendingAction.type === 'deleteUser' ? '确认删除' : '确认封禁'
              }
              busy={actionBusy}
              onConfirm={() => void handleConfirmPendingAction()}
              onCancel={() => setPendingAction(null)}
            />
          </div>
        )}

        {/* 添加用户表单 */}
        {showAddUserForm && (
          <div className='mb-4 p-4 bg-[rgb(var(--ui-surface))] rounded-lg border border-[rgb(var(--ui-border))]'>
            <div className='flex flex-col sm:flex-row gap-4 sm:gap-3'>
              <input
                type='text'
                aria-label='用户名'
                placeholder='用户名'
                value={newUser.username}
                onChange={(e) =>
                  setNewUser((prev) => ({ ...prev, username: e.target.value }))
                }
                className='flex-1 px-3 py-2 border border-[rgb(var(--ui-border))] rounded-lg bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))] focus:ring-2 focus:ring-[rgb(var(--ui-accent))] focus:border-transparent'
              />
              <input
                type='password'
                aria-label='密码'
                placeholder='密码'
                value={newUser.password}
                onChange={(e) =>
                  setNewUser((prev) => ({ ...prev, password: e.target.value }))
                }
                className='flex-1 px-3 py-2 border border-[rgb(var(--ui-border))] rounded-lg bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))] focus:ring-2 focus:ring-[rgb(var(--ui-accent))] focus:border-transparent'
              />
              <button
                type='button'
                onClick={handleAddUser}
                disabled={!newUser.username || !newUser.password}
                className='ui-primary-button ui-admin-compact w-full sm:w-auto'
              >
                添加用户
              </button>
            </div>
          </div>
        )}

        {/* 修改密码表单 */}
        {showChangePasswordForm && (
          <div className='mb-4 p-4 bg-[rgb(var(--ui-accent)/0.1)] rounded-lg border border-[rgb(var(--ui-accent))]'>
            <h5 className='text-sm font-medium text-[rgb(var(--ui-accent))] mb-3'>
              修改用户密码
            </h5>
            <div className='flex flex-col sm:flex-row gap-4 sm:gap-3'>
              <input
                type='text'
                aria-label='用户名'
                placeholder='用户名'
                value={changePasswordUser.username}
                disabled
                className='flex-1 px-3 py-2 border border-[rgb(var(--ui-border))] rounded-lg bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))] cursor-not-allowed'
              />
              <input
                type='password'
                aria-label='新密码'
                placeholder='新密码'
                value={changePasswordUser.password}
                onChange={(e) =>
                  setChangePasswordUser((prev) => ({
                    ...prev,
                    password: e.target.value,
                  }))
                }
                className='flex-1 px-3 py-2 border border-[rgb(var(--ui-border))] rounded-lg bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))] focus:ring-2 focus:ring-[rgb(var(--ui-accent))] focus:border-transparent'
              />
              <button
                type='button'
                onClick={handleChangePassword}
                disabled={!changePasswordUser.password}
                className='ui-primary-button ui-admin-compact w-full sm:w-auto'
              >
                修改密码
              </button>
              <button
                type='button'
                onClick={() => {
                  setShowChangePasswordForm(false);
                  setChangePasswordUser({ username: '', password: '' });
                }}
                className='ui-secondary-button ui-admin-compact w-full sm:w-auto'
              >
                取消
              </button>
            </div>
          </div>
        )}

        {/* 用户列表 */}
        <div
          className='ui-admin-table-region border border-[rgb(var(--ui-border))] rounded-lg max-h-[28rem] overflow-y-auto overflow-x-auto'
          role='region'
          aria-label='管理数据表格，可横向滚动'
          tabIndex={0}
        >
          <table className='min-w-full divide-y divide-[rgb(var(--ui-border))]'>
            <thead className='bg-[rgb(var(--ui-surface))]'>
              <tr>
                <th
                  scope='col'
                  className='px-6 py-3 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'
                >
                  用户名
                </th>
                <th
                  scope='col'
                  className='px-6 py-3 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'
                >
                  角色
                </th>
                <th
                  scope='col'
                  className='px-6 py-3 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'
                >
                  状态
                </th>
                <th
                  scope='col'
                  className='px-6 py-3 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'
                >
                  操作
                </th>
              </tr>
            </thead>
            {/* 按规则排序用户：自己 -> 站长(若非自己) -> 管理员 -> 其他 */}
            {(() => {
              const sortedUsers = [...config.UserConfig.Users].sort((a, b) => {
                type UserInfo = (typeof config.UserConfig.Users)[number];
                const priority = (u: UserInfo) => {
                  if (u.username === currentUsername) return 0;
                  if (u.role === 'owner') return 1;
                  if (u.role === 'admin') return 2;
                  return 3;
                };
                return priority(a) - priority(b);
              });
              return (
                <tbody className='divide-y divide-[rgb(var(--ui-border))]'>
                  {sortedUsers.map((user) => {
                    // 修改密码权限：站长可修改管理员和普通用户密码，管理员可修改普通用户和自己的密码，但任何人都不能修改站长密码
                    const canChangePassword =
                      user.role !== 'owner' && // 不能修改站长密码
                      (role === 'owner' || // 站长可以修改管理员和普通用户密码
                        (role === 'admin' &&
                          (user.role === 'user' ||
                            user.username === currentUsername))); // 管理员可以修改普通用户和自己的密码

                    // 删除用户权限：站长可删除除自己外的所有用户，管理员仅可删除普通用户
                    const canDeleteUser =
                      user.username !== currentUsername &&
                      (role === 'owner' || // 站长可以删除除自己外的所有用户
                        (role === 'admin' && user.role === 'user')); // 管理员仅可删除普通用户

                    // 其他操作权限：不能操作自己，站长可操作所有用户，管理员可操作普通用户
                    const canOperate =
                      user.username !== currentUsername &&
                      (role === 'owner' ||
                        (role === 'admin' && user.role === 'user'));
                    return (
                      <tr
                        key={user.username}
                        className='hover:bg-[rgb(var(--ui-surface))] transition-colors'
                      >
                        <td className='px-6 py-4 whitespace-nowrap text-sm font-medium text-[rgb(var(--ui-text))]'>
                          {user.username}
                        </td>
                        <td className='px-6 py-4 whitespace-nowrap text-sm'>
                          {user.role === 'owner' ? (
                            <span className='px-2 py-1 text-xs rounded-full bg-[rgb(var(--ui-accent-warm)/0.1)] text-[rgb(var(--ui-accent-warm))]'>
                              站长
                            </span>
                          ) : user.role === 'admin' ? (
                            <span className='px-2 py-1 text-xs rounded-full bg-[rgb(var(--ui-accent)/0.1)] text-[rgb(var(--ui-accent))]'>
                              管理员
                            </span>
                          ) : (
                            <span className='text-[rgb(var(--ui-text-muted))]'>
                              普通用户
                            </span>
                          )}
                        </td>
                        <td className='px-6 py-4 whitespace-nowrap text-sm'>
                          {user.banned ? (
                            <span className='px-2 py-1 text-xs rounded-full bg-[rgb(var(--ui-critical)/0.1)] text-[rgb(var(--ui-critical))]'>
                              已封禁
                            </span>
                          ) : (
                            <span className='text-[rgb(var(--ui-text-muted))]'>
                              正常
                            </span>
                          )}
                        </td>
                        <td className='px-6 py-4 whitespace-nowrap text-right text-sm font-medium space-x-2'>
                          {/* 修改密码按钮 */}
                          {canChangePassword && (
                            <button
                              onClick={() =>
                                handleShowChangePasswordForm(user.username)
                              }
                              className='inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-[rgb(var(--ui-accent)/0.1)] text-[rgb(var(--ui-accent))] hover:bg-[rgb(var(--ui-accent)/0.18)] transition-colors'
                            >
                              修改密码
                            </button>
                          )}
                          {canOperate && (
                            <>
                              {/* 其他操作按钮 */}
                              {user.role === 'user' && (
                                <button
                                  onClick={() => handleSetAdmin(user.username)}
                                  className='inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-[rgb(var(--ui-accent)/0.1)] text-[rgb(var(--ui-accent))] hover:bg-[rgb(var(--ui-accent)/0.18)] transition-colors'
                                >
                                  设为管理
                                </button>
                              )}
                              {user.role === 'admin' && (
                                <button
                                  onClick={() =>
                                    handleRemoveAdmin(user.username)
                                  }
                                  className='inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))] hover:bg-[rgb(var(--ui-surface-strong))] transition-colors'
                                >
                                  取消管理
                                </button>
                              )}
                              {user.role !== 'owner' &&
                                (!user.banned ? (
                                  <button
                                    onClick={() => handleBanUser(user.username)}
                                    className='inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-[rgb(var(--ui-critical)/0.1)] text-[rgb(var(--ui-critical))] hover:bg-[rgb(var(--ui-critical)/0.18)] transition-colors'
                                  >
                                    封禁
                                  </button>
                                ) : (
                                  <button
                                    onClick={() =>
                                      handleUnbanUser(user.username)
                                    }
                                    className='inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-[rgb(var(--ui-success)/0.1)] text-[rgb(var(--ui-success))] hover:bg-[rgb(var(--ui-success)/0.18)] transition-colors'
                                  >
                                    解封
                                  </button>
                                ))}
                            </>
                          )}
                          {/* 删除用户按钮 - 放在最后，使用更明显的红色样式 */}
                          {canDeleteUser && (
                            <button
                              onClick={() => handleDeleteUser(user.username)}
                              className='inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-[rgb(var(--ui-critical)/0.12)] text-[rgb(var(--ui-critical))] hover:bg-[rgb(var(--ui-critical)/0.2)] transition-colors'
                            >
                              删除用户
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              );
            })()}
          </table>
        </div>
      </div>
    </div>
  );
};

const InviteConfig = () => {
  const [invites, setInvites] = useState<RegistrationInvite[]>([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [maxUses, setMaxUses] = useState(1);
  const [validDays, setValidDays] = useState(0);
  const [feedback, setFeedback] = useState<FeedbackState>(null);
  const [pendingDisableCode, setPendingDisableCode] = useState<string | null>(
    null
  );
  const now = useStableNow();

  const fetchInvites = useCallback(async () => {
    try {
      setLoading(true);
      const response = await fetch('/api/admin/registration-invites');
      const data = (await response.json().catch(() => ({}))) as {
        invites?: RegistrationInvite[];
        error?: string;
        details?: string;
      };

      if (!response.ok) {
        throw new Error(data.details || data.error || '获取邀请码失败');
      }

      setInvites(data.invites || []);
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : '获取邀请码失败',
      });
    } finally {
      setLoading(false);
      setInitialLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchInvites();
  }, [fetchInvites]);

  const formatTime = (value: number | null) => {
    if (!value) return '长期有效';
    return new Date(value).toLocaleString('zh-CN', { hour12: false });
  };

  const handleCreateInvite = async () => {
    try {
      setLoading(true);
      setFeedback(null);
      const expiresAt =
        validDays > 0 ? Date.now() + validDays * 24 * 60 * 60 * 1000 : null;
      const response = await fetch('/api/admin/registration-invites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create',
          maxUses,
          expiresAt,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        invite?: RegistrationInvite;
        error?: string;
        details?: string;
      };

      if (!response.ok) {
        throw new Error(data.details || data.error || '生成邀请码失败');
      }

      await fetchInvites();
      setFeedback({
        tone: 'success',
        message: `邀请码已生成：${data.invite?.code || ''}`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : '生成邀请码失败',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmDisableInvite = async () => {
    if (!pendingDisableCode) return;
    const code = pendingDisableCode;

    try {
      setLoading(true);
      setFeedback(null);
      const response = await fetch('/api/admin/registration-invites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'disable', code }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        details?: string;
      };

      if (!response.ok) {
        throw new Error(data.details || data.error || '禁用邀请码失败');
      }

      setPendingDisableCode(null);
      await fetchInvites();
      setFeedback({ tone: 'success', message: '邀请码已禁用' });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : '禁用邀请码失败',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleCopyInvite = async (code: string) => {
    try {
      const inviteLink = buildRegistrationInviteLink({
        code,
        origin: window.location.origin,
      });

      await navigator.clipboard.writeText(inviteLink);
      setFeedback({ tone: 'success', message: '邀请链接已复制' });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : '复制邀请链接失败',
      });
    }
  };

  return (
    <div className='space-y-5'>
      <InlineFeedback feedback={feedback} onDismiss={() => setFeedback(null)} />

      <div className='grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-3'>
        <div>
          <label
            htmlFor='admin-invite-max-uses'
            className='mb-2 block text-sm font-medium text-[rgb(var(--ui-text))]'
          >
            可使用次数
          </label>
          <input
            type='number'
            id='admin-invite-max-uses'
            aria-label='可使用次数'
            min={1}
            max={1000}
            value={maxUses}
            onChange={(e) =>
              setMaxUses(
                Math.min(1000, Math.max(1, Number(e.target.value) || 1))
              )
            }
            className='w-full px-3 py-2 border border-[rgb(var(--ui-border))] rounded-lg bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))]'
          />
        </div>
        <div>
          <label
            htmlFor='admin-invite-valid-days'
            className='mb-2 block text-sm font-medium text-[rgb(var(--ui-text))]'
          >
            有效天数
          </label>
          <input
            type='number'
            id='admin-invite-valid-days'
            aria-label='有效天数'
            min={0}
            max={365}
            value={validDays}
            onChange={(e) =>
              setValidDays(
                Math.min(365, Math.max(0, Number(e.target.value) || 0))
              )
            }
            className='w-full px-3 py-2 border border-[rgb(var(--ui-border))] rounded-lg bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))]'
          />
          <p className='mt-1 text-xs text-[rgb(var(--ui-text-muted))]'>
            0 表示长期有效
          </p>
        </div>
        <div className='flex items-end gap-2'>
          <button
            type='button'
            onClick={handleCreateInvite}
            disabled={loading}
            className='ui-primary-button ui-admin-compact'
          >
            生成邀请码
          </button>
          <button
            type='button'
            onClick={fetchInvites}
            disabled={loading}
            className='ui-secondary-button ui-admin-compact'
          >
            刷新邀请码
          </button>
        </div>
      </div>

      {pendingDisableCode && (
        <InlineConfirmBar
          title='确认禁用邀请码'
          description={`邀请码 ${pendingDisableCode} 禁用后不能再用于注册。`}
          confirmLabel='确认禁用'
          busy={loading}
          onConfirm={() => void handleConfirmDisableInvite()}
          onCancel={() => setPendingDisableCode(null)}
        />
      )}

      {initialLoading ? (
        <div className='space-y-2' role='status' aria-label='正在加载邀请码'>
          {Array.from({ length: 3 }, (_, index) => (
            <div
              key={index}
              className='h-11 animate-pulse rounded-lg bg-[rgb(var(--ui-surface-strong))]'
            />
          ))}
        </div>
      ) : (
        <div
          className='ui-admin-table-region border border-[rgb(var(--ui-border))] rounded-lg overflow-x-auto'
          role='region'
          aria-label='管理数据表格，可横向滚动'
          tabIndex={0}
        >
          <table className='min-w-full divide-y divide-[rgb(var(--ui-border))]'>
            <thead className='bg-[rgb(var(--ui-surface))]'>
              <tr>
                <th className='px-4 py-3 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  邀请码
                </th>
                <th className='px-4 py-3 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  使用
                </th>
                <th className='px-4 py-3 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  有效期
                </th>
                <th className='px-4 py-3 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  状态
                </th>
                <th className='px-4 py-3 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  操作
                </th>
              </tr>
            </thead>
            <tbody className='divide-y divide-[rgb(var(--ui-border))]'>
              {invites.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className='px-4 py-6 text-center text-sm text-[rgb(var(--ui-text-muted))]'
                  >
                    暂无邀请码
                  </td>
                </tr>
              ) : (
                invites.map((invite) => {
                  const exhausted = invite.usedCount >= invite.maxUses;
                  const expired =
                    invite.expiresAt !== null && invite.expiresAt <= now;
                  const active = !invite.disabled && !exhausted && !expired;

                  return (
                    <tr key={invite.code}>
                      <td className='px-4 py-3 text-sm font-mono text-[rgb(var(--ui-text))]'>
                        {invite.code}
                      </td>
                      <td className='px-4 py-3 text-sm text-right tabular-nums text-[rgb(var(--ui-text))]'>
                        {invite.usedCount}/{invite.maxUses}
                      </td>
                      <td className='px-4 py-3 text-sm text-[rgb(var(--ui-text))]'>
                        {formatTime(invite.expiresAt)}
                      </td>
                      <td className='px-4 py-3 text-sm'>
                        {active ? (
                          <span className='text-[rgb(var(--ui-text-muted))]'>
                            可用
                          </span>
                        ) : (
                          <span
                            className={`inline-flex rounded-full px-2 py-1 text-xs ${
                              invite.disabled
                                ? 'bg-[rgb(var(--ui-critical)/0.1)] text-[rgb(var(--ui-critical))]'
                                : 'bg-[rgb(var(--ui-accent-warm)/0.12)] text-[rgb(var(--ui-accent-warm))]'
                            }`}
                          >
                            {invite.disabled
                              ? '已禁用'
                              : exhausted
                              ? '已用完'
                              : '已过期'}
                          </span>
                        )}
                      </td>
                      <td className='px-4 py-3 text-right'>
                        <div className='inline-flex gap-2'>
                          <button
                            type='button'
                            onClick={() => void handleCopyInvite(invite.code)}
                            className='ui-secondary-button ui-admin-compact'
                          >
                            <Copy className='h-3 w-3' aria-hidden='true' />
                            复制链接
                          </button>
                          {!invite.disabled && (
                            <button
                              type='button'
                              onClick={() => {
                                setFeedback(null);
                                setPendingDisableCode(invite.code);
                              }}
                              disabled={loading}
                              className='px-2 py-1 text-xs bg-[rgb(var(--ui-critical)/0.12)] hover:bg-[rgb(var(--ui-critical)/0.2)] disabled:bg-[rgb(var(--ui-surface-strong))] text-[rgb(var(--ui-critical))] rounded-md transition-colors'
                            >
                              禁用邀请码
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

interface DraggableRowProps {
  source: DataSource;
  index: number;
  sourceCount: number;
  onMove: (from: number, to: number) => void;
  batchMode: boolean;
  selectedSources: Set<string>;
  onSelectSource: (key: string, checked: boolean) => void;
  onToggleEnable: (key: string) => void;
  onDelete: (key: string) => void;
}

const DraggableRow = ({
  source,
  index,
  sourceCount,
  onMove,
  batchMode,
  selectedSources,
  onSelectSource,
  onToggleEnable,
  onDelete,
}: DraggableRowProps) => {
  const { attributes, listeners, setNodeRef, transform, transition } =
    useSortable({ id: source.key });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  } as React.CSSProperties;

  return (
    <tr
      ref={setNodeRef}
      style={style}
      className='hover:bg-[rgb(var(--ui-surface))] transition-colors select-none'
    >
      {/* 保留拖拽，并提供键盘及遥控器等价操作。 */}
      <td className='px-2 py-4'>
        <div className='ui-admin-sort-actions'>
          <button
            className='ui-admin-drag-handle'
            aria-label={`拖动 ${source.name} 调整顺序`}
            style={{ touchAction: 'none' }}
            {...attributes}
            {...listeners}
            tabIndex={-1}
          >
            <GripVertical size={16} />
          </button>
          <button
            aria-label={`上移 ${source.name}`}
            disabled={index === 0}
            onClick={() => onMove(index, index - 1)}
            className='ui-admin-sort-button'
          >
            <ChevronUp size={18} />
          </button>
          <button
            aria-label={`下移 ${source.name}`}
            disabled={index === sourceCount - 1}
            onClick={() => onMove(index, index + 1)}
            className='ui-admin-sort-button'
          >
            <ChevronDown size={18} />
          </button>
        </div>
      </td>

      {/* 批量选择复选框 */}
      {batchMode && (
        <td className='px-4 py-4 whitespace-nowrap'>
          <input
            type='checkbox'
            aria-label={`选择 ${source.name}`}
            checked={selectedSources.has(source.key)}
            onChange={(e) => onSelectSource(source.key, e.target.checked)}
            disabled={source.from === 'config'} // 禁用示例源选择
            className='w-4 h-4 text-[rgb(var(--ui-accent))] bg-[rgb(var(--ui-surface))] border-[rgb(var(--ui-border))] rounded focus:ring-[rgb(var(--ui-accent))] focus:ring-2 disabled:opacity-50'
          />
        </td>
      )}
      <td className='px-6 py-4 whitespace-nowrap text-sm text-[rgb(var(--ui-text))]'>
        <div className='flex items-center space-x-2'>
          <span>{source.name}</span>
          {source.from === 'config' && (
            <span className='text-xs text-[rgb(var(--ui-text-muted))]'>
              示例源
            </span>
          )}
        </div>
      </td>
      <td className='px-6 py-4 whitespace-nowrap text-sm text-[rgb(var(--ui-text))]'>
        {source.key}
      </td>
      <td
        className='px-6 py-4 whitespace-nowrap text-sm text-[rgb(var(--ui-text))] max-w-[12rem] truncate'
        title={source.api}
      >
        {source.api}
      </td>
      <td
        className='px-6 py-4 whitespace-nowrap text-sm text-[rgb(var(--ui-text))] max-w-[8rem] truncate'
        title={source.detail || '-'}
      >
        {source.detail || '-'}
      </td>
      <td className='px-6 py-4 whitespace-nowrap text-sm'>
        {source.disabled ? (
          <span className='px-2 py-1 text-xs rounded-full bg-[rgb(var(--ui-critical)/0.1)] text-[rgb(var(--ui-critical))]'>
            已禁用
          </span>
        ) : (
          <span className='text-[rgb(var(--ui-text-muted))]'>启用中</span>
        )}
      </td>
      <td className='px-6 py-4 whitespace-nowrap text-right text-sm font-medium space-x-2'>
        <button
          type='button'
          onClick={() => onToggleEnable(source.key)}
          className={`inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium ${
            !source.disabled
              ? 'bg-[rgb(var(--ui-critical)/0.1)] text-[rgb(var(--ui-critical))] hover:bg-[rgb(var(--ui-critical)/0.18)]'
              : 'bg-[rgb(var(--ui-success)/0.1)] text-[rgb(var(--ui-success))] hover:bg-[rgb(var(--ui-success)/0.18)]'
          } transition-colors`}
        >
          {!source.disabled ? '禁用' : '启用'}
        </button>
        {source.from !== 'config' && (
          <button
            type='button'
            onClick={() => onDelete(source.key)}
            className='inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))] hover:bg-[rgb(var(--ui-surface-strong))] transition-colors'
          >
            删除
          </button>
        )}
      </td>
    </tr>
  );
};

// 视频源配置组件
const VideoSourceConfig = ({
  config,
  refreshConfig,
}: {
  config: AdminConfig | null;
  refreshConfig: () => Promise<void>;
}) => {
  const [sources, setSources] = useState<DataSource[]>([]);
  const [showAddForm, setShowAddForm] = useState(false);
  const [orderChanged, setOrderChanged] = useState(false);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedSources, setSelectedSources] = useState<Set<string>>(
    new Set()
  );
  const [newSource, setNewSource] = useState<DataSource>({
    name: '',
    key: '',
    api: '',
    detail: '',
    disabled: false,
    from: 'config',
  });
  const [feedback, setFeedback] = useState<FeedbackState>(null);
  const [pendingDeleteSource, setPendingDeleteSource] = useState<{
    key: string;
    name: string;
  } | null>(null);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [pendingImport, setPendingImport] = useState<{
    entries: [string, unknown][];
  } | null>(null);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);

  // dnd-kit 传感器
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5, // 轻微位移即可触发
      },
    }),
    useSensor(TouchSensor, {
      activationConstraint: {
        delay: 150, // 长按 150ms 后触发，避免与滚动冲突
        tolerance: 5,
      },
    })
  );

  // 初始化
  useEffect(() => {
    if (config?.SourceConfig) {
      setSources(config.SourceConfig);
      // 进入时重置 orderChanged
      setOrderChanged(false);
    }
  }, [config]);

  // 通用 API 请求
  const callSourceApi = async (
    body: Record<string, any>,
    options?: { silentError?: boolean }
  ) => {
    try {
      const resp = await fetch('/api/admin/source', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body }),
      });

      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || `操作失败: ${resp.status}`);
      }

      // 成功后刷新配置
      await refreshConfig();
    } catch (err) {
      if (!options?.silentError) {
        setFeedback({
          tone: 'error',
          message: err instanceof Error ? err.message : '操作失败',
        });
      }
      throw err; // 向上抛出方便调用处判断
    }
  };

  const handleToggleEnable = (key: string) => {
    const target = sources.find((s) => s.key === key);
    if (!target) return;
    setFeedback(null);
    const action = target.disabled ? 'enable' : 'disable';
    callSourceApi({ action, key }).catch(() => {
      console.error('操作失败', action, key);
    });
  };

  const handleDelete = (key: string) => {
    // 检查是否为示例源
    const source = sources.find((s) => s.key === key);
    if (source?.from === 'config') {
      setFeedback({
        tone: 'error',
        message: '示例源不可删除，这些源用于演示功能',
      });
      return;
    }

    setFeedback(null);
    setConfirmBatchDelete(false);
    setPendingImport(null);
    setPendingDeleteSource({ key, name: source?.name || key });
  };

  const handleConfirmDeleteSource = async () => {
    if (!pendingDeleteSource) return;
    const { key } = pendingDeleteSource;
    setBusyMessage('正在删除视频源…');
    try {
      await callSourceApi({ action: 'delete', key });
      setPendingDeleteSource(null);
    } catch {
      console.error('操作失败', 'delete', key);
    } finally {
      setBusyMessage(null);
    }
  };

  const handleAddSource = () => {
    if (!newSource.name || !newSource.key || !newSource.api) return;
    setFeedback(null);
    callSourceApi({
      action: 'add',
      key: newSource.key,
      name: newSource.name,
      api: newSource.api,
      detail: newSource.detail,
    })
      .then(() => {
        setNewSource({
          name: '',
          key: '',
          api: '',
          detail: '',
          disabled: false,
          from: 'custom',
        });
        setShowAddForm(false);
      })
      .catch(() => {
        console.error('操作失败', 'add', newSource);
      });
  };

  // 批量操作相关函数
  const handleToggleBatchMode = () => {
    setBatchMode(!batchMode);
    setSelectedSources(new Set()); // 切换模式时清空选择
    setConfirmBatchDelete(false);
  };

  const handleSelectSource = (key: string, checked: boolean) => {
    const newSelected = new Set(selectedSources);
    if (checked) {
      newSelected.add(key);
    } else {
      newSelected.delete(key);
    }
    setSelectedSources(newSelected);
  };

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      // 只选择可删除的视频源（排除示例源）
      const deletableSources = sources.filter(
        (source) => source.from !== 'config'
      );
      setSelectedSources(new Set(deletableSources.map((source) => source.key)));
    } else {
      setSelectedSources(new Set());
    }
  };

  const handleRequestBatchDelete = () => {
    if (selectedSources.size === 0) {
      setFeedback({ tone: 'error', message: '请先选择要删除的视频源' });
      return;
    }
    setFeedback(null);
    setPendingDeleteSource(null);
    setPendingImport(null);
    setConfirmBatchDelete(true);
  };

  const handleConfirmBatchDelete = async () => {
    const selectedArray = Array.from(selectedSources);
    if (selectedArray.length === 0) {
      setConfirmBatchDelete(false);
      return;
    }

    let successCount = 0;
    let errorCount = 0;
    const errors: string[] = [];
    const failedKeys = new Set<string>();

    for (let i = 0; i < selectedArray.length; i++) {
      const key = selectedArray[i];
      setBusyMessage(`正在删除（${i + 1}/${selectedArray.length}）…`);
      try {
        await callSourceApi({ action: 'delete', key }, { silentError: true });
        successCount++;
      } catch (error) {
        errorCount++;
        failedKeys.add(key);
        const sourceName = sources.find((s) => s.key === key)?.name || key;
        errors.push(
          `${sourceName}: ${
            error instanceof Error ? error.message : '删除失败'
          }`
        );
      }
    }

    setBusyMessage(null);
    setConfirmBatchDelete(false);

    if (errorCount === 0) {
      setFeedback({
        tone: 'success',
        message: `成功删除 ${successCount} 个视频源`,
      });
      setSelectedSources(new Set());
      setBatchMode(false);
    } else {
      setFeedback({
        tone: 'error',
        message: `删除完成：成功 ${successCount} 个，失败 ${errorCount} 个`,
        details: errors,
      });
      setSelectedSources(failedKeys);
    }

    await refreshConfig();
  };

  // 导出配置
  const handleExportConfig = () => {
    try {
      // 构建符合要求的配置格式
      const exportConfig = {
        cache_time: config?.SiteConfig?.SiteInterfaceCacheTime || 7200,
        api_site: {} as Record<string, any>,
      };

      // 将视频源转换为config.json格式
      sources.forEach((source) => {
        if (!source.disabled) {
          exportConfig.api_site[source.key] = {
            api: source.api,
            name: source.name,
            ...(source.detail && { detail: source.detail }),
          };
        }
      });

      // 生成JSON文件并下载
      const dataStr = JSON.stringify(exportConfig, null, 2);
      const dataBlob = new Blob([dataStr], { type: 'application/json' });
      const url = URL.createObjectURL(dataBlob);

      const link = document.createElement('a');
      link.href = url;
      link.download = `config_${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      setFeedback({ tone: 'success', message: '配置文件已导出到下载文件夹' });
    } catch (error) {
      setFeedback({
        tone: 'error',
        message:
          '导出失败: ' + (error instanceof Error ? error.message : '未知错误'),
      });
    }
  };

  // 导入配置
  const handleImportConfig = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    // 检查文件类型
    if (!file.name.toLowerCase().endsWith('.json')) {
      setFeedback({ tone: 'error', message: '请选择 JSON 文件' });
      event.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const content = e.target?.result as string;
        const importConfig = JSON.parse(content);

        // 验证配置格式
        if (
          !importConfig.api_site ||
          typeof importConfig.api_site !== 'object'
        ) {
          setFeedback({
            tone: 'error',
            message: '配置文件格式错误：缺少 api_site 字段',
          });
          return;
        }

        setFeedback(null);
        setPendingDeleteSource(null);
        setConfirmBatchDelete(false);
        setPendingImport({
          entries: Object.entries(importConfig.api_site),
        });
      } catch (error) {
        setFeedback({
          tone: 'error',
          message:
            '配置文件解析失败: ' +
            (error instanceof Error ? error.message : '文件格式错误'),
        });
      }
    };

    reader.onerror = () => {
      setFeedback({ tone: 'error', message: '文件读取失败' });
    };

    reader.readAsText(file);

    // 清空input，允许重复选择同一文件
    event.target.value = '';
  };

  const handleConfirmImport = async () => {
    if (!pendingImport) return;
    const { entries } = pendingImport;
    let successCount = 0;
    let errorCount = 0;
    const errors: string[] = [];

    for (let i = 0; i < entries.length; i++) {
      const [key, source] = entries[i];
      setBusyMessage(`正在导入（${i + 1}/${entries.length}）…`);
      try {
        if (!source || typeof source !== 'object' || Array.isArray(source)) {
          throw new Error(`${key}: 无效的配置对象`);
        }

        const sourceObj = source as {
          api?: string;
          name?: string;
          detail?: string;
        };

        if (!sourceObj.api || !sourceObj.name) {
          throw new Error(`${key}: 缺少必要字段 api 或 name`);
        }

        await callSourceApi(
          {
            action: 'add',
            key,
            name: sourceObj.name,
            api: sourceObj.api,
            detail: sourceObj.detail || '',
          },
          { silentError: true }
        );
        successCount++;
      } catch (error) {
        errorCount++;
        errors.push(
          `${key}: ${error instanceof Error ? error.message : '未知错误'}`
        );
      }
    }

    setBusyMessage(null);
    setPendingImport(null);

    if (errorCount === 0) {
      setFeedback({
        tone: 'success',
        message: `成功导入 ${successCount} 个视频源`,
      });
    } else {
      setFeedback({
        tone: 'error',
        message: `导入完成：成功 ${successCount} 个，失败 ${errorCount} 个`,
        details: errors,
      });
    }
  };

  const handleMoveSource = (from: number, to: number) => {
    if (from < 0 || to < 0 || to >= sources.length || from === to) return;
    setSources((prev) => arrayMove(prev, from, to));
    setOrderChanged(true);
  };

  const handleDragEnd = (event: any) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = sources.findIndex((s) => s.key === active.id);
    const newIndex = sources.findIndex((s) => s.key === over.id);
    handleMoveSource(oldIndex, newIndex);
  };

  const handleSaveOrder = () => {
    const order = sources.map((s) => s.key);
    callSourceApi({ action: 'sort', order })
      .then(() => {
        setOrderChanged(false);
      })
      .catch(() => {
        console.error('操作失败', 'sort', order);
      });
  };

  const selectableSources = sources.filter(
    (source) => source.from !== 'config'
  );

  if (!config) {
    return (
      <div className='text-center text-[rgb(var(--ui-text-muted))]'>
        加载中...
      </div>
    );
  }

  return (
    <div className='space-y-6'>
      <InlineFeedback feedback={feedback} onDismiss={() => setFeedback(null)} />
      {busyMessage && (
        <p role='status' className='text-sm text-[rgb(var(--ui-text-muted))]'>
          {busyMessage}
        </p>
      )}

      {/* 视频源管理工具栏 */}
      <div className='flex items-center justify-between flex-wrap gap-3'>
        <h4 className='text-sm font-medium text-[rgb(var(--ui-text))]'>
          视频源列表
        </h4>

        <div className='flex items-center gap-2 flex-wrap'>
          {/* 批量操作区域 */}
          {!batchMode ? (
            <>
              {/* 普通模式按钮 */}
              <button
                type='button'
                onClick={handleToggleBatchMode}
                className='ui-secondary-button ui-admin-compact'
              >
                批量选择
              </button>

              {/* 导入导出按钮 */}
              <div className='flex items-center gap-1 border-l border-[rgb(var(--ui-border))] pl-2'>
                <label htmlFor='admin-import-sources' className='relative'>
                  <input
                    type='file'
                    id='admin-import-sources'
                    aria-label='导入视频源配置'
                    accept='.json'
                    onChange={handleImportConfig}
                    className='absolute inset-0 w-full h-full opacity-0 cursor-pointer'
                  />
                  <span className='ui-secondary-button ui-admin-compact cursor-pointer'>
                    导入视频源
                  </span>
                </label>

                <button
                  type='button'
                  onClick={handleExportConfig}
                  className='ui-secondary-button ui-admin-compact'
                >
                  导出视频源
                </button>
              </div>

              {/* 添加视频源按钮 */}
              <button
                type='button'
                onClick={() => setShowAddForm(!showAddForm)}
                className={`${
                  showAddForm ? 'ui-secondary-button' : 'ui-primary-button'
                } ui-admin-compact`}
              >
                {showAddForm ? '取消' : '添加视频源'}
              </button>
            </>
          ) : (
            <>
              {/* 批量模式按钮 */}
              <button
                type='button'
                onClick={handleToggleBatchMode}
                className='ui-secondary-button ui-admin-compact'
              >
                退出批量
              </button>

              <div className='flex items-center gap-1 border-l border-[rgb(var(--ui-border))] pl-2'>
                <span className='text-xs text-[rgb(var(--ui-text-muted))]'>
                  已选 {selectedSources.size} 个
                </span>

                <button
                  type='button'
                  onClick={handleRequestBatchDelete}
                  disabled={selectedSources.size === 0 || Boolean(busyMessage)}
                  className='ui-admin-compact ui-admin-danger-button'
                >
                  批量删除
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {pendingDeleteSource && (
        <InlineConfirmBar
          title='确认删除视频源'
          description={`删除视频源「${pendingDeleteSource.name}」后将无法恢复。`}
          confirmLabel='确认删除'
          busy={Boolean(busyMessage)}
          onConfirm={() => void handleConfirmDeleteSource()}
          onCancel={() => setPendingDeleteSource(null)}
        />
      )}

      {confirmBatchDelete && (
        <InlineConfirmBar
          title='确认批量删除'
          description={`即将删除 ${selectedSources.size} 个视频源，此操作不可撤销。`}
          confirmLabel='确认删除'
          busy={Boolean(busyMessage)}
          onConfirm={() => void handleConfirmBatchDelete()}
          onCancel={() => setConfirmBatchDelete(false)}
        />
      )}

      {pendingImport && (
        <InlineConfirmBar
          title='确认导入视频源'
          description={`检测到 ${pendingImport.entries.length} 个视频源，是否继续导入？`}
          confirmLabel='确认导入'
          confirmVariant='primary'
          busy={Boolean(busyMessage)}
          onConfirm={() => void handleConfirmImport()}
          onCancel={() => setPendingImport(null)}
        />
      )}

      {showAddForm && (
        <div className='p-4 bg-[rgb(var(--ui-surface))] rounded-lg border border-[rgb(var(--ui-border))] space-y-4'>
          <div className='grid grid-cols-1 sm:grid-cols-2 gap-4'>
            <input
              type='text'
              aria-label='名称'
              placeholder='名称'
              value={newSource.name}
              onChange={(e) =>
                setNewSource((prev) => ({ ...prev, name: e.target.value }))
              }
              className='px-3 py-2 border border-[rgb(var(--ui-border))] rounded-lg bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))]'
            />
            <input
              type='text'
              aria-label='Key'
              placeholder='Key'
              value={newSource.key}
              onChange={(e) =>
                setNewSource((prev) => ({ ...prev, key: e.target.value }))
              }
              className='px-3 py-2 border border-[rgb(var(--ui-border))] rounded-lg bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))]'
            />
            <input
              type='text'
              aria-label='API 地址'
              placeholder='API 地址'
              value={newSource.api}
              onChange={(e) =>
                setNewSource((prev) => ({ ...prev, api: e.target.value }))
              }
              className='px-3 py-2 border border-[rgb(var(--ui-border))] rounded-lg bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))]'
            />
            <input
              type='text'
              aria-label='Detail 地址（选填）'
              placeholder='Detail 地址（选填）'
              value={newSource.detail}
              onChange={(e) =>
                setNewSource((prev) => ({ ...prev, detail: e.target.value }))
              }
              className='px-3 py-2 border border-[rgb(var(--ui-border))] rounded-lg bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))]'
            />
          </div>
          <div className='flex justify-end'>
            <button
              type='button'
              onClick={handleAddSource}
              disabled={!newSource.name || !newSource.key || !newSource.api}
              className='ui-primary-button ui-admin-compact w-full sm:w-auto'
            >
              添加视频源
            </button>
          </div>
        </div>
      )}

      {/* 视频源表格 */}
      <div
        className='ui-admin-table-region border border-[rgb(var(--ui-border))] rounded-lg max-h-[28rem] overflow-y-auto overflow-x-auto'
        role='region'
        aria-label='管理数据表格，可横向滚动'
        tabIndex={0}
      >
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
          autoScroll={false}
          modifiers={[restrictToVerticalAxis, restrictToParentElement]}
        >
          <table className='min-w-full divide-y divide-[rgb(var(--ui-border))]'>
            <thead className='bg-[rgb(var(--ui-surface))]'>
              <tr>
                {/* 拖拽手柄列 */}
                <th className='px-2 py-3 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  排序
                </th>

                {/* 批量选择列 */}
                {batchMode && (
                  <th className='w-12 px-4 py-3'>
                    <input
                      type='checkbox'
                      aria-label='选择全部可管理视频源'
                      checked={
                        selectableSources.length > 0 &&
                        selectableSources.every((source) =>
                          selectedSources.has(source.key)
                        )
                      }
                      disabled={selectableSources.length === 0}
                      onChange={(e) => handleSelectAll(e.target.checked)}
                      className='w-4 h-4 text-[rgb(var(--ui-accent))] bg-[rgb(var(--ui-surface))] border-[rgb(var(--ui-border))] rounded focus:ring-[rgb(var(--ui-accent))] focus:ring-2 disabled:opacity-50'
                    />
                  </th>
                )}

                <th className='px-6 py-3 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  名称
                </th>
                <th className='px-6 py-3 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  Key
                </th>
                <th className='px-6 py-3 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  API 地址
                </th>
                <th className='px-6 py-3 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  Detail 地址
                </th>
                <th className='px-6 py-3 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  状态
                </th>
                <th className='px-6 py-3 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  操作
                </th>
              </tr>
            </thead>
            <SortableContext
              items={sources.map((s) => s.key)}
              strategy={verticalListSortingStrategy}
            >
              <tbody className='divide-y divide-[rgb(var(--ui-border))]'>
                {sources.map((source, index) => (
                  <DraggableRow
                    key={source.key}
                    source={source}
                    index={index}
                    sourceCount={sources.length}
                    onMove={handleMoveSource}
                    batchMode={batchMode}
                    selectedSources={selectedSources}
                    onSelectSource={handleSelectSource}
                    onToggleEnable={handleToggleEnable}
                    onDelete={handleDelete}
                  />
                ))}
              </tbody>
            </SortableContext>
          </table>
        </DndContext>
      </div>

      {/* 保存排序按钮 */}
      {orderChanged && (
        <div className='flex justify-end'>
          <button
            onClick={handleSaveOrder}
            className='ui-primary-button ui-admin-compact'
          >
            保存排序
          </button>
        </div>
      )}
    </div>
  );
};

// 新增站点配置组件
const SiteConfigComponent = ({ config }: { config: AdminConfig | null }) => {
  const [siteSettings, setSiteSettings] = useState<SiteConfig>({
    SiteName: '',
    Announcement: '',
    SearchDownstreamMaxPage: 1,
    SiteInterfaceCacheTime: 7200,
    ImageProxy: '',
    DoubanProxy: '',
  });
  // 保存状态
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackState>(null);

  const storageType = useRuntimeStorageType();
  const isD1Storage = storageType === 'd1';
  const isUpstashStorage = storageType === 'upstash';
  const isEnvManaged = isD1Storage || isUpstashStorage;

  useEffect(() => {
    if (config?.SiteConfig) {
      setSiteSettings({
        ...config.SiteConfig,
        ImageProxy: config.SiteConfig.ImageProxy || '',
        DoubanProxy: config.SiteConfig.DoubanProxy || '',
        PlaybackDebugEnabled: undefined,
      });
    }
  }, [config]);

  // 保存站点配置
  const handleSave = async () => {
    try {
      setSaving(true);
      setFeedback(null);
      const resp = await fetch('/api/admin/site', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...siteSettings }),
      });

      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || `保存失败: ${resp.status}`);
      }

      setFeedback({ tone: 'success', message: '保存成功，请刷新页面' });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : '保存失败',
      });
    } finally {
      setSaving(false);
    }
  };

  if (!config) {
    return (
      <div className='text-center text-[rgb(var(--ui-text-muted))]'>
        加载中...
      </div>
    );
  }

  return (
    <div className='space-y-6'>
      <InlineFeedback feedback={feedback} onDismiss={() => setFeedback(null)} />

      {isEnvManaged && (
        <p className='rounded-lg border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] px-4 py-3 text-xs text-[rgb(var(--ui-text-muted))]'>
          当前为 {isD1Storage ? 'D1' : 'Upstash'}{' '}
          存储环境，站点名称、站点公告、图片代理及豆瓣代理请通过环境变量修改。
        </p>
      )}

      <fieldset className='ui-admin-field-group space-y-4'>
        <legend>站点信息</legend>
        {/* 站点名称 */}
        <div>
          <label
            htmlFor='admin-site-name'
            className={`block text-sm font-medium text-[rgb(var(--ui-text))] mb-2 ${
              isEnvManaged ? 'opacity-50' : ''
            }`}
          >
            站点名称
          </label>
          <input
            type='text'
            id='admin-site-name'
            aria-label='站点名称'
            value={siteSettings.SiteName}
            onChange={(e) =>
              !isEnvManaged &&
              setSiteSettings((prev) => ({ ...prev, SiteName: e.target.value }))
            }
            disabled={isEnvManaged}
            className={`w-full px-3 py-2 border border-[rgb(var(--ui-border))] rounded-lg bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))] focus:ring-2 focus:ring-[rgb(var(--ui-accent))] focus:border-transparent ${
              isEnvManaged ? 'opacity-50 cursor-not-allowed' : ''
            }`}
          />
        </div>

        {/* 站点公告 */}
        <div>
          <label
            htmlFor='admin-site-announcement'
            className={`block text-sm font-medium text-[rgb(var(--ui-text))] mb-2 ${
              isEnvManaged ? 'opacity-50' : ''
            }`}
          >
            站点公告
          </label>
          <textarea
            id='admin-site-announcement'
            aria-label='站点公告'
            value={siteSettings.Announcement}
            onChange={(e) =>
              !isEnvManaged &&
              setSiteSettings((prev) => ({
                ...prev,
                Announcement: e.target.value,
              }))
            }
            disabled={isEnvManaged}
            rows={3}
            className={`w-full px-3 py-2 border border-[rgb(var(--ui-border))] rounded-lg bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))] focus:ring-2 focus:ring-[rgb(var(--ui-accent))] focus:border-transparent ${
              isEnvManaged ? 'opacity-50 cursor-not-allowed' : ''
            }`}
          />
        </div>
      </fieldset>
      <fieldset className='ui-admin-field-group space-y-4'>
        <legend>搜索与缓存</legend>
        {/* 搜索接口可拉取最大页数 */}
        <div>
          <label
            htmlFor='admin-search-max-pages'
            className='block text-sm font-medium text-[rgb(var(--ui-text))] mb-2'
          >
            搜索接口可拉取最大页数
          </label>
          <input
            type='number'
            min={1}
            id='admin-search-max-pages'
            aria-label='搜索下游最大页数'
            value={siteSettings.SearchDownstreamMaxPage}
            onChange={(e) =>
              setSiteSettings((prev) => ({
                ...prev,
                SearchDownstreamMaxPage: Number(e.target.value),
              }))
            }
            className='w-full px-3 py-2 border border-[rgb(var(--ui-border))] rounded-lg bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))] focus:ring-2 focus:ring-[rgb(var(--ui-accent))] focus:border-transparent'
          />
        </div>

        {/* 站点接口缓存时间 */}
        <div>
          <label
            htmlFor='admin-site-cache-time'
            className='block text-sm font-medium text-[rgb(var(--ui-text))] mb-2'
          >
            站点接口缓存时间（秒）
          </label>
          <input
            type='number'
            min={1}
            id='admin-site-cache-time'
            aria-label='站点接口缓存时间'
            value={siteSettings.SiteInterfaceCacheTime}
            onChange={(e) =>
              setSiteSettings((prev) => ({
                ...prev,
                SiteInterfaceCacheTime: Number(e.target.value),
              }))
            }
            className='w-full px-3 py-2 border border-[rgb(var(--ui-border))] rounded-lg bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))] focus:ring-2 focus:ring-[rgb(var(--ui-accent))] focus:border-transparent'
          />
        </div>
      </fieldset>
      <fieldset className='ui-admin-field-group space-y-4'>
        <legend>图片与豆瓣服务</legend>
        {/* 图片代理 */}
        <div>
          <label
            htmlFor='admin-image-proxy'
            className={`block text-sm font-medium text-[rgb(var(--ui-text))] mb-2 ${
              isEnvManaged ? 'opacity-50' : ''
            }`}
          >
            图片代理前缀
          </label>
          <input
            type='text'
            placeholder='例如: https://imageproxy.example.com/?url='
            id='admin-image-proxy'
            aria-label='图片代理'
            value={siteSettings.ImageProxy}
            onChange={(e) =>
              !isEnvManaged &&
              setSiteSettings((prev) => ({
                ...prev,
                ImageProxy: e.target.value,
              }))
            }
            disabled={isEnvManaged}
            className={`w-full px-3 py-2 border border-[rgb(var(--ui-border))] rounded-lg bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))] focus:ring-2 focus:ring-[rgb(var(--ui-accent))] focus:border-transparent ${
              isEnvManaged ? 'opacity-50 cursor-not-allowed' : ''
            }`}
          />
          <p className='mt-1 text-xs text-[rgb(var(--ui-text-muted))]'>
            用于代理图片访问，解决跨域或访问限制问题。留空则不使用代理。
          </p>
        </div>

        {/* 豆瓣代理设置 */}
        <div>
          <label
            htmlFor='admin-douban-proxy'
            className={`block text-sm font-medium text-[rgb(var(--ui-text))] mb-2 ${
              isEnvManaged ? 'opacity-50' : ''
            }`}
          >
            豆瓣代理地址
          </label>
          <input
            type='text'
            placeholder='例如: https://proxy.example.com/fetch?url='
            id='admin-douban-proxy'
            aria-label='豆瓣代理'
            value={siteSettings.DoubanProxy}
            onChange={(e) =>
              !isEnvManaged &&
              setSiteSettings((prev) => ({
                ...prev,
                DoubanProxy: e.target.value,
              }))
            }
            disabled={isEnvManaged}
            className={`w-full px-3 py-2 border border-[rgb(var(--ui-border))] rounded-lg bg-[rgb(var(--ui-surface))] text-[rgb(var(--ui-text))] focus:ring-2 focus:ring-[rgb(var(--ui-accent))] focus:border-transparent ${
              isEnvManaged ? 'opacity-50 cursor-not-allowed' : ''
            }`}
          />
          <p className='mt-1 text-xs text-[rgb(var(--ui-text-muted))]'>
            用于代理豆瓣数据访问，解决跨域或访问限制问题。留空则使用服务端API。
          </p>
        </div>
      </fieldset>
      {/* 操作按钮 */}
      <div className='flex justify-end'>
        <button
          type='button'
          onClick={handleSave}
          disabled={saving}
          className='ui-primary-button ui-admin-compact'
        >
          {saving ? '保存中…' : '保存站点配置'}
        </button>
      </div>
    </div>
  );
};

const AiUsageMonitor = () => {
  const [report, setReport] = useState<AiUsageReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchUsage = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await fetch('/api/admin/ai-usage?days=7&limit=20');
      const data = (await response.json().catch(() => ({}))) as
        | AiUsageReport
        | { error?: string; details?: string };

      if (!response.ok) {
        throw new Error(
          'error' in data
            ? data.details || data.error || `获取失败: ${response.status}`
            : `获取失败: ${response.status}`
        );
      }

      setReport(data as AiUsageReport);
    } catch (err) {
      const message = err instanceof Error ? err.message : '获取 AI 用量失败';
      setError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchUsage();
  }, [fetchUsage]);

  const formatTime = (value: number | null) => {
    if (value === null || value === undefined) return '-';
    return new Date(value).toLocaleString('zh-CN', {
      hour12: false,
    });
  };

  const endpointLabel = (endpoint: AiUsageSubject['endpoint']) =>
    endpoint === 'find' ? 'AI 识别' : '结果加载';

  const renderSubjectTable = ({
    title,
    emptyText,
    subjects,
  }: {
    title: string;
    emptyText: string;
    subjects: AiUsageSubject[];
  }) => (
    <div className='space-y-2'>
      <h5 className='text-sm font-medium text-[rgb(var(--ui-text))]'>
        {title}
      </h5>
      <div
        className='ui-admin-table-region border border-[rgb(var(--ui-border))] rounded-lg overflow-x-auto'
        role='region'
        aria-label='管理数据表格，可横向滚动'
        tabIndex={0}
      >
        <table className='min-w-full divide-y divide-[rgb(var(--ui-border))]'>
          <thead className='bg-[rgb(var(--ui-surface))]'>
            <tr>
              <th className='px-4 py-3 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                对象
              </th>
              <th className='px-4 py-3 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                接口
              </th>
              <th className='px-4 py-3 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                今天次数
              </th>
              <th className='px-4 py-3 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                最近更新
              </th>
            </tr>
          </thead>
          <tbody className='divide-y divide-[rgb(var(--ui-border))]'>
            {subjects.length === 0 ? (
              <tr>
                <td
                  colSpan={4}
                  className='px-4 py-6 text-center text-sm text-[rgb(var(--ui-text-muted))]'
                >
                  {emptyText}
                </td>
              </tr>
            ) : (
              subjects.map((item) => (
                <tr key={`${item.scope}:${item.endpoint}:${item.subject}`}>
                  <td className='px-4 py-3 text-sm text-[rgb(var(--ui-text))]'>
                    {item.subject}
                  </td>
                  <td className='px-4 py-3 text-sm text-[rgb(var(--ui-text))]'>
                    {endpointLabel(item.endpoint)}
                  </td>
                  <td className='px-4 py-3 text-sm text-right font-medium text-[rgb(var(--ui-text))]'>
                    {item.count}
                  </td>
                  <td className='px-4 py-3 text-sm text-[rgb(var(--ui-text))]'>
                    {formatTime(item.updatedAt)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );

  return (
    <div className='space-y-5'>
      <div className='flex items-center justify-between gap-3 flex-wrap'>
        <div>
          <h4 className='text-sm font-medium text-[rgb(var(--ui-text))]'>
            AI 找片用量
          </h4>
          <p className='mt-1 text-xs text-[rgb(var(--ui-text-muted))]'>
            这里展示每日调用量和今天占用最高的用户或 IP。
          </p>
        </div>
        <button
          type='button'
          onClick={fetchUsage}
          disabled={loading}
          className='ui-secondary-button ui-admin-compact'
        >
          {loading ? '刷新中…' : '刷新用量'}
        </button>
      </div>

      {error && (
        <div
          role='alert'
          className='rounded-lg border border-[rgb(var(--ui-critical))] bg-[rgb(var(--ui-critical)/0.1)] px-4 py-3 text-sm text-[rgb(var(--ui-critical))]'
        >
          {error}
        </div>
      )}

      {!report && !error && (
        <div className='text-sm text-[rgb(var(--ui-text-muted))]'>
          {loading ? '正在读取 AI 用量...' : '暂无用量数据'}
        </div>
      )}

      {report && (
        <>
          <div
            className='ui-admin-table-region border border-[rgb(var(--ui-border))] rounded-lg overflow-x-auto'
            role='region'
            aria-label='管理数据表格，可横向滚动'
            tabIndex={0}
          >
            <table className='min-w-full divide-y divide-[rgb(var(--ui-border))]'>
              <thead className='bg-[rgb(var(--ui-surface))]'>
                <tr>
                  <th className='px-4 py-3 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                    日期
                  </th>
                  <th className='px-4 py-3 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                    AI 识别
                  </th>
                  <th className='px-4 py-3 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                    结果加载
                  </th>
                  <th className='px-4 py-3 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                    合计
                  </th>
                </tr>
              </thead>
              <tbody className='divide-y divide-[rgb(var(--ui-border))]'>
                {report.days.map((day) => (
                  <tr key={day.dayKey}>
                    <td className='px-4 py-3 text-sm tabular-nums text-[rgb(var(--ui-text))]'>
                      {day.dayKey}
                    </td>
                    <td className='px-4 py-3 text-sm text-right tabular-nums text-[rgb(var(--ui-text))]'>
                      {day.find}
                    </td>
                    <td className='px-4 py-3 text-sm text-right tabular-nums text-[rgb(var(--ui-text))]'>
                      {day.group}
                    </td>
                    <td className='px-4 py-3 text-sm text-right tabular-nums font-medium text-[rgb(var(--ui-text))]'>
                      {day.total}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className='space-y-5'>
            {renderSubjectTable({
              title: '用户用量排行',
              emptyText: '今天还没有用户用量记录',
              subjects: report.topUsers || [],
            })}
            {renderSubjectTable({
              title: 'IP 用量排行',
              emptyText: '今天还没有 IP 用量记录',
              subjects: report.topIps || [],
            })}
          </div>
        </>
      )}
    </div>
  );
};

const formatDebugTime = (value: number | null) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '-';
  }
  const minutes = Math.floor(value / 60);
  const seconds = Math.floor(value % 60)
    .toString()
    .padStart(2, '0');
  return `${minutes}:${seconds}`;
};

const formatCreatedAt = (value: number) => {
  if (!value) {
    return '-';
  }
  return new Date(value).toLocaleString('zh-CN', {
    hour12: false,
  });
};

const stringifyDebugDetails = (details: unknown) => {
  if (details == null) {
    return '';
  }
  if (typeof details === 'string') {
    return details;
  }
  try {
    return JSON.stringify(details);
  } catch {
    return String(details);
  }
};

const formatPlaybackDebugLogsForExport = (
  logs: PlaybackDebugLogEntry[],
  enabled: boolean | undefined
) => {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      enabled: Boolean(enabled),
      count: logs.length,
      logs,
    },
    null,
    2
  );
};

function debugCohortLabel(details: unknown) {
  const testSession = (details as { testSession?: unknown } | null)
    ?.testSession;
  if (typeof testSession === 'boolean')
    return testSession ? '测试会话' : '普通会话';
  return '';
}

type DashboardViewProps = {
  onExpandDashboard?: (button: HTMLButtonElement) => void;
};

const PlaybackQualityDashboard = ({
  onExpandDashboard,
  enabled,
  onEnabledChange,
}: DashboardViewProps & {
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
}) => {
  const [data, setData] = useState<PlaybackDebugLogResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [copying, setCopying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<FeedbackState>(null);

  const [saving, setSaving] = useState(false);

  async function toggleDebug() {
    setSaving(true);
    setFeedback(null);
    try {
      const nextEnabled = !enabled;
      const response = await fetch('/api/admin/playback-debug', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      if (!response.ok) throw new Error('保存调试开关失败');
      onEnabledChange(nextEnabled);
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : '保存调试开关失败',
      });
    } finally {
      setSaving(false);
    }
  }

  const fetchLogs = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await fetch('/api/admin/playback-debug?limit=100');
      const payload = (await response.json().catch(() => ({}))) as
        | PlaybackDebugLogResponse
        | { error?: string };
      if (!response.ok) {
        throw new Error(
          'error' in payload && payload.error
            ? payload.error
            : `读取失败: ${response.status}`
        );
      }
      const result = payload as PlaybackDebugLogResponse;
      setData(result);
      onEnabledChange(result.enabled);
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取播放调试日志失败');
    } finally {
      setLoading(false);
    }
  }, [onEnabledChange]);

  const logs = data?.logs || [];

  const handleCopyLogs = async () => {
    if (logs.length === 0 || copying) {
      return;
    }

    try {
      setCopying(true);
      setFeedback(null);
      const text = formatPlaybackDebugLogsForExport(logs, enabled);
      await navigator.clipboard.writeText(text);
      setFeedback({
        tone: 'success',
        message: `已复制 ${logs.length} 条播放调试日志`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : '复制日志失败',
      });
    } finally {
      setCopying(false);
    }
  };

  return (
    <div className='space-y-4'>
      {onExpandDashboard && (
        <button
          type='button'
          className='ui-dashboard-expand ui-secondary-button ui-admin-compact'
          onClick={(event) => onExpandDashboard(event.currentTarget)}
        >
          展开看板
        </button>
      )}
      <PlaybackQualityMetrics />
      <details className='space-y-3'>
        <summary className='cursor-pointer font-semibold'>
          播放调试日志（采集{enabled ? '已开启' : '已关闭'}）
        </summary>
        <InlineFeedback
          feedback={feedback}
          onDismiss={() => setFeedback(null)}
        />
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <div>
            <div className='flex items-center gap-3 text-sm'>
              <Switch
                id='admin-playback-debug'
                checked={enabled}
                disabled={loading || saving}
                label='记录管理员播放调试日志'
                onCheckedChange={() => void toggleDebug()}
              />
              <label
                htmlFor='admin-playback-debug'
                className='cursor-pointer text-[rgb(var(--ui-text))]'
              >
                记录管理员播放调试日志
              </label>
            </div>
            <p className='mt-1 text-xs text-[rgb(var(--ui-text-muted))]'>
              近 7 天最多 100
              条管理员日志，包含所有会话分组。关闭详细日志后仍统计播放质量。
            </p>
          </div>
          <div className='flex flex-wrap items-center gap-2'>
            <button
              type='button'
              onClick={() => void handleCopyLogs()}
              disabled={loading || copying || logs.length === 0}
              className='rounded-md border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] px-4 py-2 text-sm font-medium text-[rgb(var(--ui-text))] transition-colors hover:bg-[rgb(var(--ui-surface-strong))] disabled:cursor-not-allowed disabled:opacity-50'
            >
              {copying ? '复制中…' : '复制日志'}
            </button>
            <button
              type='button'
              onClick={() => void fetchLogs()}
              disabled={loading || saving}
              className='ui-secondary-button ui-admin-compact'
            >
              {loading ? '读取中…' : data ? '刷新日志' : '读取最近日志'}
            </button>
          </div>
        </div>

        {error && (
          <div className='rounded-lg border border-[rgb(var(--ui-critical))] bg-[rgb(var(--ui-critical)/0.1)] p-3 text-sm text-[rgb(var(--ui-critical))]'>
            {error}
          </div>
        )}

        {data && !error && !loading && logs.length === 0 && (
          <div className='rounded-lg border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] p-6 text-center text-sm text-[rgb(var(--ui-text-muted))]'>
            暂无播放调试日志
          </div>
        )}

        {logs.length > 0 && (
          <div
            className='ui-admin-table-region overflow-x-auto rounded-lg border border-[rgb(var(--ui-border))]'
            role='region'
            aria-label='管理数据表格，可横向滚动'
            tabIndex={0}
          >
            <table className='min-w-full divide-y divide-[rgb(var(--ui-border))] text-sm'>
              <thead className='bg-[rgb(var(--ui-surface))]'>
                <tr>
                  <th className='px-3 py-2 text-left font-medium text-[rgb(var(--ui-text-muted))]'>
                    时间
                  </th>
                  <th className='px-3 py-2 text-left font-medium text-[rgb(var(--ui-text-muted))]'>
                    事件
                  </th>
                  <th className='px-3 py-2 text-left font-medium text-[rgb(var(--ui-text-muted))]'>
                    播放位置
                  </th>
                  <th className='px-3 py-2 text-left font-medium text-[rgb(var(--ui-text-muted))]'>
                    影片/来源
                  </th>
                  <th className='px-3 py-2 text-left font-medium text-[rgb(var(--ui-text-muted))]'>
                    策略
                  </th>
                  <th className='px-3 py-2 text-left font-medium text-[rgb(var(--ui-text-muted))]'>
                    详情
                  </th>
                </tr>
              </thead>
              <tbody className='divide-y divide-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))]'>
                {logs.map((log) => (
                  <tr key={log.id}>
                    <td className='whitespace-nowrap px-3 py-2 text-[rgb(var(--ui-text))]'>
                      {formatCreatedAt(log.createdAt)}
                    </td>
                    <td className='whitespace-nowrap px-3 py-2 font-medium text-[rgb(var(--ui-text))]'>
                      {Object.prototype.hasOwnProperty.call(
                        playbackQoeMessages,
                        log.eventType
                      )
                        ? playbackQoeMessages[
                            log.eventType as keyof typeof playbackQoeMessages
                          ]
                        : log.eventType}
                      <div className='text-xs font-normal'>
                        {debugCohortLabel(log.details)}
                      </div>
                    </td>
                    <td className='whitespace-nowrap px-3 py-2 text-[rgb(var(--ui-text))]'>
                      {formatDebugTime(log.currentTime)}
                    </td>
                    <td className='min-w-[180px] px-3 py-2 text-[rgb(var(--ui-text))]'>
                      <div>{log.title || '-'}</div>
                      <div className='text-xs text-[rgb(var(--ui-text-muted))]'>
                        {log.sourceKey || log.playbackDomain || '-'}
                      </div>
                    </td>
                    <td className='min-w-[180px] px-3 py-2 text-xs text-[rgb(var(--ui-text-muted))]'>
                      <div>运行时：{log.runtime || '-'}</div>
                      <div>过滤：{log.playlistFilter || '-'}</div>
                      <div>分片：{log.segmentMode || '-'}</div>
                    </td>
                    <td className='max-w-[360px] px-3 py-2 text-xs text-[rgb(var(--ui-text-muted))]'>
                      <details>
                        <summary tabIndex={0} className='cursor-pointer'>
                          查看完整日志
                        </summary>
                        <pre className='mt-2 whitespace-pre-wrap break-all'>
                          {JSON.stringify(log, null, 2)}
                        </pre>
                      </details>
                      <div className='break-all'>
                        <div className='line-clamp-3'>
                          {stringifyDebugDetails(log.details) || '-'}
                        </div>
                        {log.userAgent && (
                          <div className='mt-1 line-clamp-2'>
                            {log.userAgent}
                          </div>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </div>
  );
};

type ManagementGroupId = (typeof managementSettingsGroups)[number]['id'];
type ManagementSection =
  (typeof managementSettingsGroups)[number]['items'][number]['id'];

export function AdminSettings({
  groupId,
  initialSection,
  onExpandDashboard,
  tvMode = false,
}: DashboardViewProps & {
  groupId: ManagementGroupId;
  initialSection?: ManagementSection;
  tvMode?: boolean;
}) {
  const group =
    managementSettingsGroups.find((item) => item.id === groupId) ||
    managementSettingsGroups[0];
  const [selectedSections, setSelectedSections] = useState<
    Partial<Record<ManagementGroupId, ManagementSection>>
  >(initialSection ? { [groupId]: initialSection } : {});
  const activeSection = selectedSections[groupId] || group.items[0].id;

  const [config, setConfig] = useState<AdminConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [role, setRole] = useState<'owner' | 'admin' | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetFeedback, setResetFeedback] = useState<FeedbackState>(null);
  const [mountedSections, setMountedSections] = useState<
    Record<string, boolean>
  >({});
  useEffect(() => {
    setMountedSections((prev) => ({ ...prev, [activeSection]: true }));
  }, [activeSection]);
  useEffect(() => {
    if (!initialSection) return;
    const target = managementSettingsGroups.find((item) =>
      item.items.some((entry) => entry.id === initialSection)
    );
    if (target)
      setSelectedSections((prev) => ({ ...prev, [target.id]: initialSection }));
  }, [initialSection]);

  // 获取管理员配置
  // showLoading 用于控制是否在请求期间显示整体加载骨架。
  const fetchConfig = useCallback(async (showLoading = false) => {
    try {
      if (showLoading) {
        setLoading(true);
      }

      const response = await fetch(`/api/admin/config`, {
        cache: 'no-store',
      });

      if (!response.ok) {
        const data = (await response.json()) as any;
        throw new Error(`获取配置失败: ${data.error}`);
      }

      const data = (await response.json()) as AdminConfigResult;
      setConfig(data.Config);
      setRole(data.Role);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '获取配置失败';
      setError(msg);
    } finally {
      if (showLoading) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    // 首次加载时显示骨架
    fetchConfig(true);
  }, [fetchConfig]);

  // 重置配置处理函数
  const handleConfirmResetConfig = async () => {
    setResetting(true);
    setResetFeedback(null);
    try {
      const response = await fetch(`/api/admin/reset`);
      if (!response.ok) {
        throw new Error(`重置失败: ${response.status}`);
      }
      setConfirmReset(false);
      setResetFeedback({ tone: 'success', message: '重置成功，请刷新页面！' });
    } catch (err) {
      setResetFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : '重置失败',
      });
    } finally {
      setResetting(false);
    }
  };

  if (loading) {
    return (
      <div className='space-y-4' role='status' aria-label='正在加载管理配置'>
        {Array.from({ length: 3 }, (_, index) => (
          <div
            key={index}
            className='h-20 animate-pulse rounded-ui-sm bg-[rgb(var(--ui-surface-strong))]'
          />
        ))}
      </div>
    );
  }
  if (error) {
    return (
      <div role='alert' className='space-y-3'>
        <p>管理配置加载失败</p>
        <p>{error}</p>
        <button
          className='ui-secondary-button'
          onClick={() => {
            setError(null);
            fetchConfig(true);
          }}
        >
          重新加载
        </button>
      </div>
    );
  }
  const panels = {
    siteConfig: {
      content: <SiteConfigComponent config={config} />,
    },
    videoSource: {
      content: (
        <VideoSourceConfig config={config} refreshConfig={fetchConfig} />
      ),
    },
    userConfig: {
      content: (
        <UserConfig config={config} role={role} refreshConfig={fetchConfig} />
      ),
    },
    inviteConfig: {
      content: <InviteConfig />,
    },
    aiUsage: {
      content: <AiUsageMonitor />,
    },
    playbackDebug: {
      content: (
        <PlaybackQualityDashboard
          onExpandDashboard={onExpandDashboard}
          enabled={Boolean(config?.SiteConfig.PlaybackDebugEnabled)}
          onEnabledChange={(enabled) =>
            setConfig(
              (current) =>
                current && {
                  ...current,
                  SiteConfig: {
                    ...current.SiteConfig,
                    PlaybackDebugEnabled: enabled,
                  },
                }
            )
          }
        />
      ),
    },
  };

  return (
    <div
      className='ui-admin-embedded ui-admin-page'
      data-admin-settings
      data-tv-mode={tvMode || undefined}
    >
      <div className='ui-admin-heading'>
        <h3 className='text-lg font-semibold'>{group.label}</h3>
        {config && role === 'owner' && (
          <button
            type='button'
            onClick={() => {
              setResetFeedback(null);
              setConfirmReset(true);
            }}
            className='ui-admin-sort-button text-[rgb(var(--ui-critical))]'
          >
            重置全部配置
          </button>
        )}
      </div>
      <InlineFeedback
        feedback={resetFeedback}
        onDismiss={() => setResetFeedback(null)}
      />
      {confirmReset && (
        <InlineConfirmBar
          title='确认重置全部配置'
          description='此操作将重置用户封禁和管理员设置、自定义视频源，站点配置将重置为默认值，是否继续？'
          confirmLabel='确认重置'
          busy={resetting}
          onConfirm={() => void handleConfirmResetConfig()}
          onCancel={() => setConfirmReset(false)}
        />
      )}
      <div
        role='tablist'
        aria-label={group.label}
        className='ui-admin-tabs'
        onKeyDown={(event) => {
          if (
            tvMode ||
            !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)
          )
            return;
          event.preventDefault();
          const index = group.items.findIndex(
            (item) => item.id === activeSection
          );
          const next =
            event.key === 'Home'
              ? group.items[0]
              : event.key === 'End'
              ? group.items[group.items.length - 1]
              : group.items[
                  (index +
                    (event.key === 'ArrowRight' ? 1 : group.items.length - 1)) %
                    group.items.length
                ];
          setSelectedSections((prev) => ({ ...prev, [groupId]: next.id }));
          document.getElementById(`admin-tab-${next.id}`)?.focus();
        }}
      >
        {group.items.map((item) => (
          <button
            key={item.id}
            id={`admin-tab-${item.id}`}
            role='tab'
            aria-selected={activeSection === item.id}
            data-active={activeSection === item.id ? 'true' : undefined}
            aria-controls={`admin-${item.id}`}
            tabIndex={tvMode || activeSection === item.id ? 0 : -1}
            type='button'
            onClick={() =>
              setSelectedSections((prev) => ({ ...prev, [groupId]: item.id }))
            }
          >
            {item.label}
          </button>
        ))}
      </div>
      {managementSettingsGroups
        .flatMap((entry) => [...entry.items])
        .map((item) =>
          mountedSections[item.id] || item.id === activeSection ? (
            <section
              key={item.id}
              id={`admin-${item.id}`}
              role='tabpanel'
              aria-labelledby={`admin-tab-${item.id}`}
              hidden={activeSection !== item.id}
              className='ui-admin-section'
            >
              <div className='ui-admin-section-heading'>
                <p>{item.description}</p>
              </div>
              <div className='ui-admin-section-body'>
                {panels[item.id].content}
              </div>
            </section>
          ) : null
        )}
    </div>
  );
}
