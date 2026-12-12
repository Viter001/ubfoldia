# 开发、测试与打包指南

本指南面向本地开发者与开源贡献者，覆盖环境准备、构建流水线、单元测试、Electron 桌面专项验收、Windows 环境注意事项以及便携包打包流程。

---

## 1. 环境要求与快速启动

- **Node.js**：`24.x`（依赖版本以根目录 `package-lock.json` 为准）
- **包管理器**：`npm`（项目使用 ESM `"type": "module"`）

```powershell
npm ci
npm run build
npm start
```

### 构建流水线（`npm run build`）

`scripts/build-app.mjs` 依次执行以下 4 个阶段，任一阶段失败即中断：

1. `tsc --noEmit`：全仓 TypeScript 类型检查；
2. `vite build`：构建编辑器渲染进程前端产物至 `dist/`；
3. `node scripts/build-reader.mjs`：构建独立离线网页播放器运行时产物；
4. `node scripts/build.mjs`：通过 `esbuild` 打包 Electron 主进程（`dist-electron/main.cjs`）、预加载脚本与 MCP Bridge（`dist-electron/bridge.mjs`）。

---

## 2. 本地质量门禁与单元测试

提交或发起 Pull Request 前，请确保本地通过以下全部检查：

| 命令 | 作用 |
| --- | --- |
| `npm run format:check` | Prettier 格式校验（覆盖 `src`、`tests`、`scripts`） |
| `node scripts/check-project.mjs` | 按 Git 跟踪清单检查公开 Markdown 的普通相对链接和标题锚点，检查核心层导入方向与预览共享播放器入口。新增文件先加入 Git 索引 |
| `npm run typecheck` | TypeScript 静态类型检查（`tsc --noEmit`） |
| `npm run lint` | ESLint 检查 `src/`（0 错误要求） |
| `npm test` | 本地运行单元测试，参数透传给 `scripts/test-unit.mjs`。Windows CI 无参数时执行下面的完整 Windows 检查 |
| `npm run test:unit` | 仅运行单元测试，包括在 CI 环境下 |
| `npm run test:windows` | 依次执行 4 并发单测、构建、真实 Electron 冒烟、六工具集成和素材处理专项。使用临时工程，不更新试用目录 |
| `npm run test:sandbox` | 沙箱隔离模式运行全量单元测试（`scripts/test-sandbox.mjs`） |
| `npm run build` | 完整生产构建 |

> **高核数机器并发提示**：在多核 CPU 上以默认全线程跑 `npm test` 时，像素魔棒基准测试可能受 CPU 竞争影响出现耗时抖动；如遇此类抖动，可使用 `npm test -- --test-concurrency=4` 稳定复现校验。

---

## 3. Electron 桌面端验证与专项验收

在完成 `npm run build` 后，可运行以下真实 Electron 自动化验收（由 Playwright 驱动）：

| 命令 | 覆盖范围 |
| --- | --- |
| `npm run test:electron` | 基础冒烟（`scripts/smoke.mjs`）：真实窗口编辑、分支循环与阅读预览 |
| `npm run test:integration` | 端到端集成（`scripts/integration.mjs`）：六种媒体样本导入解码、MCP 协议、修订冲突、撤销与快照验证 |
| `npm run test:acceptance -- --list` | 列出 `scripts/*-acceptance.mjs` 全部桌面专项名称 |
| `npm run test:acceptance -- <名称>` | 按名称运行单项桌面专项（例如 `theme`、`shortcuts`、`page-canvas`、`page-mixer`、`page-presentation`、`work-export`） |
| `npm run test:acceptance -- all` | 顺序执行全部桌面专项验收 |
| `npm run test:agent` | 调用本机已登录的真实外部 Codex CLI 操作临时工程（**会消耗模型额度**，不作为常规离线单测） |

`package.json` 中还提供了一组常用快捷别名（如 `test:edge-colors`、`test:flow-columns`、`test:ribbon-window`、`test:topbar-preview`、`test:themes`、`test:workspace-layout`、`test:workspace-presets`、`test:panel-menus`、`test:effects`、`test:page-panels`），本质上均指向对应的 `scripts/*-acceptance.mjs`。

---

## 4. Windows 低完整性目录运行说明

如果源码仓库位于带有 Windows **Low Mandatory Level（低完整性标签）** 的受隔离目录，直接启动 `node_modules/electron/dist/electron.exe` 或打包目录内的 `ffmpeg-static` 二进制可能因沙箱初始化失败而退出（如 `0x80000003` 或 `0xC0000142`）。

**正确做法（无需修改工作区 ACL、无需 `--no-sandbox`）**：通过环境变量指向位于普通应用目录（Medium 完整性）的运行时副本：

```powershell
# 指向普通目录中解压好的 Electron 运行时（供 smoke / acceptance / integration 使用）
$env:STUDIO_ELECTRON_RUNTIME = 'E:\Test\Ubfoldia-electron-45.1.0\electron.exe'

# 或直接指向已解压的便携版 Ubfoldia.exe（供 smoke / integration 验证成品包）
$env:STUDIO_EXECUTABLE = 'E:\Test\Ubfoldia\Ubfoldia.exe'

# 仅在运行 test:integration 生成测试音视频且工作区受低完整性隔离时，指定普通目录的 ffmpeg.exe 副本
$env:STUDIO_FFMPEG = 'C:\Temp\ffmpeg.exe'

# 可选：隔离测试时的应用数据目录（必须是绝对路径，避免污染本机最近工程与设置）
$env:STUDIO_USER_DATA = 'C:\Temp\ubfoldia-userdata'
```

---

## 5. Windows 便携打包与本地部署

执行以下命令会先构建生产包，再使用 `@electron/packager` 打出免安装目录及便携压缩包：

```powershell
npm run package
```

打包脚本（`scripts/package.mjs`）会自动完成：

1. 将应用、`dist/`、`dist-electron/`、`examples/`（排除纯流程复刻示例的本地源素材）打包为 `release/Ubfoldia-win32-x64/`；
2. 在便携目录生成 `使用说明.md`、`产品版本状态.md`、`Agent接入说明.md` 与 `打开示例.cmd`，附带 `docs/guide/` 四份手册和许可文件。`构建信息.json` 与包内 `resources/app/dist-electron/build-info.json` 一致。
3. 使用 PowerShell `Compress-Archive` 生成 `release/ubfoldia-<version>-win32-x64.zip`（ZIP 不携带源工作区的低完整性标签）；
4. 在 Windows 上如存在目标试用父目录，默认自动安全解压覆盖至本地试用目录；可通过环境变量控制部署行为：
   - `STUDIO_SKIP_TEST_DEPLOY=1` 仅产出 ZIP，跳过自动部署。推荐先使用此模式，在普通目录解压并校验 EXE、同包 bridge、帮助链接和构建信息。更新固定入口前备份整个旧目录，特别是已编辑的示例工程。
   - `STUDIO_TEST_DIR=<绝对路径>`：覆盖默认本地部署目录。

---

## 6. 开发与架构红线

- **保持 `src/core/` 纯净**：严禁在 `src/core/` 中导入 `electron`、`node:fs` 或浏览器 DOM，以保证编辑器、桌面预览、离线网页与 Node 单测四端共用同一内核。
- **单一 CSS 入口约定**：供 `src/core/` 或单元测试间接加载的组件文件不要直接 `import './xxx.css'`（Node 原生测试加载器不支持 `.css` 扩展名），样式统一在 `src/ui/main.tsx` 或仅渲染端入口引入。
- **不破坏旧工程与旧布局**：数据变更严格在 `schemaVersion: 1` 内可选扩展；面板 ID 变更必须在 `src/ui/workspaceLayout.ts` 保留兼容别名与一次性迁移。
- **对外文档规范**：`README.md`、`docs/guide/`、`docs/architecture.md` 等对外公开文档统一使用未视之视自身的功能术语，不混用第三方商业软件简称。
- **禁止提交私有管理台账与运行产物**：`.agent/`、`release/`、`dist/`、`dist-electron/` 及本地协作记录已在 `.gitignore` 中忽略；请勿强制 `git add -f`。
