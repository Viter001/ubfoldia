import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STUDIO_SAVE_TIMEOUT,
  StudioDirtyState,
  StudioSaveCoordinator,
} from '../src/electron/studio-dirty.ts';
import { LeaveCoordinator } from '../src/electron/leave.ts';
import type { LeavePrompt, LeaveResult } from '../src/shared/leave.ts';

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('studio dirty state only accepts explicit booleans and resets', () => {
  const state = new StudioDirtyState();
  assert.equal(state.dirty, false);
  state.set(true);
  assert.equal(state.dirty, true);
  state.set(false);
  assert.equal(state.dirty, false);
  state.set(true);
  state.reset();
  assert.equal(state.dirty, false);
});

test('studio save coordinator settles success, failure, timeout and cancellation', async () => {
  const sent: string[] = [];
  const coordinator = new StudioSaveCoordinator({
    isAvailable: () => true,
    send: (id) => sent.push(id),
    id: () => 'save-' + sent.length,
    timeoutMs: 20,
  });
  const success = coordinator.flush();
  assert.deepEqual(sent, ['save-0']);
  assert.equal(coordinator.pending, 1);
  coordinator.settle('save-0');
  assert.equal(await success, undefined);
  assert.equal(coordinator.pending, 0);

  const failed = coordinator.flush();
  coordinator.settle('save-1', '磁盘已满');
  await assert.rejects(failed, /磁盘已满/);

  const timedOut = coordinator.flush();
  await assert.rejects(timedOut, /保存超时/);

  const pending = coordinator.flush();
  coordinator.cancelAll('窗口已关闭');
  await assert.rejects(pending, /窗口已关闭/);
  assert.equal(coordinator.pending, 0);

  const unavailable = new StudioSaveCoordinator({
    isAvailable: () => false,
    send: () => undefined,
  });
  await assert.rejects(unavailable.flush(), /窗口不可用/);
  assert.ok(STUDIO_SAVE_TIMEOUT > 0);
});

type Options = {
  projectDirty?: boolean;
  studioDirty?: boolean;
  withSaver?: boolean;
  timeoutMs?: number;
};

function leaveHarness(options: Options = {}) {
  const requests: LeavePrompt[] = [];
  const results: LeaveResult[] = [];
  const calls = { projectSaves: 0, studioSaves: 0 };
  const tracker = { dirty: options.studioDirty ?? false };
  const coordinator = new LeaveCoordinator({
    session: {
      dirty: () => options.projectDirty ?? false,
      active: () => ({ project: { name: '林间来信' } }),
      save: async () => {
        calls.projectSaves += 1;
      },
    },
    studioDirty: () => tracker.dirty,
    saveStudio:
      options.withSaver === false
        ? undefined
        : async () => {
            calls.studioSaves += 1;
            tracker.dirty = false;
          },
    sendRequest: (prompt) => requests.push(prompt),
    sendResult: (result) => results.push(result),
    id: () => 'leave-studio',
    timeoutMs: options.timeoutMs ?? 500,
  });
  return { coordinator, requests, results, calls, tracker };
}

test('a studio-only dirty draft triggers the leave prompt and saves through the saver', async () => {
  const h = leaveHarness({ studioDirty: true });
  const pending = h.coordinator.mayLeave('open');
  assert.equal(h.requests.length, 1);
  h.coordinator.respond('leave-studio', 'save');
  assert.equal(await pending, true);
  assert.deepEqual(h.calls, { projectSaves: 0, studioSaves: 1 });
  assert.deepEqual(h.results, [{ id: 'leave-studio', ok: true, closed: true }]);
});

test('saving both project and studio edits runs the draft save before the project save', async () => {
  const h = leaveHarness({ projectDirty: true, studioDirty: true });
  const pending = h.coordinator.mayLeave('close');
  h.coordinator.respond('leave-studio', 'save');
  assert.equal(await pending, true);
  assert.deepEqual(h.calls, { projectSaves: 1, studioSaves: 1 });
});

test('a missing studio saver keeps the prompt open with an actionable error', async () => {
  const h = leaveHarness({ studioDirty: true, withSaver: false });
  const pending = h.coordinator.mayLeave('new');
  h.coordinator.respond('leave-studio', 'save');
  await delay(0);
  assert.deepEqual(h.results, [
    { id: 'leave-studio', ok: false, error: '当前没有可保存的素材处理稿，请先取消并手动保存' },
  ]);
  assert.equal(h.coordinator.open, true);
  h.coordinator.respond('leave-studio', 'cancel');
  assert.equal(await pending, false);
  assert.deepEqual(h.calls, { projectSaves: 0, studioSaves: 0 });
});

test('discarding leaves without invoking the studio saver', async () => {
  const h = leaveHarness({ studioDirty: true });
  const pending = h.coordinator.mayLeave('open');
  h.coordinator.respond('leave-studio', 'discard');
  assert.equal(await pending, true);
  assert.deepEqual(h.calls, { projectSaves: 0, studioSaves: 0 });
});

test('a clean project and clean studio leave without a prompt', async () => {
  const h = leaveHarness();
  assert.equal(await h.coordinator.mayLeave('close'), true);
  assert.equal(h.requests.length, 0);
});
