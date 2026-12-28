'use client';

export const runtime = 'edge';

import { Eye, EyeOff, Loader2, Tv } from 'lucide-react';
import Image from 'next/image';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';

import { getInviteCodeFromSearchParams } from '@/lib/registration/invite-link';
import { getSafeRedirectPath } from '@/lib/safe-redirect';
import { buildTvModeHref, isTvMode } from '@/lib/tv-interaction';

import IOSCompatibility from '@/components/IOSCompatibility';
import { useSite } from '@/components/SiteProvider';
import { ThemeToggle } from '@/components/ThemeToggle';
import BrandMark from '@/components/ui/BrandMark';
import useTvBrowseNavigation from '@/components/useTvBrowseNavigation';

type AuthMode = 'login' | 'register';
const REMEMBER_LOGIN_KEY = 'katelya.rememberLogin';
const REMEMBER_USERNAME_KEY = 'katelya.rememberedUsername';

declare global {
  interface Window {
    turnstile?: {
      render: (
        selector: string | Element,
        options: {
          sitekey: string;
          callback: (token: string) => void;
          'expired-callback'?: () => void;
          'error-callback'?: () => void;
        }
      ) => string;
      reset: (widgetId?: string) => void;
    };
  }
}

function LoginPageClient() {
  const { siteName } = useSite();
  const searchParams = useSearchParams();
  const tvMode = isTvMode(searchParams);
  const rootRef = useRef<HTMLDivElement>(null);
  useTvBrowseNavigation(rootRef, tvMode, '/login', true);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [username, setUsername] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [inviteCode, setInviteCode] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [shouldAskUsername, setShouldAskUsername] = useState(false);
  const [enableRegister, setEnableRegister] = useState(false);
  const [turnstileSiteKey, setTurnstileSiteKey] = useState('');
  const [loginTurnstileRequired, setLoginTurnstileRequired] = useState(false);
  const [registerInviteRequired, setRegisterInviteRequired] = useState(true);
  const [authMode, setAuthMode] = useState<AuthMode>(() => {
    if (getInviteCodeFromSearchParams(searchParams)) return 'register';
    if (
      searchParams.get('mode') === 'register' &&
      typeof window !== 'undefined' &&
      Boolean(
        window.RUNTIME_CONFIG?.STORAGE_TYPE &&
          window.RUNTIME_CONFIG.STORAGE_TYPE !== 'localstorage' &&
          window.RUNTIME_CONFIG?.ENABLE_REGISTER
      )
    ) {
      return 'register';
    }
    return 'login';
  });

  const modeHrefParams = new URLSearchParams(searchParams.toString());
  if (authMode === 'register' && shouldAskUsername && enableRegister) {
    modeHrefParams.set('mode', 'register');
  } else {
    modeHrefParams.delete('mode');
  }
  const modeHrefQuery = modeHrefParams.toString();
  const modeHref = buildTvModeHref(
    modeHrefQuery ? `/login?${modeHrefQuery}` : '/login',
    !tvMode
  );

  const handleSwitchAuthMode = (nextMode: AuthMode) => {
    setError(null);
    setAuthMode(nextMode);
    if (typeof window !== 'undefined') {
      try {
        const url = new URL(window.location.href);
        if (nextMode === 'register') {
          url.searchParams.set('mode', 'register');
        } else {
          url.searchParams.delete('mode');
        }
        window.history.replaceState(
          window.history.state,
          '',
          `${url.pathname}${url.search}${url.hash}`
        );
      } catch {
        // Keep tab state working even if history API is restricted.
      }
    }
  };

  useEffect(() => {
    const inviteCodeFromUrl = getInviteCodeFromSearchParams(searchParams);
    if (inviteCodeFromUrl) {
      setInviteCode(inviteCodeFromUrl);
      setAuthMode('register');
      return;
    }
    if (
      searchParams.get('mode') === 'register' &&
      shouldAskUsername &&
      enableRegister
    ) {
      setAuthMode('register');
    }
  }, [searchParams, shouldAskUsername, enableRegister]);

  // 在客户端挂载后设置配置
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const storageType = window.RUNTIME_CONFIG?.STORAGE_TYPE;
      setShouldAskUsername(
        Boolean(storageType && storageType !== 'localstorage')
      );
      setEnableRegister(Boolean(window.RUNTIME_CONFIG?.ENABLE_REGISTER));
      setTurnstileSiteKey(window.RUNTIME_CONFIG?.TURNSTILE_SITE_KEY || '');
      setLoginTurnstileRequired(
        window.RUNTIME_CONFIG?.LOGIN_TURNSTILE_REQUIRED === true
      );
      setRegisterInviteRequired(
        window.RUNTIME_CONFIG?.REGISTER_INVITE_REQUIRED !== false
      );
    }
  }, []);

  useEffect(() => {
    if (authMode !== 'login') return;
    try {
      const remembered = localStorage.getItem(REMEMBER_LOGIN_KEY) === 'true';
      setRememberMe(remembered);
      if (remembered)
        setUsername(localStorage.getItem(REMEMBER_USERNAME_KEY) || '');
    } catch {
      // Login remains available when device storage is blocked.
    }
  }, [authMode]);

  useEffect(() => {
    setTurnstileToken('');
  }, [authMode]);

  useEffect(() => {
    const shouldRenderTurnstile =
      turnstileSiteKey &&
      ((authMode === 'register' && enableRegister) ||
        (authMode === 'login' && loginTurnstileRequired));
    if (!shouldRenderTurnstile) return;

    const scriptId = 'cf-turnstile-script';
    const turnstileId =
      authMode === 'login' ? 'login-turnstile' : 'register-turnstile';
    const renderTurnstile = () => {
      if (!window.turnstile || !document.getElementById(turnstileId)) {
        return;
      }

      const container = document.getElementById(turnstileId);
      if (!container || container.dataset.rendered === 'true') {
        return;
      }

      window.turnstile.render(container, {
        sitekey: turnstileSiteKey,
        callback: (token) => setTurnstileToken(token),
        'expired-callback': () => setTurnstileToken(''),
        'error-callback': () => setTurnstileToken(''),
      });
      container.dataset.rendered = 'true';
    };

    if (!document.getElementById(scriptId)) {
      const script = document.createElement('script');
      script.id = scriptId;
      script.src =
        'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.defer = true;
      script.onload = renderTurnstile;
      document.head.appendChild(script);
    } else {
      renderTurnstile();
    }
  }, [authMode, enableRegister, loginTurnstileRequired, turnstileSiteKey]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    if (!password || (shouldAskUsername && !username)) return;
    if (loginTurnstileRequired && !turnstileToken) {
      setError('请先完成人机验证');
      return;
    }

    try {
      setLoading(true);
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password,
          ...(shouldAskUsername ? { username } : {}),
          turnstileToken,
          rememberMe,
        }),
      });

      if (res.ok) {
        try {
          if (rememberMe) {
            localStorage.setItem(REMEMBER_LOGIN_KEY, 'true');
            if (shouldAskUsername)
              localStorage.setItem(REMEMBER_USERNAME_KEY, username);
            else localStorage.removeItem(REMEMBER_USERNAME_KEY);
          } else {
            localStorage.removeItem(REMEMBER_LOGIN_KEY);
            localStorage.removeItem(REMEMBER_USERNAME_KEY);
          }
        } catch {
          // A successful server session does not depend on local preferences.
        }
        window.location.href = getSafeRedirectPath(
          searchParams.get('redirect'),
          '/'
        );
      } else if (res.status === 401) {
        setError('密码错误');
      } else {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? '服务器错误');
      }
    } catch (error) {
      setError('网络错误，请稍后重试');
    } finally {
      setLoading(false);
    }
  };

  // 处理注册逻辑
  const handleRegister = async () => {
    setError(null);
    if (!password || !username) return;
    if (registerInviteRequired && !inviteCode.trim()) {
      setError('请输入邀请码');
      return;
    }
    if (turnstileSiteKey && !turnstileToken) {
      setError('请先完成人机验证');
      return;
    }

    try {
      setLoading(true);
      const res = await fetch('/api/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username,
          password,
          inviteCode,
          turnstileToken,
        }),
      });

      if (res.ok) {
        window.location.href = getSafeRedirectPath(
          searchParams.get('redirect'),
          '/'
        );
      } else {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? '服务器错误');
        window.turnstile?.reset();
        setTurnstileToken('');
      }
    } catch (error) {
      setError('网络错误，请稍后重试');
    } finally {
      setLoading(false);
    }
  };

  const handleAuthSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    if (authMode === 'register') {
      e.preventDefault();
      void handleRegister();
      return;
    }

    void handleSubmit(e);
  };

  return (
    <IOSCompatibility>
      <div
        ref={rootRef}
        data-tv-mode={tvMode}
        data-tv-browse={tvMode}
        className='ui-auth-page min-h-dvh bg-[rgb(var(--ui-bg))] px-4 pb-8 pt-4 text-[rgb(var(--ui-text))] sm:px-8'
      >
        <header className='ui-auth-toolbar mx-auto flex w-full max-w-[1080px] items-center justify-between gap-4'>
          <span className='ui-brand'>
            <span className='ui-brand-mark'>
              <BrandMark className='h-5 w-5' />
            </span>
            <span>{siteName}</span>
          </span>
          <div className='flex items-center gap-2'>
            <a
              href={modeHref}
              className='ui-topbar-pill'
              data-tv-focus-key='auth-mode-switch'
            >
              <Tv
                aria-hidden='true'
                className='h-4 w-4 shrink-0'
                strokeWidth={1.75}
              />
              {tvMode ? '退出电视模式' : '电视模式'}
            </a>
            <ThemeToggle />
          </div>
        </header>

        <main className='ui-auth-layout mx-auto mt-8 grid w-full max-w-[1080px] overflow-hidden rounded-ui-lg border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] lg:mt-12 lg:grid-cols-[0.9fr_1.1fr]'>
          <section className='ui-auth-story relative hidden min-w-0 flex-col justify-between lg:flex'>
            <div className='ui-auth-story-media' aria-hidden>
              <Image
                src='/login-cinema-bg.png'
                alt=''
                fill
                priority
                sizes='(min-width: 1024px) 520px, 0px'
                className='object-cover object-left'
              />
            </div>
            <div className='ui-auth-story-copy'>
              <h2 className='ui-auth-story-title font-semibold'>
                你的私人放映厅
              </h2>
              <p className='ui-auth-story-desc mt-3'>
                找一部想看的，接着上次的进度。支持多线路聚合搜索、AI
                线索找片与客厅电视模式。
              </p>
            </div>
            <div className='ui-auth-story-meta'>
              <span>4K HDR 多线路聚合</span>
              <span>跨设备同步进度</span>
            </div>
          </section>

          <section className='ui-auth-form-panel min-w-0 px-5 py-8 sm:px-10 lg:p-12'>
            <div className='ui-auth-form mx-auto w-full max-w-[460px]'>
              <div className='ui-auth-form-heading'>
                <h1 className='ui-auth-title font-semibold'>
                  {authMode === 'register' ? '创建账号' : '欢迎回来'}
                </h1>
              </div>

              {shouldAskUsername && enableRegister && (
                <div className='ui-auth-tabs mb-6 grid grid-cols-2 gap-2'>
                  {[
                    ['login', '登录'],
                    ['register', '注册'],
                  ].map(([mode, label]) => (
                    <button
                      key={mode}
                      type='button'
                      aria-pressed={authMode === mode}
                      data-tv-focus-key={`auth-tab-${mode}`}
                      onClick={() => handleSwitchAuthMode(mode as AuthMode)}
                      className='ui-auth-tab'
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}

              {tvMode && (
                <p
                  id='auth-tv-input-hint'
                  className='ui-auth-hint mb-6 text-sm leading-6 text-[rgb(var(--ui-text-muted))]'
                >
                  方向键选择输入框，确认键开始输入；输入后按确认或返回键继续选择。
                </p>
              )}

              <form
                onSubmit={handleAuthSubmit}
                aria-busy={loading}
                autoComplete='on'
                className='space-y-5'
              >
                {shouldAskUsername && (
                  <div>
                    <label
                      htmlFor='username'
                      className='ui-auth-label mb-2 block text-base font-medium'
                    >
                      用户名
                    </label>
                    <div className='ui-auth-input-wrap relative'>
                      <input
                        id='username'
                        name='username'
                        type='text'
                        autoComplete='username'
                        data-tv-primary
                        data-tv-focus-key='auth-username'
                        aria-invalid={Boolean(error)}
                        aria-describedby={
                          error
                            ? 'auth-error'
                            : tvMode
                            ? 'auth-tv-input-hint'
                            : undefined
                        }
                        className='ui-auth-input ui-input block w-full'
                        placeholder='输入用户名'
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label
                    htmlFor='password'
                    className='ui-auth-label mb-2 block text-base font-medium'
                  >
                    访问密码
                  </label>
                  <div className='ui-auth-input-wrap relative'>
                    <input
                      id='password'
                      name='password'
                      type={showPassword ? 'text' : 'password'}
                      autoComplete={
                        authMode === 'register'
                          ? 'new-password'
                          : 'current-password'
                      }
                      data-tv-primary={!shouldAskUsername || undefined}
                      data-tv-focus-key='auth-password'
                      aria-invalid={Boolean(error)}
                      aria-describedby={
                        error
                          ? 'auth-error'
                          : tvMode
                          ? 'auth-tv-input-hint'
                          : undefined
                      }
                      className='ui-auth-input ui-input block w-full !pr-14'
                      placeholder='输入访问密码'
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button
                      aria-label={showPassword ? '隐藏密码' : '显示密码'}
                      aria-pressed={showPassword}
                      data-tv-focus-key='auth-password-visibility'
                      className='ui-auth-password-toggle absolute inset-y-px right-px flex w-12 items-center justify-center rounded-r-[calc(var(--ui-radius-sm)-1px)] text-[rgb(var(--ui-text-muted))] hover:bg-[rgb(var(--ui-surface-strong))] hover:text-[rgb(var(--ui-text))]'
                      onClick={() => setShowPassword((value) => !value)}
                      onMouseDown={(event) => event.preventDefault()}
                      type='button'
                    >
                      {showPassword ? (
                        <EyeOff
                          aria-hidden='true'
                          className='h-5 w-5'
                          strokeWidth={1.75}
                        />
                      ) : (
                        <Eye
                          aria-hidden='true'
                          className='h-5 w-5'
                          strokeWidth={1.75}
                        />
                      )}
                    </button>
                  </div>
                </div>

                {authMode === 'login' && (
                  <label className='ui-auth-label flex min-h-11 cursor-pointer items-center gap-3 text-sm text-[rgb(var(--ui-text-muted))]'>
                    <input
                      name='rememberMe'
                      type='checkbox'
                      checked={rememberMe}
                      onChange={(event) => setRememberMe(event.target.checked)}
                      className='h-5 w-5 shrink-0 accent-[rgb(var(--ui-accent))]'
                      data-tv-focus-key='auth-remember-login'
                    />
                    在此设备保持登录 30 天
                  </label>
                )}

                {authMode === 'register' &&
                  shouldAskUsername &&
                  enableRegister && (
                    <>
                      {registerInviteRequired && (
                        <div>
                          <label
                            htmlFor='inviteCode'
                            className='ui-auth-label mb-2 block text-base font-medium'
                          >
                            邀请码
                          </label>
                          <div className='ui-auth-input-wrap relative'>
                            <input
                              id='inviteCode'
                              type='text'
                              autoComplete='off'
                              data-tv-focus-key='auth-invite'
                              aria-invalid={Boolean(error)}
                              aria-describedby={
                                error
                                  ? 'auth-error'
                                  : tvMode
                                  ? 'auth-tv-input-hint'
                                  : undefined
                              }
                              className='ui-auth-input ui-input block w-full'
                              placeholder='输入邀请码'
                              value={inviteCode}
                              onChange={(e) => setInviteCode(e.target.value)}
                            />
                          </div>
                        </div>
                      )}

                      {turnstileSiteKey ? (
                        <div
                          id='register-turnstile'
                          className='ui-auth-status flex min-h-[82px] items-center justify-center overflow-x-auto rounded-ui-sm bg-[rgb(var(--ui-bg))] py-2'
                        />
                      ) : (
                        <p className='ui-auth-status rounded-ui-sm border border-[rgb(var(--ui-critical)/0.3)] bg-[rgb(var(--ui-critical)/0.12)] px-4 py-3 text-sm text-[rgb(var(--ui-critical))]'>
                          注册人机验证尚未配置，请稍后再试。
                        </p>
                      )}
                    </>
                  )}

                {authMode === 'login' &&
                  loginTurnstileRequired &&
                  (turnstileSiteKey ? (
                    <div
                      id='login-turnstile'
                      className='ui-auth-status flex min-h-[82px] items-center justify-center overflow-x-auto rounded-ui-sm bg-[rgb(var(--ui-bg))] py-2'
                    />
                  ) : (
                    <p className='ui-auth-status rounded-ui-sm border border-[rgb(var(--ui-critical)/0.3)] bg-[rgb(var(--ui-critical)/0.12)] px-4 py-3 text-sm text-[rgb(var(--ui-critical))]'>
                      登录人机验证尚未配置，请稍后再试。
                    </p>
                  ))}

                {error && (
                  <p
                    id='auth-error'
                    role='alert'
                    className='ui-auth-status rounded-ui-sm border border-[rgb(var(--ui-critical)/0.3)] bg-[rgb(var(--ui-critical)/0.12)] px-4 py-3 text-sm text-[rgb(var(--ui-critical))]'
                  >
                    {error}
                  </p>
                )}

                <button
                  type='submit'
                  data-tv-focus-key='auth-submit'
                  disabled={
                    authMode === 'register'
                      ? !password ||
                        !username ||
                        loading ||
                        !turnstileSiteKey ||
                        !turnstileToken ||
                        (registerInviteRequired && !inviteCode.trim())
                      : !password ||
                        loading ||
                        (shouldAskUsername && !username) ||
                        (loginTurnstileRequired &&
                          (!turnstileSiteKey || !turnstileToken))
                  }
                  className='ui-auth-submit ui-primary-button w-full'
                >
                  {loading ? (
                    <>
                      <Loader2
                        aria-hidden='true'
                        className='h-5 w-5 animate-spin'
                        strokeWidth={1.75}
                      />
                      {authMode === 'register' ? '注册中...' : '登录中...'}
                    </>
                  ) : authMode === 'register' ? (
                    '创建账号'
                  ) : (
                    '登录'
                  )}
                </button>
              </form>
            </div>
          </section>
        </main>
      </div>
    </IOSCompatibility>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className='flex min-h-dvh items-center justify-center bg-[rgb(var(--ui-bg))] text-[rgb(var(--ui-text-muted))]'>
          正在加载登录页面…
        </div>
      }
    >
      <LoginPageClient />
    </Suspense>
  );
}
