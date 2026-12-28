'use client';

import { ArrowLeft } from 'lucide-react';
import { useRouter } from 'next/navigation';

import { LoadingRing } from '@/components/ui/LoadingPrimitives';

interface InitialLoadingOverlayProps {
  title?: string;
}

export default function InitialLoadingOverlay({
  title,
}: InitialLoadingOverlayProps) {
  const router = useRouter();
  return (
    <div
      aria-label={title ? `正在准备播放 ${title}` : '正在准备播放'}
      className='ui-play-loading'
      role='status'
    >
      <div className='ui-initial-player-layout grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px] xl:items-start 2xl:grid-cols-[minmax(0,1fr)_360px]'>
        <div className='min-w-0 space-y-5'>
          <div
            data-playback-preparation-target
            className='relative aspect-video w-full overflow-hidden rounded-ui-md border border-[rgb(var(--ui-border))] bg-black text-white'
          >
            <div className='absolute inset-0 flex flex-col items-center justify-center gap-3 px-4 text-center'>
              <LoadingRing className='h-8 w-8' />
              <p className='text-base font-medium text-white'>正在准备播放</p>
            </div>
          </div>
          <div className='ui-play-loading-header flex flex-wrap items-center justify-between gap-4'>
            <div className='min-w-0 flex-1'>
              <h1 className='text-2xl font-semibold text-[rgb(var(--ui-text))] md:text-3xl'>
                {title || '准备播放'}
              </h1>
              <div
                aria-hidden
                className='ui-skeleton-block mt-2 h-5 w-40 rounded-ui-sm'
              />
            </div>
            <button
              className='ui-secondary-button'
              onClick={() => router.back()}
              type='button'
            >
              <ArrowLeft aria-hidden className='h-4 w-4' />
              返回上一页
            </button>
          </div>
        </div>
        <div
          aria-hidden
          className='ui-initial-player-sidebar space-y-4 rounded-ui-md border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] p-4 sm:p-5'
        >
          <div className='ui-skeleton-block h-6 w-28 rounded-ui-sm' />
          <div className='ui-skeleton-block h-11 rounded-ui-sm' />
          <div className='ui-skeleton-block h-20 rounded-ui-sm' />
        </div>
      </div>
    </div>
  );
}
