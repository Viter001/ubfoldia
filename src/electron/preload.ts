import { contextBridge, ipcRenderer } from 'electron';
import type { LeaveChoice, LeavePrompt, LeaveResult } from '../shared/leave';
import type { ImportProgress } from '../shared/studio';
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
  invoke: (action: string, payload?: unknown) => ipcRenderer.invoke('studio', action, payload),
  subscribe: (callback: (state: unknown) => void) => listen('state', callback),
  onImportProgress: (callback: (progress: ImportProgress) => void) =>
    listen('import-progress', callback),
  onLeaveRequest: (callback: (prompt: LeavePrompt) => void) => listen('leave-request', callback),
  onLeaveResult: (callback: (result: LeaveResult) => void) => listen('leave-result', callback),
  respondLeave: (id: string, choice: LeaveChoice) => ipcRenderer.send('leave-response', id, choice),
});
