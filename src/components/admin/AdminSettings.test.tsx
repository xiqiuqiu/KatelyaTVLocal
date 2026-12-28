import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';

import { AdminConfig } from '@/lib/admin.types';

import { AdminSettings } from './AdminSettings';

let mockRole: 'owner' | 'admin' = 'admin';

jest.mock('@/lib/auth', () => ({
  getRuntimeCurrentUser: () => ({ username: 'admin-self', role: mockRole }),
}));

const config: AdminConfig = {
  SiteConfig: {
    SiteName: '测试站点',
    Announcement: '',
    SearchDownstreamMaxPage: 2,
    SiteInterfaceCacheTime: 600,
    ImageProxy: '',
    DoubanProxy: '',
  },
  UserConfig: {
    AllowRegister: false,
    Users: [
      { username: 'site-owner', role: 'owner' },
      { username: 'admin-self', role: 'admin' },
      { username: 'admin-other', role: 'admin' },
      { username: 'viewer', role: 'user' },
    ],
  },
  SourceConfig: [
    { key: 'a', name: '来源甲', api: 'https://a.example/api', from: 'custom' },
    { key: 'b', name: '来源乙', api: 'https://b.example/api', from: 'custom' },
  ],
};

beforeEach(() => {
  mockRole = 'admin';
  window.RUNTIME_CONFIG = { STORAGE_TYPE: 'localstorage' };
  window.history.replaceState(null, '', '/admin');
  jest.clearAllMocks();
  global.fetch = jest.fn().mockImplementation(async () => ({
    ok: true,
    json: async () => ({ Config: config, Role: mockRole }),
  }));
});

afterEach(() => jest.restoreAllMocks());

it('reorders sources with buttons, surfaces Save Order in the top toolbar, and keeps explicit save contract', async () => {
  const consoleError = jest.spyOn(console, 'error');
  render(<AdminSettings initialSection='siteConfig' tvMode />);
  fireEvent.click(await screen.findByRole('tab', { name: '视频源' }));

  expect(new URLSearchParams(window.location.search).get('section')).toBe(
    'videoSource'
  );
  expect(screen.getByRole('button', { name: '上移 来源甲' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '下移 来源乙' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '下移 来源甲' }));

  const table = screen.getByRole('table');
  const rows = within(table).getAllByRole('row');
  expect(rows[1]).toHaveTextContent('来源乙');
  expect(rows[2]).toHaveTextContent('来源甲');
  expect(fetch).toHaveBeenCalledTimes(1);

  expect(screen.getByRole('button', { name: '撤销排序' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '保存排序' }));
  await waitFor(() =>
    expect(fetch).toHaveBeenCalledWith('/api/admin/source', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'sort', order: ['b', 'a'] }),
    })
  );
  expect(
    consoleError.mock.calls.filter(([message]) =>
      String(message).includes('validateDOMNesting')
    )
  ).toEqual([]);
});

it('expands user password and delete controls inline directly beneath the target row and enforces role permissions', async () => {
  render(<AdminSettings initialSection='userConfig' tvMode />);
  await screen.findByRole('tab', { name: '用户' });

  expect(
    screen.queryByRole('button', { name: '重置全部配置' })
  ).not.toBeInTheDocument();
  const ownerRow = screen.getByText('site-owner').closest('tr');
  const peerRow = screen.getByText('admin-other').closest('tr');
  const viewerRow = screen.getByText('viewer').closest('tr');
  if (!ownerRow || !peerRow || !viewerRow) throw new Error('用户行未渲染');
  expect(within(ownerRow).queryAllByRole('button')).toHaveLength(0);
  expect(within(peerRow).queryAllByRole('button')).toHaveLength(0);

  fireEvent.click(within(viewerRow).getByRole('button', { name: '修改密码' }));
  const nextRow = viewerRow.nextElementSibling;
  expect(nextRow).not.toBeNull();
  expect(nextRow).toHaveClass('ui-inline-row-panel');
  expect(
    within(nextRow as HTMLElement).getByLabelText('新密码')
  ).toBeInTheDocument();

  fireEvent.click(within(viewerRow).getByRole('button', { name: '删除用户' }));
  expect(
    screen.getByRole('region', { name: '确认删除用户' }).closest('tr')
  ).toBe(viewerRow.nextElementSibling);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('cancels a destructive reset without sending a mutation request', async () => {
  mockRole = 'owner';
  render(<AdminSettings tvMode />);
  fireEvent.click(await screen.findByRole('button', { name: '重置全部配置' }));
  const confirmRegion = screen.getByRole('region', {
    name: '确认重置全部配置',
  });
  expect(confirmRegion).toBeVisible();
  fireEvent.click(within(confirmRegion).getByRole('button', { name: '取消' }));
  expect(
    screen.queryByRole('region', { name: '确认重置全部配置' })
  ).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('shows a retryable error without rendering administration controls after a rejected config request', async () => {
  (fetch as jest.Mock).mockResolvedValueOnce({
    ok: false,
    json: async () => ({ error: '无权限' }),
  });
  render(<AdminSettings tvMode />);
  expect(await screen.findByRole('alert')).toHaveTextContent('无权限');
  expect(
    screen.queryByRole('tablist', { name: '站点管理分类' })
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
  expect(
    await screen.findByRole('tablist', { name: '站点管理分类' })
  ).toBeInTheDocument();
});

it('associates visible site and registration labels with their controls and summarizes env-managed D1 fields', async () => {
  render(<AdminSettings tvMode />);
  await screen.findByRole('tab', { name: '站点配置' });
  fireEvent.click(screen.getByRole('tab', { name: '用户' }));

  for (const id of [
    'admin-allow-register',
    'admin-site-name',
    'admin-site-announcement',
    'admin-search-max-pages',
    'admin-site-cache-time',
    'admin-image-proxy',
    'admin-douban-proxy',
  ]) {
    const label = document.querySelector<HTMLLabelElement>(
      `label[for="${id}"]`
    );
    expect(label).not.toBeNull();
    expect(label?.control).toBe(document.getElementById(id));
  }
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('hides disabled env-managed inputs in D1 mode and shows compact summary', async () => {
  window.RUNTIME_CONFIG = { STORAGE_TYPE: 'd1' };
  render(<AdminSettings initialSection='siteConfig' />);
  expect(await screen.findByText('由环境变量托管')).toBeVisible();
  expect(screen.queryByLabelText('站点名称')).not.toBeInTheDocument();
  expect(screen.getByLabelText(/搜索接口可拉取最大页数/)).toBeVisible();
});

it('keeps unsaved forms mounted across flat single-level tabs', async () => {
  render(<AdminSettings />);
  const name = await screen.findByLabelText('站点名称');
  fireEvent.change(name, { target: { value: '未保存' } });
  fireEvent.click(screen.getByRole('tab', { name: '视频源' }));
  expect(screen.getByRole('tabpanel', { name: '视频源' })).toBeVisible();
  expect(name).not.toBeVisible();
  fireEvent.click(screen.getByRole('tab', { name: '用户' }));
  expect(screen.getByRole('tabpanel', { name: '用户' })).toBeVisible();
  fireEvent.click(screen.getByRole('tab', { name: '站点配置' }));
  expect(name).toBeVisible();
  expect(name).toHaveValue('未保存');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('switches flat admin tabs with desktop arrow keys and syncs section to URL', async () => {
  render(<AdminSettings />);
  const tabs = await screen.findAllByRole('tab');
  expect(tabs).toHaveLength(6);
  const first = screen.getByRole('tab', { name: '站点配置' });
  const second = screen.getByRole('tab', { name: '视频源' });
  expect(first).toHaveAttribute('data-active', 'true');
  expect(second).not.toHaveAttribute('data-active');
  first.focus();
  fireEvent.keyDown(first, { key: 'ArrowRight' });
  expect(second).toHaveFocus();
  expect(second).toHaveAttribute('data-active', 'true');
  expect(first).not.toHaveAttribute('data-active');
  expect(screen.getByRole('tabpanel', { name: '视频源' })).toBeVisible();
  expect(new URLSearchParams(window.location.search).get('section')).toBe(
    'videoSource'
  );
});

it('supports selecting all sources including built-in config sources, indeterminate state, batch toggle, and guarded batch delete', async () => {
  const mixedConfig: AdminConfig = {
    ...config,
    SourceConfig: [
      {
        key: 'preset',
        name: '内置源甲',
        api: 'https://p.example/api',
        from: 'config',
        disabled: false,
      },
      ...config.SourceConfig,
    ],
  };
  const apiCalls: Array<Record<string, unknown>> = [];
  (global.fetch as jest.Mock).mockImplementation(
    async (url: string, options?: RequestInit) => {
      if (url === '/api/admin/source' && options?.method === 'POST') {
        apiCalls.push(JSON.parse(String(options.body || '{}')));
        return { ok: true, json: async () => ({ ok: true }) };
      }
      return {
        ok: true,
        json: async () => ({ Config: mixedConfig, Role: mockRole }),
      };
    }
  );

  render(<AdminSettings initialSection='videoSource' />);
  fireEvent.click(await screen.findByRole('button', { name: '批量选择' }));

  const selectAll = screen.getByRole('checkbox', {
    name: '选择全部视频源',
  }) as HTMLInputElement;
  const presetBox = screen.getByRole('checkbox', {
    name: '选择 内置源甲',
  }) as HTMLInputElement;
  const customBoxA = screen.getByRole('checkbox', {
    name: '选择 来源甲',
  }) as HTMLInputElement;
  const customBoxB = screen.getByRole('checkbox', {
    name: '选择 来源乙',
  }) as HTMLInputElement;

  expect(selectAll).not.toBeChecked();
  expect(selectAll.indeterminate).toBe(false);
  expect(presetBox).not.toBeDisabled();

  // Select only built-in config source: indeterminate header, batch disable enabled, batch delete disabled
  fireEvent.click(presetBox);
  expect(presetBox).toBeChecked();
  expect(selectAll.indeterminate).toBe(true);
  expect(screen.getByRole('button', { name: '批量禁用' })).not.toBeDisabled();
  expect(screen.getByRole('button', { name: '批量删除' })).toBeDisabled();

  // Batch disable works on built-in config source
  fireEvent.click(screen.getByRole('button', { name: '批量禁用' }));
  await waitFor(() =>
    expect(apiCalls).toContainEqual({ action: 'disable', key: 'preset' })
  );

  // Select all checks built-in + custom sources and clears indeterminate
  fireEvent.click(selectAll);
  expect(selectAll).toBeChecked();
  expect(selectAll.indeterminate).toBe(false);
  expect(presetBox).toBeChecked();
  expect(customBoxA).toBeChecked();
  expect(customBoxB).toBeChecked();

  // Batch delete only deletes custom sources while keeping built-in config source
  fireEvent.click(screen.getByRole('button', { name: /批量删除/ }));
  expect(
    screen.getByText(/即将删除 2 个自定义视频源（自动保留 1 个内置配置文件源）/)
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
  await waitFor(() => {
    expect(apiCalls).toContainEqual({ action: 'delete', key: 'a' });
    expect(apiCalls).toContainEqual({ action: 'delete', key: 'b' });
  });
  expect(apiCalls).not.toContainEqual({ action: 'delete', key: 'preset' });
});

it('separates cohorts and distinguishes missing samples, zero success and unavailable storage', async () => {
  let enabled = false;
  (fetch as jest.Mock).mockImplementation(
    async (url: string, options?: RequestInit) => {
      let payload: unknown;
      if (url.includes('playback-quality')) {
        const test = url.includes('cohort=test');
        payload = url.includes('days=30')
          ? { available: false }
          : {
              available: true,
              playback: {
                total: 4,
                successful: 1,
                visits: ['11:36:25', '11:36:34', '11:38:29', '11:38:35'].map(
                  (time, i) => ({
                    owner: test ? '测试账号' : '普通账号',
                    startedAt: Date.parse(`2026-11-20T${time}+08:00`),
                    contentKey: '克拉克森的农场第五季::2026',
                    episodeIndex: 0,
                    sourceKey: i === 3 ? 'zy360-98570' : null,
                    started: Number(i === 3),
                    startupStatus: i === 3 ? 'started' : 'failed',
                  })
                ),
              },
              banner: test
                ? { impressions: 10, clicks: 5, watched: 1 }
                : { impressions: 0, clicks: 0, watched: 0 },
              qoe: {
                observedVisits: test ? 4 : 0,
                uninterruptedVisits: test ? 3 : 0,
                recovered: 0,
                failed: test ? 1 : 0,
                uninterruptedRate: test ? 0.75 : null,
                recoverySuccessRate: test ? 0 : null,
              },
            };
      } else if (url.includes('playback-debug')) {
        if (options?.method === 'PATCH')
          enabled = JSON.parse(String(options.body)).enabled;
        payload = {
          enabled,
          logs: [
            {
              id: 'log1',
              eventType: 'qoe.recovered',
              details: { testSession: true },
            },
          ],
        };
      } else payload = { Config: config, Role: mockRole };
      return { ok: true, json: async () => payload };
    }
  );
  render(<AdminSettings initialSection='playbackDebug' />);
  expect(await screen.findAllByText('暂无样本')).toHaveLength(4);
  for (const time of ['11:36:25', '11:36:34', '11:38:29']) {
    expect(
      screen.getByRole('row', { name: new RegExp(time + '.*起播失败') })
    ).toBeVisible();
  }
  expect(
    screen.getByRole('row', { name: /11:38:35.*成功起播.*zy360-98570/ })
  ).toBeVisible();
  expect(screen.getByText('成功起播 1 次 / 共 4 次播放')).toBeVisible();
  expect(
    (fetch as jest.Mock).mock.calls.some(([url]) =>
      url.includes('/playback-debug')
    )
  ).toBe(false);
  fireEvent.change(screen.getByLabelText(/会话分组/), {
    target: { value: 'test' },
  });
  expect(await screen.findByText('75%')).toBeVisible();
  expect(screen.getByText('50%')).toBeVisible();
  expect(screen.getByText('20%')).toBeVisible();
  expect(screen.getByText('0%')).toBeVisible();
  expect(screen.getByText(/3 \/ 4/)).toBeVisible();
  fireEvent.change(screen.getByLabelText(/统计周期/), {
    target: { value: '30' },
  });
  expect(await screen.findByText('播放质量统计暂不可用')).toBeVisible();
  expect(screen.queryByText('75%')).toBeNull();
  fireEvent.click(screen.getByText(/播放调试日志（采集/));
  expect(
    (fetch as jest.Mock).mock.calls.some(([url]) =>
      url.includes('/playback-debug')
    )
  ).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '读取最近日志' }));
  expect(
    await screen.findByRole('row', { name: /故障恢复成功.*测试会话/ })
  ).toBeVisible();
  const toggle = screen.getByRole('switch', {
    name: '记录管理员播放调试日志',
  });
  expect(screen.getByLabelText('记录管理员播放调试日志')).toBe(toggle);
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).toBeChecked());
  expect(enabled).toBe(true);
});

it('syncs playback metrics filters to URL, collapses visits past 5, and preserves stats while refreshing', async () => {
  window.history.replaceState(null, '', '/admin?section=playbackDebug');
  const deferredRefresh: { resolve?: () => void } = {};
  let metricsCallCount = 0;

  (fetch as jest.Mock).mockImplementation(async (url: string) => {
    if (url.includes('view=ranking-experiment')) {
      return {
        ok: true,
        json: async () => ({
          available: true,
          experiment: [
            {
              policyVersion: 'control_no_cron_ranking_v1',
              accounts: 2,
              starts: 5,
              firstSourceSuccesses: 4,
              decidedStarts: 5,
              clickP95Ms: 1200,
              clickSamples: 4,
              uninterruptedVisits: 3,
              observedVisits: 4,
              recovered: 1,
              failed: 0,
            },
          ],
        }),
      };
    }
    if (url.includes('playback-quality')) {
      metricsCallCount += 1;
      const makePayload = () => ({
        available: true,
        playback: {
          total: 7,
          successful: 6,
          visits: Array.from({ length: 7 }, (_, i) => ({
            owner: `user-${i + 1}`,
            startedAt: Date.parse(`2026-11-20T11:3${i}:00+08:00`),
            contentKey: `测试影片${i + 1}::2026`,
            episodeIndex: i,
            sourceKey: `src-${i + 1}`,
            started: 1,
            startupStatus: 'started',
          })),
        },
        banner: { impressions: 10, clicks: 4, watched: 2 },
        qoe: {
          observedVisits: 4,
          uninterruptedVisits: 3,
          recovered: 1,
          failed: 0,
          uninterruptedRate: 0.75,
          recoverySuccessRate: 1,
        },
      });
      if (metricsCallCount === 2) {
        return new Promise((resolve) => {
          deferredRefresh.resolve = () =>
            resolve({ ok: true, json: async () => makePayload() });
        });
      }
      return { ok: true, json: async () => makePayload() };
    }
    return { ok: true, json: async () => ({ Config: config, Role: mockRole }) };
  });

  render(<AdminSettings initialSection='playbackDebug' />);

  expect(await screen.findByText('75%')).toBeVisible();
  expect(screen.getByText('user-5')).toBeVisible();
  expect(screen.queryByText('user-6')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /显示更多/ }));
  expect(screen.getByText('user-7')).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: '刷新统计' }));
  expect(screen.getByText('75%')).toBeVisible();
  expect(deferredRefresh.resolve).toBeDefined();
  deferredRefresh.resolve?.();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '刷新统计' })).toBeEnabled()
  );

  fireEvent.change(screen.getByLabelText(/会话分组/), {
    target: { value: 'test' },
  });
  fireEvent.click(screen.getByRole('button', { name: '查看线路排名对比' }));

  const params = new URLSearchParams(window.location.search);
  expect(params.get('section')).toBe('playbackDebug');
  expect(params.get('cohort')).toBe('test');
  expect(params.get('showRanking')).toBe('1');
  expect(await screen.findByText('对照组（默认排序）')).toBeVisible();
});

it('shows loading skeleton before invites resolve and confirms invite disable inline beneath the row', async () => {
  const deferredInvites: { resolve?: () => void } = {};
  (fetch as jest.Mock).mockImplementation(async (url: string) => {
    if (url.includes('registration-invites')) {
      return new Promise((resolve) => {
        deferredInvites.resolve = () =>
          resolve({
            ok: true,
            json: async () => ({
              invites: [
                {
                  code: 'INV-001',
                  maxUses: 5,
                  usedCount: 1,
                  disabled: false,
                  expiresAt: null,
                  createdAt: Date.now(),
                  updatedAt: Date.now(),
                },
              ],
            }),
          });
      });
    }
    return { ok: true, json: async () => ({ Config: config, Role: mockRole }) };
  });

  render(<AdminSettings initialSection='inviteConfig' />);

  expect(
    await screen.findByRole('status', { name: '正在加载邀请码' })
  ).toBeVisible();
  expect(screen.queryByText('暂无邀请码')).not.toBeInTheDocument();

  deferredInvites.resolve?.();
  const inviteCell = await screen.findByText('INV-001');
  const inviteRow = inviteCell.closest('tr');
  expect(screen.getByRole('button', { name: '刷新邀请码' })).toBeVisible();
  expect(screen.getByRole('button', { name: '复制链接' })).toHaveClass(
    'ui-admin-ghost-button'
  );

  fireEvent.click(screen.getByRole('button', { name: '禁用邀请码' }));
  const confirmRegion = screen.getByRole('region', { name: '确认禁用邀请码' });
  expect(confirmRegion).toBeVisible();
  expect(confirmRegion.closest('tr')).toBe(inviteRow?.nextElementSibling);
  fireEvent.click(within(confirmRegion).getByRole('button', { name: '取消' }));
  expect(
    screen.queryByRole('region', { name: '确认禁用邀请码' })
  ).not.toBeInTheDocument();
});
