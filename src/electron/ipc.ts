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
  /** 渲染端上报的素材处理稿脏状态。 */
  studioDirty?: { set(dirty: boolean): void };
  /** 离开确认「保存」分支等待渲染端处理稿保存结果。 */
  studioSaver?: { settle(id: string, error?: string): void };
  /**
   * 离开保存屏障是否正在等待渲染端。此时 `studio-save` 若仍排进同一串行队列，
   * 会与持队列的关闭/切换任务互相等待（渲染端保存永远轮不到），因此直接执行。
   */
  studioSavePending?: () => boolean;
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

  // 处理稿脏状态与工程 dirty 分开记录：两者任一为真都要弹离开确认。
  options.ipcMain.on('studio-dirty', (event, payload) => {
    if (!options.trusted(event)) return;
    const dirty =
      payload && typeof payload === 'object' ? (payload as { dirty?: unknown }).dirty : undefined;
    if (typeof dirty !== 'boolean') return;
    options.studioDirty?.set(dirty);
  });

  // 渲染端完成主进程发起的「保存当前处理稿」请求；error 为可展示文本。
  options.ipcMain.on('studio-save-done', (event, id, error) => {
    if (!options.trusted(event) || typeof id !== 'string') return;
    options.studioSaver?.settle(id, typeof error === 'string' ? error : undefined);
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
      // 处理稿保存成功后宿主还会刷新 studio-list；两者都必须绕过被离开任务占用的队列。
      const bypassQueue =
        typeof action === 'string' &&
        action.startsWith('studio-') &&
        options.studioSavePending?.() === true;
      const value = bypassQueue
        ? await options.router.dispatch(action, payload)
        : await options.queue.run(() => options.router.dispatch(action, payload));
      return { ok: true, value };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (isImport) importRunning = false;
    }
  });
}
