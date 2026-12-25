'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

import { buildTvModeHref, isTvMode } from '@/lib/tv-interaction';
import { resolveAdminSection } from '@/lib/ui/settings';
import { useCurrentUser } from '@/lib/ui/use-current-user';

import { AdminSettings } from '@/components/admin/AdminSettings';
import PageLayout from '@/components/PageLayout';

export const runtime = 'edge';

function AdminPageContent() {
  const searchParams = useSearchParams();
  const tvMode = isTvMode(searchParams);
  const initialSection =
    resolveAdminSection(searchParams.get('section')) || 'siteConfig';
  const modeHref = tvMode
    ? `/admin?section=${initialSection}&tv=1`
    : `/admin?section=${initialSection}`;
  const { user, isAdmin } = useCurrentUser();

  const isExplicitNonAdmin = Boolean(user?.role && !isAdmin);

  return (
    <PageLayout activePath='/admin' tvMode={tvMode} modeHref={modeHref}>
      {isExplicitNonAdmin ? (
        <div role='alert' className='space-y-4 py-6'>
          <h1 className='text-2xl font-semibold text-[rgb(var(--ui-text))]'>
            无权限访问站点管理
          </h1>
          <p className='text-sm text-[rgb(var(--ui-text-muted))]'>
            仅站长或管理员账号可以管理站点配置、视频源和用户。
          </p>
          <div className='flex flex-wrap gap-3'>
            <Link
              href={tvMode ? buildTvModeHref('/settings', true) : '/settings'}
              className='ui-secondary-button ui-admin-compact'
            >
              返回设置
            </Link>
            <Link
              href={tvMode ? buildTvModeHref('/', true) : '/'}
              className='ui-primary-button ui-admin-compact'
            >
              返回首页
            </Link>
          </div>
        </div>
      ) : (
        <AdminSettings initialSection={initialSection} tvMode={tvMode} />
      )}
    </PageLayout>
  );
}

export default function AdminPage() {
  return (
    <Suspense>
      <AdminPageContent />
    </Suspense>
  );
}
