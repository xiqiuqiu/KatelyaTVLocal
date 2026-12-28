'use client';

import { useCallback, useEffect, useState } from 'react';

import { AdminConfig, AdminConfigResult } from '@/lib/admin.types';
import {
  type AdminSectionId,
  adminSections,
  resolveAdminSection,
} from '@/lib/ui/settings';

import {
  type FeedbackState,
  InlineConfirmBar,
  InlineFeedback,
} from './admin-shared';
import { AiUsageSection } from './AiUsageSection';
import { InviteConfigSection } from './InviteConfigSection';
import { PlaybackDebugSection } from './PlaybackDebugSection';
import { SiteConfigSection } from './SiteConfigSection';
import { UserConfigSection } from './UserConfigSection';
import { VideoSourceSection } from './VideoSourceSection';

function syncAdminSectionUrl(section: AdminSectionId) {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get('section') === section) return;
    url.searchParams.set('section', section);
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`
    );
  } catch {
    // Ignore history restrictions in constrained environments.
  }
}

export function AdminSettings({
  initialSection = 'siteConfig',
  tvMode = false,
}: {
  initialSection?: AdminSectionId;
  tvMode?: boolean;
}) {
  const [activeSection, setActiveSection] = useState<AdminSectionId>(
    resolveAdminSection(initialSection) || 'siteConfig'
  );
  const [config, setConfig] = useState<AdminConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [role, setRole] = useState<'owner' | 'admin' | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetFeedback, setResetFeedback] = useState<FeedbackState>(null);
  const [mountedSections, setMountedSections] = useState<
    Record<string, boolean>
  >(() => ({ [resolveAdminSection(initialSection) || 'siteConfig']: true }));

  useEffect(() => {
    const resolved = resolveAdminSection(initialSection);
    if (!resolved) return;
    setActiveSection(resolved);
    setMountedSections((prev) => ({ ...prev, [resolved]: true }));
  }, [initialSection]);

  const selectSection = (section: AdminSectionId) => {
    setActiveSection(section);
    setMountedSections((prev) => ({ ...prev, [section]: true }));
    syncAdminSectionUrl(section);
  };

  const fetchConfig = useCallback(async (showLoading = false) => {
    try {
      if (showLoading) {
        setLoading(true);
      }

      const response = await fetch('/api/admin/config', {
        cache: 'no-store',
      });

      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(`获取配置失败: ${data.error || response.status}`);
      }

      const data = (await response.json()) as AdminConfigResult;
      setConfig(data.Config);
      setRole(data.Role);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '获取配置失败';
      setError(msg);
    } finally {
      if (showLoading) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void fetchConfig(true);
  }, [fetchConfig]);

  const handleConfirmResetConfig = async () => {
    setResetting(true);
    setResetFeedback(null);
    try {
      const response = await fetch('/api/admin/reset');
      if (!response.ok) {
        throw new Error(`重置失败: ${response.status}`);
      }
      setConfirmReset(false);
      setResetFeedback({ tone: 'success', message: '配置已重置，请刷新页面' });
    } catch (err) {
      setResetFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : '重置失败',
      });
    } finally {
      setResetting(false);
    }
  };

  if (loading) {
    return (
      <div className='space-y-4' role='status' aria-label='正在加载管理配置'>
        {Array.from({ length: 3 }, (_, index) => (
          <div
            key={index}
            className='h-16 animate-pulse rounded-ui-sm bg-[rgb(var(--ui-surface-strong))]'
          />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div
        role='alert'
        className='space-y-3 rounded-ui-md border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] p-5'
      >
        <p className='text-sm font-medium text-[rgb(var(--ui-text))]'>
          管理配置加载失败
        </p>
        <p className='text-sm text-[rgb(var(--ui-text-muted))]'>{error}</p>
        <button
          type='button'
          className='ui-secondary-button ui-admin-compact'
          onClick={() => {
            setError(null);
            void fetchConfig(true);
          }}
        >
          重新加载
        </button>
      </div>
    );
  }

  const panels: Record<AdminSectionId, React.ReactNode> = {
    siteConfig: <SiteConfigSection config={config} />,
    videoSource: (
      <VideoSourceSection config={config} refreshConfig={fetchConfig} />
    ),
    userConfig: (
      <UserConfigSection
        config={config}
        role={role}
        refreshConfig={fetchConfig}
      />
    ),
    inviteConfig: <InviteConfigSection />,
    aiUsage: <AiUsageSection />,
    playbackDebug: (
      <PlaybackDebugSection
        enabled={Boolean(config?.SiteConfig.PlaybackDebugEnabled)}
        onEnabledChange={(enabled) =>
          setConfig(
            (current) =>
              current && {
                ...current,
                SiteConfig: {
                  ...current.SiteConfig,
                  PlaybackDebugEnabled: enabled,
                },
              }
          )
        }
      />
    ),
  };

  return (
    <div
      className='ui-admin-page space-y-5'
      data-admin-settings
      data-tv-mode={tvMode || undefined}
    >
      <div className='ui-admin-heading'>
        <h1 className='text-2xl font-semibold tracking-tight text-[rgb(var(--ui-text))] sm:text-3xl'>
          站点管理
        </h1>
        {config && role === 'owner' && (
          <button
            type='button'
            onClick={() => {
              setResetFeedback(null);
              setConfirmReset(true);
            }}
            className='ui-admin-danger-button ui-admin-compact'
          >
            重置全部配置
          </button>
        )}
      </div>

      <InlineFeedback
        feedback={resetFeedback}
        onDismiss={() => setResetFeedback(null)}
      />

      {confirmReset && (
        <InlineConfirmBar
          title='确认重置全部配置'
          description='此操作将重置用户封禁和管理员设置、自定义视频源，站点配置将重置为默认值，是否继续？'
          confirmLabel='确认重置'
          busy={resetting}
          onConfirm={() => void handleConfirmResetConfig()}
          onCancel={() => setConfirmReset(false)}
        />
      )}

      <div
        role='tablist'
        aria-label='站点管理分类'
        className='ui-admin-tabs'
        onKeyDown={(event) => {
          if (
            tvMode ||
            !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)
          ) {
            return;
          }
          event.preventDefault();
          const index = adminSections.findIndex(
            (item) => item.id === activeSection
          );
          const next =
            event.key === 'Home'
              ? adminSections[0]
              : event.key === 'End'
              ? adminSections[adminSections.length - 1]
              : adminSections[
                  (index +
                    (event.key === 'ArrowRight'
                      ? 1
                      : adminSections.length - 1)) %
                    adminSections.length
                ];
          selectSection(next.id);
          document.getElementById(`admin-tab-${next.id}`)?.focus();
        }}
      >
        {adminSections.map((item) => (
          <button
            key={item.id}
            id={`admin-tab-${item.id}`}
            role='tab'
            aria-selected={activeSection === item.id}
            data-active={activeSection === item.id ? 'true' : undefined}
            aria-controls={`admin-${item.id}`}
            tabIndex={tvMode || activeSection === item.id ? 0 : -1}
            type='button'
            onClick={() => selectSection(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {adminSections.map((item) =>
        mountedSections[item.id] || item.id === activeSection ? (
          <section
            key={item.id}
            id={`admin-${item.id}`}
            role='tabpanel'
            aria-labelledby={`admin-tab-${item.id}`}
            hidden={activeSection !== item.id}
            className='ui-admin-section'
          >
            <div className='ui-admin-section-body'>{panels[item.id]}</div>
          </section>
        ) : null
      )}
    </div>
  );
}
