'use client';

import { useCallback, useState } from 'react';

import { playbackQoeMessages } from '@/lib/playback-qoe.client';

import PlaybackQualityMetrics from '@/components/admin/PlaybackQualityMetrics';
import Switch from '@/components/ui/Switch';

import {
  type FeedbackState,
  type PlaybackDebugLogEntry,
  type PlaybackDebugLogResponse,
  FieldTip,
  InlineFeedback,
} from './admin-shared';

const formatDebugTime = (value: number | null) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '-';
  const minutes = Math.floor(value / 60);
  const seconds = Math.floor(value % 60)
    .toString()
    .padStart(2, '0');
  return `${minutes}:${seconds}`;
};

const formatCreatedAt = (value: number) => {
  if (!value) return '-';
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
};

const stringifyDebugDetails = (details: unknown) => {
  if (details == null) return '';
  if (typeof details === 'string') return details;
  try {
    return JSON.stringify(details);
  } catch {
    return String(details);
  }
};

const formatPlaybackDebugLogsForExport = (
  logs: PlaybackDebugLogEntry[],
  enabled: boolean | undefined
) =>
  JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      enabled: Boolean(enabled),
      count: logs.length,
      logs,
    },
    null,
    2
  );

function debugCohortLabel(details: unknown) {
  const testSession = (details as { testSession?: unknown } | null)
    ?.testSession;
  if (typeof testSession === 'boolean') {
    return testSession ? '测试会话' : '普通会话';
  }
  return '';
}

export function PlaybackDebugSection({
  enabled,
  onEnabledChange,
}: {
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
}) {
  const [data, setData] = useState<PlaybackDebugLogResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [copying, setCopying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<FeedbackState>(null);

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
    if (logs.length === 0 || copying) return;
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
    <div className='space-y-6'>
      <PlaybackQualityMetrics />

      <details className='space-y-4 border-t border-[rgb(var(--ui-border))] pt-5'>
        <summary className='cursor-pointer text-sm font-semibold text-[rgb(var(--ui-text))]'>
          播放调试日志（采集{enabled ? '已开启' : '已关闭'}）
        </summary>
        <InlineFeedback
          feedback={feedback}
          onDismiss={() => setFeedback(null)}
        />
        <div className='flex flex-wrap items-center justify-between gap-3'>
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
              className='flex cursor-pointer items-center text-[rgb(var(--ui-text))]'
            >
              记录管理员播放调试日志
              <FieldTip text='近 7 天最多保留 100 条管理员日志；关闭详细日志后仍正常统计播放质量' />
            </label>
          </div>
          <div className='flex flex-wrap items-center gap-2'>
            <button
              type='button'
              onClick={() => void handleCopyLogs()}
              disabled={loading || copying || logs.length === 0}
              className='ui-secondary-button ui-admin-compact'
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
          <div
            role='alert'
            className='rounded-ui-sm border border-[rgb(var(--ui-critical)/0.3)] bg-[rgb(var(--ui-critical)/0.12)] p-3 text-sm text-[rgb(var(--ui-critical))]'
          >
            {error}
          </div>
        )}

        {data && !error && !loading && logs.length === 0 && (
          <div className='py-6 text-center text-sm text-[rgb(var(--ui-text-muted))]'>
            暂无播放调试日志
          </div>
        )}

        {logs.length > 0 && (
          <div
            className='ui-admin-table-region overflow-x-auto'
            role='region'
            aria-label='播放调试日志表格'
            tabIndex={0}
          >
            <table className='min-w-full divide-y divide-[rgb(var(--ui-border))] text-sm'>
              <thead>
                <tr>
                  <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                    时间
                  </th>
                  <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                    事件
                  </th>
                  <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                    播放位置
                  </th>
                  <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                    影片 / 来源
                  </th>
                  <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                    策略
                  </th>
                  <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                    详情
                  </th>
                </tr>
              </thead>
              <tbody className='divide-y divide-[rgb(var(--ui-border)/0.65)]'>
                {logs.map((log) => (
                  <tr key={log.id}>
                    <td className='whitespace-nowrap px-3 py-2.5 tabular-nums text-[rgb(var(--ui-text-muted))]'>
                      {formatCreatedAt(log.createdAt)}
                    </td>
                    <td className='whitespace-nowrap px-3 py-2.5 font-medium text-[rgb(var(--ui-text))]'>
                      {Object.prototype.hasOwnProperty.call(
                        playbackQoeMessages,
                        log.eventType
                      )
                        ? playbackQoeMessages[
                            log.eventType as keyof typeof playbackQoeMessages
                          ]
                        : log.eventType}
                      <div className='text-xs font-normal text-[rgb(var(--ui-text-muted))]'>
                        {debugCohortLabel(log.details)}
                      </div>
                    </td>
                    <td className='whitespace-nowrap px-3 py-2.5 tabular-nums text-[rgb(var(--ui-text))]'>
                      {formatDebugTime(log.currentTime)}
                    </td>
                    <td className='min-w-[160px] px-3 py-2.5 text-[rgb(var(--ui-text))]'>
                      <div>{log.title || '-'}</div>
                      <div className='font-mono text-xs text-[rgb(var(--ui-text-muted))]'>
                        {log.sourceKey || log.playbackDomain || '-'}
                      </div>
                    </td>
                    <td className='min-w-[160px] px-3 py-2.5 font-mono text-xs text-[rgb(var(--ui-text-muted))]'>
                      <div>运行时：{log.runtime || '-'}</div>
                      <div>过滤：{log.playlistFilter || '-'}</div>
                      <div>分片：{log.segmentMode || '-'}</div>
                    </td>
                    <td className='max-w-[360px] px-3 py-2.5 text-xs text-[rgb(var(--ui-text-muted))]'>
                      <details>
                        <summary tabIndex={0} className='cursor-pointer'>
                          查看完整日志
                        </summary>
                        <pre className='mt-2 whitespace-pre-wrap break-all font-mono'>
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
}
