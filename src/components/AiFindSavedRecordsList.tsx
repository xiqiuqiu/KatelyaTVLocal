'use client';

import { Fragment, useState } from 'react';

import type { AiFindSavedRecordSummary } from '@/lib/types';
import { processImageUrl } from '@/lib/utils';

const INITIAL_VISIBLE_RECORDS = 6;

interface AiFindSavedRecordsListProps {
  tvMode?: boolean;
  disabled?: boolean;
  savedRecords: AiFindSavedRecordSummary[];
  activeSavedRecordId: string | null;
  onSelectRecord: (recordId: string) => void | Promise<void>;
}

/** 叠层封面上的三段短文案：取查询词前 6 个字，不足则给默认文案。 */
function getSavedRecordInitials(query: string): string[] {
  const compact = query.replace(/\s/g, '');
  return [
    compact.slice(0, 2) || 'AI',
    compact.slice(2, 4) || '找片',
    compact.slice(4, 6) || '结果',
  ];
}

export default function AiFindSavedRecordsList({
  tvMode = false,
  disabled = false,
  savedRecords,
  activeSavedRecordId,
  onSelectRecord,
}: AiFindSavedRecordsListProps) {
  const [showAll, setShowAll] = useState(false);

  if (savedRecords.length === 0) {
    return null;
  }

  const visibleRecords = showAll
    ? savedRecords
    : savedRecords.slice(0, INITIAL_VISIBLE_RECORDS);
  const hasMore = !showAll && savedRecords.length > INITIAL_VISIBLE_RECORDS;

  return (
    <section className='ui-saved-section'>
      <div className='ui-saved-header'>
        <h2
          className={
            tvMode
              ? 'ui-saved-heading text-2xl font-semibold'
              : 'text-lg font-semibold'
          }
        >
          最近 AI 找片
        </h2>
        <span className='ui-saved-hint'>
          {disabled ? '本次查询完成后可打开历史记录' : '点击记录可直接打开结果'}
        </span>
      </div>

      <div className='ui-saved-grid'>
        {visibleRecords.map((record) => {
          const initials = getSavedRecordInitials(record.query);
          const posters = record.posters ?? [];
          const isComplete = record.status === 'complete';
          const isActive = activeSavedRecordId === record.id;

          return (
            <button
              key={record.id}
              type='button'
              disabled={disabled}
              aria-label={record.query}
              aria-pressed={isActive}
              data-tv-focus-key={`ai-record:${record.id}`}
              onClick={() => void onSelectRecord(record.id)}
              className='ui-saved-card'
            >
              <span className='ui-saved-card-body'>
                <span className='ui-saved-stack' aria-hidden='true'>
                  {initials.map((label, index) => {
                    const poster = posters[index];
                    return (
                      <Fragment key={`${record.id}-${index}`}>
                        <span
                          className='ui-saved-stack-card'
                          data-has-poster={poster ? 'true' : undefined}
                          style={{
                            left: `${index * 7}px`,
                            top: `${index * 6}px`,
                            transform: `rotate(${index * 4 - 5}deg)`,
                            // 第一张（首个结果）压在最上层，后面的依次露出边缘
                            zIndex: initials.length - index,
                          }}
                        >
                          {poster ? (
                            // 海报走 image-proxy，尺寸很小，无需 next/image 优化
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              alt=''
                              aria-hidden='true'
                              className='ui-saved-stack-poster'
                              loading='lazy'
                              referrerPolicy='no-referrer'
                              src={processImageUrl(poster, {
                                width: 160,
                                height: 240,
                                quality: 70,
                              })}
                            />
                          ) : (
                            <span className='ui-saved-stack-label'>
                              {label}
                            </span>
                          )}
                        </span>
                      </Fragment>
                    );
                  })}
                </span>

                <span className='ui-saved-card-main'>
                  <span className='ui-saved-card-top'>
                    <span className='ui-saved-query-title'>{record.query}</span>
                    {!isComplete ? (
                      <span className='ui-saved-status' data-status='partial'>
                        继续加载
                      </span>
                    ) : null}
                  </span>
                </span>
              </span>
            </button>
          );
        })}
      </div>

      {hasMore ? (
        <div className='mt-3'>
          <button
            type='button'
            disabled={disabled}
            onClick={() => setShowAll(true)}
            className={
              tvMode
                ? 'inline-flex min-h-12 items-center rounded-ui-sm border border-[rgb(var(--ui-border))] px-5 py-3 text-lg disabled:opacity-60'
                : 'ui-secondary-button'
            }
          >
            显示更多
          </button>
        </div>
      ) : null}
    </section>
  );
}
