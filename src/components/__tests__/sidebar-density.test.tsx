import { render, screen } from '@testing-library/react';

import Sidebar from '@/components/Sidebar';

jest.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

describe('Sidebar shell density', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete window.__sidebarCollapsed;
    document.documentElement.removeAttribute('data-sidebar-collapsed');
  });

  it('defaults the desktop sidebar to readable labels', () => {
    render(<Sidebar activePath='/' />);

    expect(screen.getByTestId('desktop-sidebar')).toHaveAttribute(
      'data-collapsed',
      'false'
    );
    expect(screen.getByText('首页')).toHaveClass('opacity-100');
    expect(screen.getByRole('link', { name: '首页' })).toHaveAttribute(
      'href',
      '/'
    );
  });

  it('restores saved collapsed state from localStorage when uncontrolled', () => {
    window.localStorage.setItem('sidebarCollapsed', 'true');
    render(<Sidebar activePath='/' />);

    expect(screen.getByTestId('desktop-sidebar')).toHaveAttribute(
      'data-collapsed',
      'true'
    );
    expect(screen.getByText('首页')).toBeInTheDocument();
  });

  it('respects controlled collapsed state without rendering an internal collapse button', () => {
    render(<Sidebar activePath='/' collapsed={true} />);

    expect(screen.getByTestId('desktop-sidebar')).toHaveAttribute(
      'data-collapsed',
      'true'
    );
    expect(
      screen.queryByRole('button', { name: '展开侧边栏' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '折叠侧边栏' })
    ).not.toBeInTheDocument();
  });

  it('shows favorites as a sidebar destination and marks it active', () => {
    render(<Sidebar activePath='/?tab=favorites' collapsed={false} />);

    const favoriteLink = screen.getByRole('link', { name: /收藏夹/ });

    expect(favoriteLink).toHaveAttribute('href', '/?tab=favorites');
    expect(favoriteLink).toHaveAttribute('data-active', 'true');
    expect(screen.getByRole('link', { name: /首页/ })).toHaveAttribute(
      'data-active',
      'false'
    );
  });

  it('does not show unavailable TVBox configuration in the desktop sidebar', () => {
    render(<Sidebar activePath='/' collapsed={false} />);

    expect(
      screen.queryByRole('link', { name: /TVBox配置/ })
    ).not.toBeInTheDocument();
  });

  it('links directly to /settings for all users and gates /admin to admins', () => {
    window.RUNTIME_CONFIG = {
      STORAGE_TYPE: 'd1',
      CURRENT_USER: { username: 'viewer', role: 'user' },
    };
    const { unmount } = render(
      <Sidebar activePath='/settings' collapsed={false} />
    );

    const settingsLink = screen.getByRole('link', { name: '设置' });
    expect(settingsLink).toHaveAttribute('href', '/settings');
    expect(settingsLink).toHaveAttribute('data-active', 'true');
    expect(
      screen.queryByRole('link', { name: '站点管理' })
    ).not.toBeInTheDocument();

    unmount();
    window.RUNTIME_CONFIG = {
      STORAGE_TYPE: 'd1',
      CURRENT_USER: { username: 'owner', role: 'owner' },
    };
    render(<Sidebar activePath='/admin' collapsed={false} />);
    const adminLink = screen.getByRole('link', { name: '站点管理' });
    expect(adminLink).toHaveAttribute('href', '/admin');
    expect(adminLink).toHaveAttribute('data-active', 'true');
  });
});
