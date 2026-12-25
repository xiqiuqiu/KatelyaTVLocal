import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';

import {
  buildRegistrationInviteLink,
  getInviteCodeFromSearchParams,
} from '@/lib/registration/invite-link';

import useTvBrowseNavigation from '@/components/useTvBrowseNavigation';

import LoginPage from '@/app/login/page';

let mockSearchParams = new URLSearchParams();
const originalFetch = global.fetch;

jest.mock('next/navigation', () => ({
  useSearchParams: () => mockSearchParams,
}));

jest.mock('@/components/useTvBrowseNavigation', () => ({
  __esModule: true,
  default: jest.fn(),
}));

jest.mock('next/image', () => ({
  __esModule: true,
  default: ({ alt, src }: { alt: string; src: string }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img alt={alt} src={src} />
  ),
}));

jest.mock('@/components/ThemeToggle', () => ({
  ThemeToggle: () => <button type='button'>Theme</button>,
}));

const getLoginSubmitButton = () => {
  const button = screen
    .getAllByRole('button', { name: '登录' })
    .find((btn) => btn.getAttribute('type') === 'submit');
  if (!button) throw new Error('登录提交按钮未找到');
  return button;
};

describe('LoginPage invite link', () => {
  beforeEach(() => {
    mockSearchParams = new URLSearchParams();
    window.history.replaceState(null, '', '/login');
    localStorage.clear();
    document.getElementById('cf-turnstile-script')?.remove();
    delete window.turnstile;
    window.RUNTIME_CONFIG = {
      STORAGE_TYPE: 'd1',
      ENABLE_REGISTER: true,
      REGISTER_INVITE_REQUIRED: true,
    };
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it('reads invite code aliases from browser query params', () => {
    expect(
      getInviteCodeFromSearchParams(new URLSearchParams('inviteCode=INV-1'))
    ).toBe('INV-1');
    expect(
      getInviteCodeFromSearchParams(new URLSearchParams('invite=INV-2'))
    ).toBe('INV-2');
    expect(
      getInviteCodeFromSearchParams(new URLSearchParams('code=INV-3'))
    ).toBe('INV-3');
  });

  it('builds registration invite links from the current deployment origin', () => {
    expect(
      buildRegistrationInviteLink({
        code: ' KATELYA 2026 ',
        origin: 'https://tv.example.com/admin',
      })
    ).toBe('https://tv.example.com/login?inviteCode=KATELYA+2026');
  });

  it('prefills the registration invite input from the URL', async () => {
    mockSearchParams = new URLSearchParams('inviteCode=KATELYA-2026');
    localStorage.setItem('katelya.rememberLogin', 'true');
    localStorage.setItem('katelya.rememberedUsername', 'alice');

    render(<LoginPage />);

    const inviteInput = await screen.findByLabelText('邀请码');

    await waitFor(() => {
      expect(inviteInput).toHaveValue('KATELYA-2026');
      expect(screen.getByLabelText('用户名')).toHaveValue('');
    });
  });

  it('keeps invite code and Turnstile fields on the registration tab only', async () => {
    window.RUNTIME_CONFIG = {
      STORAGE_TYPE: 'd1',
      ENABLE_REGISTER: true,
      REGISTER_INVITE_REQUIRED: true,
      TURNSTILE_SITE_KEY: 'site-key',
    };

    render(<LoginPage />);

    await screen.findByRole('button', { name: '登录', pressed: true });

    expect(
      screen.getByRole('heading', { name: '欢迎回来' })
    ).toBeInTheDocument();
    expect(screen.getByLabelText('访问密码')).toHaveAttribute(
      'autocomplete',
      'current-password'
    );
    expect(screen.queryByLabelText('邀请码')).not.toBeInTheDocument();
    expect(document.getElementById('register-turnstile')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '注册' }));

    expect(
      await screen.findByRole('heading', { name: '创建账号' })
    ).toBeInTheDocument();
    expect(screen.getByLabelText('访问密码')).toHaveAttribute(
      'autocomplete',
      'new-password'
    );
    expect(screen.getByRole('button', { name: '创建账号' })).toBeDisabled();
    expect(new URLSearchParams(window.location.search).get('mode')).toBe(
      'register'
    );
    expect(await screen.findByLabelText('邀请码')).toBeInTheDocument();
    expect(document.getElementById('register-turnstile')).not.toBeNull();

    fireEvent.click(
      screen.getByRole('button', { name: '登录', pressed: false })
    );
    expect(new URLSearchParams(window.location.search).get('mode')).toBeNull();
  });

  it('opens registration mode when URL has mode=register and registration is enabled', async () => {
    mockSearchParams = new URLSearchParams('mode=register');
    window.RUNTIME_CONFIG = {
      STORAGE_TYPE: 'd1',
      ENABLE_REGISTER: true,
      REGISTER_INVITE_REQUIRED: true,
      TURNSTILE_SITE_KEY: 'site-key',
    };

    render(<LoginPage />);

    expect(
      await screen.findByRole('heading', { name: '创建账号' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '注册', pressed: true })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '创建账号' })).toBeDisabled();
  });

  it('sanitizes unsafe post-login redirect targets', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
    });
    global.fetch = fetchMock;
    mockSearchParams = new URLSearchParams('redirect=https://evil.com');
    window.RUNTIME_CONFIG = {
      STORAGE_TYPE: 'localstorage',
    };

    const originalLocation = window.location;
    let redirectedTo: string | undefined;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        ...originalLocation,
        origin: 'http://localhost',
        protocol: 'http:',
        host: 'localhost',
        hostname: 'localhost',
        get href() {
          return redirectedTo ?? 'http://localhost/';
        },
        set href(value: string) {
          redirectedTo = value;
        },
      },
    });

    try {
      render(<LoginPage />);

      fireEvent.change(await screen.findByLabelText('访问密码'), {
        target: { value: 'password123' },
      });
      fireEvent.click(screen.getByRole('button', { name: '登录' }));

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalled();
      });
      expect(redirectedTo).toBe('/');
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
    }
  });

  it('keeps redirect and invite context when switching TV presentation', async () => {
    mockSearchParams = new URLSearchParams(
      'tv=1&redirect=%2Ffavorites%3Ftv%3D1&inviteCode=KATELYA-2026'
    );

    render(<LoginPage />);

    expect(await screen.findByLabelText('邀请码')).toHaveValue('KATELYA-2026');
    expect(useTvBrowseNavigation).toHaveBeenCalledWith(
      expect.any(Object),
      true,
      '/login',
      true
    );
    const switchLink = screen.getByRole('link', { name: '退出电视模式' });
    const target = new URL(
      switchLink.getAttribute('href') || '',
      'http://localhost'
    );
    expect(target.pathname).toBe('/login');
    expect(target.searchParams.get('tv')).toBe('0');
    expect(target.searchParams.get('redirect')).toBe('/favorites?tv=1');
    expect(target.searchParams.get('inviteCode')).toBe('KATELYA-2026');
    expect(screen.getByText(/方向键选择输入框/)).toBeInTheDocument();
  });

  it.each([
    { STORAGE_TYPE: 'localstorage', ENABLE_REGISTER: true },
    { STORAGE_TYPE: 'd1', ENABLE_REGISTER: false },
  ])(
    'keeps registration controls hidden for runtime configuration %p',
    async (config) => {
      window.RUNTIME_CONFIG = config;
      render(<LoginPage />);
      expect(
        await screen.findByRole('heading', { name: '欢迎回来' })
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: '注册' })
      ).not.toBeInTheDocument();
      expect(screen.queryByLabelText('邀请码')).not.toBeInTheDocument();
      if (config.STORAGE_TYPE === 'localstorage') {
        expect(screen.queryByLabelText('用户名')).not.toBeInTheDocument();
      } else {
        expect(screen.getByLabelText('用户名')).toBeInTheDocument();
      }
    }
  );

  it('keeps password visibility and failure feedback accessible', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 401 });
    window.RUNTIME_CONFIG = { STORAGE_TYPE: 'localstorage' };
    render(<LoginPage />);
    const password = await screen.findByLabelText('访问密码');
    fireEvent.change(password, { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: '显示密码' }));
    expect(password).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: '隐藏密码' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    fireEvent.click(screen.getByRole('button', { name: '登录' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('密码错误');
    expect(password).toHaveAttribute('aria-invalid', 'true');
    expect(password).toHaveAttribute('aria-describedby', 'auth-error');
    expect(password).toHaveValue('password123');
  });

  it('sends the login Turnstile token when login verification is required', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: '请先完成人机验证' }),
    });
    global.fetch = fetchMock;
    window.RUNTIME_CONFIG = {
      STORAGE_TYPE: 'd1',
      TURNSTILE_SITE_KEY: 'site-key',
      LOGIN_TURNSTILE_REQUIRED: true,
    };
    window.turnstile = {
      render: jest.fn((_container, options) => {
        options.callback('login-token');
        return 'widget-id';
      }),
      reset: jest.fn(),
    };

    render(<LoginPage />);

    const script = await waitFor(() => {
      const element = document.getElementById('cf-turnstile-script');
      expect(element).not.toBeNull();
      return element;
    });
    act(() => {
      script?.dispatchEvent(new Event('load'));
    });

    fireEvent.change(await screen.findByLabelText('用户名'), {
      target: { value: 'alice' },
    });
    fireEvent.change(screen.getByLabelText('访问密码'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: '登录' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      username: 'alice',
      password: 'password123',
      turnstileToken: 'login-token',
      rememberMe: false,
    });
  });
  it('restores the remembered username without putting a password in device storage', async () => {
    localStorage.setItem('katelya.rememberLogin', 'true');
    localStorage.setItem('katelya.rememberedUsername', 'alice');
    render(<LoginPage />);
    expect(await screen.findByLabelText('用户名')).toHaveValue('alice');
    expect(screen.getByLabelText('访问密码')).toHaveValue('');
    expect(
      screen.getByRole('checkbox', { name: '在此设备保持登录 30 天' })
    ).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: '注册' }));
    expect(
      screen.queryByRole('checkbox', { name: '在此设备保持登录 30 天' })
    ).not.toBeInTheDocument();
  });

  it('saves the chosen login preference only after success and clears it when unchecked', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    global.fetch = fetchMock;
    const originalLocation = window.location;
    let redirectedTo = '';
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        ...originalLocation,
        get href() {
          return redirectedTo || 'http://localhost/';
        },
        set href(value: string) {
          redirectedTo = value;
        },
      },
    });
    try {
      const view = render(<LoginPage />);
      fireEvent.change(await screen.findByLabelText('用户名'), {
        target: { value: 'alice' },
      });
      fireEvent.change(screen.getByLabelText('访问密码'), {
        target: { value: 'password123' },
      });
      fireEvent.click(
        screen.getByRole('checkbox', { name: '在此设备保持登录 30 天' })
      );
      fireEvent.click(getLoginSubmitButton());
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(JSON.parse(fetchMock.mock.calls[0][1].body).rememberMe).toBe(true);
      await waitFor(() =>
        expect(localStorage.getItem('katelya.rememberedUsername')).toBe('alice')
      );
      expect(Object.values(localStorage).join()).not.toContain('password123');
      view.unmount();
      redirectedTo = '';
      render(<LoginPage />);
      expect(await screen.findByLabelText('用户名')).toHaveValue('alice');
      expect(screen.getByLabelText('访问密码')).toHaveValue('');
      fireEvent.click(
        screen.getByRole('checkbox', { name: '在此设备保持登录 30 天' })
      );
      fireEvent.change(screen.getByLabelText('访问密码'), {
        target: { value: 'password123' },
      });
      fireEvent.click(getLoginSubmitButton());
      await waitFor(() =>
        expect(localStorage.getItem('katelya.rememberLogin')).toBeNull()
      );
      expect(localStorage.getItem('katelya.rememberedUsername')).toBeNull();
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
    }
  });

  it('does not save a failed login attempt', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 401 });
    render(<LoginPage />);
    fireEvent.change(await screen.findByLabelText('用户名'), {
      target: { value: 'alice' },
    });
    fireEvent.change(screen.getByLabelText('访问密码'), {
      target: { value: 'wrong-password' },
    });
    fireEvent.click(
      screen.getByRole('checkbox', { name: '在此设备保持登录 30 天' })
    );
    fireEvent.click(getLoginSubmitButton());
    expect(await screen.findByText('密码错误')).toBeInTheDocument();
    expect(localStorage.getItem('katelya.rememberLogin')).toBeNull();
    expect(localStorage.getItem('katelya.rememberedUsername')).toBeNull();
  });
  it('keeps login usable when device preferences cannot be read', async () => {
    const read = jest
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new Error('Storage blocked');
      });
    try {
      render(<LoginPage />);
      expect(await screen.findByLabelText('用户名')).toBeEnabled();
      expect(
        screen.getByRole('checkbox', { name: '在此设备保持登录 30 天' })
      ).not.toBeChecked();
    } finally {
      read.mockRestore();
    }
  });
});
