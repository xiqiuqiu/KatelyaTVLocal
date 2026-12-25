import { render, screen } from '@testing-library/react';

import AdminPage from './page';

let mockParams = new URLSearchParams();
let currentUser: {
  username: string;
  role: 'owner' | 'admin' | 'user';
} = { username: 'admin', role: 'admin' };

jest.mock('next/navigation', () => ({
  useSearchParams: () => mockParams,
}));

jest.mock('@/lib/auth', () => ({
  getRuntimeCurrentUser: () => currentUser,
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

jest.mock('@/components/admin/AdminSettings', () => ({
  AdminSettings: ({
    initialSection,
    tvMode,
  }: {
    initialSection?: string;
    tvMode?: boolean;
  }) => (
    <div
      data-testid='admin-settings'
      data-initial-section={initialSection}
      data-tv-mode={String(Boolean(tvMode))}
    />
  ),
}));

describe('AdminPage (/admin)', () => {
  beforeEach(() => {
    mockParams = new URLSearchParams();
    currentUser = { username: 'admin', role: 'admin' };
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ authenticated: true, user: currentUser }),
    }) as jest.Mock;
  });

  it.each([
    ['', 'siteConfig', 'false'],
    ['section=videoSource&tv=1', 'videoSource', 'true'],
    ['section=diagnostics', 'playbackDebug', 'false'],
    ['section=unknown&tv=0', 'siteConfig', 'false'],
  ])(
    'renders full-width AdminSettings with resolved section (%s -> %s)',
    (query, expectedSection, expectedTv) => {
      mockParams = new URLSearchParams(query);
      render(<AdminPage />);
      const panel = screen.getByTestId('admin-settings');
      expect(panel).toHaveAttribute('data-initial-section', expectedSection);
      expect(panel).toHaveAttribute('data-tv-mode', expectedTv);
    }
  );

  it('blocks non-admin users from seeing management controls', () => {
    currentUser = { username: 'viewer', role: 'user' };
    render(<AdminPage />);
    expect(screen.getByRole('alert')).toHaveTextContent('无权限访问站点管理');
    expect(screen.queryByTestId('admin-settings')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '返回设置' })).toHaveAttribute(
      'href',
      '/settings'
    );
  });
});
