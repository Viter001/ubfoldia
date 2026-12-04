import { readFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { watch as nodeWatch } from 'node:fs';
import type { Command, Project } from '../core/project';
import type { SerialQueue } from './queue';
import { checkedAssetPath } from './storage';

/**
 * L1 外部软件往返（docs/design/asset-studio.md §5.6 / §7）。
 *
 * 安全边界：
 * - 只打开调用方已解析并校验过的图片原文件；本模块不接收任意路径；
 * - 监听素材所在目录而不是文件句柄，因此外部软件「临时文件 + 原子替换」
 *   保存后仍能收到目标文件名的变更；
 * - 300ms 防抖，避免写入过程中读到半截文件；读取/解码失败时重试一次；
 * - 切换工程、关闭窗口或更新成品时都必须 stop/stopAll，释放 watcher。
 */

export type ExternalWatchDecoder = {
  decodeImage(bytes: Buffer, mime: string): Promise<{ width: number; height: number }>;
};

export type ExternalWatchSession = {
  readonly project: Project | null;
  readonly projectRoot: string;
  active(): { execute(command: Command): unknown };
  clearMediaCache(): void;
};

export type WatchHandle = {
  close(): void;
  on(event: 'error', listener: (error: Error) => void): unknown;
};

export type WatchFactory = (
  directory: string,
  listener: (event: string, filename: string | Buffer | null) => void,
) => WatchHandle;

export type ExternalWatchDeps = {
  session: ExternalWatchSession;
  queue: Pick<SerialQueue, 'run'>;
  decoder: ExternalWatchDecoder;
  /** 主进程状态广播；成功刷新后调用一次。 */
  publish: (options?: { refreshMedia?: boolean }) => Promise<unknown>;
  /** 系统默认程序打开文件；返回空字符串表示成功，否则为错误文本。 */
  openPath: (path: string) => Promise<string>;
  /** 图片读取原语，测试可注入损坏/不完整内容的模拟。 */
  readFile?: (path: string) => Promise<Buffer>;
  debounceMs?: number;
  watchFactory?: WatchFactory;
};

type WatchRecord = {
  handle: WatchHandle;
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
  pending: boolean;
};

const defaultWatch: WatchFactory = (directory, listener) =>
  nodeWatch(directory, { persistent: false }, listener);

const watchName = (name: string) => (process.platform === 'win32' ? name.toLowerCase() : name);

/** 成品每次外部热刷新递增；撤销历史只回退 Asset.contentVersion。 */
export function nextContentVersion(asset: Project['assets'][number]): number {
  return (asset.contentVersion ?? 0) + 1;
}

export class ExternalWatchService {
  private readonly records = new Map<string, WatchRecord>();
  private readonly debounceMs: number;
  private readonly watchFactory: WatchFactory;
  private readonly read: (path: string) => Promise<Buffer>;

  constructor(private readonly deps: ExternalWatchDeps) {
    this.debounceMs = deps.debounceMs ?? 300;
    this.watchFactory = deps.watchFactory ?? defaultWatch;
    this.read = deps.readFile ?? ((path) => readFile(path));
  }

  get watching(): readonly string[] {
    return [...this.records.keys()];
  }

  /**
   * 打开已校验的图片文件并开始监听其所在目录。打开失败时不注册 watcher，
   * 避免对用户未成功打开的资源持续占用句柄。
   */
  async open(assetId: string, file: string): Promise<void> {
    const error = await this.deps.openPath(file);
    if (error) throw Error('无法用外部程序打开：' + error);
    this.start(assetId, file);
  }

  private start(assetId: string, file: string): void {
    this.stop(assetId);
    const directory = dirname(file);
    const name = watchName(basename(file));
    let handle: WatchHandle;
    try {
      handle = this.watchFactory(directory, (event, filename) => {
        // 目录里其他素材、临时文件与自身写入都不应触发刷新。
        if (filename && watchName(filename.toString()) !== name) return;
        this.schedule(assetId);
      });
    } catch (error) {
      throw Error('无法监听外部文件：' + (error instanceof Error ? error.message : String(error)));
    }
    const record: WatchRecord = { handle, timer: null, running: false, pending: false };
    this.records.set(assetId, record);
    handle.on('error', () => this.stop(assetId));
  }

  private schedule(assetId: string): void {
    const record = this.records.get(assetId);
    if (!record) return;
    if (record.running) {
      record.pending = true;
      return;
    }
    if (record.timer) clearTimeout(record.timer);
    record.timer = setTimeout(() => {
      record.timer = null;
      void this.run(assetId);
    }, this.debounceMs);
  }

  private async run(assetId: string): Promise<void> {
    const record = this.records.get(assetId);
    if (!record || record.running) return;
    record.running = true;
    const refresh = () => this.deps.queue.run(() => this.refresh(assetId, record));
    try {
      await refresh();
    } catch {
      // 外部软件可能仍在写盘；短暂等待后重试一次。最终失败保持旧图，
      // 但绝不因读取半截文件覆盖 Asset 元数据。
      await new Promise((resolve) => setTimeout(resolve, this.debounceMs));
      try {
        await refresh();
      } catch {
        // 保持 watcher；下一次文件事件会再次尝试。
      }
    } finally {
      record.running = false;
      if (record.pending && this.records.get(assetId) === record) {
        record.pending = false;
        this.schedule(assetId);
      }
    }
  }

  private async refresh(assetId: string, record: WatchRecord): Promise<void> {
    if (this.records.get(assetId) !== record) return;
    const project = this.deps.session.project;
    const asset = project?.assets.find((item) => item.id === assetId);
    if (!asset) {
      this.stop(assetId);
      return;
    }
    if (asset.kind !== 'image') {
      this.stop(assetId);
      throw Error('NOT_AN_IMAGE');
    }
    const path = await checkedAssetPath(this.deps.session.projectRoot, asset.path);
    const bytes = await this.read(path);
    const size = await this.deps.decoder.decodeImage(bytes, asset.mime);
    if (this.records.get(assetId) !== record) return;
    if (
      !Number.isFinite(size.width) ||
      !Number.isFinite(size.height) ||
      size.width <= 0 ||
      size.height <= 0
    )
      throw Error('INVALID_IMAGE_SIZE');
    // 读取期间发布更新或撤销可能已切换路径；旧位置的事件不再回写元数据。
    const latest = this.deps.session.project?.assets.find((item) => item.id === assetId);
    if (!latest || latest.path !== asset.path) return;
    this.deps.session.active().execute({
      type: 'asset.patch',
      assetId,
      patch: {
        width: size.width,
        height: size.height,
        contentVersion: nextContentVersion(latest),
      },
    });
    // 清缓存后 state() 会重新 realpath 并让渲染端按新 contentVersion 重新取图。
    this.deps.session.clearMediaCache();
    await this.deps.publish({ refreshMedia: true });
  }

  /** 释放单个素材的监听；用于成品更新或素材被删除。 */
  stop(assetId: string): void {
    const record = this.records.get(assetId);
    if (!record) return;
    this.records.delete(assetId);
    if (record.timer) clearTimeout(record.timer);
    try {
      record.handle.close();
    } catch {
      // watcher 可能已因目录消失自行关闭。
    }
  }

  /** 工程切换、窗口关闭与退出前统一释放全部监听。 */
  stopAll(): void {
    for (const assetId of [...this.records.keys()]) this.stop(assetId);
  }

  /** 单独停止监听但仍保留打开行为（供 pubish 更新成品前调用）。 */
  names(): string[] {
    return [...this.records.keys()];
  }
}
