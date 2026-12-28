'use client';

import { useCallback, useEffect, useState } from 'react';

import type { AiUsageReport, AiUsageSubject } from './admin-shared';

export function AiUsageSection() {
  const [report, setReport] = useState<AiUsageReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rankTab, setRankTab] = useState<'users' | 'ips'>('users');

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
      setError(err instanceof Error ? err.message : '获取 AI 用量失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchUsage();
  }, [fetchUsage]);

  const formatTime = (value: number | null) => {
    if (value === null || value === undefined) return '-';
    return new Date(value).toLocaleString('zh-CN', { hour12: false });
  };

  const endpointLabel = (endpoint: AiUsageSubject['endpoint']) =>
    endpoint === 'find' ? 'AI 识别' : '结果加载';

  const activeSubjects =
    rankTab === 'users' ? report?.topUsers || [] : report?.topIps || [];

  return (
    <div className='space-y-6'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <h2 className='text-base font-semibold text-[rgb(var(--ui-text))]'>
          近 7 天调用量
        </h2>
        <button
          type='button'
          onClick={() => void fetchUsage()}
          disabled={loading}
          className='ui-secondary-button ui-admin-compact'
        >
          {loading ? '刷新中…' : '刷新用量'}
        </button>
      </div>

      {error && (
        <div
          role='alert'
          className='rounded-ui-sm border border-[rgb(var(--ui-critical)/0.3)] bg-[rgb(var(--ui-critical)/0.12)] px-4 py-3 text-sm text-[rgb(var(--ui-critical))]'
        >
          {error}
        </div>
      )}

      {!report && !error && (
        <div className='text-sm text-[rgb(var(--ui-text-muted))]'>
          {loading ? '正在读取 AI 用量…' : '暂无用量数据'}
        </div>
      )}

      {report && (
        <>
          <div
            className='ui-admin-table-region overflow-x-auto'
            role='region'
            aria-label='每日 AI 用量表格'
            tabIndex={0}
          >
            <table className='min-w-full divide-y divide-[rgb(var(--ui-border))]'>
              <thead>
                <tr>
                  <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                    日期
                  </th>
                  <th className='px-3 py-2.5 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                    AI 识别
                  </th>
                  <th className='px-3 py-2.5 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                    结果加载
                  </th>
                  <th className='px-3 py-2.5 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                    合计
                  </th>
                </tr>
              </thead>
              <tbody className='divide-y divide-[rgb(var(--ui-border)/0.65)]'>
                {report.days.map((day) => (
                  <tr key={day.dayKey}>
                    <td className='px-3 py-3 text-sm tabular-nums text-[rgb(var(--ui-text))]'>
                      {day.dayKey}
                    </td>
                    <td className='px-3 py-3 text-right text-sm tabular-nums text-[rgb(var(--ui-text))]'>
                      {day.find}
                    </td>
                    <td className='px-3 py-3 text-right text-sm tabular-nums text-[rgb(var(--ui-text))]'>
                      {day.group}
                    </td>
                    <td className='px-3 py-3 text-right text-sm font-medium tabular-nums text-[rgb(var(--ui-text))]'>
                      {day.total}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className='space-y-3'>
            <div className='flex flex-wrap items-center justify-between gap-3'>
              <h3 className='text-base font-semibold text-[rgb(var(--ui-text))]'>
                今日用量排行
              </h3>
              <div
                className='inline-flex gap-1 rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] p-1'
                role='group'
                aria-label='排行维度'
              >
                <button
                  type='button'
                  aria-pressed={rankTab === 'users'}
                  data-active={rankTab === 'users' || undefined}
                  onClick={() => setRankTab('users')}
                  className='ui-admin-seg-button'
                >
                  按用户
                </button>
                <button
                  type='button'
                  aria-pressed={rankTab === 'ips'}
                  data-active={rankTab === 'ips' || undefined}
                  onClick={() => setRankTab('ips')}
                  className='ui-admin-seg-button'
                >
                  按 IP
                </button>
              </div>
            </div>
            <div
              className='ui-admin-table-region overflow-x-auto'
              role='region'
              aria-label={rankTab === 'users' ? '用户用量排行' : 'IP 用量排行'}
              tabIndex={0}
            >
              <table className='min-w-full divide-y divide-[rgb(var(--ui-border))]'>
                <thead>
                  <tr>
                    <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                      {rankTab === 'users' ? '用户' : 'IP 地址'}
                    </th>
                    <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                      接口
                    </th>
                    <th className='px-3 py-2.5 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                      今天次数
                    </th>
                    <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                      最近更新
                    </th>
                  </tr>
                </thead>
                <tbody className='divide-y divide-[rgb(var(--ui-border)/0.65)]'>
                  {activeSubjects.length === 0 ? (
                    <tr>
                      <td
                        colSpan={4}
                        className='px-3 py-6 text-center text-sm text-[rgb(var(--ui-text-muted))]'
                      >
                        {rankTab === 'users'
                          ? '今天还没有用户用量记录'
                          : '今天还没有 IP 用量记录'}
                      </td>
                    </tr>
                  ) : (
                    activeSubjects.map((item) => (
                      <tr
                        key={`${item.scope}:${item.endpoint}:${item.subject}`}
                      >
                        <td
                          className={`px-3 py-3 text-sm text-[rgb(var(--ui-text))] ${
                            rankTab === 'ips' ? 'font-mono text-xs' : ''
                          }`}
                        >
                          {item.subject}
                        </td>
                        <td className='px-3 py-3 text-sm text-[rgb(var(--ui-text-muted))]'>
                          {endpointLabel(item.endpoint)}
                        </td>
                        <td className='px-3 py-3 text-right text-sm font-medium tabular-nums text-[rgb(var(--ui-text))]'>
                          {item.count}
                        </td>
                        <td className='px-3 py-3 text-sm tabular-nums text-[rgb(var(--ui-text-muted))]'>
                          {formatTime(item.updatedAt)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
