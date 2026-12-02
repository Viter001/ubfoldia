import { contextBridge, ipcRenderer } from 'electron';
import type { LeaveChoice, LeavePrompt, LeaveResult } from '../shared/leave';
import { createStateDelivery, type ImportProgress, type State } from '../shared/studio';
import { flushFocusedEditor } from './flush';

function listen<T>(channel: string, callback: (value: T) => void) {
  const handler = (_: unknown, value: T) => callback(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

// Flush the focused DOM editor before the main process saves or closes.
// The barrier follows the blur-triggered edit in the main process queue.
let editorHooks: { blur: () => void; error: () => Promise<string | null> } | undefined;
ipcRenderer.on('flush-editor', async (_, requestId: string) => {
  try {
    editorHooks?.blur();
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const error = await flushFocusedEditor(active, () =>
      ipcRenderer.invoke('flush-editor-barrier', requestId),
    );
    ipcRenderer.send('flush-editor-done', requestId, error ?? (await editorHooks?.error()));
  } catch (error) {
    ipcRenderer.send('flush-editor-done', requestId, String(error));
  }
});

// The main process can ask the renderer to save the open studio draft before a
// leave/save decision. Unregistered means there is nothing to save; response is
// still sent so the main process never hangs.
let studioSaver: (() => Promise<string | null>) | undefined;
ipcRenderer.on('studio-save-request', async (_, requestId: string) => {
  try {
    const error = studioSaver ? await studioSaver() : '当前没有可保存的素材处理稿';
    ipcRenderer.send('studio-save-done', requestId, error || undefined);
  } catch (error) {
    ipcRenderer.send(
      'studio-save-done',
      requestId,
      error instanceof Error ? error.message : String(error),
    );
  }
});

const stateListeners = new Set<(state: State) => void>();
// Every full state enters through one gate: the invoke response for the same
// renderer, or a push from an Agent/startup/cancelled dialog.
const deliverState = createStateDelivery((state) => {
  for (const listener of [...stateListeners]) listener(state);
});
ipcRenderer.on('state', (_, value: unknown) => deliverState(value));

contextBridge.exposeInMainWorld('studio', {
  registerEditors: (blur: () => void, error: () => Promise<string | null>) => {
    editorHooks = { blur, error };
    return () => {
      editorHooks = undefined;
    };
  },
  // Read-only platform hint used for renderer-side window chrome decisions.
  platform: process.platform,
  setTitleBarTheme: (theme: {
    backgroundColor: string;
    overlayColor: string;
    symbolColor: string;
  }) => ipcRenderer.send('titlebar-theme', theme),
  invoke: async (action: string, payload?: unknown) => {
    const response = (await ipcRenderer.invoke('studio', action, payload)) as {
      ok: boolean;
      value?: unknown;
    };
    // Direct window.studio.invoke callers get the return value and mounted
    // subscribers get the same snapshot locally, without a second IPC push.
    if (response?.ok) deliverState(response.value);
    return response;
  },
  subscribe: (callback: (state: State) => void) => {
    stateListeners.add(callback);
    return () => {
      stateListeners.delete(callback);
    };
  },
  onImportProgress: (callback: (progress: ImportProgress) => void) =>
    listen('import-progress', callback),
  onLeaveRequest: (callback: (prompt: LeavePrompt) => void) => listen('leave-request', callback),
  onLeaveResult: (callback: (result: LeaveResult) => void) => listen('leave-result', callback),
  respondLeave: (id: string, choice: LeaveChoice) => ipcRenderer.send('leave-response', id, choice),
  reportStudioDirty: (dirty: boolean) =>
    ipcRenderer.send('studio-dirty', { dirty: dirty === true }),
  registerStudioSaver: (save: () => Promise<string | null>) => {
    studioSaver = save;
    return () => {
      if (studioSaver === save) studioSaver = undefined;
    };
  },
});
