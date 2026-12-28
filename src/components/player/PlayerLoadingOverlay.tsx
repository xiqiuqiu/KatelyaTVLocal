import { LoadingRing } from '@/components/ui/LoadingPrimitives';

interface PlayerLoadingOverlayProps {
  stage: 'initing' | 'sourceChanging';
  sourceSwitchProgress?: { attempt: number; sourceName: string } | null;
  tvMode?: boolean;
}

export default function PlayerLoadingOverlay({
  stage,
  sourceSwitchProgress,
  tvMode = false,
}: PlayerLoadingOverlayProps) {
  const title = sourceSwitchProgress
    ? `正在尝试第 ${sourceSwitchProgress.attempt} 条备用线路`
    : stage === 'sourceChanging'
    ? '切换线路中'
    : '正在加载视频';

  return (
    <div
      role='status'
      className='ui-play-loading-overlay absolute inset-0 z-[500] flex flex-col items-center justify-center gap-3 rounded-ui-md bg-black/75 px-4 text-center text-white'
    >
      <LoadingRing className={tvMode ? 'h-12 w-12' : 'h-8 w-8'} />
      <div className='ui-play-loading-copy space-y-1'>
        <p
          className={
            tvMode
              ? 'text-[22px] font-medium leading-8 text-white'
              : 'text-base font-medium text-white'
          }
        >
          {title}
        </p>
        {sourceSwitchProgress ? (
          <p
            className={
              tvMode ? 'text-lg text-white/75' : 'text-sm text-white/70'
            }
          >
            {`当前线路：${sourceSwitchProgress.sourceName}`}
          </p>
        ) : null}
      </div>
    </div>
  );
}
