import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  activatePanelInStore,
  applyPresetToStore,
  factoryLayouts,
  isLayoutModified,
  patchLayout,
  placePanelInStore,
  readLayouts,
  rememberModeInStore,
  resetLayoutInStore,
  savePresetAsToStore,
  savePresetToStore,
  writeLayouts,
  type PanelPlacement,
  type Preset,
  type WorkspaceLayout,
  type WorkspaceMode,
  type WorkspaceStore,
} from './workspaceLayout';

function storage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

export type WorkspaceController = {
  layout: WorkspaceLayout;
  patch: (patch: Partial<WorkspaceLayout>, targetMode?: WorkspaceMode) => void;
  reset: () => void;
  presets: Preset[];
  activePresetId: string;
  modified: boolean;
  applyPreset: (id: string) => WorkspaceMode | null;
  savePreset: () => void;
  saveAs: (name: string) => string | null;
  placePanel: (id: string, side: PanelPlacement) => void;
  selectPanel: (id: string) => void;
  initialMode: WorkspaceMode;
  rememberMode: (mode: WorkspaceMode) => void;
};

/**
 * One controller owns both workspace drafts, presets and the last mode.
 * All mutations read the latest store through a ref so several updates in the
 * same tick do not overwrite each other; storage writes never happen inside a
 * setState updater.
 */
export function useWorkspaceLayout(mode: WorkspaceMode): WorkspaceController {
  const [store, setStore] = useState<WorkspaceStore>(() => {
    const target = storage();
    return target ? readLayouts(target) : factoryLayouts();
  });
  const storeRef = useRef(store);
  const [initialMode] = useState<WorkspaceMode>(() => store.lastMode);
  useEffect(() => {
    const target = storage();
    if (target) writeLayouts(target, storeRef.current);
  }, []);

  const commit = useCallback((next: WorkspaceStore) => {
    storeRef.current = next;
    setStore(next);
    const target = storage();
    if (target) writeLayouts(target, next);
  }, []);

  const patch = useCallback(
    (update: Partial<WorkspaceLayout>, targetMode: WorkspaceMode = mode) => {
      commit(patchLayout(storeRef.current, targetMode, update));
    },
    [commit, mode],
  );

  const reset = useCallback(() => {
    commit(resetLayoutInStore(storeRef.current, mode));
  }, [commit, mode]);

  const applyPreset = useCallback(
    (id: string): WorkspaceMode | null => {
      const result = applyPresetToStore(storeRef.current, id);
      if (!result) return null;
      commit(result.store);
      return result.mode;
    },
    [commit],
  );

  const savePreset = useCallback(() => {
    commit(savePresetToStore(storeRef.current, mode));
  }, [commit, mode]);

  const saveAs = useCallback(
    (name: string): string | null => {
      const result = savePresetAsToStore(storeRef.current, mode, name);
      if (!result) return null;
      commit(result.store);
      return result.id;
    },
    [commit, mode],
  );

  const placePanel = useCallback(
    (id: string, side: PanelPlacement) => {
      commit(placePanelInStore(storeRef.current, mode, id, side));
    },
    [commit, mode],
  );

  const selectPanel = useCallback(
    (id: string) => {
      commit(activatePanelInStore(storeRef.current, mode, id));
    },
    [commit, mode],
  );

  const rememberMode = useCallback(
    (nextMode: WorkspaceMode) => {
      if (storeRef.current.lastMode === nextMode) return;
      commit(rememberModeInStore(storeRef.current, nextMode));
    },
    [commit],
  );

  return useMemo(
    () => ({
      layout: store[mode] ?? factoryLayouts()[mode],
      patch,
      reset,
      presets: store.presets,
      activePresetId: store.activePreset[mode] ?? '',
      modified: isLayoutModified(store, mode),
      applyPreset,
      savePreset,
      saveAs,
      placePanel,
      selectPanel,
      initialMode,
      rememberMode,
    }),
    [
      store,
      mode,
      initialMode,
      patch,
      reset,
      applyPreset,
      savePreset,
      saveAs,
      placePanel,
      selectPanel,
      rememberMode,
    ],
  );
}
