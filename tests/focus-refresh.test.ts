import test from 'node:test';
import assert from 'node:assert/strict';
import { createFocusRefresh } from '../src/ui/focus-refresh.ts';

test('focus refreshes coalesce to one run per interval and keep a trailing run', () => {
  let now = 0;
  const runs: number[] = [];
  const scheduled: { callback: () => void; at: number; handle: object }[] = [];
  const cancelled: unknown[] = [];
  const focus = createFocusRefresh({
    run: () => runs.push(now),
    intervalMs: 1000,
    now: () => now,
    schedule: (callback, delayMs) => {
      const handle = { id: scheduled.length };
      scheduled.push({ callback, at: now + delayMs, handle });
      return handle;
    },
    cancelSchedule: (handle) => cancelled.push(handle),
  });

  focus();
  assert.deepEqual(runs, [0], 'the first focus runs immediately');

  now = 200;
  focus();
  assert.equal(scheduled.length, 1, 'a rapid second focus waits for the bound');
  assert.equal(scheduled[0].at, 1000);

  now = 600;
  focus();
  assert.equal(scheduled.length, 1, 'more focus events do not stack timers');

  now = 1000;
  scheduled[0].callback();
  assert.deepEqual(runs, [0, 1000], 'the trailing focus refreshes once at the bound');

  now = 1100;
  focus();
  assert.equal(scheduled.length, 2, 'a later focus can schedule the next refresh');
  focus.cancel();
  assert.deepEqual(cancelled, [scheduled[1].handle]);
  scheduled[1].callback();
  assert.deepEqual(runs, [0, 1000], 'a cancelled refresh never runs');
});
