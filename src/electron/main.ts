import {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  protocol,
  net as electronNet,
  MessageChannelMain,
  shell,
} from 'electron';
import { join, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import type { LeaveResult } from '../shared/leave';
import { ProjectSession } from './session';
import { SerialQueue } from './queue';
import { AssetService } from './assets';
import { BinaryMediaDecoder } from './media-decoder';
import { FlushCoordinator } from './flush';
import { LeaveCoordinator, isTrustedSender } from './leave';
import { RecentProjectsService } from './recent-store';
import { AgentService } from './agent';
import { StudioRouter } from './router';
import { registerStudioIpc } from './ipc';
import { WorkOutputService } from './work-output';
import { ExternalWatchService } from './external-watch';
import { StudioDirtyState, StudioSaveCoordinator } from './studio-dirty';
import { agentPipePath, startAgentTransport, writeAgentEndpoint } from './agent-server';
import { migrateLegacyUserData } from './migration';
import type { ImportProgress, State } from '../shared/studio';

if (process.env.STUDIO_USER_DATA) {
  if (!isAbsolute(process.env.STUDIO_USER_DATA)) throw Error('STUDIO_USER_DATA 必须是绝对路径');
  mkdirSync(process.env.STUDIO_USER_DATA, { recursive: true });
  app.setPath('userData', process.env.STUDIO_USER_DATA);
}
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'book-asset',
    // corsEnabled 让渲染端 <img crossOrigin="anonymous"> 拿到未污染画布，
    // 素材处理的发布/抠图/吸管才能读取像素（见 canvas handoff 的阻塞风险）。
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

let win: BrowserWindow, decoder: BrowserWindow;

if (!app.requestSingleInstanceLock()) app.quit();
else {
  const pendingProjects: string[] = [];
  let openRequestedProject: ((path: string) => Promise<void>) | undefined;
  app.on('second-instance', (_, argv, cwd) => {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    const argument = argv.find((value) => value.startsWith('--project='));
    if (argument?.slice(10)) {
      const path = resolve(cwd, argument.slice(10));
      if (openRequestedProject) void openRequestedProject(path);
      else pendingProjects.push(path);
    }
  });
  app
    .whenReady()
    .then(async () => {
      // The rename to Ubfoldia changed the userData folder; carry the recent list over once.
      const appData = process.env.STUDIO_APP_DATA || app.getPath('appData');
      const migrated = migrateLegacyUserData(appData, app.getPath('userData'));
      if (migrated.length) console.log('迁移旧用户数据：' + migrated.join('、'));
      decoder = new BrowserWindow({
        show: false,
        webPreferences: {
          preload: join(__dirname, 'decoder-preload.cjs'),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      decoder.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      decoder.webContents.on('will-navigate', (event) => event.preventDefault());
      await decoder.loadURL('data:text/html,<title>Media decoder</title>');
      const decoderChannel = new MessageChannelMain();
      const mediaDecoder = new BinaryMediaDecoder({
        send: (request) => decoderChannel.port1.postMessage(request),
        isAvailable: () =>
          !!decoder && !decoder.isDestroyed() && !decoder.webContents.isDestroyed(),
      });
      decoderChannel.port1.on('message', (event) => mediaDecoder.handleMessage(event.data));
      decoderChannel.port1.on('close', () => mediaDecoder.failAll('媒体解码通道已关闭'));
      decoder.webContents.on('render-process-gone', () =>
        mediaDecoder.failAll('媒体解码进程意外退出'),
      );
      decoder.on('closed', () => mediaDecoder.failAll('媒体解码窗口已关闭'));
      decoderChannel.port1.start();
      decoder.webContents.postMessage('decoder-port', null, [decoderChannel.port2]);

      win = new BrowserWindow({
        width: 1440,
        height: 960,
        minWidth: 1000,
        minHeight: 700,
        title: '未视之视 · 交互叙事工作台',
        icon: join(
          __dirname,
          '../dist/brand',
          process.platform === 'win32' ? 'ubfoldia.ico' : 'ubfoldia.png',
        ),
        backgroundColor: '#0d0f0e',
        // Windows draws the native caption buttons as an overlay while the
        // renderer supplies the rest of the title bar. Other platforms keep
        // the system frame untouched.
        ...(process.platform === 'win32'
          ? {
              titleBarStyle: 'hidden' as const,
              titleBarOverlay: {
                color: '#0d0f0e',
                symbolColor: '#c5d0c0',
                height: 32,
              },
            }
          : {}),
        webPreferences: {
          preload: join(__dirname, 'preload.cjs'),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      win.on('closed', () => app.quit());
      win.removeMenu();
      win.webContents.setWindowOpenHandler(({ url, frameName }) => {
        if (url !== 'about:blank' || frameName !== 'ubfoldia-page-timeline')
          return { action: 'deny' };
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            title: '页内时间线 · 未视之视',
            autoHideMenuBar: true,
            minWidth: 480,
            minHeight: 180,
            webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
          },
        };
      });
      win.webContents.on('did-create-window', (child) => {
        child.removeMenu();
        child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        child.webContents.on('will-navigate', (event) => event.preventDefault());
      });
      win.webContents.on('will-navigate', (e) => e.preventDefault());

      const session = new ProjectSession();
      const queue = new SerialQueue();
      const recent = new RecentProjectsService(() => app.getPath('userData'));
      const assets = new AssetService({ session, decoder: mediaDecoder });
      const flusher = new FlushCoordinator({
        isAvailable: () => !!win && !win.isDestroyed() && !win.webContents.isDestroyed(),
        send: (id) => win.webContents.send('flush-editor', id),
      });
      const studioDirty = new StudioDirtyState();
      const studioSaver = new StudioSaveCoordinator({
        isAvailable: () => !!win && !win.isDestroyed() && !win.webContents.isDestroyed(),
        send: (id) => win.webContents.send('studio-save-request', id),
      });

      const sendLeaveResult = (result: LeaveResult) => {
        if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
        try {
          win.webContents.send('leave-result', result);
        } catch {
          // The window can disappear between the guard and the send.
        }
      };
      const leave = new LeaveCoordinator({
        session,
        sendRequest: (prompt) => {
          if (!win || win.isDestroyed() || win.webContents.isDestroyed())
            throw Error('窗口不可用，无法确认未保存修改');
          win.webContents.send('leave-request', prompt);
        },
        sendResult: sendLeaveResult,
        studioDirty: () => studioDirty.dirty,
        // 先让渲染端把当前处理稿（含蒙版/补色）落盘，再保存工程。
        saveStudio: async () => {
          await studioSaver.flush();
          studioDirty.reset();
        },
      });

      const sendImportProgress = (progress: ImportProgress) => {
        if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
        try {
          win.webContents.send('import-progress', progress);
        } catch {
          // The window can disappear while an import is still finishing.
        }
      };

      // Every delivered snapshot gets a monotonic sequence. Renderers use it
      // to ignore a slow response that resolves after a newer Agent push.
      let stateSequence = 0;
      async function publish(options: { broadcast?: boolean; refreshMedia?: boolean } = {}) {
        const snapshot: State = {
          ...(await session.state(options.refreshMedia ?? false)),
          sequence: ++stateSequence,
        };
        if (
          options.broadcast !== false &&
          win &&
          !win.isDestroyed() &&
          !win.webContents.isDestroyed()
        )
          win.webContents.send('state', snapshot);
        return snapshot;
      }

      const externalWatch = new ExternalWatchService({
        session,
        queue,
        decoder: mediaDecoder,
        publish,
        openPath: (path) => shell.openPath(path),
      });
      const agent = new AgentService({ session, assets, publish });
      const pick = async (options: Electron.OpenDialogOptions) => {
        const result = await dialog.showOpenDialog(win, options);
        return result.canceled ? null : result.filePaths;
      };
      // 导出目标只来自 native dialog；渲染进程只能提交令牌与保存选项。
      const work = new WorkOutputService({
        session,
        appVersion: app.getVersion(),
        playerDir: join(__dirname, '../dist/player'),
        dialogs: {
          pickExportDirectory: async () =>
            (
              await pick({
                title: '选择作品导出位置',
                properties: ['openDirectory', 'createDirectory'],
              })
            )?.[0] ?? null,
          pickExportFile: async (suggestedName) => {
            const result = await dialog.showSaveDialog(win, {
              title: '导出网页压缩包',
              defaultPath: join(app.getPath('documents'), suggestedName + '.zip'),
              filters: [{ name: '网页压缩包', extensions: ['zip'] }],
            });
            return result.canceled ? null : result.filePath || null;
          },
        },
        reveal: async (directory) => {
          const error = await shell.openPath(directory);
          if (error) throw Error('无法打开所在文件夹：' + error);
        },
      });
      const router = new StudioRouter({
        session,
        recent,
        assets,
        agent,
        leave,
        work,
        publish,
        progress: sendImportProgress,
        externalWatch,
        studioDirty,
        dialogs: {
          pickNewProjectDirectory: async () =>
            (
              await pick({
                title: '选择空文件夹作为工程位置',
                properties: ['openDirectory', 'createDirectory'],
              })
            )?.[0] ?? null,
          pickProjectFile: async () =>
            (
              await pick({
                title: '打开工程',
                filters: [{ name: '绘本工程', extensions: ['json'] }],
                properties: ['openFile'],
              })
            )?.[0] ?? null,
          pickImportFiles: async () =>
            pick({
              title: '导入素材',
              properties: ['openFile', 'multiSelections'],
              filters: [
                {
                  name: '图片和音频',
                  extensions: ['png', 'jpg', 'jpeg', 'webp', 'mp3', 'wav', 'm4a'],
                },
                { name: '所有文件', extensions: ['*'] },
              ],
            }),
          pickImportDirectory: async () =>
            (
              await pick({
                title: '导入素材文件夹',
                properties: ['openDirectory'],
              })
            )?.[0] ?? null,
          pickApprovedDirectory: async () =>
            (
              await pick({
                title: '允许外部 Agent 从此文件夹导入素材',
                properties: ['openDirectory'],
              })
            )?.[0] ?? null,
        },
      });

      protocol.handle('book-asset', async (request) => {
        const u = new URL(request.url),
          path = await session.mediaPath(u.hostname + u.pathname);
        const allow = { 'Access-Control-Allow-Origin': '*' };
        if (!path) return new Response('missing', { status: 404, headers: allow });
        const response = await electronNet.fetch(pathToFileURL(path).href);
        // 渲染端画布以 crossOrigin='anonymous' 取图；没有 ACAO 会污染画布，
        // 使发布 PNG / 魔棒 / 吸管无法读取像素。
        const headers = new Headers(response.headers);
        for (const [name, value] of Object.entries(allow)) headers.set(name, value);
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      });

      const trusted = (event: { sender: unknown; senderFrame: unknown }) =>
        !!win &&
        !win.isDestroyed() &&
        !win.webContents.isDestroyed() &&
        isTrustedSender(
          event.sender,
          event.senderFrame,
          win.webContents,
          win.webContents.mainFrame,
        );
      const rendererGone = () => {
        leave.markRendererGone();
        flusher.cancelAll('窗口不可用，未执行保存或关闭');
        studioSaver.cancelAll('窗口不可用，未保存素材处理稿');
        studioDirty.reset();
        externalWatch.stopAll();
      };
      win.webContents.on('render-process-gone', rendererGone);
      win.webContents.on('destroyed', rendererGone);

      ipcMain.on('titlebar-theme', (event, theme: unknown) => {
        if (!trusted(event) || !theme || typeof theme !== 'object') return;
        const candidate = theme as Record<string, unknown>;
        const backgroundColor = candidate.backgroundColor;
        const overlayColor = candidate.overlayColor;
        const symbolColor = candidate.symbolColor;
        const colorPattern = /^#[0-9a-f]{6}$/i;
        if (
          typeof backgroundColor !== 'string' ||
          typeof overlayColor !== 'string' ||
          typeof symbolColor !== 'string' ||
          !colorPattern.test(backgroundColor) ||
          !colorPattern.test(overlayColor) ||
          !colorPattern.test(symbolColor)
        )
          return;
        if (process.platform !== 'win32' || !win || win.isDestroyed()) return;
        try {
          win.setBackgroundColor(backgroundColor);
          win.setTitleBarOverlay({ color: overlayColor, symbolColor, height: 32 });
        } catch {
          // Theme switching must never take down the window.
        }
      });

      registerStudioIpc({
        ipcMain,
        trusted,
        queue,
        flusher,
        leave,
        router,
        studioDirty,
        studioSaver,
        studioSavePending: () => studioSaver.pending > 0,
      });

      let closing = false;
      let closePending = false;
      win.on('close', (e) => {
        if (closing) return;
        e.preventDefault();
        if (closePending || leave.open) return;
        closePending = true;
        flusher
          .flush()
          .then(() =>
            queue.run(async () => {
              if (await leave.mayLeave('close')) {
                closing = true;
                win.close();
              }
            }),
          )
          .catch((e) => dialog.showErrorBox('无法关闭工程', String(e)))
          .finally(() => {
            closePending = false;
          });
      });

      const initial = process.argv.find((x) => x.startsWith('--project='));
      if (initial) await router.openProjectAt(initial.slice(10));
      await win.loadFile(join(__dirname, '../dist/index.html'));
      await publish();
      openRequestedProject = async (path) => {
        try {
          await flusher.flush();
          await queue.run(async () => {
            if (session.projectRoot && resolve(session.projectRoot) === path) return;
            if (!(await leave.mayLeave('open'))) return;
            await router.openProjectAt(path);
            await publish();
          });
        } catch (error) {
          dialog.showErrorBox('无法打开工程', String(error));
        }
      };
      for (const path of pendingProjects.splice(0)) await openRequestedProject(path);

      const pipe = agentPipePath(process.platform, process.pid, app.getPath('temp')),
        token = randomBytes(32).toString('hex');
      const server = startAgentTransport({
        pipe,
        token,
        flush: () => flusher.flush(),
        queue,
        call: (name, args) => agent.call(name, args),
      });
      server.listen(pipe, () => {
        void writeAgentEndpoint(app.getPath('userData'), { pipe, token }).catch((e) =>
          dialog.showErrorBox('Agent 通道不可用', String(e)),
        );
      });
      server.on('error', (e) => console.error('Agent bridge:', e));
      app.on('before-quit', () => {
        server.close();
        externalWatch.stopAll();
        decoderChannel.port1.close();
        if (decoder && !decoder.isDestroyed()) decoder.destroy();
      });
    })
    .catch((e) => {
      dialog.showErrorBox('启动失败', String(e));
      app.quit();
    });
  app.on('window-all-closed', () => app.quit());
}
