import { stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { realpath } from 'node:fs/promises';
import { createProject, type Command, type Project } from '../core/project';
import type {
  ImportProgress,
  NewProjectInput,
  State,
  StudioAction,
  StudioPayload,
  StudioValue,
} from '../shared/studio';
import type { LeaveReason } from '../shared/leave';
import type { StudioDraft } from '../core/studio-model';
import type { AgentService } from './agent';
import type { AssetService } from './assets';
import { canonicalRecentPath } from './recent-projects';
import type { RecentProjectsService } from './recent-store';
import type { ProjectSession } from './session';
import { StudioPublishService } from './studio-publish';
import {
  deleteStudioDocument,
  listStudioDocuments,
  loadStudioDraft,
  saveStudioDraft,
} from './studio-storage';
import { checkedAssetPath } from './storage';
import type { WorkOutputService } from './work-output';

export type StudioDialogs = {
  pickNewProjectDirectory(): Promise<string | null>;
  pickProjectFile(): Promise<string | null>;
  pickImportFiles(): Promise<string[] | null>;
  pickImportDirectory(): Promise<string | null>;
  pickApprovedDirectory(): Promise<string | null>;
};

export type LeaveGate = {
  mayLeave(reason: LeaveReason): Promise<boolean>;
};

export type StudioRouterDeps = {
  session: ProjectSession;
  recent: RecentProjectsService;
  assets: Pick<AssetService, 'importMany' | 'importFolder'> &
    Partial<Pick<AssetService, 'previewCleanup' | 'cleanupUnused'>>;
  agent: Pick<AgentService, 'reset'>;
  leave: LeaveGate;
  dialogs: StudioDialogs;
  /**
   * 导出落盘服务。可选是为了让只关心其他动作的既有路由测试保持精简；
   * 未注入时导出动作会以 UNSUPPORTED_EXPORT 明确失败，而不是静默成功。
   */
  work?: Pick<WorkOutputService, 'preview' | 'chooseTarget' | 'exportWork' | 'revealLast'>;
  /**
   * Builds a complete state snapshot; broadcasts it unless the caller returns
   * the same snapshot through its own response.
   */
  publish: (options?: { broadcast?: boolean; refreshMedia?: boolean }) => Promise<State>;
  /** Relays import progress while the matching picker/import is still running. */
  progress?: (event: ImportProgress) => void;
  /**
   * 主进程外部软件往返服务。缺失时 `studio-open-external` 明确失败，
   * 而不是静默打开任意路径。
   */
  externalWatch?: {
    open(assetId: string, file: string): Promise<void>;
    stop(assetId: string): void;
    stopAll(): void;
  };
  /** 渲染端处理稿脏状态；切换工程成功后必须清零。 */
  studioDirty?: { reset(): void };
};

function payloadString(payload: unknown, key: string): string {
  const value =
    payload && typeof payload === 'object' ? (payload as Record<string, unknown>)[key] : undefined;
  if (typeof value !== 'string' || !value) throw Error('INVALID_STUDIO_PAYLOAD');
  return value;
}

function readDraft(payload: unknown): StudioDraft {
  if (!payload || typeof payload !== 'object') throw Error('INVALID_STUDIO_DRAFT');
  const value = payload as { doc?: unknown; pixels?: unknown };
  if (!value.doc || typeof value.pixels !== 'object' || value.pixels === null)
    throw Error('INVALID_STUDIO_DRAFT');
  return payload as StudioDraft;
}

function requestedPath(payload: unknown): string {
  if (typeof payload === 'string') return payload;
  if (
    payload &&
    typeof payload === 'object' &&
    typeof (payload as { path?: unknown }).path === 'string'
  )
    return (payload as { path: string }).path;
  return '';
}

/** Optional import destination; undefined/null means the project root. */
function importTargetBin(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const value = (payload as { targetBinId?: unknown }).targetBinId;
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !value) throw Error('INVALID_BIN');
  return value;
}

function cleanupReferences(payload: unknown): string[] {
  const ids = (payload as { studioAssetIds?: unknown } | null)?.studioAssetIds;
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !id)) {
    throw Error('无法读取处理稿引用，已取消清理');
  }
  return ids;
}

function newProjectInput(payload: unknown): NewProjectInput {
  if (!payload || typeof payload !== 'object') throw Error('INVALID_PROJECT');
  const { name, width, height } = payload as Record<string, unknown>;
  if (typeof name !== 'string' || typeof width !== 'number' || typeof height !== 'number')
    throw Error('INVALID_PROJECT');
  return { name, width, height };
}

/**
 * Single dispatcher for renderer actions. All project mutations stay inside
 * ProjectSession; the shared queue and flush barriers are applied by the IPC
 * and agent transports before this router is called.
 */
export class StudioRouter {
  private readonly studioPublisher: StudioPublishService;

  constructor(private readonly deps: StudioRouterDeps) {
    this.studioPublisher = new StudioPublishService({
      session: deps.session,
      publish: deps.publish,
      externalWatch: deps.externalWatch,
    });
  }

  async handle<A extends StudioAction>(
    action: A,
    payload?: StudioPayload<A>,
  ): Promise<StudioValue<A>>;
  async handle(action: StudioAction, payload?: unknown): Promise<unknown> {
    switch (action) {
      case 'state': {
        // A poll returns its snapshot directly; the preload bridge gives the
        // same object to mounted subscribers, so no broadcast is needed.
        const current = await this.deps.publish({ broadcast: false, refreshMedia: true });
        const warning = this.deps.recent.takeWarning();
        return warning ? { ...current, recentWarning: warning } : current;
      }
      case 'new': {
        const input = newProjectInput(payload);
        if (!(await this.deps.leave.mayLeave('new'))) return null;
        const project = createProject(input.name, input.width, input.height);
        const dir = await this.deps.dialogs.pickNewProjectDirectory();
        if (!dir) {
          await this.deps.publish();
          return null;
        }
        try {
          await stat(join(dir, 'project.json'));
          throw Error('此目录已有工程，请选择其他目录');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        const opened = await this.deps.session.create(dir, project);
        await this.completeSwitch(opened, dir);
        return this.finish();
      }
      case 'recent-open': {
        const requested = requestedPath(payload);
        if (!requested) throw Error('缺少要打开的工程路径');
        const history = await this.deps.recent.read();
        const key = canonicalRecentPath(requested);
        const entry = history.entries.find((item) => canonicalRecentPath(item.path) === key);
        if (!entry) throw Error('该工程不在最近工程列表中，请重新打开。');
        if (!(await this.deps.leave.mayLeave('open'))) return null;
        try {
          await this.openProjectAt(entry.path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            throw Error('无法打开最近工程：工程文件不存在或已被移动。');
          }
          throw Error(
            '无法打开最近工程：' + (error instanceof Error ? error.message : String(error)),
          );
        }
        return this.finish();
      }
      case 'recent-projects':
        return this.deps.recent.read();
      case 'recent-remove': {
        const projectPath = requestedPath(payload);
        if (!projectPath) throw Error('缺少要移除的工程路径');
        return this.deps.recent.remove(projectPath);
      }
      case 'open': {
        if (!(await this.deps.leave.mayLeave('open'))) return null;
        const path = await this.deps.dialogs.pickProjectFile();
        if (!path) {
          await this.deps.publish();
          return null;
        }
        if (basename(path) !== 'project.json') throw Error('请选择 project.json');
        await this.openProjectAt(join(path, '..'));
        return this.finish();
      }
      case 'command': {
        const command = payload as Command;
        const result = this.deps.session.active().execute(command);
        const state = await this.finish();
        // Narrow one-shot ack for the canvas T tool only: real layer.add ack id
        // plus a textBox. Every other command keeps the exact old State shape.
        if (
          result.id &&
          command.type === 'layer.add' &&
          command.kind === 'text' &&
          command.textBox
        ) {
          return { ...state, commandResultId: result.id };
        }
        return state;
      }
      case 'undo':
        this.deps.session.active().undo();
        return this.finish();
      case 'redo':
        this.deps.session.active().redo();
        return this.finish();
      case 'save':
        await this.deps.session.save();
        return this.finish();
      case 'import': {
        this.deps.session.active();
        const paths = await this.deps.dialogs.pickImportFiles();
        if (!paths) return null;
        const results = await this.deps.assets.importMany(paths, this.deps.progress, {
          targetBinId: importTargetBin(payload),
        });
        await this.deps.publish();
        return { results };
      }
      case 'import-folder': {
        this.deps.session.active();
        const folder = await this.deps.dialogs.pickImportDirectory();
        if (!folder) return null;
        const result = await this.deps.assets.importFolder(folder, this.deps.progress, {
          targetBinId: importTargetBin(payload),
        });
        await this.deps.publish();
        return result;
      }
      case 'cleanup-assets-preview': {
        if (!this.deps.assets.previewCleanup) throw Error('UNSUPPORTED_CLEANUP');
        return this.deps.assets.previewCleanup(cleanupReferences(payload));
      }
      case 'cleanup-assets': {
        if (!this.deps.assets.cleanupUnused) throw Error('UNSUPPORTED_CLEANUP');
        const confirmation = payloadString(payload, 'confirmation');
        const summary = await this.deps.assets
          .cleanupUnused(confirmation, cleanupReferences(payload))
          .catch(async (error: unknown) => {
            // The library may have been saved successfully before a file operation failed.
            await this.deps.publish().catch(() => {});
            throw error;
          });
        const state = await this.deps.publish();
        return { ...summary, state };
      }
      case 'approve': {
        this.deps.session.active();
        const dir = await this.deps.dialogs.pickApprovedDirectory();
        if (dir) this.deps.session.approveRoot(await realpath(dir));
        return this.finish();
      }
      case 'work-preview':
        return this.workOutput().preview();
      case 'work-target':
        return this.workOutput().chooseTarget(payload);
      case 'work-export': {
        const dirtyBefore = this.deps.session.dirty();
        try {
          return await this.workOutput().exportWork(payload);
        } finally {
          // “先保存再导出” may already have saved even if writing the package fails.
          if (dirtyBefore !== this.deps.session.dirty()) await this.deps.publish();
        }
      }
      case 'work-reveal':
        return this.workOutput().revealLast();
      case 'studio-list':
        this.deps.session.active();
        return listStudioDocuments(this.deps.session.projectRoot);
      case 'studio-open': {
        const id = payloadString(payload, 'id');
        this.deps.session.active();
        return loadStudioDraft(this.deps.session.projectRoot, id);
      }
      case 'studio-save': {
        this.deps.session.active();
        await saveStudioDraft(this.deps.session.projectRoot, readDraft(payload));
        // 渲染端的历史决定当前草稿是否仍脏，落盘的版本可能已不是当前版本。
        return undefined;
      }
      case 'studio-delete':
        this.deps.session.active();
        await deleteStudioDocument(this.deps.session.projectRoot, payloadString(payload, 'id'));
        return undefined;
      case 'studio-publish': {
        this.deps.session.active();
        return this.studioPublisher.publish(payload);
      }
      case 'studio-open-external': {
        const assetId = payloadString(payload, 'assetId');
        const service = this.deps.session.active();
        const asset = service.version.assets.find((item) => item.id === assetId);
        if (!asset) throw Error('ASSET_NOT_FOUND');
        if (asset.kind !== 'image' || !asset.mime.startsWith('image/')) throw Error('NOT_AN_IMAGE');
        if (!this.deps.externalWatch) throw Error('UNSUPPORTED_EXTERNAL');
        const file = await checkedAssetPath(this.deps.session.projectRoot, asset.path);
        await this.deps.externalWatch.open(asset.id, file);
        return undefined;
      }
      default:
        throw Error('未知操作');
    }
  }

  /** Dynamic entry point for transports that only know an action string. */
  dispatch(action: unknown, payload?: unknown): Promise<unknown> {
    if (typeof action !== 'string') throw Error('未知操作');
    return this.handle(action as StudioAction, payload as never);
  }

  /** Used by startup (`--project=`) and every successful open path. */
  async openProjectAt(dir: string) {
    const project = await this.deps.session.open(dir);
    await this.completeSwitch(project, dir);
  }

  /**
   * Shared tail of every successful session switch (new/open/recent-open).
   * The project is already loaded or written; this never reloads it, and it is
   * not called for cancelled or failed switches.
   */
  private async completeSwitch(project: Project, dir: string) {
    this.deps.agent.reset();
    // 旧工程的草稿脏状态与外部 watcher 都不属于新工程。
    this.deps.studioDirty?.reset();
    this.deps.externalWatch?.stopAll();
    this.deps.recent.clearWarning();
    try {
      await this.deps.recent.remember(project.name, dir);
    } catch (error) {
      this.deps.recent.setWarning(
        '工程已打开，但最近工程记录未能保存：' +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  private workOutput() {
    if (!this.deps.work) throw Error('UNSUPPORTED_EXPORT');
    return this.deps.work;
  }

  private async finish(): Promise<State> {
    // The invoke response itself carries the new state; broadcasting it too
    // would deliver the same full snapshot to the renderer twice.
    const snapshot = await this.deps.publish({ broadcast: false });
    const warning = this.deps.recent.takeWarning();
    return warning ? { ...snapshot, recentWarning: warning } : snapshot;
  }
}
