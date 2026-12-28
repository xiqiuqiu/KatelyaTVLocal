'use client';

import { AlertCircle, ArrowLeft, Home, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

import {
  TV_MODE_PREFERENCE_COOKIE,
  TV_MODE_QUERY_PARAM,
} from '@/lib/tv-interaction';

import PageLayout from '@/components/PageLayout';
import Surface from '@/components/ui/Surface';

export default function PlayError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const router = useRouter();
  const [tvMode, setTvMode] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line no-console
    console.error('播放页渲染异常:', error);
  }, [error]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const tvParam = params.get(TV_MODE_QUERY_PARAM);
    if (tvParam === '1') {
      setTvMode(true);
      return;
    }
    if (tvParam === '0') {
      setTvMode(false);
      return;
    }
    const cookieMatch = document.cookie
      .split(';')
      .map((entry) => entry.trim())
      .find((entry) => entry.startsWith(`${TV_MODE_PREFERENCE_COOKIE}=`));
    setTvMode(cookieMatch === `${TV_MODE_PREFERENCE_COOKIE}=tv`);
  }, []);

  return (
    <PageLayout activePath='/play' tvMode={tvMode}>
      <div className='ui-play-error flex min-h-[70vh] items-center justify-center'>
        <Surface
          variant='plain'
          className='ui-loading-panel mx-auto w-full max-w-xl px-6 py-8 text-center sm:px-8 sm:py-10'
        >
          <div className='mx-auto flex h-20 w-20 items-center justify-center rounded-ui-md bg-[rgb(var(--ui-critical)/0.12)] text-[rgb(var(--ui-critical))]'>
            <AlertCircle className='h-10 w-10' strokeWidth={1.6} />
          </div>

          <div className='mt-6 space-y-3'>
            <h2 className='text-2xl font-semibold tracking-tight text-[rgb(var(--ui-text))] sm:text-3xl'>
              播放页加载失败
            </h2>
            <p className='text-sm leading-6 text-[rgb(var(--ui-text-muted))]'>
              页面加载出错，可以尝试重新加载。
            </p>
          </div>

          <div className='mt-8 grid gap-3 sm:grid-cols-3'>
            <button
              type='button'
              onClick={() => reset()}
              className='ui-primary-button'
            >
              <RefreshCw className='h-4 w-4' />
              重新加载
            </button>

            <button
              type='button'
              onClick={() => router.back()}
              className='ui-secondary-button'
            >
              <ArrowLeft className='h-4 w-4' />
              返回上一页
            </button>

            <Link
              href={tvMode ? '/?tv=1' : '/'}
              className={`ui-secondary-button${
                tvMode ? ' min-h-16 text-[26px]' : ''
              }`}
            >
              <Home className='h-4 w-4' />
              返回首页
            </Link>
          </div>
        </Surface>
      </div>
    </PageLayout>
  );
}
