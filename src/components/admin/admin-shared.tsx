'use client';

import { CircleHelp } from 'lucide-react';
import {
  type ChangeEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useSyncExternalStore,
} from 'react';
import { twMerge } from 'tailwind-merge';

export function useRuntimeStorageType(): string | null {
  return useSyncExternalStore(
    () => () => undefined,
    () => window.RUNTIME_CONFIG?.STORAGE_TYPE ?? null,
    () => null
  );
}

export function useStableNow(): number {
  return useSyncExternalStore(
    () => () => undefined,
    () => Date.now(),
    () => 0
  );
}

export type FeedbackState = {
  tone: 'success' | 'error' | 'info';
  message: string;
  details?: string[];
} | null;

export interface SiteConfig {
  SiteName: string;
  Announcement: string;
  SearchDownstreamMaxPage: number;
  SiteInterfaceCacheTime: number;
  ImageProxy: string;
  DoubanProxy: string;
  PlaybackDebugEnabled?: boolean;
}

export interface DataSource {
  name: string;
  key: string;
  api: string;
  detail?: string;
  disabled?: boolean;
  from: 'config' | 'custom';
}

export interface AiUsageSummary {
  dayKey: string;
  find: number;
  group: number;
  total: number;
}

export interface AiUsageSubject {
  subject: string;
  scope: 'user' | 'ip' | 'global';
  endpoint: 'find' | 'group';
  count: number;
  updatedAt: number;
}

export interface AiUsageReport {
  generatedAt: number;
  days: AiUsageSummary[];
  today: {
    dayKey: string;
    find: {
      total: number;
      global: number;
    };
    group: {
      total: number;
      global: number;
    };
  };
  topSubjects: AiUsageSubject[];
  topUsers: AiUsageSubject[];
  topIps: AiUsageSubject[];
}

export interface PlaybackDebugLogEntry {
  id: string;
  sessionId: string;
  eventType: string;
  sourceKey: string | null;
  playbackUrl: string | null;
  playbackDomain: string | null;
  title: string | null;
  runtime: string | null;
  playlistFilter: string | null;
  segmentMode: string | null;
  recoveryProfile: string | null;
  currentTime: number | null;
  duration: number | null;
  readyState: number | null;
  networkState: number | null;
  paused: boolean | null;
  ended: boolean | null;
  details: unknown;
  userAgent: string | null;
  createdAt: number;
}

export interface PlaybackDebugLogResponse {
  enabled: boolean;
  logs: PlaybackDebugLogEntry[];
}

export interface RegistrationInvite {
  code: string;
  maxUses: number;
  usedCount: number;
  disabled: boolean;
  expiresAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export const FieldTip = ({ text }: { text: string }) => (
  <span
    role='img'
    tabIndex={0}
    aria-label={text}
    title={text}
    onClick={(event) => {
      event.preventDefault();
      event.stopPropagation();
    }}
    className='ml-1.5 inline-flex h-5 w-5 cursor-help items-center justify-center rounded-full text-[rgb(var(--ui-text-muted))] transition-colors hover:text-[rgb(var(--ui-text))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgb(var(--ui-focus))]'
  >
    <CircleHelp aria-hidden='true' className='h-3.5 w-3.5' strokeWidth={1.75} />
  </span>
);

export const InlineFeedback = ({
  feedback,
  onDismiss,
}: {
  feedback: FeedbackState;
  onDismiss: () => void;
}) => {
  if (!feedback) return null;
  const isError = feedback.tone === 'error';
  const toneClass = isError
    ? 'border border-[rgb(var(--ui-critical)/0.3)] bg-[rgb(var(--ui-critical)/0.12)] text-[rgb(var(--ui-critical))]'
    : feedback.tone === 'info'
    ? 'border border-[rgb(var(--ui-accent)/0.3)] bg-[rgb(var(--ui-accent)/0.08)] text-[rgb(var(--ui-text))]'
    : 'border border-[rgb(var(--ui-success)/0.3)] bg-[rgb(var(--ui-success)/0.12)] text-[rgb(var(--ui-success))]';
  return (
    <div
      role={isError ? 'alert' : 'status'}
      className={`rounded-ui-sm px-4 py-3 text-sm ${toneClass}`}
    >
      <div className='flex items-start justify-between gap-3'>
        <div className='min-w-0 flex-1 space-y-1'>
          <p>{feedback.message}</p>
          {feedback.details && feedback.details.length > 0 && (
            <details className='text-xs text-[rgb(var(--ui-text-muted))]'>
              <summary className='cursor-pointer'>
                查看错误详情（{feedback.details.length} 条）
              </summary>
              <ul className='mt-2 max-h-32 space-y-1 overflow-y-auto'>
                {feedback.details.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
        <button
          type='button'
          aria-label='关闭提示'
          onClick={onDismiss}
          className='ui-admin-ghost-button shrink-0'
        >
          关闭
        </button>
      </div>
    </div>
  );
};

export const InlineConfirmBar = ({
  title,
  description,
  confirmLabel,
  confirmVariant = 'danger',
  busy = false,
  onConfirm,
  onCancel,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  confirmVariant?: 'danger' | 'primary';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) => (
  <div
    role='region'
    aria-label={title}
    className={`flex flex-col gap-3 rounded-ui-sm border p-4 sm:flex-row sm:items-center sm:justify-between ${
      confirmVariant === 'danger'
        ? 'border-[rgb(var(--ui-critical)/0.3)] bg-[rgb(var(--ui-critical)/0.1)]'
        : 'border-[rgb(var(--ui-accent)/0.3)] bg-[rgb(var(--ui-accent)/0.08)]'
    }`}
  >
    <div className='space-y-1 text-sm'>
      <p className='font-medium text-[rgb(var(--ui-text))]'>{title}</p>
      <p className='text-xs text-[rgb(var(--ui-text-muted))]'>{description}</p>
    </div>
    <div className='flex shrink-0 items-center gap-2'>
      <button
        type='button'
        disabled={busy}
        onClick={onCancel}
        className='ui-secondary-button ui-admin-compact'
      >
        取消
      </button>
      <button
        type='button'
        disabled={busy}
        onClick={onConfirm}
        className={
          confirmVariant === 'danger'
            ? 'ui-admin-compact ui-admin-danger-button'
            : 'ui-primary-button ui-admin-compact'
        }
      >
        {confirmLabel}
      </button>
    </div>
  </div>
);

export const AdminTableShell = ({
  label,
  className = '',
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) => (
  <div
    className={twMerge('ui-admin-table-region overflow-x-auto', className)}
    role='region'
    aria-label={label}
  >
    {children}
  </div>
);

export const AdminCheckbox = ({
  ariaLabel,
  checked,
  indeterminate = false,
  disabled = false,
  onChange,
  onClick,
}: {
  ariaLabel: string;
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  onChange: (checked: boolean, event: ChangeEvent<HTMLInputElement>) => void;
  onClick?: (event: MouseEvent<HTMLInputElement>) => void;
}) => {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.indeterminate = !checked && indeterminate;
    }
  }, [checked, indeterminate]);

  return (
    <span
      className='ui-admin-checkbox-hit'
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget && !disabled) {
          inputRef.current?.click();
        }
      }}
    >
      <input
        ref={inputRef}
        type='checkbox'
        aria-label={ariaLabel}
        checked={checked}
        disabled={disabled}
        onClick={onClick}
        onChange={(event) => onChange(event.target.checked, event)}
      />
    </span>
  );
};
