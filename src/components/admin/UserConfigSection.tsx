'use client';

import { Fragment, useEffect, useState } from 'react';

import { AdminConfig } from '@/lib/admin.types';
import { getRuntimeCurrentUser } from '@/lib/auth';

import Switch from '@/components/ui/Switch';

import {
  type FeedbackState,
  InlineFeedback,
  useRuntimeStorageType,
} from './admin-shared';

const inputClass =
  'w-full rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] px-3 py-2 text-sm text-[rgb(var(--ui-text))] focus:border-[rgb(var(--ui-accent))] focus:outline-none';

interface UserConfigSectionProps {
  config: AdminConfig | null;
  role: 'owner' | 'admin' | null;
  refreshConfig: () => Promise<void>;
}

type InlineRowState =
  | { username: string; mode: 'password'; password: string }
  | { username: string; mode: 'ban' | 'delete' }
  | null;

export function UserConfigSection({
  config,
  role,
  refreshConfig,
}: UserConfigSectionProps) {
  const [enableRegistration, setEnableRegistration] = useState(false);
  const [showAddUserForm, setShowAddUserForm] = useState(false);
  const [newUser, setNewUser] = useState({ username: '', password: '' });
  const [inlineRow, setInlineRow] = useState<InlineRowState>(null);
  const [feedback, setFeedback] = useState<FeedbackState>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const currentUsername = getRuntimeCurrentUser()?.username || null;
  const storageType = useRuntimeStorageType();
  const isD1Storage = storageType === 'd1';
  const isUpstashStorage = storageType === 'upstash';
  const isEnvManaged = isD1Storage || isUpstashStorage;

  useEffect(() => {
    if (config?.UserConfig) {
      setEnableRegistration(config.UserConfig.AllowRegister);
    }
  }, [config]);

  const toggleAllowRegister = async (value: boolean) => {
    try {
      setFeedback(null);
      setEnableRegistration(value);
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
      setEnableRegistration(!value);
    }
  };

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
      await refreshConfig();
      return true;
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : '操作失败',
      });
      return false;
    }
  };

  const handleAddUser = async () => {
    if (!newUser.username || !newUser.password) return;
    const ok = await handleUserAction(
      'add',
      newUser.username,
      newUser.password
    );
    if (ok) {
      setNewUser({ username: '', password: '' });
      setShowAddUserForm(false);
    }
  };

  const handleConfirmInlineAction = async () => {
    if (!inlineRow) return;
    setActionBusy(true);
    try {
      let ok = false;
      if (inlineRow.mode === 'password') {
        if (!inlineRow.password) return;
        ok = await handleUserAction(
          'changePassword',
          inlineRow.username,
          inlineRow.password
        );
      } else if (inlineRow.mode === 'ban') {
        ok = await handleUserAction('ban', inlineRow.username);
      } else {
        ok = await handleUserAction('deleteUser', inlineRow.username);
      }
      if (ok) {
        setInlineRow(null);
      }
    } finally {
      setActionBusy(false);
    }
  };

  if (!config) {
    return (
      <div className='text-sm text-[rgb(var(--ui-text-muted))]'>加载中…</div>
    );
  }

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
    <div className='space-y-5'>
      <InlineFeedback feedback={feedback} onDismiss={() => setFeedback(null)} />

      <div className='flex flex-wrap items-center justify-between gap-3'>
        <h2 className='text-base font-semibold text-[rgb(var(--ui-text))]'>
          用户列表
        </h2>
        <div className='flex flex-wrap items-center gap-3'>
          {isEnvManaged ? (
            <span
              className='text-xs text-[rgb(var(--ui-text-muted))]'
              title={`${
                isD1Storage ? 'D1' : 'Upstash'
              } 环境下请通过环境变量修改自助注册开关`}
            >
              自助注册：环境变量托管（{enableRegistration ? '已开启' : '已关闭'}
              ）
            </span>
          ) : (
            <div className='flex items-center gap-2.5'>
              <label
                htmlFor='admin-allow-register'
                className='cursor-pointer text-sm text-[rgb(var(--ui-text))]'
              >
                允许新用户注册
              </label>
              <Switch
                checked={enableRegistration}
                id='admin-allow-register'
                label='允许新用户注册'
                onCheckedChange={() =>
                  void toggleAllowRegister(!enableRegistration)
                }
              />
            </div>
          )}

          <button
            type='button'
            onClick={() => {
              setShowAddUserForm((prev) => !prev);
              setInlineRow(null);
            }}
            className={`${
              showAddUserForm ? 'ui-secondary-button' : 'ui-primary-button'
            } ui-admin-compact`}
          >
            {showAddUserForm ? '取消' : '添加用户'}
          </button>
        </div>
      </div>

      {showAddUserForm && (
        <div className='rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] p-4'>
          <div className='flex flex-col gap-3 sm:flex-row sm:items-end'>
            <div className='flex-1'>
              <label
                htmlFor='admin-new-username'
                className='mb-1.5 block text-sm font-medium text-[rgb(var(--ui-text))]'
              >
                用户名
              </label>
              <input
                id='admin-new-username'
                type='text'
                placeholder='输入用户名'
                value={newUser.username}
                onChange={(e) =>
                  setNewUser((prev) => ({ ...prev, username: e.target.value }))
                }
                className={inputClass}
              />
            </div>
            <div className='flex-1'>
              <label
                htmlFor='admin-new-password'
                className='mb-1.5 block text-sm font-medium text-[rgb(var(--ui-text))]'
              >
                初始密码
              </label>
              <input
                id='admin-new-password'
                type='password'
                placeholder='输入初始密码'
                value={newUser.password}
                onChange={(e) =>
                  setNewUser((prev) => ({ ...prev, password: e.target.value }))
                }
                className={inputClass}
              />
            </div>
            <button
              type='button'
              onClick={() => void handleAddUser()}
              disabled={!newUser.username || !newUser.password}
              className='ui-primary-button ui-admin-compact w-full sm:w-auto'
            >
              添加用户
            </button>
          </div>
        </div>
      )}

      <div
        className='ui-admin-table-region overflow-x-auto'
        role='region'
        aria-label='用户数据表格'
        tabIndex={0}
      >
        <table className='min-w-full divide-y divide-[rgb(var(--ui-border))]'>
          <thead>
            <tr>
              <th
                scope='col'
                className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'
              >
                用户名
              </th>
              <th
                scope='col'
                className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'
              >
                角色
              </th>
              <th
                scope='col'
                className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'
              >
                状态
              </th>
              <th
                scope='col'
                className='px-3 py-2.5 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'
              >
                操作
              </th>
            </tr>
          </thead>
          <tbody className='divide-y divide-[rgb(var(--ui-border)/0.65)]'>
            {sortedUsers.map((user) => {
              const canChangePassword =
                user.role !== 'owner' &&
                (role === 'owner' ||
                  (role === 'admin' &&
                    (user.role === 'user' ||
                      user.username === currentUsername)));

              const canDeleteUser =
                user.username !== currentUsername &&
                (role === 'owner' ||
                  (role === 'admin' && user.role === 'user'));

              const canOperate =
                user.username !== currentUsername &&
                (role === 'owner' ||
                  (role === 'admin' && user.role === 'user'));

              const rowAction =
                inlineRow && inlineRow.username === user.username
                  ? inlineRow
                  : null;

              return (
                <Fragment key={user.username}>
                  <tr>
                    <td className='px-3 py-3 whitespace-nowrap text-sm font-medium text-[rgb(var(--ui-text))]'>
                      {user.username}
                    </td>
                    <td className='px-3 py-3 whitespace-nowrap text-sm'>
                      <span
                        className={
                          user.role === 'user'
                            ? 'text-[rgb(var(--ui-text-muted))]'
                            : 'text-[rgb(var(--ui-text))]'
                        }
                      >
                        {user.role === 'owner'
                          ? '站长'
                          : user.role === 'admin'
                          ? '管理员'
                          : '普通用户'}
                      </span>
                    </td>
                    <td className='px-3 py-3 whitespace-nowrap text-sm'>
                      {user.banned ? (
                        <span className='inline-flex rounded-full bg-[rgb(var(--ui-critical)/0.14)] px-2 py-0.5 text-xs text-[rgb(var(--ui-critical))]'>
                          已封禁
                        </span>
                      ) : (
                        <span className='text-[rgb(var(--ui-text-muted))]'>
                          正常
                        </span>
                      )}
                    </td>
                    <td className='px-3 py-3 whitespace-nowrap text-right text-sm'>
                      <div className='inline-flex items-center justify-end gap-1'>
                        {canChangePassword && (
                          <button
                            type='button'
                            onClick={() => {
                              setFeedback(null);
                              setShowAddUserForm(false);
                              setInlineRow({
                                username: user.username,
                                mode: 'password',
                                password: '',
                              });
                            }}
                            className='ui-admin-ghost-button'
                          >
                            修改密码
                          </button>
                        )}
                        {canOperate && (
                          <>
                            {user.role === 'user' && (
                              <button
                                type='button'
                                onClick={() =>
                                  void handleUserAction(
                                    'setAdmin',
                                    user.username
                                  )
                                }
                                className='ui-admin-ghost-button'
                              >
                                设为管理
                              </button>
                            )}
                            {user.role === 'admin' && (
                              <button
                                type='button'
                                onClick={() =>
                                  void handleUserAction(
                                    'cancelAdmin',
                                    user.username
                                  )
                                }
                                className='ui-admin-ghost-button'
                              >
                                取消管理
                              </button>
                            )}
                            {user.role !== 'owner' &&
                              (!user.banned ? (
                                <button
                                  type='button'
                                  onClick={() => {
                                    setFeedback(null);
                                    setInlineRow({
                                      username: user.username,
                                      mode: 'ban',
                                    });
                                  }}
                                  className='ui-admin-ghost-button ui-admin-ghost-danger'
                                >
                                  封禁
                                </button>
                              ) : (
                                <button
                                  type='button'
                                  onClick={() =>
                                    void handleUserAction(
                                      'unban',
                                      user.username
                                    )
                                  }
                                  className='ui-admin-ghost-button ui-admin-ghost-accent'
                                >
                                  解封
                                </button>
                              ))}
                          </>
                        )}
                        {canDeleteUser && (
                          <button
                            type='button'
                            onClick={() => {
                              setFeedback(null);
                              setInlineRow({
                                username: user.username,
                                mode: 'delete',
                              });
                            }}
                            className='ui-admin-ghost-button ui-admin-ghost-danger'
                          >
                            删除用户
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                  {rowAction && (
                    <tr className='ui-inline-row-panel'>
                      <td colSpan={4}>
                        {rowAction.mode === 'password' ? (
                          <div
                            role='region'
                            aria-label={`修改 ${user.username} 的密码`}
                            className='flex flex-wrap items-center justify-between gap-3'
                          >
                            <div className='flex min-w-[220px] flex-1 items-center gap-3'>
                              <label
                                htmlFor={`admin-user-pwd-${user.username}`}
                                className='whitespace-nowrap text-sm text-[rgb(var(--ui-text))]'
                              >
                                新密码
                              </label>
                              <input
                                id={`admin-user-pwd-${user.username}`}
                                type='password'
                                placeholder={`为 ${user.username} 输入新密码`}
                                value={rowAction.password}
                                onChange={(e) =>
                                  setInlineRow({
                                    username: user.username,
                                    mode: 'password',
                                    password: e.target.value,
                                  })
                                }
                                className={`${inputClass} max-w-xs`}
                              />
                            </div>
                            <div className='flex items-center gap-2'>
                              <button
                                type='button'
                                disabled={actionBusy}
                                onClick={() => setInlineRow(null)}
                                className='ui-secondary-button ui-admin-compact'
                              >
                                取消
                              </button>
                              <button
                                type='button'
                                disabled={actionBusy || !rowAction.password}
                                onClick={() => void handleConfirmInlineAction()}
                                className='ui-primary-button ui-admin-compact'
                              >
                                保存密码
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div
                            role='region'
                            aria-label={
                              rowAction.mode === 'delete'
                                ? '确认删除用户'
                                : '确认封禁用户'
                            }
                            className='flex flex-wrap items-center justify-between gap-3'
                          >
                            <span className='text-sm text-[rgb(var(--ui-text))]'>
                              {rowAction.mode === 'delete'
                                ? `删除用户 ${user.username} 将同时清除其搜索历史、播放记录和收藏夹，此操作不可恢复。`
                                : `封禁用户 ${user.username} 后，该账号将无法继续登录。`}
                            </span>
                            <div className='flex items-center gap-2'>
                              <button
                                type='button'
                                disabled={actionBusy}
                                onClick={() => setInlineRow(null)}
                                className='ui-secondary-button ui-admin-compact'
                              >
                                取消
                              </button>
                              <button
                                type='button'
                                disabled={actionBusy}
                                onClick={() => void handleConfirmInlineAction()}
                                className='ui-admin-compact ui-admin-danger-button'
                              >
                                {rowAction.mode === 'delete'
                                  ? '确认删除'
                                  : '确认封禁'}
                              </button>
                            </div>
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
