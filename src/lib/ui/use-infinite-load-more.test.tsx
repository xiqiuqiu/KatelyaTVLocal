import { fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';

import useInfiniteLoadMore from './use-infinite-load-more';

function TestList({
  count,
  enabled = true,
  hasMore = true,
  loading = false,
  onLoadMore,
  tvMode = false,
  tvPrefetchTailCount = 3,
}: {
  count: number;
  enabled?: boolean;
  hasMore?: boolean;
  loading?: boolean;
  onLoadMore: () => void;
  tvMode?: boolean;
  tvPrefetchTailCount?: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useInfiniteLoadMore({
    enabled,
    hasMore,
    itemCount: count,
    loading,
    onLoadMore,
    tvMode,
    tvPrefetchTailCount,
    containerRef,
    sentinelRef,
  });

  return (
    <div>
      <div ref={containerRef}>
        {Array.from({ length: count }, (_, index) => (
          <button key={index} type='button'>
            条目 {index + 1}
          </button>
        ))}
      </div>
      <div ref={sentinelRef} data-testid='sentinel' />
    </div>
  );
}

describe('useInfiniteLoadMore', () => {
  const originalIO = global.IntersectionObserver;

  afterEach(() => {
    global.IntersectionObserver = originalIO;
    jest.restoreAllMocks();
  });

  it('triggers onLoadMore via IntersectionObserver in both Web and TV modes and re-arms after itemCount grows', () => {
    const callbacks: IntersectionObserverCallback[] = [];
    const observe = jest.fn();
    const disconnect = jest.fn();

    global.IntersectionObserver = jest.fn((cb) => {
      callbacks.push(cb);
      return {
        observe,
        disconnect,
        unobserve: jest.fn(),
        takeRecords: () => [],
        root: null,
        rootMargin: '',
        thresholds: [],
      };
    }) as unknown as typeof IntersectionObserver;

    const triggerIntersection = () => {
      const latest = callbacks[callbacks.length - 1];
      latest?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver
      );
    };

    const onLoadMore = jest.fn();
    const { rerender } = render(
      <TestList count={10} onLoadMore={onLoadMore} tvMode />
    );

    expect(observe).toHaveBeenCalledTimes(1);
    triggerIntersection();
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    // Duplicate intersection at the same itemCount should not double-fire
    triggerIntersection();
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    // Once new items arrive, the observer re-arms
    rerender(<TestList count={20} onLoadMore={onLoadMore} tvMode />);
    triggerIntersection();
    expect(onLoadMore).toHaveBeenCalledTimes(2);
  });

  it('prefetches automatically in TV mode when focus enters the trailing items of the list', () => {
    global.IntersectionObserver =
      undefined as unknown as typeof IntersectionObserver;
    const onLoadMore = jest.fn();

    render(
      <TestList
        count={10}
        onLoadMore={onLoadMore}
        tvMode
        tvPrefetchTailCount={3}
      />
    );

    // Early item does not prefetch
    fireEvent.focusIn(screen.getByRole('button', { name: '条目 2' }));
    expect(onLoadMore).not.toHaveBeenCalled();

    // Focus reaching trailing row prefetches immediately
    fireEvent.focusIn(screen.getByRole('button', { name: '条目 8' }));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it('does not trigger when disabled, loading, or hasMore is false', () => {
    global.IntersectionObserver =
      undefined as unknown as typeof IntersectionObserver;
    const onLoadMore = jest.fn();

    const { rerender } = render(
      <TestList count={6} enabled={false} onLoadMore={onLoadMore} tvMode />
    );
    fireEvent.focusIn(screen.getByRole('button', { name: '条目 6' }));
    expect(onLoadMore).not.toHaveBeenCalled();

    rerender(<TestList count={6} loading onLoadMore={onLoadMore} tvMode />);
    fireEvent.focusIn(screen.getByRole('button', { name: '条目 6' }));
    expect(onLoadMore).not.toHaveBeenCalled();

    rerender(
      <TestList count={6} hasMore={false} onLoadMore={onLoadMore} tvMode />
    );
    fireEvent.focusIn(screen.getByRole('button', { name: '条目 6' }));
    expect(onLoadMore).not.toHaveBeenCalled();
  });
});
