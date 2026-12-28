import { AlertTriangle, LockKeyhole } from 'lucide-react';
import { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: '安全警告 - ReelFind',
  description: '站点安全配置警告',
};

export const runtime = 'edge';

export default function WarningPage() {
  return (
    <main className='flex min-h-dvh items-center justify-center bg-[rgb(var(--ui-bg))] p-4 text-[rgb(var(--ui-text))]'>
      <div className='w-full max-w-2xl rounded-ui-lg border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] p-5 sm:p-8'>
        <div className='mb-5 flex justify-center sm:mb-6'>
          <div className='flex h-14 w-14 items-center justify-center rounded-full bg-[rgb(var(--ui-critical)/0.14)] text-[rgb(var(--ui-critical))] sm:h-16 sm:w-16'>
            <AlertTriangle
              aria-hidden='true'
              className='h-8 w-8 sm:h-9 sm:w-9'
              strokeWidth={1.5}
            />
          </div>
        </div>

        <div className='mb-6 text-center sm:mb-8'>
          <h1 className='text-2xl font-bold text-[rgb(var(--ui-text))] sm:text-3xl'>
            安全合规配置警告
          </h1>
        </div>

        <div className='space-y-4 sm:space-y-6'>
          <div className='rounded-ui-md border border-[rgb(var(--ui-critical)/0.28)] bg-[rgb(var(--ui-critical)/0.1)] p-4'>
            <p className='mb-1.5 text-base font-semibold text-[rgb(var(--ui-critical))] sm:text-lg'>
              安全风险提示
            </p>
            <p className='text-sm text-[rgb(var(--ui-text))] sm:text-base'>
              检测到您的站点未配置访问控制，存在潜在的安全风险和法律合规问题。
            </p>
          </div>

          <div className='space-y-3 sm:space-y-4'>
            <h2 className='text-lg font-semibold text-[rgb(var(--ui-text))] sm:text-xl'>
              主要风险
            </h2>
            <ul className='list-disc space-y-2 pl-5 text-sm text-[rgb(var(--ui-text-muted))] sm:space-y-2.5 sm:text-base'>
              <li>未经授权的访问可能导致内容被恶意传播</li>
              <li>服务器资源可能被滥用，影响正常服务</li>
              <li>可能收到相关权利方的法律通知</li>
              <li>服务提供商可能因合规问题终止服务</li>
            </ul>
          </div>

          <div className='rounded-ui-md border border-[rgb(var(--ui-accent-warm)/0.3)] bg-[rgb(var(--ui-accent-warm)/0.1)] p-4'>
            <h3 className='mb-1.5 flex items-center gap-2 text-base font-semibold text-[rgb(var(--ui-accent))] sm:text-lg'>
              <LockKeyhole
                aria-hidden='true'
                className='h-4 w-4 shrink-0'
                strokeWidth={1.75}
              />
              安全配置建议
            </h3>
            <p className='text-sm text-[rgb(var(--ui-text))] sm:text-base'>
              请立即配置{' '}
              <code className='rounded-ui-xs bg-[rgb(var(--ui-surface-strong))] px-1.5 py-0.5 font-mono text-xs text-[rgb(var(--ui-text))] sm:text-sm'>
                PASSWORD
              </code>{' '}
              环境变量以启用访问控制。
            </p>
          </div>
        </div>

        <div className='mt-6 flex flex-col items-center gap-3 border-t border-[rgb(var(--ui-border))] pt-5 text-center sm:mt-8 sm:pt-6'>
          <Link href='/' className='ui-primary-button'>
            返回首页
          </Link>
          <p className='text-xs text-[rgb(var(--ui-text-muted))] sm:text-sm'>
            配置环境变量后重新部署并刷新页面即可生效
          </p>
        </div>
      </div>
    </main>
  );
}
