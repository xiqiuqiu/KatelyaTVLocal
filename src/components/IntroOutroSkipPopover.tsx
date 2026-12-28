'use client';

import { SkipForward } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

import {
  type SeriesIntroOutroConfig,
  formatSkipSeconds,
  MAX_INTRO_OUTRO_SECONDS,
} from '@/lib/intro-outro-skip';

import Switch from '@/components/ui/Switch';

export interface IntroOutroSkipPopoverProps {
  config: SeriesIntroOutroConfig | null;
  duration: number;
  getCurrentTime: () => number;
  onChange: (next: Omit<SeriesIntroOutroConfig, 'updatedAt'>) => void;
  onClear: () => void;
}

const STEP_SECONDS = 5;

function clampSkipSeconds(seconds: number): number {
  if (!Number.isFinite(seconds)) {
    return 0;
  }
  return Math.min(MAX_INTRO_OUTRO_SECONDS, Math.max(0, Math.round(seconds)));
}

function buildActiveSummary(introSec: number, outroSec: number): string | null {
  const parts: string[] = [];
  if (introSec > 0) {
    parts.push(`片头 ${formatSkipSeconds(introSec)}`);
  }
  if (outroSec > 0) {
    parts.push(`片尾 ${formatSkipSeconds(outroSec)}`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function IntroOutroSkipPopover({
  config,
  duration,
  getCurrentTime,
  onChange,
  onClear,
}: IntroOutroSkipPopoverProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const switchId = useId();

  const enabled = config?.enabled ?? false;
  const introSec = clampSkipSeconds(config?.introSec ?? 0);
  const outroSec = clampSkipSeconds(config?.outroSec ?? 0);
  const hasDuration = Number.isFinite(duration) && duration > 0;
  const hasConfiguredState = Boolean(
    config && (config.enabled || introSec > 0 || outroSec > 0)
  );
  const activeSummary = enabled ? buildActiveSummary(introSec, outroSec) : null;

  useEffect(() => {
    if (!open) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    const handleOutsideInteraction = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (
        containerRef.current &&
        target &&
        !containerRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('mousedown', handleOutsideInteraction);
    document.addEventListener('touchstart', handleOutsideInteraction);

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('mousedown', handleOutsideInteraction);
      document.removeEventListener('touchstart', handleOutsideInteraction);
    };
  }, [open]);

  const handleToggleEnabled = (nextEnabled: boolean) => {
    onChange({
      enabled: nextEnabled,
      introSec,
      outroSec,
    });
  };

  const handleStepIntro = (delta: number) => {
    const nextIntro = clampSkipSeconds(introSec + delta);
    const shouldAutoEnable = !hasConfiguredState && nextIntro > 0;
    onChange({
      enabled: shouldAutoEnable ? true : enabled,
      introSec: nextIntro,
      outroSec,
    });
  };

  const handleSetCurrentIntro = () => {
    const current = getCurrentTime();
    const nextIntro = clampSkipSeconds(
      Number.isFinite(current) ? Math.round(current) : 0
    );
    onChange({
      enabled: nextIntro > 0 ? true : enabled,
      introSec: nextIntro,
      outroSec,
    });
  };

  const handleZeroIntro = () => {
    onChange({
      enabled,
      introSec: 0,
      outroSec,
    });
  };

  const handleStepOutro = (delta: number) => {
    const nextOutro = clampSkipSeconds(outroSec + delta);
    const shouldAutoEnable = !hasConfiguredState && nextOutro > 0;
    onChange({
      enabled: shouldAutoEnable ? true : enabled,
      introSec,
      outroSec: nextOutro,
    });
  };

  const handleSetCurrentOutro = () => {
    if (!hasDuration) {
      return;
    }
    const current = getCurrentTime();
    const safeCurrent = Number.isFinite(current) && current >= 0 ? current : 0;
    const nextOutro = clampSkipSeconds(
      Math.max(0, Math.round(duration - safeCurrent))
    );
    onChange({
      enabled: nextOutro > 0 ? true : enabled,
      introSec,
      outroSec: nextOutro,
    });
  };

  const handleZeroOutro = () => {
    onChange({
      enabled,
      introSec,
      outroSec: 0,
    });
  };

  const stepperButtonClass =
    'inline-flex min-h-11 items-center justify-center rounded-ui-sm border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] px-2.5 text-xs font-medium text-[rgb(var(--ui-text))] transition hover:border-[rgb(var(--ui-text-muted)/0.45)] disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-9';
  const captureButtonClass =
    'inline-flex min-h-11 items-center justify-center rounded-ui-sm border border-[rgb(var(--ui-accent)/0.4)] bg-[rgb(var(--ui-accent)/0.12)] px-2.5 text-xs font-medium text-[rgb(var(--ui-text))] transition hover:bg-[rgb(var(--ui-accent)/0.2)] disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-9';

  return (
    <div ref={containerRef} className='relative inline-flex max-w-full'>
      <button
        ref={triggerRef}
        type='button'
        aria-expanded={open}
        aria-controls={panelId}
        data-active={activeSummary ? 'true' : undefined}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((prev) => !prev);
        }}
        className='ui-secondary-button max-w-full'
      >
        <SkipForward
          aria-hidden='true'
          className={
            activeSummary
              ? 'h-4 w-4 shrink-0 text-[rgb(var(--ui-accent))]'
              : 'h-4 w-4 shrink-0 text-[rgb(var(--ui-text-muted))]'
          }
        />
        <span className='shrink-0'>片头片尾</span>
        {activeSummary ? (
          <>
            <span
              aria-hidden='true'
              className='h-1.5 w-1.5 shrink-0 rounded-full bg-[rgb(var(--ui-accent))]'
            />
            <span className='min-w-0 truncate text-xs font-normal tabular-nums text-[rgb(var(--ui-text-muted))]'>
              {activeSummary}
            </span>
          </>
        ) : null}
      </button>

      {open ? (
        <div
          id={panelId}
          role='dialog'
          aria-label='跳过片头片尾设置'
          onClick={(event) => event.stopPropagation()}
          className='absolute left-0 top-full z-40 mt-2 w-[min(320px,calc(100vw-2rem))] rounded-ui-md border border-[rgb(var(--ui-border))] bg-[rgb(var(--ui-surface))] p-4 text-[rgb(var(--ui-text))] shadow-ui-strong sm:left-auto sm:right-0'
        >
          <div className='flex items-center justify-between gap-3 border-b border-[rgb(var(--ui-border))] pb-3'>
            <label
              htmlFor={switchId}
              className='text-sm font-semibold text-[rgb(var(--ui-text))]'
            >
              跳过片头片尾
            </label>
            <Switch
              id={switchId}
              checked={enabled}
              label='跳过片头片尾'
              onCheckedChange={handleToggleEnabled}
            />
          </div>

          <div className='mt-3 space-y-3'>
            <div
              role='group'
              aria-label='片头设置'
              className={`rounded-ui-sm bg-[rgb(var(--ui-surface-strong)/0.6)] p-3 transition-opacity ${
                enabled ? '' : 'opacity-60'
              }`.trim()}
            >
              <div className='flex items-center justify-between gap-2'>
                <span className='text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  片头
                </span>
                <span
                  data-testid='intro-skip-value'
                  className='font-mono text-sm font-semibold tabular-nums text-[rgb(var(--ui-text))]'
                >
                  {formatSkipSeconds(introSec)}
                </span>
              </div>
              <div className='mt-2 flex flex-wrap items-center gap-1.5'>
                <button
                  type='button'
                  aria-label='片头 -5s'
                  disabled={introSec <= 0}
                  onClick={() => handleStepIntro(-STEP_SECONDS)}
                  className={stepperButtonClass}
                >
                  -5s
                </button>
                <button
                  type='button'
                  aria-label='片头 +5s'
                  disabled={introSec >= MAX_INTRO_OUTRO_SECONDS}
                  onClick={() => handleStepIntro(STEP_SECONDS)}
                  className={stepperButtonClass}
                >
                  +5s
                </button>
                <button
                  type='button'
                  aria-label='片头设为当前进度'
                  onClick={handleSetCurrentIntro}
                  className={captureButtonClass}
                >
                  设为当前进度
                </button>
                <button
                  type='button'
                  aria-label='片头清零'
                  disabled={introSec <= 0}
                  onClick={handleZeroIntro}
                  className={stepperButtonClass}
                >
                  清零
                </button>
              </div>
            </div>

            <div
              role='group'
              aria-label='片尾设置'
              className={`rounded-ui-sm bg-[rgb(var(--ui-surface-strong)/0.6)] p-3 transition-opacity ${
                enabled ? '' : 'opacity-60'
              }`.trim()}
            >
              <div className='flex items-center justify-between gap-2'>
                <span className='text-xs font-medium text-[rgb(var(--ui-text-muted))]'>
                  片尾
                </span>
                <span
                  data-testid='outro-skip-value'
                  className='font-mono text-sm font-semibold tabular-nums text-[rgb(var(--ui-text))]'
                >
                  {formatSkipSeconds(outroSec)}
                </span>
              </div>
              <div className='mt-2 flex flex-wrap items-center gap-1.5'>
                <button
                  type='button'
                  aria-label='片尾 -5s'
                  disabled={outroSec <= 0}
                  onClick={() => handleStepOutro(-STEP_SECONDS)}
                  className={stepperButtonClass}
                >
                  -5s
                </button>
                <button
                  type='button'
                  aria-label='片尾 +5s'
                  disabled={outroSec >= MAX_INTRO_OUTRO_SECONDS}
                  onClick={() => handleStepOutro(STEP_SECONDS)}
                  className={stepperButtonClass}
                >
                  +5s
                </button>
                <button
                  type='button'
                  aria-label='片尾设为当前进度'
                  disabled={!hasDuration}
                  onClick={handleSetCurrentOutro}
                  className={captureButtonClass}
                >
                  设为当前进度
                </button>
                <button
                  type='button'
                  aria-label='片尾清零'
                  disabled={outroSec <= 0}
                  onClick={handleZeroOutro}
                  className={stepperButtonClass}
                >
                  清零
                </button>
              </div>
            </div>
          </div>

          <div className='mt-3 flex items-center justify-between gap-2 border-t border-[rgb(var(--ui-border))] pt-2.5'>
            <p className='text-xs leading-snug text-[rgb(var(--ui-text-muted))]'>
              仅对本剧生效 · 到达片尾前自动预加载下一集
            </p>
            {hasConfiguredState ? (
              <button
                type='button'
                onClick={onClear}
                className='inline-flex min-h-9 shrink-0 items-center justify-center rounded-ui-xs px-2 text-xs font-medium text-[rgb(var(--ui-critical))] transition hover:underline'
              >
                全部重置
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default IntroOutroSkipPopover;
