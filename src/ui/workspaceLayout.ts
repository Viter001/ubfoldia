export type WorkspaceMode = 'page' | 'flow';
export type WorkspaceLayout = {
  leftWidth: number;
  rightWidth: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  leftTab: 'layers' | 'assets';
  rightTab: string;
};
export const STORAGE_KEY = 'ubfoldia.workspace-layout.v1';
export type Layouts = { version: 1; page: WorkspaceLayout; flow: WorkspaceLayout };
export const defaults = (_mode: WorkspaceMode): WorkspaceLayout => ({
  leftWidth: 240,
  rightWidth: 320,
  leftCollapsed: false,
  rightCollapsed: false,
  leftTab: 'layers',
  rightTab: 'page',
});
const bounded = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.round(Math.max(min, Math.min(max, value)))
    : fallback;
export function normalizeLayout(raw: unknown, mode: WorkspaceMode): WorkspaceLayout {
  const d = defaults(mode);
  if (!raw || typeof raw !== 'object') return d;
  const v = raw as Record<string, unknown>;
  return {
    leftWidth: bounded(v.leftWidth, d.leftWidth, 180, 480),
    rightWidth: bounded(v.rightWidth, d.rightWidth, 240, 520),
    leftCollapsed: v.leftCollapsed === true,
    rightCollapsed: v.rightCollapsed === true,
    leftTab: v.leftTab === 'assets' ? 'assets' : 'layers',
    rightTab:
      typeof v.rightTab === 'string' &&
      (mode === 'page'
        ? ['page', 'layer', 'transition', 'animation', 'audio']
        : ['page', 'agent']
      ).includes(v.rightTab)
        ? v.rightTab
        : d.rightTab,
  };
}
export function layoutReducer(
  state: WorkspaceLayout,
  action:
    | { type: 'patch'; patch: Partial<WorkspaceLayout> }
    | { type: 'reset'; mode: WorkspaceMode },
): WorkspaceLayout {
  if (action.type === 'reset') return defaults(action.mode);
  return {
    ...state,
    ...action.patch,
    leftWidth: bounded(action.patch.leftWidth ?? state.leftWidth, 240, 180, 480),
    rightWidth: bounded(action.patch.rightWidth ?? state.rightWidth, 320, 240, 520),
  };
}
export function readLayouts(storage: Pick<Storage, 'getItem'>): Layouts {
  const fallback: Layouts = { version: 1, page: defaults('page'), flow: defaults('flow') };
  try {
    const raw = JSON.parse(storage.getItem(STORAGE_KEY) ?? 'null');
    if (raw?.version !== 1) return fallback;
    return {
      version: 1,
      page: normalizeLayout(raw.page, 'page'),
      flow: normalizeLayout(raw.flow, 'flow'),
    };
  } catch {
    return fallback;
  }
}
export function writeLayouts(storage: Pick<Storage, 'setItem'>, layouts: Layouts) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(layouts));
  } catch {
    /* Preferences are optional when storage is unavailable. */
  }
}
