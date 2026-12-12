import type { Command, Project } from '../core/project';
import type { StudioDraft } from '../core/studio-model';
export type { StudioDraft } from '../core/studio-model';

/** One entry in the welcome screen's recent-project list. */
export type RecentProject = {
  name: string;
  path: string;
  lastOpenedAt: string;
};

export type RecentProjectsResult = {
  entries: RecentProject[];
  warning: string;
};

/** Snapshot of the desktop session sent to the renderer on every change. */
export type State = {
  project: Project | null;
  root: string;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  missing: string[];
  approvedRoots: string[];
  recentWarning?: string;
  /**
   * Main-process order for this snapshot. Renderers use it to drop a response
   * or broadcast that arrives after a newer state (creation order is delivery
   * order inside one serial queue).
   */
  sequence?: number;
  /**
   * One-shot ack for the canvas T tool: the freshly created text layer id.
   * Only the `layer.add` + `textBox` response carries it; it is never stored
   * in the project, undo stack or broadcast channel by itself.
   */
  commandResultId?: string;
};

/** Only a snapshot carrying `project` may replace renderer state. */
export function isStateSnapshot(value: unknown): value is State {
  return !!value && typeof value === 'object' && 'project' in value;
}

/**
 * One delivery point for the renderer: a state returned by `invoke` and the
 * same state pushed by an Agent both pass through here. Duplicates and stale
 * sequences are dropped so React sees each full state once.
 */
export function createStateDelivery(emit: (state: State) => void) {
  let lastSequence = -1;
  return (value: unknown): boolean => {
    if (!isStateSnapshot(value)) return false;
    const sequence = value.sequence;
    if (typeof sequence === 'number') {
      if (!Number.isFinite(sequence) || sequence <= lastSequence) return false;
      lastSequence = sequence;
    }
    emit(value);
    return true;
  };
}

export type NewProjectInput = {
  name: string;
  width: number;
  height: number;
};

export type RecentPathPayload = string | { path?: string };

export type ImportResult = {
  path: string;
  relativePath?: string;
  ok: boolean;
  assetId?: string;
  error?: string;
};

export type ImportResultValue = {
  results: ImportResult[];
};

export type ImportFolderResultValue = {
  folder: string;
  results: ImportResult[];
  /** Files skipped because they are unsupported, hidden, or symlinks. */
  skipped: number;
};

/**
 * Both import entry points accept an optional destination bin; omitted or null
 * keeps the imported assets in the project root (old renderer behaviour).
 */
export type ImportAssetsPayload = { targetBinId?: string | null } | undefined;

export type UnusedAssetItem = {
  id: string;
  name: string;
  path: string;
  kind: 'image' | 'audio';
  bytes: number;
};

export type OrphanAssetFile = {
  path: string;
  bytes: number;
};

export type CleanupAssetsPreview = {
  confirmation: string;
  unusedAssets: UnusedAssetItem[];
  orphanFiles: OrphanAssetFile[];
  protectedCount: number;
  /** 另有被「素材处理」草稿图片层引用而保留的原图数量（旧 UI 可忽略）。 */
  studioProtectedCount?: number;
  totalBytes: number;
  dirty: boolean;
};

/** 「素材处理」处理稿列表项；不携带像素，打开时再按需读取。 */
export type StudioDocumentSummary = {
  id: string;
  name: string;
  updatedAt: string;
};

/** 发布成品的三种去向：新素材 / 更新已链接成品 / 另存拆件。 */
export type StudioPublishMode = 'new' | 'update' | 'part';

export type StudioPublishPayload = {
  draft: StudioDraft;
  /** 完整画布（或选区/图层）PNG data URL。 */
  png: string;
  name: string;
  binId: string | null;
  mode: StudioPublishMode;
};

export type StudioPublishResult = {
  assetId: string;
  /** 发布过程中被服务端校正（linkedAssetId / updatedAt）后的草稿。 */
  draft: StudioDraft;
};

export type CleanupAssetsResult = {
  removedAssets: number;
  removedFiles: number;
  freedBytes: number;
  state: State;
};

/** The two import entry points share one renderer lock and one progress stream. */
export type ImportSource = 'files' | 'folder';

/**
 * Main-process progress for one import run. It is sent while the matching
 * `studio` invoke is still pending, so the renderer can show real per-file
 * movement instead of waiting for the final result.
 */
export type ImportProgress = {
  source: ImportSource;
  phase: 'scanning' | 'importing';
  /** Files already handled successfully or failed. */
  completed: number;
  /** Files queued for import; 0 until a folder scan has finished. */
  total: number;
  /** Supported files discovered so far during a folder scan. */
  scanned?: number;
  /** Entries skipped during the folder scan. */
  skipped?: number;
  /** Relative path (folder import) or file name currently being handled. */
  current?: string;
};

/**
 * Request/response mapping for the single `studio` IPC channel. Keeping the
 * payload and result next to each action lets the renderer and main process
 * agree on the wire shape without relying on `any`.
 */
export type StudioRequests = {
  'work-preview': { payload: void; result: import('./work-export').WorkReport };
  'work-target': {
    payload: { format: import('./work-export').WorkFormat };
    result: import('./work-export').WorkReport | null;
  };
  'work-export': {
    payload: { token: string; saveFirst: boolean };
    result: import('./work-export').WorkResult;
  };
  'work-reveal': { payload: void; result: void };
  state: { payload: void; result: State };
  new: { payload: NewProjectInput; result: State | null };
  open: { payload: void; result: State | null };
  'recent-open': { payload: RecentPathPayload; result: State | null };
  'recent-projects': { payload: void; result: RecentProjectsResult };
  'recent-remove': { payload: RecentPathPayload; result: RecentProjectsResult };
  command: { payload: Command; result: State };
  undo: { payload: void; result: State };
  redo: { payload: void; result: State };
  save: { payload: void; result: State };
  import: { payload: ImportAssetsPayload; result: ImportResultValue | null };
  'import-folder': { payload: ImportAssetsPayload; result: ImportFolderResultValue | null };
  'cleanup-assets-preview': { payload: { studioAssetIds: string[] }; result: CleanupAssetsPreview };
  'cleanup-assets': {
    payload: { confirmation: string; studioAssetIds: string[] };
    result: CleanupAssetsResult;
  };
  approve: { payload: void; result: State };
  'studio-list': { payload: void; result: StudioDocumentSummary[] };
  'studio-open': { payload: { id: string }; result: StudioDraft };
  'studio-save': { payload: StudioDraft; result: void };
  'studio-delete': { payload: { id: string }; result: void };
  'studio-publish': { payload: StudioPublishPayload; result: StudioPublishResult };
  'studio-open-external': { payload: { assetId: string }; result: void };
};

export type StudioAction = keyof StudioRequests;
export type StudioPayload<A extends StudioAction> = StudioRequests[A]['payload'];
export type StudioValue<A extends StudioAction> = StudioRequests[A]['result'];

export type StudioSuccess<A extends StudioAction> = {
  ok: true;
  value: StudioValue<A>;
};

export type StudioFailure = {
  ok: false;
  error: string;
};

/** Discriminated result carried by the preload bridge; `error` is user-facing text. */
export type StudioResult<A extends StudioAction> = StudioSuccess<A> | StudioFailure;

export type StudioBridge = {
  registerEditors: (blur: () => void, error: () => Promise<string | null>) => () => void;
  /** process.platform of the desktop host; read-only. */
  platform: string;
  /** Update the native Windows caption strip when the editor theme changes. */
  setTitleBarTheme: (theme: {
    backgroundColor: string;
    overlayColor: string;
    symbolColor: string;
  }) => void;
  invoke: {
    <A extends StudioAction>(
      action: A,
      ...args: undefined extends StudioPayload<A>
        ? [payload?: StudioPayload<A>]
        : [payload: StudioPayload<A>]
    ): Promise<StudioResult<A>>;
  };
  subscribe: (fn: (state: State) => void) => () => void;
  /** Subscribe to progress from the active import run in the main process. */
  onImportProgress: (fn: (progress: ImportProgress) => void) => () => void;
  onLeaveRequest: (fn: (prompt: import('./leave').LeavePrompt) => void) => () => void;
  onLeaveResult: (fn: (result: import('./leave').LeaveResult) => void) => () => void;
  respondLeave: (id: string, choice: import('./leave').LeaveChoice) => void;
  /**
   * 渲染端处理稿脏状态上报。主进程用 `projectDirty || studioDirty` 决定
   * 离开/切换工程时是否弹保存确认；保存完成后必须上报 false。
   */
  reportStudioDirty: (dirty: boolean) => void;
  /**
   * 主进程在离开确认的「保存」分支里请求渲染端先保存当前处理稿。
   * 返回 `null` 表示保存成功，字符串为可展示错误；未注册时主进程视为失败。
   */
  registerStudioSaver: (save: () => Promise<string | null>) => () => void;
};
