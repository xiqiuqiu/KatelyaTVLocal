export type CriticalWindowReason =
  | 'startup'
  | 'seeking'
  | 'recovery'
  | 'switching'
  | 'buffering'
  | (string & NonNullable<unknown>);

export type ProbeCriticalWindowReason = CriticalWindowReason;

export type ProbePriority = 'urgent' | 'background';

export interface ProbeTaskContext {
  id: string;
  priority: ProbePriority;
  signal: AbortSignal;
}

export interface ScheduleProbeOptions {
  id?: string;
  priority?: ProbePriority;
  signal?: AbortSignal;
  /**
   * When true, a running background task aborted due to a critical window
   * opening or urgent preemption is placed back at the front of the background
   * queue and automatically retried once all critical windows & urgent tasks finish.
   */
  requeueOnPreempt?: boolean;
}

export interface PlaybackProbeCoordinatorOptions {
  /** Max concurrent background probes. Defaults to 1 (Exp 2A Arm C). */
  maxBackgroundConcurrency?: number;
  /** Max concurrent urgent probes (e.g. recovery batch). Defaults to 2. */
  maxUrgentConcurrency?: number;
  /**
   * Optional settle delay (ms) after the last critical window closes (and last
   * urgent probe completes) before resuming queued background probes. Defaults to 0.
   */
  resumeSettleMs?: number;
  /** Optional custom AbortError factory. */
  createAbortError?: (reason?: string) => Error;
}

export interface ProbeCoordinatorSnapshot {
  criticalWindowActive: boolean;
  activeCriticalReasons: string[];
  activeCriticalCount: number;
  runningBackgroundCount: number;
  queuedBackgroundCount: number;
  runningUrgentCount: number;
  queuedUrgentCount: number;
}

interface QueuedProbeEntry<T> {
  id: string;
  priority: ProbePriority;
  task: (ctx: ProbeTaskContext) => Promise<T>;
  externalSignal?: AbortSignal;
  requeueOnPreempt: boolean;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
  settled: boolean;
  onExternalAbort?: () => void;
}

interface RunningProbeHandle {
  entry: QueuedProbeEntry<unknown>;
  controller: AbortController;
  preempted: boolean;
}

function defaultCreateAbortError(reason?: string): Error {
  const message = reason ? `Probe cancelled (${reason})` : 'Probe cancelled';
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, 'AbortError');
  }
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

/**
 * Coordinates foreground critical playback windows (`startup`, `seeking`,
 * `recovery`, `switching`, `buffering`) against background and urgent network
 * probes.
 *
 * Design (Exp 2A Arm C + Phase 2 4A):
 * - Background probes are serialized (`maxBackgroundConcurrency = 1` by default).
 * - Opening any critical window (including pre-R0 `buffering` starvation) or
 *   scheduling an urgent recovery probe immediately aborts in-flight background
 *   probes via `AbortController`.
 * - Tasks scheduled with `requeueOnPreempt: false` (default) abort immediately
 *   and never auto-requeue; tasks with `requeueOnPreempt: true` automatically
 *   retry once all critical windows close and urgent probes finish, respecting
 *   an optional `resumeSettleMs` debounce.
 */
export class PlaybackProbeCoordinator {
  private readonly maxBackgroundConcurrency: number;
  private readonly maxUrgentConcurrency: number;
  private readonly resumeSettleMs: number;
  private readonly createAbortError: (reason?: string) => Error;

  private readonly criticalCounts = new Map<string, number>();
  private readonly backgroundQueue: Array<QueuedProbeEntry<unknown>> = [];
  private readonly urgentQueue: Array<QueuedProbeEntry<unknown>> = [];
  private readonly runningBackground = new Set<RunningProbeHandle>();
  private readonly runningUrgent = new Set<RunningProbeHandle>();
  private readonly listeners = new Set<
    (snapshot: ProbeCoordinatorSnapshot) => void
  >();

  private resumeTimer: ReturnType<typeof setTimeout> | null = null;
  private nextTaskSeq = 0;

  constructor(options: PlaybackProbeCoordinatorOptions = {}) {
    this.maxBackgroundConcurrency = Math.max(
      1,
      options.maxBackgroundConcurrency ?? 1
    );
    this.maxUrgentConcurrency = Math.max(1, options.maxUrgentConcurrency ?? 2);
    this.resumeSettleMs = Math.max(0, options.resumeSettleMs ?? 0);
    this.createAbortError = options.createAbortError ?? defaultCreateAbortError;
  }

  enterCriticalWindow(reason: CriticalWindowReason): () => void {
    const current = this.criticalCounts.get(reason) ?? 0;
    this.criticalCounts.set(reason, current + 1);
    this.clearResumeTimer();
    this.preemptRunningBackground(`critical-window:${reason}`);
    this.notify();

    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.leaveCriticalWindow(reason);
    };
  }

  leaveCriticalWindow(reason: CriticalWindowReason): void {
    const current = this.criticalCounts.get(reason);
    if (!current) return;
    if (current <= 1) {
      this.criticalCounts.delete(reason);
    } else {
      this.criticalCounts.set(reason, current - 1);
    }

    if (!this.isCriticalWindowActive() && this.runningUrgent.size === 0) {
      this.scheduleResume();
    }
    this.notify();
  }

  clearCriticalWindow(reason?: CriticalWindowReason): void {
    if (reason !== undefined) {
      this.criticalCounts.delete(reason);
    } else {
      this.criticalCounts.clear();
    }

    if (!this.isCriticalWindowActive() && this.runningUrgent.size === 0) {
      this.scheduleResume();
    }
    this.notify();
  }

  isCriticalWindowActive(reason?: CriticalWindowReason): boolean {
    if (reason !== undefined) {
      return (this.criticalCounts.get(reason) ?? 0) > 0;
    }
    return this.criticalCounts.size > 0;
  }

  schedule<T>(
    task: (ctx: ProbeTaskContext) => Promise<T>,
    options: ScheduleProbeOptions = {}
  ): Promise<T> {
    const priority: ProbePriority = options.priority ?? 'background';
    const id = options.id ?? `probe-${++this.nextTaskSeq}`;
    const externalSignal = options.signal;

    if (externalSignal?.aborted) {
      return Promise.reject(this.createAbortError('signal-aborted'));
    }

    return new Promise<T>((resolve, reject) => {
      const entry: QueuedProbeEntry<T> = {
        id,
        priority,
        task,
        externalSignal,
        requeueOnPreempt:
          priority === 'background' && Boolean(options.requeueOnPreempt),
        resolve,
        reject,
        settled: false,
      };

      const typedEntry = entry as QueuedProbeEntry<unknown>;

      if (externalSignal) {
        const onExternalAbort = () => {
          this.cancelEntry(typedEntry, 'signal-aborted');
        };
        entry.onExternalAbort = onExternalAbort;
        externalSignal.addEventListener('abort', onExternalAbort, {
          once: true,
        });
      }

      if (priority === 'urgent') {
        this.clearResumeTimer();
        this.preemptRunningBackground('urgent-preempt');
        this.urgentQueue.push(typedEntry);
        this.pumpUrgent();
      } else {
        this.backgroundQueue.push(typedEntry);
        this.pumpBackground();
      }

      this.notify();
    });
  }

  scheduleBackground<T>(
    task: (ctx: ProbeTaskContext) => Promise<T>,
    options: Omit<ScheduleProbeOptions, 'priority'> = {}
  ): Promise<T> {
    return this.schedule(task, { ...options, priority: 'background' });
  }

  scheduleUrgent<T>(
    task: (ctx: ProbeTaskContext) => Promise<T>,
    options: Omit<ScheduleProbeOptions, 'priority' | 'requeueOnPreempt'> = {}
  ): Promise<T> {
    return this.schedule(task, {
      ...options,
      priority: 'urgent',
      requeueOnPreempt: false,
    });
  }

  abortBackground(reason = 'background-aborted'): void {
    this.clearResumeTimer();
    const error = this.createAbortError(reason);

    // Reject all queued background entries without requeuing.
    while (this.backgroundQueue.length > 0) {
      const entry = this.backgroundQueue.shift();
      if (entry) {
        this.settleReject(entry, error);
      }
    }

    // Abort all running background handles without requeuing.
    const handles = Array.from(this.runningBackground);
    for (const handle of handles) {
      handle.preempted = false;
      handle.entry.requeueOnPreempt = false;
      handle.controller.abort(error);
    }

    this.notify();
  }

  abortAll(reason = 'coordinator-aborted'): void {
    this.abortBackground(reason);
    const error = this.createAbortError(reason);

    while (this.urgentQueue.length > 0) {
      const entry = this.urgentQueue.shift();
      if (entry) {
        this.settleReject(entry, error);
      }
    }

    const urgentHandles = Array.from(this.runningUrgent);
    for (const handle of urgentHandles) {
      handle.controller.abort(error);
    }

    this.notify();
  }

  getSnapshot(): ProbeCoordinatorSnapshot {
    let activeCriticalCount = 0;
    const activeCriticalReasons: string[] = [];
    this.criticalCounts.forEach((count, reason) => {
      if (count > 0) {
        activeCriticalReasons.push(reason);
        activeCriticalCount += count;
      }
    });

    return {
      criticalWindowActive: activeCriticalReasons.length > 0,
      activeCriticalReasons,
      activeCriticalCount,
      runningBackgroundCount: this.runningBackground.size,
      queuedBackgroundCount: this.backgroundQueue.length,
      runningUrgentCount: this.runningUrgent.size,
      queuedUrgentCount: this.urgentQueue.length,
    };
  }

  subscribe(
    listener: (snapshot: ProbeCoordinatorSnapshot) => void
  ): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    if (this.listeners.size === 0) return;
    const snapshot = this.getSnapshot();
    this.listeners.forEach((listener) => {
      listener(snapshot);
    });
  }

  private clearResumeTimer(): void {
    if (this.resumeTimer !== null) {
      clearTimeout(this.resumeTimer);
      this.resumeTimer = null;
    }
  }

  private scheduleResume(): void {
    if (
      this.backgroundQueue.length === 0 ||
      this.isCriticalWindowActive() ||
      this.runningUrgent.size > 0 ||
      this.urgentQueue.length > 0
    ) {
      return;
    }

    if (this.resumeSettleMs <= 0) {
      this.pumpBackground();
      return;
    }

    this.clearResumeTimer();
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = null;
      this.pumpBackground();
      this.notify();
    }, this.resumeSettleMs);
  }

  private preemptRunningBackground(reason: string): void {
    if (this.runningBackground.size === 0) return;

    const handles = Array.from(this.runningBackground);
    const requeued: Array<QueuedProbeEntry<unknown>> = [];
    const error = this.createAbortError(reason);

    for (const handle of handles) {
      if (handle.entry.settled) continue;

      if (
        handle.entry.requeueOnPreempt &&
        !handle.entry.externalSignal?.aborted
      ) {
        handle.preempted = true;
        this.runningBackground.delete(handle);
        requeued.push(handle.entry);
        handle.controller.abort(error);
      } else {
        handle.preempted = false;
        handle.entry.requeueOnPreempt = false;
        handle.controller.abort(error);
      }
    }

    if (requeued.length > 0) {
      this.backgroundQueue.unshift(...requeued);
    }
  }

  private cancelEntry(entry: QueuedProbeEntry<unknown>, reason: string): void {
    if (entry.settled) return;

    const error = this.createAbortError(reason);

    const bgIdx = this.backgroundQueue.indexOf(entry);
    if (bgIdx >= 0) {
      this.backgroundQueue.splice(bgIdx, 1);
      this.settleReject(entry, error);
      this.notify();
      return;
    }

    const urgentIdx = this.urgentQueue.indexOf(entry);
    if (urgentIdx >= 0) {
      this.urgentQueue.splice(urgentIdx, 1);
      this.settleReject(entry, error);
      this.notify();
      return;
    }

    for (const handle of Array.from(this.runningBackground)) {
      if (handle.entry === entry) {
        handle.preempted = false;
        handle.entry.requeueOnPreempt = false;
        handle.controller.abort(error);
        this.settleReject(entry, error);
        this.notify();
        return;
      }
    }

    for (const handle of Array.from(this.runningUrgent)) {
      if (handle.entry === entry) {
        handle.controller.abort(error);
        this.settleReject(entry, error);
        this.notify();
        return;
      }
    }
  }

  private detachExternalAbort(entry: QueuedProbeEntry<unknown>): void {
    if (entry.externalSignal && entry.onExternalAbort) {
      entry.externalSignal.removeEventListener('abort', entry.onExternalAbort);
      entry.onExternalAbort = undefined;
    }
  }

  private settleResolve(
    entry: QueuedProbeEntry<unknown>,
    value: unknown
  ): void {
    if (entry.settled) return;
    entry.settled = true;
    this.detachExternalAbort(entry);
    entry.resolve(value);
  }

  private settleReject(entry: QueuedProbeEntry<unknown>, error: unknown): void {
    if (entry.settled) return;
    entry.settled = true;
    this.detachExternalAbort(entry);
    entry.reject(error);
  }

  private canStartBackground(): boolean {
    return (
      !this.isCriticalWindowActive() &&
      this.runningUrgent.size === 0 &&
      this.urgentQueue.length === 0 &&
      this.resumeTimer === null &&
      this.runningBackground.size < this.maxBackgroundConcurrency
    );
  }

  private pumpBackground(): void {
    while (this.canStartBackground() && this.backgroundQueue.length > 0) {
      const entry = this.backgroundQueue.shift();
      if (!entry || entry.settled) continue;
      if (entry.externalSignal?.aborted) {
        this.settleReject(entry, this.createAbortError('signal-aborted'));
        continue;
      }

      const controller = new AbortController();
      const handle: RunningProbeHandle = {
        entry,
        controller,
        preempted: false,
      };
      this.runningBackground.add(handle);

      const finish = () => {
        this.runningBackground.delete(handle);
        if (!this.isCriticalWindowActive() && this.runningUrgent.size === 0) {
          this.pumpBackground();
        }
        this.notify();
      };

      Promise.resolve()
        .then(() =>
          entry.task({
            id: entry.id,
            priority: 'background',
            signal: controller.signal,
          })
        )
        .then(
          (value) => {
            if (handle.preempted) {
              // Task resolved after preemption; ignore stale attempt result.
              return;
            }
            this.settleResolve(entry, value);
            finish();
          },
          (error) => {
            if (handle.preempted) {
              // Task was requeued on preemption; ignore aborted attempt error.
              return;
            }
            this.settleReject(entry, error);
            finish();
          }
        );
    }
  }

  private pumpUrgent(): void {
    while (
      this.runningUrgent.size < this.maxUrgentConcurrency &&
      this.urgentQueue.length > 0
    ) {
      const entry = this.urgentQueue.shift();
      if (!entry || entry.settled) continue;
      if (entry.externalSignal?.aborted) {
        this.settleReject(entry, this.createAbortError('signal-aborted'));
        continue;
      }

      const controller = new AbortController();
      const handle: RunningProbeHandle = {
        entry,
        controller,
        preempted: false,
      };
      this.runningUrgent.add(handle);

      const finish = () => {
        this.runningUrgent.delete(handle);
        if (this.urgentQueue.length > 0) {
          this.pumpUrgent();
        } else if (
          this.runningUrgent.size === 0 &&
          !this.isCriticalWindowActive()
        ) {
          this.scheduleResume();
        }
        this.notify();
      };

      Promise.resolve()
        .then(() =>
          entry.task({
            id: entry.id,
            priority: 'urgent',
            signal: controller.signal,
          })
        )
        .then(
          (value) => {
            this.settleResolve(entry, value);
            finish();
          },
          (error) => {
            this.settleReject(entry, error);
            finish();
          }
        );
    }
  }
}

export function createPlaybackProbeCoordinator(
  options?: PlaybackProbeCoordinatorOptions
): PlaybackProbeCoordinator {
  return new PlaybackProbeCoordinator(options);
}
