# 未视之视（Ubfoldia）功能与系统架构

本文档说明 **Ubfoldia（未视之视 · 交互叙事工作台，v0.3.0）** 的整体功能分层、四大创作工作区职责边界、进程与数据流拓扑，以及关键架构不变量。设计细节见 `docs/design/` 下各专题设计稿，当前版本边界见 [产品版本状态](product-status.md)。

---

## 1. 六层功能架构总览

Ubfoldia 采用「**壳层与工作区解耦、纯前端领域内核复用、主进程单轨状态管理、双端一致交付**」的分层架构：

```mermaid
flowchart TB
  subgraph L1["L1 · 接入与工作台壳层 (src/ui)"]
    RIBBON["38px 单行顶栏 / 欢迎页 / 分体预览入口"]
    HFRAME["H 型面板框架 / LabSplit 拆格 / 工作区预设 / 独立拆窗时间线"]
    UX["8 套外观主题 / 全局快捷键路由与按键反查"]
  end

  subgraph L2["L2 · 四大核心创作工作区 (src/ui)"]
    FLOW["1. 流程编排 (flow) — React Flow 层级列 · 四向语义连线 · 批量属性 · 跨页音频视图"]
    STUDIO["2. 素材处理 (studio) — 12 像素工具 · 蒙版抠图 · 发布/更新成品 PNG · 外部修图往返"]
    PAGE["3. 页面编辑 (page) — 舞台监视器画布 · 标尺网格 · 活文字与艺术字 · 钢笔/形状轨道 · 独立工具面板 · 统一图层与排版 · 融合时间线 · 效果控件/曲线 · 竖向音轨混合器(+15dB) · 页面与转场模板库 · 页内切页"]
    INTERACT["4. 交互设计 (interaction) — 书级隐藏数值 · 九宫格阅读框与逐字对白 · 热区/可点图层 · 4 类方块逻辑图与一步直绑"]
  end

  subgraph L3["L3 · 跨工作区共用业务支撑 (src/ui & src/shared)"]
    ASSETS["嵌套素材库 / 跨工程检索 / 引用保护与未引用清理"]
    REUSE["跨区复用件：PsLayersList / TransitionPresetPicker / ScrubInput / 波形与试听"]
    SYNC["共享 usePagePlayback 时钟 / sequence 去重广播 / 双脏态离开拦截"]
  end

  subgraph L4["L4 · 纯前端核心领域内核 (src/core · 零 Electron 依赖)"]
    CMD["CommandService 与 schemaVersion=1 工程模型 (校验 / 撤销重做 / 幂等回执)"]
    MOTION["时间线 / 空间贝塞尔运动 / 一键进出场预设 / 曲线采样与跨轨剪贴板"]
    GEO["画布几何锚点 / 标尺网格吸附 / 点与框文字排版 / 页面与转场契约"]
    ENGINE["确定性交互解释器 / 对白状态机 / 音频效果包络 / 可达页导出模型"]
  end

  subgraph L5["L5 · 播放渲染与作品交付层 (src/player)"]
    PLAY["Playback + Scene + 9 种入页转场 + LiveText + Dialogue + 预览数值调试器"]
    AUDIO["Web Audio 混音引擎 (+15 dB + 软限幅 / file:// 0 dB 平滑回退)"]
    READER["独立离线读者网页 (index.html + reader.tsx · 目录 / ZIP)"]
  end

  subgraph L6["L6 · 桌面宿主、存储与外部集成层 (src/electron)"]
    IPC["白名单 Preload IPC / FlushCoordinator / SerialQueue / LeaveCoordinator"]
    STORE["ProjectSession / project.json + assets/ + studio/ / book-asset:// 协议"]
    DECODER["离屏沙箱媒体解码器 (MessageChannelMain)"]
    EXPORT["WorkOutputService (预检 / 可达媒体白名单拷贝 / yazl ZIP)"]
    MCP["外部 Agent MCP 桥接 (bridge.ts + Named Pipe + 6 个幂等工具)"]
  end

  L1 --> L2
  L2 --> L3
  L2 --> L4
  L3 --> L4
  L4 --> L5
  L2 <-->|"IPC + sequence 状态广播"| IPC
  IPC --> STORE
  IPC --> DECODER
  STORE --> CMD
  MCP -->|"共用 CommandService 与撤销栈"| CMD
  STORE --> EXPORT
  L5 --> READER
  EXPORT --> READER
```

---

## 2. 四大创作工作区职责边界

| 工作区 | 模式 ID | 核心定位 | 关键能力 | 明确边界 |
| --- | --- | --- | --- | --- |
| **流程编排** | `flow` | 宏观叙事拓扑与跨页音频调度 | React Flow 等距层级列、四向语义连线、出入口条件门禁、批量改背景/转场、音频视图（跨页 BGM/环境音/停止卡） | 节点布局与小地图仅影响编排视图，不改变读者出口目标或播放语义 |
| **素材处理** | `studio` | 像素级静态加工与抠图工坊 | 固定三栏布局、12 种像素/选区/蒙版/补色/静态文字工具、复用 `PsLayersList`、发布 PNG 与「更新已链接成品」、外部软件往返监听 | 静态修图严格归属本区；`studio/` 工程稿随工程保存，但不打入对外读者导出包 |
| **页面编辑** | `page` | 单页动态演出、静态排版与混音主舞台（全站 H 框架标杆） | 舞台监视器画布（8 向直操/旋转/锚点/原地裁剪/标尺参考线网格/活文字与艺术字/钢笔与形状运动轨道）、独立可停靠快捷工具面板、统一图层面板与排版、融合时间线（对象轨/进出场标段/全局与本地音轨/独立拆窗）、双栏效果控件与贝塞尔曲线编辑器、竖向音轨混合器（`-∞ ～ +15 dB`）、合并右栏「页面与转场」模板库、页内切页 | 钢笔/形状仅绘制动画运动轨道，不做静态绘形；标尺/参考线/网格/阅读框参考/轨迹手柄仅限编辑态，绝不进入预览或导出成品 |
| **交互设计** | `interaction` | 数值、对白与事件分支编排 | 书级隐藏数值（数字/布尔/枚举）、阅读框皮肤（九宫格贴图）与逐字对白节拍、画布矩形/多边形热区与可点图层、React Flow 4 类方块逻辑图（事件→条件→动作→跳转）与一步直绑 | 由纯前端确定性解释器执行，不运行任意用户脚本，桌面预览与离线网页一致 |

---

## 3. 进程隔离与核心数据流拓扑

Ubfoldia 在运行时严格隔离渲染进程、主进程、离屏媒体解码窗口与外部 Agent 桥接通道：

```mermaid
flowchart LR
  subgraph RENDERER["Electron 渲染进程 (Sandbox · contextIsolation)"]
    UI["四大工作区 + H 框架 + 拆窗时间线 (src/ui)"]
    CORE_RT["共享纯前端内核与播放器 (src/core + src/player)"]
  end

  subgraph MAIN["Electron 主进程 (单实例锁 · 唯一权威状态)"]
    IPC_GW["Preload 白名单 IPC + FlushCoordinator + SerialQueue"]
    SESSION["ProjectSession + CommandService + AssetService + ExternalWatch"]
    AGENT_SVC["AgentService + Named Pipe + BoundedReceiptStore"]
  end

  subgraph LOCAL["本地存储 / 沙箱解码 / 打包"]
    DECODER_WIN["离屏沙箱媒体解码窗口 (MessageChannelMain)"]
    DISK["本地便携工程目录 (project.json · assets/ · studio/)"]
    PACKER["WorkOutputService (export-work + yazl)"]
  end

  subgraph EXT["外部生态与读者端"]
    MCP_HOST["外部 MCP 宿主 (Claude / Codex / DSH 等) + bridge.ts"]
    OFFLINE["独立离线读者网页 (index.html / 静态站点)"]
  end

  UI -->|"直调采样与预览渲染"| CORE_RT
  UI <-->|"window.studio IPC & sequence 广播"| IPC_GW
  IPC_GW --> SESSION
  SESSION -.->|"共享模型与命令校验"| CORE_RT
  IPC_GW <-->|"二进制媒体元数据解码"| DECODER_WIN
  SESSION <-->|"原子保存 / 处理稿 / 素材副本"| DISK
  DISK -.->|"book-asset:// (CORS)"| UI
  MCP_HOST <-->|"stdio / Named Pipe (6 工具)"| AGENT_SVC
  AGENT_SVC -->|"expectedRevision + 幂等回执"| SESSION
  SESSION -->|"预检 + 可达页白名单"| PACKER
  CORE_RT -.->|"同源播放与混音内核"| OFFLINE
  PACKER -->|"目录或 ZIP 成品"| OFFLINE
```

### 关键通信与并发机制

- **输入刷盘屏障（`FlushCoordinator`）**：执行保存、打开、新建、未引用素材清理与作品导出前，强制要求渲染端先提交当前聚焦输入框的未落盘内容，杜绝失焦丢失修改。
- **单轨串行队列（`SerialQueue`）与单调序号（`sequence`）**：人工操作与外部 MCP Agent 修改进入同一串行队列并产出单调递增的 `sequence`；渲染端经 `createStateDelivery` 自动丢弃过期快照，防止并发乱序。
- **双脏态离开拦截（`LeaveCoordinator`）**：联合跟踪工程 `dirty` 与素材处理稿 `studioDirty`，切换工程或关闭窗口前确保两类未保存更改都不会静默丢失。
- **离屏沙箱解码（`BinaryMediaDecoder`）**：图片宽高与音频时长均在独立隐藏沙箱窗口内通过 `MessageChannelMain` 解码，不信任外部二进制媒体文件，避免崩溃波及主进程。
- **外部 MCP 协同（`AgentService`）**：不内置大模型；外部宿主通过 `bridge.ts` 连接本地 Named Pipe，调用 6 个受控工具（`project_get`、`assets_import`、`pages_add`、`pages_connect`、`layers_set_visibility`、`project_save`），所有写操作强制携带 `projectId`、`requestId`（幂等回执）与 `expectedRevision`（乐观锁），并纳入同一撤销栈。

---

## 4. 源码目录清册

| 目录 | 定位与职责 | 代表模块 |
| --- | --- | --- |
| `src/ui/` | 四大工作区、H 型面板框架、顶栏、主题、快捷键、跨区复用控件与页面编排 UI | `App.tsx`、`PageWorkspace.tsx`、`FlowWorkspace.tsx`、`StudioWorkspace.tsx`、`InteractionWorkspace.tsx`、`workspaceLayout.ts`、`PsLayersList.tsx`、`TransitionPresetPicker.tsx` |
| `src/core/` | **零 Electron / 零 DOM 依赖**的纯 TypeScript 领域内核（工程、命令、时间线、运动、排版、交互、音频、导出） | `project.ts`、`timeline.ts`、`spatial-motion.ts`、`layer-animation.ts`、`canvas-geometry.ts`、`canvas-guides.ts`、`text-style.ts`、`page-presentation.ts`、`interaction-runtime.ts`、`audio-effects.ts`、`export-work.ts` |
| `src/player/` | 桌面预览与离线导出共用的播放引擎、转场框架、活文字/对白浮层、Web Audio 混音与独立读者入口 | `Playback.tsx`、`PageTransitionFrame.tsx`、`LiveTextRenderer.tsx`、`DialogueOverlay.tsx`、`InteractionDebugger.tsx`、`audio-engine.ts`、`reader.tsx` |
| `src/electron/` | Electron 主进程入口、安全预加载、白名单 IPC 路由、会话持久化、离屏解码、外部修图监听、导出打包与 MCP 服务端 | `main.ts`、`preload.ts`、`ipc.ts`、`router.ts`、`session.ts`、`storage.ts`、`assets.ts`、`media-decoder.ts`、`work-output.ts`、`external-watch.ts`、`agent.ts`、`agent-server.ts`、`bridge.ts` |
| `src/shared/` | 渲染进程与主进程共享的类型契约、状态序号去重与导出/离开协议定义 | `studio.ts`、`leave.ts`、`work-export.ts` |
| `tests/` & `scripts/` | 单元测试、沙箱隔离测试、Electron 冒烟/集成测试与桌面专项验收套件 | `scripts/test-unit.mjs`、`scripts/test-sandbox.mjs`、`scripts/acceptance.mjs`、`scripts/smoke.mjs`、`scripts/integration.mjs` |

---

## 5. 五大架构不变量

以批量页面修改为例，[命令服务](../src/core/project.ts)负责请求校验、重复请求回执、修订和历史提交。[页面修改模块](../src/core/page-patch.ts)先核对整批目标，再修改工作副本并报告内容是否变化。重复应用相同内容不增加历史记录。时间轴控件直接从 [timeline-model.ts](../src/core/timeline-model.ts) 读取页长上限。

1. **领域内核纯净**：`src/core` 严禁引入 Electron、Node FS 或浏览器 DOM，确保编辑器画布、桌面预览与离线导出网页对同一份工程数据得到完全一致的采样与状态转移结果。
2. **单一真相源**：所有工程变更必须经由 `CommandService` 校验、执行并入撤销栈；图层列表、时间线、效果控件、画布与 MCP 工具读写同一份数据，绝不维护第二份几何或音频状态。
3. **存储向后兼容**：新能力统一在 `schemaVersion: 1` 下通过可选字段渐进扩展，并附带旧版面板布局静默迁移，保证旧工程与示例工程零破坏打开。
4. **编辑辅助物零污染**：标尺、自定义参考线、网格、阅读框参考线与运动轨道控制手柄严格限定于编辑器画布，切换开关不产生工程脏态或撤销记录，绝不渲染到预览或导出成品中。
5. **离线安全与便携自治**：工程自携 `assets/` 与 `studio/`，可整目录复制迁移；导出作品按起点可达图白名单打包，零外链 CDN、零遥测，双击 `index.html` 与 HTTP 部署均可离线运行（双击 `file://` 自动平滑封顶 0 dB，HTTP 与桌面预览支持 `+15 dB` 与主总线限幅）。

---

## 6. 专题设计文档导航

- 页面编辑工作区总设计（M1–M4）：[docs/design/workspaces/page/WORKSPACE.md](design/workspaces/page/WORKSPACE.md)
- 面板模块设计总索引：[docs/design/panels/README.md](design/panels/README.md) · [页面编辑面板索引](design/panels/page/README.md)
- H 型面板框架：[docs/design/panel-framework.md](design/panel-framework.md)
- 交互设计（数值、对白与逻辑图）：[docs/design/interaction-design.md](design/interaction-design.md)
- 音频系统（跨页音频与局部混音）：[docs/design/audio-system.md](design/audio-system.md)
- 素材处理工作区：[docs/design/asset-studio.md](design/asset-studio.md)
- 快捷键系统：[docs/design/keyboard-shortcuts.md](design/keyboard-shortcuts.md)
- 作品交付与离线导出：[docs/design/work-export.md](design/work-export.md)
- 外部 Agent MCP 工具说明：[docs/agent-tools.md](agent-tools.md)
