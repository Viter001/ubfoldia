import { useState } from 'react';
import {
  defaults,
  layoutReducer,
  normalizeLayout,
  readLayouts,
  writeLayouts,
  type WorkspaceMode,
  type WorkspaceLayout,
} from './workspaceLayout';

function storage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}
export function useWorkspaceLayout(mode: WorkspaceMode) {
  const [layouts, setLayouts] = useState(() => {
    const target = storage();
    return target
      ? readLayouts(target)
      : { version: 1 as const, page: defaults('page'), flow: defaults('flow') };
  });
  const layout = layouts[mode];
  function update(next: WorkspaceLayout) {
    const target = storage();
    // Merge the other workspace from storage: another mounted hook may own it.
    const all = { ...(target ? readLayouts(target) : layouts), [mode]: next };
    setLayouts(all);
    if (target) writeLayouts(target, all);
  }
  return {
    layout,
    patch: (patch: Partial<WorkspaceLayout>) =>
      update(normalizeLayout(layoutReducer(layout, { type: 'patch', patch }), mode)),
    reset: () => update(defaults(mode)),
  };
}
