import Link from 'next/link';

export const runtime = 'edge';

export default function NotFound() {
  return (
    <main className='flex min-h-dvh items-center justify-center bg-[rgb(var(--ui-bg))] px-4 text-[rgb(var(--ui-text))]'>
      <div className='w-full max-w-lg rounded-ui-lg border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] p-8 text-center sm:p-10'>
        <p className='mb-3 text-sm font-medium tabular-nums text-[rgb(var(--ui-text-muted))]'>
          404
        </p>
        <h1 className='mb-3 text-3xl font-semibold text-[rgb(var(--ui-text))]'>
          页面不存在
        </h1>
        <p className='mb-8 text-sm leading-6 text-[rgb(var(--ui-text-muted))]'>
          你访问的地址不存在，或者已经被移动。
        </p>
        <div className='flex flex-wrap items-center justify-center gap-3'>
          <Link href='/' className='ui-primary-button'>
            返回首页
          </Link>
          <Link href='/search' className='ui-secondary-button'>
            去搜索
          </Link>
        </div>
      </div>
    </main>
  );
}
