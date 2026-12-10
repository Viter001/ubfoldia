/**
 * Electron 导出落盘：把运行包数据（book.json / manifest.json / book-data.js 播放外壳与
 * 被引用素材）写入目标目录或 ZIP，并保证原子提交、失败回滚与旧成品完好。
 *
 * 边界（见 docs/design/work-export.md 第二、三节）：
 * - 导出路径只来自主进程 native dialog，绝不接受渲染进程给出的任意路径；
 * - 目标不得位于工程目录内部，也不得是工程目录本身或其上级目录（含符号链接别名）；
 * - 先在同卷临时位置组装并核对完整性，再 rename 原子提交；失败删除临时内容并保留旧成品；
 * - 目标目录非空时不删除任何既有文件，改为在其中新建唯一子目录并报告实际目的地；
 * - 令牌绑定工程 id / 修订号 / 导出格式 / 确切目标与预警签名，过期或检查结果变化即拒绝；
 * - saveFirst 必须等 session.save() 成功后才开始写盘。
 *
 * 本模块只负责磁盘层；运行包数据由 src/core/export-work.ts 生成，不修改工程 schema、撤销或保存逻辑。
 */
import { randomBytes } from 'node:crypto';
import {
  access,
  copyFile,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ZipFile } from 'yazl';
import {
  buildExportWork,
  summarizeExportBook,
  type ExportAsset,
  type ExportBook,
  type ExportManifest,
  type ExportWork,
} from '../core/export-work';
import type { Project } from '../core/project';
import type { WorkFormat, WorkIssue, WorkReport, WorkResult } from '../shared/work-export';
import { checkedAssetPath } from './storage';

/** 播放外壳模板文件；导出时从构建产物（dist/player）原样复制。 */
export const TEMPLATE_FILES = ['index.html', 'player.js', 'player.css', 'LICENSES.txt'] as const;
const BOOK_FILE = 'book.json';
const MANIFEST_FILE = 'manifest.json';
const DATA_FILE = 'book-data.js';
const DEFAULT_TOKEN_TTL_MS = 5 * 60 * 1000;
const ASSET_PATH = /^assets\/([a-zA-Z0-9_-]+)\.(png|jpg|jpeg|webp|mp3|wav|m4a)$/;

/** 导出所需的会话能力；ProjectSession 直接满足，测试可注入受限实现。 */
export type WorkOutputSession = {
  readonly projectRoot: string;
  readonly project: Project | null;
  active(): { readonly version: Project };
  dirty(): boolean;
  save(): Promise<void>;
};

/** 文件原语；集中在这里便于失败注入测试（与 storage.ts 的 ProjectFileIo 同思路）。 */
export type WorkFileIo = {
  mkdir(path: string): Promise<void>;
  readdir(path: string): Promise<string[]>;
  readText(path: string): Promise<string>;
  copyFile(source: string, target: string): Promise<void>;
  writeFile(path: string, data: string | Uint8Array): Promise<void>;
  stat(path: string): Promise<{ file: boolean; directory: boolean; size: number }>;
  realpath(path: string): Promise<string>;
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
  removeEmptyDirectory(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  readable(path: string): Promise<boolean>;
  writableDirectory(path: string): Promise<boolean>;
};

const realIo: WorkFileIo = {
  mkdir: async (path) => {
    await mkdir(path, { recursive: true });
  },
  readdir: (path) => readdir(path),
  readText: (path) => readFile(path, 'utf8'),
  copyFile: (source, target) => copyFile(source, target),
  writeFile: async (path, data) => {
    await writeFile(path, data);
  },
  stat: async (path) => {
    const info = await stat(path);
    return { file: info.isFile(), directory: info.isDirectory(), size: info.size };
  },
  realpath: (path) => realpath(path),
  rename: (from, to) => rename(from, to),
  remove: (path) => rm(path, { recursive: true, force: true }),
  removeEmptyDirectory: (path) => rmdir(path),
  exists: async (path) => {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  },
  readable: async (path) => {
    try {
      const handle = await open(path, 'r');
      await handle.close();
      return true;
    } catch {
      return false;
    }
  },
  writableDirectory: async (path) => {
    const probe = join(path, '.ubfoldia-probe-' + randomBytes(6).toString('hex'));
    try {
      await writeFile(probe, '');
      return true;
    } catch {
      return false;
    } finally {
      await rm(probe, { force: true }).catch(() => {});
    }
  },
};

/** 真实文件原语；测试可展开后只覆盖需要注入失败的单个操作。 */
export const nodeFileIo: WorkFileIo = realIo;

export type WorkOutputDeps = {
  session: WorkOutputSession;
  /** Studio 应用版本，写入 manifest.exportedBy.version。 */
  appVersion: string;
  /** 播放外壳模板目录（构建产物 dist/player）。 */
  playerDir: string;
  dialogs: {
    /** native 目录选择；返回绝对路径或 null（取消）。 */
    pickExportDirectory(): Promise<string | null>;
    /** native 保存文件选择；suggestedName 为不含扩展名的建议文件名。 */
    pickExportFile(suggestedName: string): Promise<string | null>;
  };
  /** 只允许打开导出成功目标的所在目录。 */
  reveal: (directory: string) => Promise<void> | void;
  io?: WorkFileIo;
  tokenTtlMs?: number;
  now?: () => Date;
};

type ExportToken = {
  projectRoot: string;
  projectId: string;
  revision: number;
  format: WorkFormat;
  /** native dialog 返回的原始选择。 */
  chosen: string;
  /** 令牌绑定的确切目的地：目录导出的最终目录，ZIP 导出的最终文件。 */
  destination: string;
  /** 预览时（含目标检查）的问题签名；导出前必须完全一致。 */
  issues: string;
  createdAt: number;
};

function isWithin(base: string, target: string) {
  const rel = relative(base, target);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function samePath(a: string, b: string) {
  return relative(a, b) === '';
}

/** 文件名安全化：去掉 Windows 非法字符、结尾的点与空格，并避开设备名。 */
export function safeExportName(name: string) {
  const cleaned = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/[. ]+$/, '')
    .trim()
    .slice(0, 60);
  const base = cleaned || '作品';
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base) ? '作品-' + base : base;
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function signature(issues: readonly WorkIssue[]) {
  return JSON.stringify(
    issues.map((issue) => [issue.severity, issue.message, issue.pageId ?? '', issue.assetId ?? '']),
  );
}

function readFormat(payload: unknown): WorkFormat {
  const format = (payload as { format?: unknown } | undefined)?.format;
  if (format !== 'directory' && format !== 'zip') throw Error('INVALID_EXPORT_FORMAT');
  return format;
}

function readExportPayload(payload: unknown) {
  const token = (payload as { token?: unknown } | undefined)?.token;
  const saveFirst = (payload as { saveFirst?: unknown } | undefined)?.saveFirst;
  if (typeof token !== 'string' || !token || typeof saveFirst !== 'boolean')
    throw Error('INVALID_EXPORT_REQUEST');
  return { token, saveFirst };
}

async function listFiles(directory: string, io: WorkFileIo, prefix = ''): Promise<string[]> {
  const names = (await io.readdir(directory)).sort((a, b) => a.localeCompare(b));
  const files: string[] = [];
  for (const name of names) {
    const path = join(directory, name);
    const relativePath = prefix ? prefix + '/' + name : name;
    const info = await io.stat(path);
    if (info.directory) files.push(...(await listFiles(path, io, relativePath)));
    else if (info.file) files.push(relativePath);
  }
  return files;
}

/** 把目录内容打包成 ZIP；返回写入的字节数。测试也用它验证 UTF-8 文件名。 */
export async function zipDirectory(
  directory: string,
  output: string,
  io: WorkFileIo = realIo,
): Promise<number> {
  const names = await listFiles(directory, io);
  const archive = new ZipFile();
  const stream = archive.outputStream as Readable;
  archive.on('error', (err: Error) => stream.destroy(err));
  for (const name of names) archive.addFile(join(directory, ...name.split('/')), name);
  const writing = pipeline(stream, createWriteStream(output, { flags: 'wx' }));
  archive.end();
  await writing;
  return (await io.stat(output)).size;
}

/**
 * 导出服务。四个入口对应 work-preview / work-target / work-export / work-reveal 四个 IPC 动作。
 */
export class WorkOutputService {
  private readonly io: WorkFileIo;
  private readonly tokens = new Map<string, ExportToken>();
  private readonly tokenTtlMs: number;
  private lastReveal: string | null = null;

  constructor(private readonly deps: WorkOutputDeps) {
    this.io = deps.io ?? realIo;
    this.tokenTtlMs = deps.tokenTtlMs ?? DEFAULT_TOKEN_TTL_MS;
  }

  /** work-preview：只读预检，返回分级问题与未保存状态；不写盘。 */
  async preview(): Promise<WorkReport> {
    this.pruneTokens();
    const { issues } = await this.inspect();
    return { issues, dirty: this.deps.session.dirty() };
  }

  /**
   * work-target：native dialog 选择目标，完成目标预检并签发本次导出令牌。
   * 取消返回 null；目标非法时返回 error 级问题且不签发令牌。
   */
  async chooseTarget(payload: unknown): Promise<WorkReport | null> {
    this.pruneTokens();
    const format = readFormat(payload);
    const project = this.currentProject();
    const { work, issues } = await this.inspect();
    const chosen =
      format === 'directory'
        ? await this.deps.dialogs.pickExportDirectory()
        : await this.deps.dialogs.pickExportFile(safeExportName(project.name));
    if (!chosen) return null;
    const targetIssues: WorkIssue[] = [];
    let destination = '';
    try {
      const target = await this.resolveTarget(format, chosen, project.name);
      destination = target.destination;
      targetIssues.push(...target.issues);
    } catch (error) {
      targetIssues.push({ severity: 'error', message: messageOf(error) });
    }
    const all = [...issues, ...targetIssues];
    const blocked = all.some((issue) => issue.severity === 'error') || !work.book || !work.manifest;
    let token: string | undefined;
    if (!blocked) {
      const id = randomBytes(18).toString('hex');
      this.tokens.set(id, {
        projectRoot: this.deps.session.projectRoot,
        projectId: project.id,
        revision: project.revision,
        format,
        chosen,
        destination,
        issues: signature(all),
        createdAt: this.now().getTime(),
      });
      token = id;
    }
    return {
      issues: all,
      dirty: this.deps.session.dirty(),
      ...(token ? { token } : {}),
      ...(destination && !blocked ? { target: destination } : {}),
    };
  }

  /**
   * work-export：重检令牌、工程、素材与目标后落盘。
   * saveFirst 为真时先保存工程；保存失败绝不写任何导出文件。
   */
  async exportWork(payload: unknown): Promise<WorkResult> {
    const { token, saveFirst } = readExportPayload(payload);
    const record = this.tokens.get(token);
    if (!record) throw Error('导出确认已失效，请重新预检并确认');
    if (this.now().getTime() - record.createdAt > this.tokenTtlMs) {
      this.tokens.delete(token);
      throw Error('导出确认已过期，请重新预检并确认');
    }
    const project = this.currentProject();
    if (
      this.deps.session.projectRoot !== record.projectRoot ||
      project.id !== record.projectId ||
      project.revision !== record.revision
    ) {
      this.tokens.delete(token);
      throw Error('工程内容已变化，请重新预检并确认');
    }
    const { work, issues } = await this.inspect();
    if (!work.book || !work.manifest) {
      this.tokens.delete(token);
      throw Error('作品数据不完整，无法导出');
    }
    let target: { destination: string; issues: WorkIssue[] };
    try {
      target = await this.resolveTarget(record.format, record.chosen, project.name);
    } catch (error) {
      this.tokens.delete(token);
      throw Error('导出位置已不可用：' + messageOf(error));
    }
    if (
      target.destination !== record.destination ||
      signature([...issues, ...target.issues]) !== record.issues
    ) {
      this.tokens.delete(token);
      throw Error('导出前的检查结果已变化，请重新预检并确认');
    }
    const blocked = [...issues, ...target.issues].find((issue) => issue.severity === 'error');
    if (blocked) {
      this.tokens.delete(token);
      throw Error(blocked.message);
    }
    if (saveFirst) await this.deps.session.save();
    const stats = summarizeExportBook(work.book);
    const bytes = await this.writePackage(
      record.format,
      record.destination,
      work.book,
      work.manifest,
    );
    this.tokens.delete(token);
    this.lastReveal = record.format === 'zip' ? dirname(record.destination) : record.destination;
    return { path: record.destination, pages: stats.pages, assets: stats.assets, bytes };
  }

  /** work-reveal：只打开最近一次成功导出的所在目录。 */
  async revealLast(): Promise<void> {
    if (!this.lastReveal) throw Error('还没有成功导出的作品');
    await this.deps.reveal(this.lastReveal);
  }

  private now() {
    return this.deps.now?.() ?? new Date();
  }

  private currentProject(): Project {
    const project = this.deps.session.project;
    if (!project) throw Error('NO_PROJECT：请先打开工程');
    return project;
  }

  private pruneTokens() {
    const deadline = this.now().getTime() - this.tokenTtlMs;
    for (const [id, token] of this.tokens) if (token.createdAt < deadline) this.tokens.delete(id);
  }

  /** 数据预检 + 素材磁盘复核（缺失/不可读/不安全路径都是阻断项）。 */
  private async inspect(): Promise<{ work: ExportWork; issues: WorkIssue[] }> {
    const project = this.currentProject();
    const work = buildExportWork(project, this.deps.appVersion, this.now().toISOString());
    const issues: WorkIssue[] = [...work.issues];
    if (work.book) {
      const root = this.deps.session.projectRoot;
      for (const asset of work.book.assets) {
        const problem = await this.checkAsset(root, asset);
        if (problem) {
          const page = work.book.pages.find(
            (page) =>
              page.layers.some((layer) => layer.assetId === asset.id) ||
              page.audioClips.some((clip) => clip.assetId === asset.id) ||
              (page.backgroundStyle?.kind === 'image' && page.backgroundStyle.assetId === asset.id),
          );
          const label = project.assets.find((item) => item.id === asset.id)?.name ?? asset.id;
          const cue = work.book.audioCues?.find((item) => item.assetId === asset.id);
          issues.push({
            severity: 'error',
            assetId: asset.id,
            pageId: page?.id,
            message:
              (page
                ? '页面「' + page.name + '」的素材「' + label + '」：'
                : cue
                  ? '全局音频卡「' + cue.name + '」的素材「' + label + '」：'
                  : '') + problem,
          });
        }
      }
    }
    return { work, issues };
  }

  private async checkAsset(root: string, asset: ExportAsset) {
    let actual: string;
    try {
      actual = await checkedAssetPath(root, asset.path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return '素材文件「' + asset.path + '」缺失，无法导出';
      return '素材文件「' + asset.path + '」的路径不安全或无法定位，无法导出';
    }
    try {
      const info = await this.io.stat(actual);
      if (!info.file) return '素材文件「' + asset.path + '」不是普通文件，无法导出';
      if (!(await this.io.readable(actual)))
        return '素材文件「' + asset.path + '」不可读，无法导出';
    } catch {
      return '素材文件「' + asset.path + '」缺失或不可读，无法导出';
    }
    return null;
  }

  private async projectRootReal() {
    try {
      return await this.io.realpath(this.deps.session.projectRoot);
    } catch {
      throw Error('工程目录不存在或无法访问');
    }
  }

  /** 目标不得是工程目录、工程内部，也不得是工程目录的上级目录。 */
  private assertOutsideProject(label: string, path: string, root: string) {
    const target = resolve(path),
      project = resolve(root);
    if (samePath(target, project)) throw Error(label + '不能是工程目录本身，请选择其他位置');
    if (isWithin(project, target)) throw Error(label + '不能位于工程目录内部，请选择其他位置');
    if (isWithin(target, project)) throw Error(label + '不能是工程目录的上级目录，请选择其他位置');
  }

  /**
   * 解析并预检目标：返回确切目的地与目标级问题（提醒级不阻断）。
   * 目录非空时选择唯一子目录，绝不删除或覆盖其中既有文件。
   */
  private async resolveTarget(format: WorkFormat, chosen: string, projectName: string) {
    if (!isAbsolute(chosen)) throw Error('导出位置无效，请重新选择');
    const root = await this.projectRootReal();
    if (format === 'directory') {
      let directory: string;
      try {
        directory = await this.io.realpath(chosen);
      } catch {
        throw Error('导出目录不存在或无法访问，请重新选择');
      }
      const info = await this.io.stat(directory);
      if (!info.directory) throw Error('请选择一个文件夹作为导出位置');
      this.assertOutsideProject('导出目录', directory, root);
      if (!(await this.io.writableDirectory(directory)))
        throw Error('没有写入导出目录的权限，请选择其他位置');
      const entries = await this.io.readdir(directory);
      const parent = dirname(directory);
      if (!entries.length && !samePath(parent, directory)) {
        if (!(await this.io.writableDirectory(parent)))
          throw Error('无法在导出目录的上级目录创建临时文件，请选择其他位置');
        return { destination: directory, issues: [] as WorkIssue[] };
      }
      const subdirectory = await this.uniqueSubdirectory(directory, projectName);
      return {
        destination: join(directory, subdirectory),
        issues: [
          {
            severity: 'warning',
            message:
              '目标目录非空，将在其中新建子目录「' +
              subdirectory +
              '」作为实际导出位置，不会改动其中已有文件',
          },
        ] as WorkIssue[],
      };
    }

    const file = extname(chosen).toLowerCase() === '.zip' ? chosen : chosen + '.zip';
    const parent = dirname(resolve(file));
    let parentReal: string;
    try {
      parentReal = await this.io.realpath(parent);
    } catch {
      throw Error('导出位置不存在或无法访问，请重新选择');
    }
    const destination = join(parentReal, basename(file));
    this.assertOutsideProject('导出文件位置', destination, root);
    if (!(await this.io.writableDirectory(parentReal)))
      throw Error('没有写入导出位置的权限，请选择其他位置');
    const parentInfo = await this.io.stat(parentReal);
    if (!parentInfo.directory) throw Error('导出位置不是文件夹，请重新选择');
    if (await this.io.exists(destination)) {
      const actual = await this.io.realpath(destination);
      this.assertOutsideProject('导出文件位置', actual, root);
      if (!samePath(actual, destination))
        throw Error('保存位置是符号链接或快捷方式，请更换文件名，避免覆盖其他文件');
      const info = await this.io.stat(actual);
      if (info.directory) throw Error('该位置是文件夹，请选择保存文件名');
      return {
        destination,
        issues: [
          {
            severity: 'warning',
            message: '目标文件已存在，导出成功后将替换它；导出失败时原文件保持不变',
          },
        ] as WorkIssue[],
      };
    }
    return { destination, issues: [] as WorkIssue[] };
  }

  private async uniqueSubdirectory(directory: string, projectName: string) {
    const base = safeExportName(projectName);
    for (let index = 1; index < 1000; index++) {
      const name = index === 1 ? base : base + ' (' + index + ')';
      if (!(await this.io.exists(join(directory, name)))) return name;
    }
    throw Error('目标目录中同名子目录过多，请选择其他位置');
  }

  /** 组装并原子提交；返回导出内容字节数。 */
  private async writePackage(
    format: WorkFormat,
    destination: string,
    book: ExportBook,
    manifest: ExportManifest,
  ): Promise<number> {
    const parent = dirname(destination);
    if (!(await this.io.writableDirectory(parent)))
      throw Error('没有写入导出位置的权限，请选择其他位置');
    const stage = join(parent, '.ubfoldia-export-' + randomBytes(8).toString('hex'));
    try {
      await this.io.mkdir(stage);
      const bytes = await this.fillPackage(stage, book, manifest);
      await this.verifyPackage(stage, book, manifest);
      if (format === 'directory') {
        let removedEmpty = false;
        if (await this.io.exists(destination)) {
          const info = await this.io.stat(destination);
          if (!info.directory) throw Error('目标位置已被同名文件占用，请重新选择导出位置');
          if ((await this.io.readdir(destination)).length)
            throw Error('目标位置已被占用，请重新选择导出位置');
          try {
            await this.io.removeEmptyDirectory(destination);
            removedEmpty = true;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
        }
        try {
          await this.io.rename(stage, destination);
        } catch (error) {
          if (removedEmpty && !(await this.io.exists(destination)))
            await this.io.mkdir(destination);
          throw error;
        }
        return bytes;
      }

      const temporary = join(
        parent,
        '.' + basename(destination) + '.' + randomBytes(6).toString('hex') + '.tmp',
      );
      try {
        if (await this.io.exists(destination)) {
          const info = await this.io.stat(destination);
          if (!info.file) throw Error('该位置是文件夹，请选择保存文件名');
        }
        const archiveBytes = await zipDirectory(stage, temporary, this.io);
        // Keep the existing file available until the completed archive replaces it.
        await this.io.rename(temporary, destination);
        return archiveBytes;
      } finally {
        await this.io.remove(temporary).catch(() => {});
      }
    } finally {
      await this.io.remove(stage).catch(() => {});
    }
  }

  /** 写入播放外壳、两份 JSON、book-data.js 与被引用素材；返回内容总字节数。 */
  private async fillPackage(stage: string, book: ExportBook, manifest: ExportManifest) {
    let bytes = 0;
    for (const name of TEMPLATE_FILES) {
      const source = join(this.deps.playerDir, name);
      let sourceInfo: { size: number };
      try {
        const info = await this.io.stat(source);
        if (!info.file) throw Error('模板不是文件');
        sourceInfo = info;
      } catch {
        throw Error('缺少播放器模板文件「' + name + '」，请先构建播放器后再导出');
      }
      const target = join(stage, name);
      await this.io.copyFile(source, target);
      const info = await this.io.stat(target);
      if (!info.file || info.size !== sourceInfo.size)
        throw Error('播放器模板「' + name + '」复制不完整');
      bytes += info.size;
    }
    const data = JSON.stringify(book);
    const bookText = data + '\n';
    const bookDataText = 'window.UBFOLDIA_BOOK = ' + data + ';\n';
    const manifestText = JSON.stringify(manifest, null, 2) + '\n';
    await this.io.writeFile(join(stage, BOOK_FILE), bookText);
    await this.io.writeFile(join(stage, DATA_FILE), bookDataText);
    await this.io.writeFile(join(stage, MANIFEST_FILE), manifestText);
    bytes +=
      Buffer.byteLength(bookText) +
      Buffer.byteLength(bookDataText) +
      Buffer.byteLength(manifestText);

    if (book.assets.length) {
      await this.io.mkdir(join(stage, 'assets'));
      const root = this.deps.session.projectRoot;
      const copied = new Set<string>();
      for (const asset of book.assets) {
        if (copied.has(asset.path)) continue;
        copied.add(asset.path);
        const problem = validateAssetPath(asset.path);
        if (problem) throw Error(problem);
        let source: string;
        try {
          source = await checkedAssetPath(root, asset.path);
        } catch {
          throw Error('素材文件「' + asset.path + '」的路径不安全或无法定位，导出已中止');
        }
        const target = join(stage, ...asset.path.split('/'));
        await this.io.copyFile(source, target);
        const [sourceInfo, targetInfo] = await Promise.all([
          this.io.stat(source),
          this.io.stat(target),
        ]);
        if (!targetInfo.file || targetInfo.size !== sourceInfo.size)
          throw Error('素材文件「' + asset.path + '」复制不完整，导出已中止');
        bytes += targetInfo.size;
      }
    }
    return bytes;
  }

  /** 落盘后自检：外壳/JSON 齐全同源、素材完整、无本机绝对路径与编辑器地址。 */
  private async verifyPackage(stage: string, book: ExportBook, manifest: ExportManifest) {
    for (const name of TEMPLATE_FILES) {
      const info = await this.io.stat(join(stage, name));
      if (!info.file || info.size === 0) throw Error('导出缺少「' + name + '」');
    }
    const data = JSON.stringify(book);
    if ((await this.io.readText(join(stage, BOOK_FILE))) !== data + '\n')
      throw Error('导出的 book.json 与运行数据不一致');
    if (
      (await this.io.readText(join(stage, DATA_FILE))) !==
      'window.UBFOLDIA_BOOK = ' + data + ';\n'
    )
      throw Error('导出的 book-data.js 与运行数据不一致');
    const written = JSON.parse(
      await this.io.readText(join(stage, MANIFEST_FILE)),
    ) as ExportManifest;
    if (written.formatVersion !== manifest.formatVersion || written.workId !== manifest.workId)
      throw Error('导出的 manifest.json 与运行包不一致');

    const names = new Set(book.assets.map((asset) => asset.path.slice('assets/'.length)));
    if (book.assets.length) {
      const onDisk = (await this.io.readdir(join(stage, 'assets'))).sort((a, b) =>
        a.localeCompare(b),
      );
      if (onDisk.length !== names.size || onDisk.some((name) => !names.has(name)))
        throw Error('导出素材与 book.json 引用不一致');
      for (const asset of book.assets) {
        const target = join(stage, ...asset.path.split('/'));
        const info = await this.io.stat(target);
        if (!info.file || info.size === 0) throw Error('导出素材「' + asset.path + '」缺失');
      }
    }

    const root = resolve(this.deps.session.projectRoot);
    for (const name of [BOOK_FILE, DATA_FILE, MANIFEST_FILE, 'index.html']) {
      const text = await this.io.readText(join(stage, name));
      if (text.includes('book-asset:')) throw Error('导出内容仍包含编辑器素材地址');
      if (root.length > 3 && (text.includes(root) || text.includes(root.replaceAll('\\', '/'))))
        throw Error('导出内容泄露了本机工程路径');
    }
  }
}

function validateAssetPath(path: string) {
  if (!ASSET_PATH.test(path)) return '素材路径「' + path + '」不符合安全格式，导出已中止';
  return '';
}
