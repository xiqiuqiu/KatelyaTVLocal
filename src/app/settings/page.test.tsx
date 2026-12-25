import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import SettingsPage from './page';

let mockParams = new URLSearchParams();
let currentUser: {
  username: string;
  role: 'owner' | 'admin' | 'user';
} = { username: 'tester', role: 'user' };

jest.mock('next/navigation', () => ({
  usePathname: () => '/settings',
  useSearchParams: () => mockParams,
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));

jest.mock('@/components/PageLayout', () => ({
  __esModule: true,
  default: ({
    children,
    activePath,
    tvMode,
  }: {
    children: React.ReactNode;
    activePath?: string;
    tvMode?: boolean;
  }) => (
    <div data-testid='page-layout' data-active={activePath} data-tv={tvMode}>
      {children}
    </div>
  ),
}));

jest.mock('@/components/ui/ThemeSwitch', () => () => (
  <button
    type='button'
    role='switch'
    aria-label='深色外观'
    aria-checked='true'
  />
));

jest.mock('@/lib/auth', () => ({
  getRuntimeCurrentUser: () => currentUser,
}));

describe('SettingsPage (/settings)', () => {
  beforeEach(() => {
    mockParams = new URLSearchParams();
    currentUser = { username: 'tester', role: 'user' };
    window.RUNTIME_CONFIG = {
      STORAGE_TYPE: 'd1',
      CURRENT_USER: currentUser,
    };
    window.localStorage.clear();
    document.cookie = 'katelya_tv_mode=; Path=/; Max-Age=0';
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ authenticated: true, user: currentUser }),
    }) as jest.Mock;
  });

  it('renders personal settings for regular users without admin entry or storage jargon', async () => {
    render(<SettingsPage />);

    expect(screen.getByRole('heading', { name: '设置' })).toBeInTheDocument();
    expect(screen.getByText('tester')).toBeInTheDocument();
    expect(screen.getByText('普通用户')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '修改密码' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '退出登录' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: '站点管理' })
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/数据存储/)).not.toBeInTheDocument();
  });

  it('shows the /admin link only for admins and preserves TV mode on links and cookie', async () => {
    currentUser = { username: 'admin', role: 'admin' };
    mockParams = new URLSearchParams('tv=1');
    window.RUNTIME_CONFIG = {
      STORAGE_TYPE: 'd1',
      CURRENT_USER: currentUser,
    };

    render(<SettingsPage />);

    const adminLink = await screen.findByRole('link', { name: '站点管理' });
    expect(adminLink).toHaveAttribute('href', '/admin?tv=1');

    const tvToggle = screen.getByRole('link', { name: '退出电视模式' });
    expect(tvToggle).toHaveAttribute('href', '/settings?tv=0');
    fireEvent.click(tvToggle);
    expect(document.cookie).toContain('katelya_tv_mode=web');
  });

  it('toggles playback preferences and inline password form with Escape support', async () => {
    render(<SettingsPage />);

    const aggSwitch = screen.getByRole('switch', {
      name: '搜索默认聚合多来源',
    });
    expect(aggSwitch).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(aggSwitch);
    expect(aggSwitch).toHaveAttribute('aria-checked', 'false');
    expect(window.localStorage.getItem('defaultAggregateSearch')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: '修改密码' }));
    expect(
      screen.getByRole('region', { name: '修改密码' })
    ).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(
        screen.queryByRole('region', { name: '修改密码' })
      ).not.toBeInTheDocument();
    });
  });
});
