import type { IpcMain } from 'electron';
import type { FlushCoordinator } from './flush';
import type { LeaveCoordinator } from './leave';
import type { SerialQueue } from './queue';
import type { StudioRouter } from './router';

export const FLUSH_ACTIONS = new Set([
  'save',
  'open',
  'new',
  'recent-open',
  'cleanup-assets-preview',
  'cleanup-assets',
  // 导出前必须提交当前聚焦输入框中的未落盘修改：预检、目标预检与导出。
  'work-preview',
  'work-target',
  'work-export',
]);

/** Import actions open a native picker, so they must not stack behind one another. */
const IMPORT_ACTIONS = new Set(['import', 'import-folder']);

export const IMPORT_BUSY_MESSAGE = '导入正在进行中，请等待本次导入完成';

/**
 * Registers the whitelisted renderer bridge. Requests that save or switch the
 * project flush the focused editor before joining the shared serial queue.
 */
export function registerStudioIpc(options: {
  ipcMain: Pick<IpcMain, 'on' | 'handle'>;
  trusted: (event: { sender: unknown; senderFrame: unknown }) => boolean;
  queue: SerialQueue;
  flusher: FlushCoordinator;
  leave: LeaveCoordinator;
  router: StudioRouter;
}) {
  options.ipcMain.handle('flush-editor-barrier', async (event, id) => {
    if (!options.trusted(event) || typeof id !== 'string') throw Error('INVALID_SENDER');
    await options.flusher.waitForQueue(id, () => options.queue.run(() => undefined));
    return { ok: true };
  });
  options.ipcMain.on('flush-editor-done', (event, id, error) => {
    if (!options.trusted(event) || typeof id !== 'string') return;
    options.flusher.settle(id, typeof error === 'string' ? error : undefined);
  });

  options.ipcMain.on('leave-response', (event, id, choice) => {
    if (!options.trusted(event) || typeof id !== 'string') return;
    if (choice !== 'save' && choice !== 'discard' && choice !== 'cancel') return;
    options.leave.respond(id, choice);
  });

  // The renderer also locks both import entries. This guard is the second line
  // of defence: a request arriving while the picker/import is active is
  // rejected immediately instead of waiting in the queue and opening a dialog
  // after the first run finishes.
  let importRunning = false;
  options.ipcMain.handle('studio', async (event, action, payload) => {
    if (!options.trusted(event)) throw Error('INVALID_SENDER');
    const isImport = typeof action === 'string' && IMPORT_ACTIONS.has(action);
    if (isImport && importRunning) return { ok: false, error: IMPORT_BUSY_MESSAGE };
    if (isImport) importRunning = true;
    try {
      if (typeof action === 'string' && FLUSH_ACTIONS.has(action)) await options.flusher.flush();
      const value = await options.queue.run(() => options.router.dispatch(action, payload));
      return { ok: true, value };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (isImport) importRunning = false;
    }
  });
}
