import {
  type ProbeCriticalWindowReason,
  createPlaybackProbeCoordinator,
  PlaybackProbeCoordinator,
} from './playback-probe-coordinator';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('PlaybackProbeCoordinator', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('manages ref-counted critical windows and idempotent release handles', () => {
    const coordinator = createPlaybackProbeCoordinator();

    expect(coordinator.isCriticalWindowActive()).toBe(false);

    const releaseStartup1 = coordinator.enterCriticalWindow('startup');
    const releaseStartup2 = coordinator.enterCriticalWindow('startup');
    const releaseSeeking = coordinator.enterCriticalWindow('seeking');

    expect(coordinator.isCriticalWindowActive()).toBe(true);
    expect(coordinator.isCriticalWindowActive('startup')).toBe(true);
    expect(coordinator.isCriticalWindowActive('seeking')).toBe(true);
    expect(coordinator.isCriticalWindowActive('recovery')).toBe(false);
    expect(coordinator.getSnapshot()).toMatchObject({
      criticalWindowActive: true,
      activeCriticalCount: 3,
      activeCriticalReasons: expect.arrayContaining(['startup', 'seeking']),
    });

    // Idempotent release decrements once.
    releaseStartup1();
    releaseStartup1();
    expect(coordinator.isCriticalWindowActive('startup')).toBe(true);

    releaseStartup2();
    expect(coordinator.isCriticalWindowActive('startup')).toBe(false);
    expect(coordinator.isCriticalWindowActive()).toBe(true);

    releaseSeeking();
    expect(coordinator.isCriticalWindowActive()).toBe(false);
  });

  it('serializes background probes with default concurrency = 1', async () => {
    const coordinator = new PlaybackProbeCoordinator();
    const firstGate = createDeferred<string>();
    const secondGate = createDeferred<string>();
    const order: string[] = [];

    const p1 = coordinator.scheduleBackground(
      async ({ id }) => {
        order.push(`start:${id}`);
        const val = await firstGate.promise;
        order.push(`end:${id}`);
        return val;
      },
      { id: 'bg-1' }
    );

    const p2 = coordinator.scheduleBackground(
      async ({ id }) => {
        order.push(`start:${id}`);
        const val = await secondGate.promise;
        order.push(`end:${id}`);
        return val;
      },
      { id: 'bg-2' }
    );

    await Promise.resolve();
    expect(order).toEqual(['start:bg-1']);
    expect(coordinator.getSnapshot()).toMatchObject({
      runningBackgroundCount: 1,
      queuedBackgroundCount: 1,
    });

    firstGate.resolve('one');
    await expect(p1).resolves.toBe('one');
    await Promise.resolve();

    expect(order).toEqual(['start:bg-1', 'end:bg-1', 'start:bg-2']);
    secondGate.resolve('two');
    await expect(p2).resolves.toBe('two');
  });

  it('immediately aborts in-flight background probes when a critical window opens and resumes queued tasks on close', async () => {
    const coordinator = createPlaybackProbeCoordinator();
    let abortedFirst = false;
    let startedSecond = false;

    const p1 = coordinator.scheduleBackground(
      ({ signal }) =>
        new Promise<string>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            abortedFirst = true;
            reject(signal.reason || new DOMException('Aborted', 'AbortError'));
          });
        }),
      { id: 'bg-inflight' }
    );

    const p2 = coordinator.scheduleBackground(
      async () => {
        startedSecond = true;
        return 'second-ok';
      },
      { id: 'bg-queued' }
    );

    await Promise.resolve();
    const release = coordinator.enterCriticalWindow('seeking');

    expect(abortedFirst).toBe(true);
    await expect(p1).rejects.toMatchObject({ name: 'AbortError' });
    await Promise.resolve();
    expect(startedSecond).toBe(false);

    release();
    await expect(p2).resolves.toBe('second-ok');
    expect(startedSecond).toBe(true);
  });

  it('requeues preempted background tasks when requeueOnPreempt is enabled', async () => {
    const coordinator = createPlaybackProbeCoordinator();
    let attempts = 0;

    const taskPromise = coordinator.scheduleBackground(
      ({ signal }) =>
        new Promise<string>((resolve, reject) => {
          attempts += 1;
          if (attempts === 1) {
            signal.addEventListener('abort', () => {
              reject(new DOMException('Preempted', 'AbortError'));
            });
            return;
          }
          resolve('completed-on-retry');
        }),
      { id: 'bg-retryable', requeueOnPreempt: true }
    );

    await Promise.resolve();
    expect(attempts).toBe(1);

    const release = coordinator.enterCriticalWindow('switching');
    await Promise.resolve();
    expect(coordinator.getSnapshot()).toMatchObject({
      runningBackgroundCount: 0,
      queuedBackgroundCount: 1,
    });

    release();
    await expect(taskPromise).resolves.toBe('completed-on-retry');
    expect(attempts).toBe(2);
  });

  it('respects resumeSettleMs and cancels pending resume if another critical window opens', async () => {
    jest.useFakeTimers();
    const coordinator = createPlaybackProbeCoordinator({ resumeSettleMs: 300 });
    let ran = false;

    const releaseStartup = coordinator.enterCriticalWindow('startup');
    const pending = coordinator.scheduleBackground(async () => {
      ran = true;
      return 'done';
    });

    releaseStartup();
    jest.advanceTimersByTime(200);
    expect(ran).toBe(false);

    // Another critical window opens before settle expires.
    const releaseSeeking = coordinator.enterCriticalWindow('seeking');
    jest.advanceTimersByTime(500);
    expect(ran).toBe(false);

    releaseSeeking();
    jest.advanceTimersByTime(299);
    expect(ran).toBe(false);

    jest.advanceTimersByTime(1);
    await expect(pending).resolves.toBe('done');
    expect(ran).toBe(true);
  });

  it('preempts background probes for urgent recovery probes and allows urgent probes during recovery window', async () => {
    const coordinator = createPlaybackProbeCoordinator();
    const events: string[] = [];
    const urgentGate = createDeferred<string>();

    const bgPromise = coordinator.scheduleBackground(
      ({ signal }) =>
        new Promise<string>((_resolve, reject) => {
          events.push('bg-start');
          signal.addEventListener('abort', () => {
            events.push('bg-aborted');
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
      { id: 'bg-panel' }
    );

    const bgQueuedPromise = coordinator.scheduleBackground(
      async () => {
        events.push('bg-queued-start');
        return 'queued-done';
      },
      { id: 'bg-panel-2' }
    );

    await Promise.resolve();
    expect(events).toEqual(['bg-start']);

    // Urgent recovery probe runs even while recovery window is active and preempts background.
    const releaseRecovery = coordinator.enterCriticalWindow('recovery');
    const urgentPromise = coordinator.scheduleUrgent(
      async () => {
        events.push('urgent-start');
        const val = await urgentGate.promise;
        events.push('urgent-end');
        return val;
      },
      { id: 'recovery-probe' }
    );

    await expect(bgPromise).rejects.toMatchObject({ name: 'AbortError' });
    await Promise.resolve();
    expect(events).toEqual(['bg-start', 'bg-aborted', 'urgent-start']);

    // Even if recovery window closes while urgent probe is still running, background waits.
    releaseRecovery();
    await Promise.resolve();
    expect(events).not.toContain('bg-queued-start');

    urgentGate.resolve('direct');
    await expect(urgentPromise).resolves.toBe('direct');
    await expect(bgQueuedPromise).resolves.toBe('queued-done');
    expect(events).toEqual([
      'bg-start',
      'bg-aborted',
      'urgent-start',
      'urgent-end',
      'bg-queued-start',
    ]);
  });

  it('honors external caller AbortSignal for pre-aborted, queued, and running tasks', async () => {
    const coordinator = createPlaybackProbeCoordinator();

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      coordinator.scheduleBackground(async () => 'never', {
        signal: preAborted.signal,
      })
    ).rejects.toMatchObject({ name: 'AbortError' });

    const release = coordinator.enterCriticalWindow('startup');
    const queuedController = new AbortController();
    const queuedTask = coordinator.scheduleBackground(async () => 'never', {
      signal: queuedController.signal,
    });
    queuedController.abort();
    await expect(queuedTask).rejects.toMatchObject({ name: 'AbortError' });
    release();

    const runningController = new AbortController();
    let innerAborted = false;
    const runningTask = coordinator.scheduleBackground(
      ({ signal }) =>
        new Promise<string>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            innerAborted = true;
            reject(new DOMException('Cancelled', 'AbortError'));
          });
        }),
      { signal: runningController.signal, requeueOnPreempt: true }
    );
    await Promise.resolve();
    runningController.abort();
    await expect(runningTask).rejects.toMatchObject({ name: 'AbortError' });
    expect(innerAborted).toBe(true);
    expect(coordinator.getSnapshot().queuedBackgroundCount).toBe(0);
  });

  it('abortBackground cancels only background tasks while abortAll cancels urgent tasks too', async () => {
    const coordinator = createPlaybackProbeCoordinator();
    const snapshots: number[] = [];
    const unsubscribe = coordinator.subscribe((snap) => {
      snapshots.push(snap.runningBackgroundCount + snap.runningUrgentCount);
    });

    const urgentGate = createDeferred<string>();
    const urgent = coordinator.scheduleUrgent(
      ({ signal }) =>
        new Promise<string>((resolve, reject) => {
          signal.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError'))
          );
          void urgentGate.promise.then(resolve);
        })
    );
    const bg = coordinator.scheduleBackground(async () => 'bg', {
      requeueOnPreempt: true,
    });

    coordinator.abortBackground('episode-switch');
    await expect(bg).rejects.toMatchObject({ name: 'AbortError' });
    expect(coordinator.getSnapshot().runningUrgentCount).toBe(1);

    coordinator.abortAll('unmount');
    await expect(urgent).rejects.toMatchObject({ name: 'AbortError' });
    expect(snapshots.length).toBeGreaterThan(0);
    unsubscribe();
  });

  it('supports buffering critical window to preempt pre-R0 background tasks without auto-requeue', async () => {
    const coordinator = createPlaybackProbeCoordinator();
    const reason: ProbeCriticalWindowReason = 'buffering';
    let attempts = 0;
    const observed: { signal: AbortSignal | null } = { signal: null };

    const prewarmTask = coordinator.scheduleBackground(
      ({ signal }) => {
        attempts += 1;
        observed.signal = signal;
        return new Promise<string>((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              // Silent prewarm tasks swallow aborts cleanly instead of throwing.
              resolve('aborted-silently');
            },
            { once: true }
          );
        });
      },
      { id: 'next-episode-prewarm', requeueOnPreempt: false }
    );

    await Promise.resolve();
    expect(attempts).toBe(1);
    expect(observed.signal?.aborted).toBe(false);

    const releaseBuffering = coordinator.enterCriticalWindow(reason);
    expect(observed.signal?.aborted).toBe(true);
    expect(coordinator.isCriticalWindowActive('buffering')).toBe(true);
    expect(coordinator.getSnapshot()).toMatchObject({
      criticalWindowActive: true,
      activeCriticalReasons: ['buffering'],
      queuedBackgroundCount: 0,
    });

    await expect(prewarmTask).resolves.toBe('aborted-silently');

    // Closing buffering window must NOT auto-requeue or re-run the preempted task.
    releaseBuffering();
    await Promise.resolve();
    await Promise.resolve();

    expect(coordinator.isCriticalWindowActive('buffering')).toBe(false);
    expect(attempts).toBe(1);
    expect(coordinator.getSnapshot()).toMatchObject({
      criticalWindowActive: false,
      runningBackgroundCount: 0,
      queuedBackgroundCount: 0,
    });
  });

  it('keeps background probes gated across buffering-to-recovery escalation while allowing urgent probes', async () => {
    const coordinator = createPlaybackProbeCoordinator({ resumeSettleMs: 100 });
    jest.useFakeTimers();

    const events: string[] = [];
    const releaseBuffering = coordinator.enterCriticalWindow('buffering');

    const queuedBg = coordinator.scheduleBackground(
      async () => {
        events.push('bg-ran');
        return 'bg-done';
      },
      { id: 'queued-bg', requeueOnPreempt: false }
    );

    // Pre-R0 buffering escalates into R0/R1 recovery.
    const releaseRecovery = coordinator.enterCriticalWindow('recovery');
    const urgent = coordinator.scheduleUrgent(async () => {
      events.push('urgent-ran');
      return 'urgent-done';
    });

    await expect(urgent).resolves.toBe('urgent-done');
    expect(events).toEqual(['urgent-ran']);

    // Buffering clears first, but recovery is still active -> background stays blocked.
    releaseBuffering();
    jest.advanceTimersByTime(500);
    await Promise.resolve();
    expect(events).toEqual(['urgent-ran']);

    // Recovery clears -> background runs only after settle delay.
    releaseRecovery();
    jest.advanceTimersByTime(99);
    expect(events).toEqual(['urgent-ran']);

    jest.advanceTimersByTime(1);
    await expect(queuedBg).resolves.toBe('bg-done');
    expect(events).toEqual(['urgent-ran', 'bg-ran']);
  });
});
