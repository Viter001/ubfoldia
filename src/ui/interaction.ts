import type { Project } from '../core/project';

export const COMMAND_GROUPS = ['文件', '开始', '插入', '面板', '转场', '动画', '视图'] as const;
export type CommandGroup = (typeof COMMAND_GROUPS)[number];
export type WorkspaceMode = 'flow' | 'page' | 'studio' | 'interaction';
export type LibraryTab = 'layers' | 'assets';

/**
 * Interaction-only state: workspace, current selection and transient UI tabs.
 * Project content stays in the session snapshot; a revision update keeps valid
 * selections, while a project identity change resets everything.
 */
export type InteractionState = {
  projectId: string | null;
  mode: WorkspaceMode;
  /** Primary selected page; it drives the inspector in flow mode. */
  pageId: string;
  /** All selected pages; always contains pageId when pageId is non-empty. */
  selectedPageIds: string[];
  /** Active (primary) layer: the last valid entry of selectedLayerIds. */
  layerId: string;
  /** In-page multi-selection shared by the layer list, canvas and effect panel. */
  selectedLayerIds: string[];
  edgeId: string;
  commandGroup: CommandGroup;
  libraryTab: LibraryTab;
  /** Incremented when the flow viewport should return to the default framing. */
  viewportEpoch: number;
};

export const initialInteraction: InteractionState = {
  projectId: null,
  mode: 'flow',
  pageId: '',
  selectedPageIds: [],
  layerId: '',
  selectedLayerIds: [],
  edgeId: '',
  commandGroup: '开始',
  libraryTab: 'layers',
  viewportEpoch: 0,
};

export type InteractionAction =
  | { type: 'sync'; project: Project | null }
  | { type: 'replace'; project: Project | null }
  | { type: 'select-page'; pageId: string; additive?: boolean }
  | { type: 'select-pages'; pageIds: string[] }
  | { type: 'clear-selection' }
  | { type: 'edit-page'; pageId: string }
  | { type: 'design-page'; pageId: string }
  | { type: 'select-layer'; layerId: string }
  | { type: 'select-layers'; ids: string[]; activeId?: string }
  | { type: 'select-edge'; pageId: string; edgeId: string }
  | { type: 'mode'; mode: WorkspaceMode }
  | { type: 'command-group'; group: CommandGroup }
  | { type: 'library-tab'; tab: LibraryTab }
  | { type: 'reset-view' };

function reset(projectId: string | null, viewportEpoch: number): InteractionState {
  return { ...initialInteraction, projectId, viewportEpoch };
}

function withPrimary(
  state: InteractionState,
  pageIds: string[],
  primary?: string,
): InteractionState {
  const selectedPageIds = [...new Set(pageIds.filter(Boolean))];
  const pageId =
    primary && selectedPageIds.includes(primary)
      ? primary
      : selectedPageIds.includes(state.pageId)
        ? state.pageId
        : (selectedPageIds[selectedPageIds.length - 1] ?? '');
  const pageChanged = pageId !== state.pageId;
  return {
    ...state,
    pageId,
    selectedPageIds,
    edgeId: '',
    ...(pageChanged ? { layerId: '', selectedLayerIds: [] } : {}),
  };
}

function sameProject(state: InteractionState, project: Project): InteractionState {
  const pages = new Map(project.pages.map((item) => [item.id, item]));
  let selectedPageIds = state.selectedPageIds.filter((id) => pages.has(id));
  let pageId = pages.has(state.pageId) ? state.pageId : (selectedPageIds.at(-1) ?? '');
  if (pageId && !selectedPageIds.includes(pageId)) selectedPageIds = [...selectedPageIds, pageId];

  if (!pageId) {
    // 「素材处理」不依赖页面：工程状态广播（保存/发布/热刷新）不能把用户踢回流程，
    // 否则每次状态同步都会卸载当前编辑上下文。
    const mode = state.mode === 'studio' ? 'studio' : 'flow';
    if (
      !state.pageId &&
      !state.layerId &&
      !state.selectedLayerIds.length &&
      !state.edgeId &&
      !state.selectedPageIds.length &&
      state.mode === mode
    )
      return state;
    return {
      ...state,
      pageId: '',
      selectedPageIds: [],
      layerId: '',
      selectedLayerIds: [],
      edgeId: '',
      mode,
    };
  }

  const page = pages.get(pageId)!;
  const existing = new Set(page.layers.map((item) => item.id));
  // A deleted layer never keeps a phantom selection; the primary falls back to
  // the last surviving member. Restoring the layer through undo/redo never
  // re-selects it, so the two directions cannot leak into each other.
  let selectedLayerIds = state.selectedLayerIds.filter((id) => existing.has(id));
  if (state.layerId && existing.has(state.layerId) && !selectedLayerIds.includes(state.layerId))
    selectedLayerIds = [...selectedLayerIds, state.layerId];
  const layerId = selectedLayerIds.includes(state.layerId)
    ? state.layerId
    : (selectedLayerIds.at(-1) ?? '');
  const layersChanged =
    layerId !== state.layerId ||
    selectedLayerIds.length !== state.selectedLayerIds.length ||
    selectedLayerIds.some((id, index) => id !== state.selectedLayerIds[index]);
  const pageChanged = pageId !== state.pageId;
  const edgeStale = !!state.edgeId && !page.exits.some((item) => item.id === state.edgeId);
  if (
    !layersChanged &&
    !pageChanged &&
    !edgeStale &&
    selectedPageIds.length === state.selectedPageIds.length
  )
    return state;
  return {
    ...state,
    pageId,
    selectedPageIds,
    selectedLayerIds,
    layerId,
    ...(edgeStale ? { edgeId: '' } : {}),
  };
}

export function interactionReducer(
  state: InteractionState,
  action: InteractionAction,
): InteractionState {
  switch (action.type) {
    case 'sync': {
      const project = action.project;
      if (!project) {
        if (state.projectId === null) return state;
        return reset(null, state.viewportEpoch + 1);
      }
      if (state.projectId !== project.id) return reset(project.id, state.viewportEpoch + 1);
      return sameProject(state, project);
    }
    case 'replace':
      // new/open/recent-open are session replacements even when the same
      // project is re-opened; only revision updates keep valid selections.
      return reset(action.project?.id ?? null, state.viewportEpoch + 1);
    case 'select-page': {
      if (!action.additive) return withPrimary(state, [action.pageId], action.pageId);
      const selected = new Set(state.selectedPageIds);
      const wasSelected = selected.has(action.pageId);
      if (wasSelected) selected.delete(action.pageId);
      else selected.add(action.pageId);
      const primary = wasSelected
        ? selected.has(state.pageId)
          ? state.pageId
          : (Array.from(selected).at(-1) ?? '')
        : action.pageId;
      return withPrimary(state, Array.from(selected), primary);
    }
    case 'select-pages':
      return withPrimary(state, action.pageIds);
    case 'clear-selection':
      return {
        ...state,
        pageId: '',
        selectedPageIds: [],
        layerId: '',
        selectedLayerIds: [],
        edgeId: '',
        mode: 'flow',
      };
    case 'edit-page':
    case 'design-page':
      return {
        ...state,
        mode: action.type === 'design-page' ? 'interaction' : 'page',
        pageId: action.pageId,
        selectedPageIds: [action.pageId],
        layerId: '',
        selectedLayerIds: [],
        edgeId: '',
        commandGroup: '开始',
      };
    case 'select-layer':
      // Legacy single-layer entries (timeline, add layer, external jump) keep
      // their exact semantics: the one layer is also the whole selection.
      return {
        ...state,
        layerId: action.layerId,
        selectedLayerIds: action.layerId ? [action.layerId] : [],
      };
    case 'select-layers': {
      // The active layer is the last valid member; callers that omit it get the
      // tail so the single-layer panels always read a member of the selection.
      const unique = [...new Set(action.ids.filter(Boolean))];
      const layerId =
        action.activeId && unique.includes(action.activeId)
          ? action.activeId
          : (unique.at(-1) ?? '');
      // The active layer is always the tail: promoting a member moves it to the
      // end instead of leaving the array and the primary out of sync.
      const ids =
        layerId && unique.at(-1) !== layerId
          ? [...unique.filter((id) => id !== layerId), layerId]
          : unique;
      if (
        layerId === state.layerId &&
        ids.length === state.selectedLayerIds.length &&
        ids.every((id, index) => id === state.selectedLayerIds[index])
      )
        return state;
      return { ...state, layerId, selectedLayerIds: ids };
    }
    case 'select-edge': {
      const pageChanged = action.pageId !== state.pageId;
      return {
        ...state,
        pageId: action.pageId,
        selectedPageIds: [action.pageId],
        edgeId: action.edgeId,
        ...(pageChanged ? { layerId: '', selectedLayerIds: [] } : {}),
      };
    }
    case 'mode':
      if (action.mode === 'page' && !state.pageId) return state;
      return { ...state, mode: action.mode };
    case 'command-group':
      return { ...state, commandGroup: action.group };
    case 'library-tab':
      return { ...state, libraryTab: action.tab };
    case 'reset-view':
      return { ...state, viewportEpoch: state.viewportEpoch + 1 };
  }
}
