'use client';

import { Copy } from 'lucide-react';
import { Fragment, useCallback, useEffect, useState } from 'react';

import { buildRegistrationInviteLink } from '@/lib/registration/invite-link';

import {
  type FeedbackState,
  type RegistrationInvite,
  AdminTableShell,
  FieldTip,
  InlineFeedback,
  useStableNow,
} from './admin-shared';

const inputClass =
  'w-full rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] px-3 py-2 text-sm tabular-nums text-[rgb(var(--ui-text))] focus:border-[rgb(var(--ui-accent))] focus:outline-none';

export function InviteConfigSection() {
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
    void fetchInvites();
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

  const handleConfirmDisableInvite = async (code: string) => {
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

      <div className='flex flex-wrap items-end gap-3'>
        <div className='w-36'>
          <label
            htmlFor='admin-invite-max-uses'
            className='mb-1.5 block text-sm font-medium text-[rgb(var(--ui-text))]'
          >
            可使用次数
          </label>
          <input
            type='number'
            id='admin-invite-max-uses'
            min={1}
            max={1000}
            value={maxUses}
            onChange={(e) =>
              setMaxUses(
                Math.min(1000, Math.max(1, Number(e.target.value) || 1))
              )
            }
            className={inputClass}
          />
        </div>
        <div className='w-40'>
          <label
            htmlFor='admin-invite-valid-days'
            className='mb-1.5 flex items-center text-sm font-medium text-[rgb(var(--ui-text))]'
          >
            有效天数
            <FieldTip text='填 0 表示长期有效' />
          </label>
          <input
            type='number'
            id='admin-invite-valid-days'
            min={0}
            max={365}
            value={validDays}
            onChange={(e) =>
              setValidDays(
                Math.min(365, Math.max(0, Number(e.target.value) || 0))
              )
            }
            className={inputClass}
          />
        </div>
        <div className='flex items-center gap-2'>
          <button
            type='button'
            onClick={() => void handleCreateInvite()}
            disabled={loading}
            className='ui-primary-button ui-admin-compact'
          >
            生成邀请码
          </button>
          <button
            type='button'
            onClick={() => void fetchInvites()}
            disabled={loading}
            className='ui-secondary-button ui-admin-compact'
          >
            刷新邀请码
          </button>
        </div>
      </div>

      {initialLoading ? (
        <div className='space-y-2' role='status' aria-label='正在加载邀请码'>
          {Array.from({ length: 3 }, (_, index) => (
            <div
              key={index}
              className='h-11 animate-pulse rounded-ui-sm bg-[rgb(var(--ui-surface-strong))]'
            />
          ))}
        </div>
      ) : (
        <AdminTableShell label='邀请码数据表格'>
          <table className='min-w-full divide-y divide-[rgb(var(--ui-border))]'>
            <thead>
              <tr>
                <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  邀请码
                </th>
                <th className='px-3 py-2.5 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  使用
                </th>
                <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  有效期
                </th>
                <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  状态
                </th>
                <th className='px-3 py-2.5 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  操作
                </th>
              </tr>
            </thead>
            <tbody className='divide-y divide-[rgb(var(--ui-border)/0.65)]'>
              {invites.length === 0 ? (
                <tr>
                  <td
                    colSpan={5}
                    className='px-3 py-6 text-center text-sm text-[rgb(var(--ui-text-muted))]'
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
                    <Fragment key={invite.code}>
                      <tr
                        data-selected={
                          pendingDisableCode === invite.code
                            ? 'true'
                            : undefined
                        }
                      >
                        <td className='px-3 py-3 font-mono text-xs text-[rgb(var(--ui-text))]'>
                          {invite.code}
                        </td>
                        <td className='px-3 py-3 text-right text-sm tabular-nums text-[rgb(var(--ui-text))]'>
                          {invite.usedCount}/{invite.maxUses}
                        </td>
                        <td className='px-3 py-3 text-sm tabular-nums text-[rgb(var(--ui-text))]'>
                          {formatTime(invite.expiresAt)}
                        </td>
                        <td className='px-3 py-3 text-sm'>
                          {active ? (
                            <span className='text-[rgb(var(--ui-text-muted))]'>
                              可用
                            </span>
                          ) : (
                            <span
                              className={`inline-flex rounded-full px-2 py-0.5 text-xs ${
                                invite.disabled
                                  ? 'bg-[rgb(var(--ui-critical)/0.14)] text-[rgb(var(--ui-critical))]'
                                  : 'bg-[rgb(var(--ui-accent-warm)/0.16)] text-[rgb(var(--ui-accent))]'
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
                        <td className='px-3 py-3 text-right'>
                          <div className='inline-flex items-center justify-end gap-1'>
                            <button
                              type='button'
                              onClick={() => void handleCopyInvite(invite.code)}
                              className='ui-admin-ghost-button'
                            >
                              <Copy
                                className='h-3.5 w-3.5'
                                aria-hidden='true'
                              />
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
                                className='ui-admin-ghost-button ui-admin-ghost-danger'
                              >
                                禁用邀请码
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {pendingDisableCode === invite.code && (
                        <tr className='ui-inline-row-panel'>
                          <td colSpan={5}>
                            <div
                              role='region'
                              aria-label='确认禁用邀请码'
                              className='flex flex-wrap items-center justify-between gap-3'
                            >
                              <span className='text-sm text-[rgb(var(--ui-text))]'>
                                邀请码{' '}
                                <span className='font-mono'>{invite.code}</span>{' '}
                                禁用后不能再用于注册。
                              </span>
                              <div className='flex items-center gap-2'>
                                <button
                                  type='button'
                                  disabled={loading}
                                  onClick={() => setPendingDisableCode(null)}
                                  className='ui-secondary-button ui-admin-compact'
                                >
                                  取消
                                </button>
                                <button
                                  type='button'
                                  disabled={loading}
                                  onClick={() =>
                                    void handleConfirmDisableInvite(invite.code)
                                  }
                                  className='ui-admin-compact ui-admin-danger-button'
                                >
                                  确认禁用
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </AdminTableShell>
      )}
    </div>
  );
}
