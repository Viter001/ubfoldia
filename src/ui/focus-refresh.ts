export type FocusRefresh = (() => void) & { cancel(): void };

export type FocusRefreshOptions = {
  run: () => void;
  /** Minimum time between two runs; the trailing edge still runs once. */
  intervalMs?: number;
  now?: () => number;
  schedule?: (callback: () => void, delayMs: number) => unknown;
  cancelSchedule?: (handle: unknown) => void;
};

/**
 * Bounded focus refresh. Rapid focus changes coalesce into one run per
 * interval, and a focus arriving during the wait gets a trailing run instead
 * of being dropped. The next run always performs a full state/media refresh,
 * so assets skipped by throttling are rechecked (new missing files and
 * recovered files included).
 */
export function createFocusRefresh(options: FocusRefreshOptions): FocusRefresh {
  const interval = options.intervalMs ?? 1000;
  const now = options.now ?? (() => Date.now());
  const schedule =
    options.schedule ??
    ((callback: () => void, delayMs: number) => globalThis.setTimeout(callback, delayMs));
  const cancelSchedule =
    options.cancelSchedule ??
    ((handle: unknown) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>));
  let lastRun = -Infinity;
  let pending: unknown = null;
  let cancelled = false;

  const runNow = () => {
    pending = null;
    if (cancelled) return;
    lastRun = now();
    options.run();
  };

  const focus = (() => {
    if (cancelled) return;
    const remaining = interval - (now() - lastRun);
    if (remaining <= 0) {
      if (pending !== null) {
        cancelSchedule(pending);
        pending = null;
      }
      runNow();
      return;
    }
    if (pending === null) pending = schedule(runNow, remaining);
  }) as FocusRefresh;

  focus.cancel = () => {
    cancelled = true;
    if (pending !== null) {
      cancelSchedule(pending);
      pending = null;
    }
  };
  return focus;
}
