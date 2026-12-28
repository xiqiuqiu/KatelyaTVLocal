'use client';

import { useState } from 'react';

import type { SearchResult } from '@/lib/types';
import { processImageUrl } from '@/lib/utils';

import Surface from '@/components/ui/Surface';

interface PlayDetailSectionProps {
  title: string;
  year?: string | null;
  cover?: string | null;
  detail: Pick<
    SearchResult,
    'class' | 'year' | 'source_name' | 'type_name' | 'desc'
  > | null;
  hideHeader?: boolean;
}

function buildMetadataParts(
  detail: PlayDetailSectionProps['detail'],
  year?: string | null
): string[] {
  const parts: string[] = [];
  const resolvedYear = detail?.year || year;
  if (resolvedYear && resolvedYear !== 'unknown') {
    parts.push(resolvedYear);
  }
  if (detail?.type_name?.trim()) {
    parts.push(detail.type_name.trim());
  } else if (detail?.class?.trim()) {
    parts.push(detail.class.trim());
  }
  return parts;
}

/**
 * Design Direction lower-detail composition: poster + title + metadata + synopsis.
 * Uses existing SearchResult fields only — no rating API.
 */
export default function PlayDetailSection({
  title,
  year,
  cover,
  detail,
  hideHeader = false,
}: PlayDetailSectionProps) {
  const [expanded, setExpanded] = useState(false);
  const displayTitle = title.trim();
  const posterSrc = cover ? processImageUrl(cover) : '';
  const metadataParts = buildMetadataParts(detail, year);
  const typeLabel = detail?.type_name?.trim() || null;
  // Only show class as a separate genre chip when type_name already occupies the type slot.
  const genreLabel =
    typeLabel && detail?.class?.trim() && detail.class.trim() !== typeLabel
      ? detail.class.trim()
      : null;
  const synopsis = detail?.desc?.trim() || '';
  const canToggleSynopsis =
    synopsis.length > 140 || synopsis.split('\n').length > 3;

  if (hideHeader) {
    if (!synopsis) {
      return null;
    }
  } else if (
    !posterSrc &&
    !synopsis &&
    metadataParts.length === 0 &&
    !genreLabel
  ) {
    return null;
  }

  return (
    <section aria-label='影片详情' className='ui-play-detail'>
      <Surface
        variant='plain'
        data-has-poster={posterSrc ? 'true' : undefined}
        className={`grid items-start gap-4 border border-[rgb(var(--ui-border))] sm:gap-6 ${
          posterSrc
            ? 'grid-cols-[80px_minmax(0,1fr)] sm:grid-cols-[120px_minmax(0,1fr)]'
            : 'grid-cols-1'
        }`}
      >
        {posterSrc ? (
          <div className='w-full'>
            <div className='flex aspect-[2/3] items-center justify-center overflow-hidden rounded-ui-md bg-[rgb(var(--ui-surface-strong))]'>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={posterSrc}
                alt={displayTitle}
                loading='lazy'
                decoding='async'
                className='h-full w-full object-cover'
              />
            </div>
          </div>
        ) : null}

        <div className='flex min-w-0 flex-col gap-3 sm:gap-4'>
          {!hideHeader &&
          (displayTitle || genreLabel || metadataParts.length > 0) ? (
            <div className='space-y-2'>
              {displayTitle ? (
                <h2 className='break-words text-xl font-semibold text-[rgb(var(--ui-text))] sm:text-2xl'>
                  {displayTitle}
                </h2>
              ) : null}

              {genreLabel || metadataParts.length > 0 ? (
                <div className='flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[rgb(var(--ui-text-muted))] sm:text-base'>
                  {genreLabel ? (
                    <span className='font-medium text-[rgb(var(--ui-success))]'>
                      {genreLabel}
                    </span>
                  ) : null}
                  {metadataParts.map((part) => (
                    <span key={part}>{part}</span>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {synopsis ? (
            <div className='space-y-2'>
              <p className='text-sm font-semibold text-[rgb(var(--ui-text-muted))]'>
                简介
              </p>
              <div
                className={`text-sm leading-relaxed text-[rgb(var(--ui-text-muted))] sm:text-base ${
                  expanded ? '' : 'line-clamp-4'
                }`.trim()}
                style={{ whiteSpace: 'pre-line' }}
              >
                {synopsis}
              </div>
              {canToggleSynopsis ? (
                <button
                  type='button'
                  onClick={() => setExpanded((prev) => !prev)}
                  className='inline-flex min-h-11 items-center text-sm font-medium text-[rgb(var(--ui-accent))] hover:underline sm:min-h-8'
                >
                  {expanded ? '收起简介' : '展开简介'}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </Surface>
    </section>
  );
}
