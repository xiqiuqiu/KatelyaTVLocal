'use client';

import { type RefObject, useEffect, useRef } from 'react';

const FOCUSABLE_ITEM_SELECTOR =
  'button:not(:disabled):not([tabindex="-1"]), a[href]:not([tabindex="-1"])';

export interface UseInfiniteLoadMoreOptions {
  enabled: boolean;
  hasMore: boolean;
  itemCount: number;
  loading?: boolean;
  onLoadMore: () => void;
  tvMode?: boolean;
  tvPrefetchTailCount?: number;
  containerRef: RefObject<HTMLElement>;
  sentinelRef: RefObject<HTMLElement>;
}

/**
 * 统一长列表懒加载钩子（网页滚动 + 电视遥控聚焦预加载）：
 * 1. 网页与电视模式均通过 IntersectionObserver 在哨兵接近视口时自动加载下一页；
 * 2. 电视模式额外监听列表容器内的 focusin：当遥控焦点落到末尾行（或距离底部哨兵 520px 内）时
 *    立即预加载下一批，无需手动点击「加载更多」。
 */
export default function useInfiniteLoadMore({
  enabled,
  hasMore,
  itemCount,
  loading = false,
  onLoadMore,
  tvMode = false,
  tvPrefetchTailCount = 5,
  containerRef,
  sentinelRef,
}: UseInfiniteLoadMoreOptions) {
  const onLoadMoreRef = useRef(onLoadMore);
  onLoadMoreRef.current = onLoadMore;

  const lastTriggeredCountRef = useRef<number | null>(null);

  useEffect(() => {
    if (!loading && lastTriggeredCountRef.current !== itemCount) {
      lastTriggeredCountRef.current = null;
    }
  }, [itemCount, loading]);

  useEffect(() => {
    if (!enabled || !hasMore || loading) return;

    const trigger = () => {
      if (lastTriggeredCountRef.current === itemCount) return;
      lastTriggeredCountRef.current = itemCount;
      onLoadMoreRef.current();
    };

    const cleanups: Array<() => void> = [];

    const sentinel = sentinelRef.current;
    if (sentinel && typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            trigger();
          }
        },
        {
          rootMargin: tvMode ? '480px 0px' : '320px 0px',
          threshold: 0.01,
        }
      );
      observer.observe(sentinel);
      cleanups.push(() => observer.disconnect());
    }

    const container = containerRef.current;
    if (tvMode && container) {
      const handleFocusIn = (event: FocusEvent) => {
        const target = event.target;
        if (!(target instanceof HTMLElement) || !container.contains(target)) {
          return;
        }

        const sentinelNode = sentinelRef.current;
        if (sentinelNode) {
          const targetRect = target.getBoundingClientRect();
          const sentinelRect = sentinelNode.getBoundingClientRect();
          const hasLayoutRect =
            targetRect.height > 0 &&
            (sentinelRect.top > 0 || sentinelRect.bottom > 0);
          if (hasLayoutRect && targetRect.bottom >= sentinelRect.top - 520) {
            trigger();
            return;
          }
        }

        const focusables = Array.from(
          container.querySelectorAll<HTMLElement>(FOCUSABLE_ITEM_SELECTOR)
        );
        if (focusables.length === 0) return;
        const index = focusables.indexOf(target);
        if (
          index >= 0 &&
          index >= focusables.length - Math.max(1, tvPrefetchTailCount)
        ) {
          trigger();
        }
      };

      container.addEventListener('focusin', handleFocusIn);
      cleanups.push(() =>
        container.removeEventListener('focusin', handleFocusIn)
      );
    }

    return () => {
      cleanups.forEach((cleanup) => cleanup());
    };
  }, [
    containerRef,
    enabled,
    hasMore,
    itemCount,
    loading,
    sentinelRef,
    tvMode,
    tvPrefetchTailCount,
  ]);
}
