import { useEffect, useState } from 'react';

import type {
  readPlaybackDashboard,
  readSourceRankingExperiment,
} from '@/lib/playback-quality.server';
import { SOURCE_RANKING_EXPERIMENT_POLICIES } from '@/lib/source-ranking/experiment';

type Summary = NonNullable<Awaited<ReturnType<typeof readPlaybackDashboard>>>;
type ExperimentRow = NonNullable<
  Awaited<ReturnType<typeof readSourceRankingExperiment>>
>['experiment'][number];

const VALID_DAYS = new Set(['1', '7', '30']);
const VALID_COHORTS = new Set(['regular', 'test']);
const DEFAULT_VISIBLE_VISITS = 5;

const startupLabels = {
  started: '成功起播',
  failed: '起播失败',
  waiting: '等待首帧',
  ended: '起播已结束',
  unconfirmed: '未确认首帧',
};

function readInitialQueryState(): {
  days: string;
  cohort: string;
  showRanking: boolean;
} {
  if (typeof window === 'undefined') {
    return { days: '7', cohort: 'regular', showRanking: false };
  }
  const params = new URLSearchParams(window.location.search);
  const rawDays = params.get('days');
  const rawCohort = params.get('cohort');
  const rawShowRanking = params.get('showRanking');
  return {
    days: rawDays && VALID_DAYS.has(rawDays) ? rawDays : '7',
    cohort: rawCohort && VALID_COHORTS.has(rawCohort) ? rawCohort : 'regular',
    showRanking: rawShowRanking === '1' || rawShowRanking === 'true',
  };
}

function syncQueryState(next: {
  days: string;
  cohort: string;
  showRanking: boolean;
}) {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (next.days === '7') {
      url.searchParams.delete('days');
    } else {
      url.searchParams.set('days', next.days);
    }
    if (next.cohort === 'regular') {
      url.searchParams.delete('cohort');
    } else {
      url.searchParams.set('cohort', next.cohort);
    }
    if (next.showRanking) {
      url.searchParams.set('showRanking', '1');
    } else {
      url.searchParams.delete('showRanking');
    }
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`
    );
  } catch {
    // Ignore history API restrictions.
  }
}

function formatSampleRate(count: number, total: number) {
  if (!total) return '暂无样本';
  const rate = (count / total).toLocaleString('zh-CN', {
    style: 'percent',
    maximumFractionDigits: 1,
  });
  return `${rate}（${count} / ${total}）`;
}

function SourceRankingComparison({
  days,
  cohort,
  refresh,
}: {
  days: string;
  cohort: string;
  refresh: number;
}) {
  const [rows, setRows] = useState<ExperimentRow[] | 'unavailable' | null>(
    null
  );
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void fetch(
      `/api/admin/playback-quality?days=${days}&cohort=${cohort}&view=ranking-experiment`,
      { signal: controller.signal, cache: 'no-store' }
    )
      .then((response) => (response.ok ? response.json() : null))
      .then((payload) => {
        if (!controller.signal.aborted) {
          setRows(
            payload?.available && Array.isArray(payload.experiment)
              ? payload.experiment
              : 'unavailable'
          );
          setLoading(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setRows('unavailable');
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [days, cohort, refresh]);

  if (rows === 'unavailable') return <p role='status'>线路排名对比暂不可用</p>;
  if (!rows) return <p role='status'>正在读取线路排名对比…</p>;
  if (rows.length === 0) return <p role='status'>暂无线路排名对比样本</p>;

  return (
    <div
      className={`ui-admin-table-region overflow-x-auto transition-opacity ${
        loading ? 'opacity-60' : ''
      }`}
      role='region'
      aria-label='线路排名对比'
      tabIndex={0}
    >
      <table className='min-w-full divide-y divide-[rgb(var(--ui-border))] text-left text-sm'>
        <thead>
          <tr>
            <th
              className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'
              scope='col'
              title='按账号固定分组，仅统计有多条候选线路的首次自动选线'
            >
              组别
            </th>
            <th
              className='px-3 py-2.5 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'
              scope='col'
              title='参与统计的账号数与自动选线起播次数'
            >
              账号 / 起播
            </th>
            <th
              className='px-3 py-2.5 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'
              scope='col'
              title='首条线路成功率按已判定结果计算'
            >
              首条线路成功率
            </th>
            <th
              className='px-3 py-2.5 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'
              scope='col'
              title='仅统计同一轮已确认首帧的前台点击样本'
            >
              点击到首帧 P95
            </th>
            <th
              className='px-3 py-2.5 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'
              scope='col'
              title='前台连续播放满 5 分钟占可判定观看的比例'
            >
              无中断播放率
            </th>
            <th
              className='px-3 py-2.5 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'
              scope='col'
              title='播放异常后自动恢复成功的比例'
            >
              故障恢复成功率
            </th>
          </tr>
        </thead>
        <tbody className='divide-y divide-[rgb(var(--ui-border)/0.65)]'>
          {[
            {
              name: '对照组（默认排序）',
              tooltip: '不使用定时线路评分排序',
              policy: SOURCE_RANKING_EXPERIMENT_POLICIES.control,
            },
            {
              name: '实验组（启用线路评分）',
              tooltip: '使用定时线路评分排序',
              policy: SOURCE_RANKING_EXPERIMENT_POLICIES.ranking,
            },
          ].map(({ name, tooltip, policy }) => {
            const row = rows.find((item) => item.policyVersion === policy);
            return (
              <tr key={policy}>
                <th
                  className='px-3 py-3 font-medium'
                  scope='row'
                  title={tooltip}
                >
                  {name}
                </th>
                <td className='px-3 py-3 text-right tabular-nums'>
                  {row?.accounts ?? 0} / {row?.starts ?? 0}
                </td>
                <td className='px-3 py-3 text-right tabular-nums'>
                  {formatSampleRate(
                    row?.firstSourceSuccesses ?? 0,
                    row?.decidedStarts ?? 0
                  )}
                </td>
                <td className='px-3 py-3 text-right tabular-nums'>
                  {row && row.clickP95Ms !== null
                    ? `${(row.clickP95Ms / 1000).toFixed(2)} 秒（${
                        row.clickSamples
                      }）`
                    : '暂无样本'}
                </td>
                <td className='px-3 py-3 text-right tabular-nums'>
                  {formatSampleRate(
                    row?.uninterruptedVisits ?? 0,
                    row?.observedVisits ?? 0
                  )}
                </td>
                <td className='px-3 py-3 text-right tabular-nums'>
                  {formatSampleRate(
                    row?.recovered ?? 0,
                    (row?.recovered ?? 0) + (row?.failed ?? 0)
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function PlaybackQualityMetrics() {
  const [initialState] = useState(readInitialQueryState);
  const [days, setDays] = useState(initialState.days);
  const [cohort, setCohort] = useState(initialState.cohort);
  const [refresh, setRefresh] = useState(0);
  const [stats, setStats] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);
  const [showRanking, setShowRanking] = useState(initialState.showRanking);
  const [showAllVisits, setShowAllVisits] = useState(false);
  const { qoe, banner, playback } = stats ?? {};
  const [message, setMessage] = useState('正在读取统计…');
  const [messageIsError, setMessageIsError] = useState(false);

  const updateDays = (nextDays: string) => {
    setDays(nextDays);
    setShowAllVisits(false);
    syncQueryState({ days: nextDays, cohort, showRanking });
  };

  const updateCohort = (nextCohort: string) => {
    setCohort(nextCohort);
    setShowAllVisits(false);
    syncQueryState({ days, cohort: nextCohort, showRanking });
  };

  const toggleRanking = () => {
    setShowRanking((prev) => {
      const next = !prev;
      syncQueryState({ days, cohort, showRanking: next });
      return next;
    });
  };

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setMessageIsError(false);
      setMessage((prev) => (prev ? '正在读取统计…' : ''));
      try {
        const response = await fetch(
          `/api/admin/playback-quality?days=${days}&cohort=${cohort}&view=dashboard`,
          { signal: controller.signal, cache: 'no-store' }
        );
        if (!response.ok) throw new Error('读取播放质量统计失败');
        const payload = await response.json();
        if (controller.signal.aborted) return;
        if (!payload.available || !payload.qoe)
          throw new Error('播放质量统计暂不可用');
        setStats(payload);
        setMessage('');
        setMessageIsError(false);
      } catch (err) {
        if (!controller.signal.aborted) {
          setStats(null);
          setMessageIsError(true);
          setMessage(
            err instanceof Error ? err.message : '读取播放质量统计失败'
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [days, cohort, refresh]);

  const visibleVisits = playback
    ? showAllVisits
      ? playback.visits
      : playback.visits.slice(0, DEFAULT_VISIBLE_VISITS)
    : [];

  return (
    <section aria-label='播放质量统计' className='space-y-3'>
      <div className='flex flex-wrap items-center gap-3 text-sm'>
        <label className='inline-flex items-center gap-2'>
          <span>会话分组</span>
          <select
            className='ui-secondary-button ui-admin-compact'
            value={cohort}
            onChange={(e) => updateCohort(e.target.value)}
          >
            <option value='regular'>普通会话</option>
            <option value='test'>测试会话</option>
          </select>
        </label>
        <label className='inline-flex items-center gap-2'>
          <span>统计周期</span>
          <select
            className='ui-secondary-button ui-admin-compact'
            value={days}
            onChange={(e) => updateDays(e.target.value)}
          >
            <option value='1'>今天</option>
            <option value='7'>近 7 天</option>
            <option value='30'>近 30 天</option>
          </select>
        </label>
        <button
          type='button'
          disabled={loading}
          className='ui-secondary-button ui-admin-compact'
          onClick={() => setRefresh((v) => v + 1)}
        >
          {loading && stats ? '刷新中…' : '刷新统计'}
        </button>
      </div>
      {message &&
        (messageIsError ? (
          <div
            role='alert'
            className='rounded-ui-sm border border-[rgb(var(--ui-critical)/0.3)] bg-[rgb(var(--ui-critical)/0.12)] px-4 py-3 text-sm text-[rgb(var(--ui-critical))]'
          >
            {message}
          </div>
        ) : (
          <p role='status' className='text-sm text-[rgb(var(--ui-text-muted))]'>
            {message}
          </p>
        ))}
      {qoe && (
        <div
          className={`grid gap-3 transition-opacity sm:grid-cols-2 lg:grid-cols-4 ${
            loading ? 'opacity-60' : ''
          }`}
        >
          {[
            {
              name: '无中断播放率',
              rate: qoe.uninterruptedRate,
              sample: `${qoe.uninterruptedVisits} / ${qoe.observedVisits}`,
              tooltip: '前台连续播放满 5 分钟 / 可判定观看',
            },
            {
              name: '故障恢复成功率',
              rate: qoe.recoverySuccessRate,
              sample: `${qoe.recovered} / ${qoe.recovered + qoe.failed}`,
              tooltip: '恢复成功 / 已判定故障',
            },
            ...(banner
              ? [
                  {
                    name: '首页精选点击率',
                    rate: banner.impressions
                      ? banner.clicks / banner.impressions
                      : null,
                    sample: `${banner.clicks} / ${banner.impressions}`,
                    tooltip: '点击次数 / 可见首页访问次数',
                  },
                  {
                    name: '点击后看满 5 分钟率',
                    rate: banner.clicks ? banner.watched / banner.clicks : null,
                    sample: `${banner.watched} / ${banner.clicks}`,
                    tooltip: '所点作品前台累计播放满 5 分钟 / 点击次数',
                  },
                ]
              : []),
          ].map(({ name, rate, sample, tooltip }) => (
            <div
              key={name}
              title={tooltip}
              className='rounded-ui-md border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] p-4'
            >
              <h4 className='text-sm font-medium'>{name}</h4>
              <p className='my-2 text-2xl font-semibold tabular-nums'>
                {rate === null
                  ? '暂无样本'
                  : rate.toLocaleString('zh-CN', {
                      style: 'percent',
                      maximumFractionDigits: 1,
                    })}
              </p>
              <p className='text-xs tabular-nums text-[rgb(var(--ui-text-muted))]'>
                样本 {sample}
              </p>
            </div>
          ))}
        </div>
      )}
      <section className='space-y-2' aria-label='线路排名对比实验'>
        <button
          className='ui-secondary-button ui-admin-compact'
          type='button'
          aria-expanded={showRanking}
          onClick={toggleRanking}
        >
          {showRanking ? '收起线路排名对比' : '查看线路排名对比'}
        </button>
        {showRanking && (
          <SourceRankingComparison
            days={days}
            cohort={cohort}
            refresh={refresh}
          />
        )}
      </section>
      {playback && (
        <section
          aria-label='用户播放记录'
          className={`space-y-2 transition-opacity ${
            loading ? 'opacity-60' : ''
          }`}
        >
          <h4 className='font-semibold'>用户播放记录</h4>
          <p
            className='text-sm tabular-nums'
            title='按播放首帧确认成功，同一次起播的线路重试只计一次，最多展示最近 30 条记录'
          >
            成功起播 {playback.successful} 次 / 共 {playback.total} 次播放
          </p>
          {playback.visits.length === 0 ? (
            <p className='text-sm text-[rgb(var(--ui-text-muted))]'>
              暂无播放记录
            </p>
          ) : (
            <>
              <div
                className='ui-admin-table-region overflow-x-auto'
                role='region'
                aria-label='最近播放记录'
                tabIndex={0}
              >
                <table className='min-w-full divide-y divide-[rgb(var(--ui-border))] text-left text-sm'>
                  <thead>
                    <tr>
                      <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                        开始时间（台北）
                      </th>
                      <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                        用户
                      </th>
                      <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                        影片与集数
                      </th>
                      <th className='px-3 py-2.5 text-left text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                        起播结果
                      </th>
                      <th className='px-3 py-2.5 text-right text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                        成功线路
                      </th>
                    </tr>
                  </thead>
                  <tbody className='divide-y divide-[rgb(var(--ui-border)/0.65)]'>
                    {visibleVisits.map((visit, index) => (
                      <tr key={index}>
                        <td className='whitespace-nowrap px-3 py-3 tabular-nums'>
                          {new Date(visit.startedAt).toLocaleString('zh-CN', {
                            timeZone: 'Asia/Taipei',
                            hour12: false,
                          })}
                        </td>
                        <td className='px-3 py-3'>{visit.owner}</td>
                        <td className='px-3 py-3'>
                          {visit.contentKey?.replace(
                            /::(unknown|\d{4})$/,
                            (_, year) =>
                              year === 'unknown' ? '' : '（' + year + '）'
                          ) || '未知影片'}{' '}
                          第 {visit.episodeIndex + 1} 集
                        </td>
                        <td className='px-3 py-3'>
                          {startupLabels[visit.startupStatus]}
                        </td>
                        <td className='px-3 py-3 text-right tabular-nums'>
                          {visit.sourceKey || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {playback.visits.length > DEFAULT_VISIBLE_VISITS && (
                <div>
                  <button
                    type='button'
                    className='ui-secondary-button ui-admin-compact'
                    onClick={() => setShowAllVisits((prev) => !prev)}
                  >
                    {showAllVisits
                      ? '收起记录'
                      : `显示更多（共 ${playback.visits.length} 条）`}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      )}
    </section>
  );
}
