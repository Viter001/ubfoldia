# 「素材处理」工作区设计稿（`studio`）

**状态：已按方案 A 实施，待 001 桌面验收（2026-12-03）。**

本文定义 Ubfoldia 新增的独立静态图像处理工作区——**「素材处理」**（顶栏位于「流程编排」与「页面编辑」之间：`流程编排` ｜ `素材处理` ｜ `页面编辑`，并为后续第 4 工作区「交互设计」预留并列模式扩展位）。

---

## 1. 意图与定位

### 1.1 为什么独立出「素材处理」工作区
- 此前把“静态图像修图拼图”与“单页动态时间线与关键帧”混在「页面编辑」里考虑，导致画布交互、右侧属性和工具箱职责互相拉扯。
- 独立出纯静态的「素材处理」工作区后：
  - **素材处理**：专注备料与做图——抠图、拆件、拼图、补色、简易图形、静态文字与外部图像编辑器往返，**完全不含时间线、播放头、关键帧或音频播放**；
  - **页面编辑**：保持纯净的动态导演台，直接拿处理好的成品图片排演动画。

### 1.2 目标（Goals）
1. **轻量多层原稿体验**：工程内持久化保存可反复打开再编辑的多层静态**处理稿**（含非破坏性抠图蒙版与补色像素层），长工程隔周/隔月仍可回到原稿微调边缘、位置、配色或文案。
2. **绘本高频痛点闭环**：覆盖单图抠图/去底/修边、一图拆多件（如单独抠出手臂存为裁边 PNG）、多图拼合场景、简单补色填洞、简易几何图形、静态画面文字，以及外部专业图像编辑器往返热刷新。
3. **成品链接回流素材库**：处理稿发布成品 PNG 进入 `assets/` 并关联源稿（`sourceDocId`）；后续从素材库或页面一键回到对应处理稿修改，点击「更新成品」即可让工程中所有引用该素材的页面自动同步刷新。
4. **跨工作区复用与零污染**：直接复用既有 `AssetsPanel`（嵌套素材箱）与画布几何/吸附引擎；草稿、蒙版与补色原件绝不泄漏进 `work-export` 成品包，也不破坏 `schemaVersion: 1` 旧工程兼容与外部 Agent 六工具。

### 1.3 非目标与反目标（Non-Goals & Anti-Goals）
- **不做重型专业绘画软件**：不引入压感笔刷引擎、复杂钢笔贝塞尔路径、通道/CMYK、滤镜插件系统、复杂图层样式栈或重型位图特效。
- **反目标（绝不能发生）**：
  1. 绝不把高频涂抹/擦除动作塞进主工程 100 步 `CommandService` 撤销栈，避免冲掉「页面编辑」/「流程编排」的撤销记录；
  2. 绝不把大体积像素蒙版/补色数据直接内联进 `project.json` 拖慢保存与 IPC 广播；
  3. 绝不让 `work-export` 打包任何 `studio/` 草稿或蒙版文件；
  4. 绝不让「清理未引用素材」误删正被 `studio/` 处理稿引用的底图素材。

---

## 2. 架构方案对比与已选路线

| 维度 | 方案 A（已选定）：独立 `studio/` 草稿目录 + 成品单向发布 | 方案 B（已淘汰）：草稿全量内联进 `project.json` + 共用主撤销栈 |
| --- | --- | --- |
| 存储位置 | 工程根下 `studio/<docId>/` 存 `doc.json`、`masks/*.png`、`paint/*.png`；`project.json` 仅给成品 `Asset` 增可选字段 `sourceDocId` | 全部塞进 `project.json` 或伪装成 `assets/` 条目 |
| 撤销栈 | 「素材处理」内维护专属撤销栈，互不干扰；仅在发布/更新成品到素材库时提交 1 条主工程命令 | 擦除/补色 30 笔即冲空全局 100 步撤销历史 |
| 性能与体积 | `project.json` 保持轻巧，按需加载当前打开的单个处理稿 | 每次广播/保存携带全部草稿与位图数据，迅速卡顿 |
| 导出与兼容 | `work-export` 白名单天然隔离 `studio/`；`schemaVersion: 1` 零破坏 | 需额外清洗导出、清理与 Agent 快照边界，极易串味 |

**最终决策**：采用 **方案 A**。

---

## 3. 数据模型与工程存储规范

### 3.1 磁盘目录结构（工程根目录内）

```text
<projectRoot>/
├── project.json                # 保持 schemaVersion: 1
├── assets/                     # 正式素材（原图、音频、以及由处理稿发布的成品 PNG）
└── studio/                     # 仅作者端使用的静态处理稿（work-export 永不打包）
    └── <docId>/
        ├── doc.json            # 处理稿元数据与图层树（原子写入：temp + rename）
        ├── masks/
        │   └── <layerId>.png   # 懒创建：仅在对应图片层执行过抠图/蒙版擦除时落盘
        └── paint/
            └── <layerId>.png   # 懒创建：仅对应补色像素层有笔触时落盘
```

- **安全边界**：`docId` 与 `layerId` 必须通过严格正则 `/^[a-zA-Z0-9_-]{1,128}$/` 校验；主进程读写任何 `studio/` 文件前均经 `realpath` 校验确保落在 `<projectRoot>/studio/` 内，禁止路径穿越与符号链接越界。

### 3.2 `project.json` 最小扩展（保持 `schemaVersion: 1`）

仅在 `Asset` 结构上增加两个**可选**字段（旧工程缺省即 `undefined`，100% 向后兼容）：

```ts
type Asset = {
  // ...既有字段不变（id, name, kind, path, mime, relativePath, binId, width, height, duration）
  /** 若该图片由「素材处理」某份处理稿发布，记录来源处理稿 ID，用于一键回稿再编辑与更新成品 */
  sourceDocId?: string;
  /** 仅在原地更新成品文件或外部热刷新时递增，用于刷新渲染层图片缓存 */
  contentVersion?: number;
};
```

- `export-work.ts` 保持既有白名单序列化，**不输出 `sourceDocId` 与 `contentVersion`**，成品运行包零变化。
- `AGENT_TOOLS` 六工具保持签名与语义不变。

### 3.3 处理稿结构（`src/core/studio-model.ts`）

```ts
export type StudioBlendMode = 'normal' | 'multiply' | 'screen' | 'overlay';

export type StudioAdjustments = {
  /** -100 .. 100，默认 0 */
  brightness: number;
  /** -100 .. 100，默认 0 */
  contrast: number;
  /** -100 .. 100，默认 0 */
  saturation: number;
  /** 色温：-100（冷）.. 100（暖），默认 0 */
  temperature: number;
};

export type StudioLayerBase = {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  /** 画布坐标下的包围盒左上角与尺寸 */
  x: number;
  y: number;
  width: number;
  height: number;
  /** 角度（度），围绕中心旋转 */
  rotation: number;
  flipX: boolean;
  flipY: boolean;
  /** 0 .. 1 */
  opacity: number;
  blendMode: StudioBlendMode;
  adjustments: StudioAdjustments;
};

export type StudioImageLayer = StudioLayerBase & {
  type: 'image';
  /** 指向工程素材库中的源图片 ID */
  assetId: string;
  /** 源图坐标系下的非破坏性矩形裁剪（归一化 0..1），null 表示不裁剪 */
  crop: { left: number; top: number; right: number; bottom: number } | null;
  /** 是否存在 masks/<layerId>.png（灰度 Alpha 蒙版，按源图原始像素尺寸存储，缩放旋转不糊边） */
  hasMask: boolean;
};

export type StudioPaintLayer = StudioLayerBase & {
  type: 'paint';
  /** 对应 paint/<layerId>.png（RGBA 像素图，尺寸与创建时的画布一致或按绘制区域保存） */
  hasPixels: boolean;
};

export type StudioShapeLayer = StudioLayerBase & {
  type: 'shape';
  shape: 'rect' | 'rounded-rect' | 'ellipse' | 'line' | 'arrow';
  fill: string | null;       // 例如 '#f6e7c1' 或 null（无填充）
  stroke: string | null;     // 描边色
  strokeWidth: number;       // 0 .. 64
  cornerRadius: number;      // rounded-rect 圆角像素
};

export type StudioTextLayer = StudioLayerBase & {
  type: 'text';
  /** 复用全局共享的文字排版结构（src/core/text-style.ts），与「页面编辑」文字体系同源 */
  style: SharedTextStyle;
};

export type StudioLayer =
  | StudioImageLayer
  | StudioPaintLayer
  | StudioShapeLayer
  | StudioTextLayer;

export type StudioDocument = {
  version: 1;
  id: string;
  name: string;
  width: number;             // 1 .. 8192，默认跟随工程分辨率或源图尺寸
  height: number;            // 1 .. 8192
  /** 'transparent' 表示透明棋盘底，或纯色 hex */
  background: 'transparent' | string;
  /** 若该处理稿已链接到某个成品素材，点击「更新成品」默认覆盖该素材并刷新引用页 */
  linkedAssetId: string | null;
  /** 导出时默认归属的素材箱 ID（null 为根目录） */
  defaultTargetBinId: string | null;
  /** 从底到顶顺序，数组末尾在最上层 */
  layers: StudioLayer[];
  updatedAt: string;
};
```

### 3.4 共享文字样式内核（`src/core/text-style.ts`）

为保证「素材处理」里的静态烤字与后续「页面编辑」（`FB-026`）的活文字体验一致、减少重复实现，抽取最小共享结构：

```ts
export type SharedTextStyle = {
  text: string;
  fontFamily: string;        // 默认系统无衬线 / 衬线回退链，后续衔接 Q-029 字体管理
  fontSize: number;          // 1 .. 500
  fontWeight: 'normal' | 'bold';
  color: string;
  align: 'left' | 'center' | 'right';
  lineHeight: number;        // 倍数，如 1.35
  letterSpacing: number;     // px，默认 0
  strokeColor: string | null;
  strokeWidth: number;       // 0 .. 24
  shadow: { color: string; blur: number; offsetX: number; offsetY: number } | null;
  /** 可选简易底框（适合牌匾/标签/静态对白框贴图） */
  box: {
    fill: string | null;
    stroke: string | null;
    strokeWidth: number;
    radius: number;
    paddingX: number;
    paddingY: number;
  } | null;
};
```

---

## 4. 界面布局与跨工作区复用

### 4.1 顶栏模式切换与工作区布局
- 扩展 `WorkspaceMode = 'flow' | 'studio' | 'page'`（[workspaceLayout.ts](../../src/ui/workspaceLayout.ts) 保留每模式独立布局持久化与旧本地配置向后兼容）。
- 顶栏模式切换器按创作顺序排列：`流程编排` ｜ `素材处理` ｜ `页面编辑`（后续扩展 `交互设计` 时顺延至第 4 位）。
- 「素材处理」默认采用简洁的**左—中—右三栏静态工作区**（复用现有侧栏折叠与拖拽调宽机制，**没有中下区时间线宿主**）：

```text
+----------------------------------------------------------------------------------+
| 顶栏：文件 | 撤销/重做(草稿栈) | [新建处理稿] [外部程序编辑] [导出/更新到素材库] | 流程 | 素材处理 | 页面 |
+-------------+----------------------------------------------------+---------------+
| 左工具条    |                静态画布（无时间线/无播控）          | 右栏：属性    |
| (44px 竖排) |  ┌──────────────────────────────────────────────┐  |               |
|  ↖ 选择/变换|  │ 顶栏：当前稿名 · 1280×720 · 透明底 · 裁透明边│  | [当前工具参数]|
|  ⬚ 矩形选区 |  │       缩放适配 · 网格/吸附 · 原图对比        │  |  容差/羽化/   |
|  〰 套索选区 |  ├──────────────────────────────────────────────┤  |  笔刷大小硬度 |
|  🪄 魔棒去底|  │                                              │  |               |
|  ⌫ 蒙版擦除 |  │           透明棋盘格 + 多层拼图画布           │  | [选中图层属性]|
|  ↺ 蒙版还原 |  │        （复用 canvas-geometry 8向把手/吸附）  │  |  位置/尺寸/   |
|  ✎ 补色画笔 |  │                                              │  |  旋转/翻转/   |
|  💧 吸管    |  │                                              │  |  调色/混合/   |
|  ▭ 简易图形 |  │                                              │  |  图形或文字   |
|  T 静态文字 |  │                                              │  |               |
|  ✂ 画布裁剪 |  └──────────────────────────────────────────────┘  | [发布与拆件]  |
+-------------+                                                    |  更新成品     |
| 左栏标签组  |                                                    |  另存新素材   |
| [处理稿]    |                                                    |  选区抠出新图 |
| [图层]      |                                                    |  外部程序编辑 |
| [素材]←复用 |                                                    +---------------+
+-------------+----------------------------------------------------+
```

### 4.2 跨工作区模块复用约定
1. **`AssetsPanel` 直接复用**：
   - 在「素材处理」左栏挂载同一个 [AssetsPanel.tsx](../../src/ui/AssetsPanel.tsx)，保留完整的嵌套素材箱、搜索、筛选、网格/列表浏览与拖放归箱；
   - 仅通过 props 注入模式回调：
     - **双击图片** / **拖图到静态画布**：作为新的 `image` 图层放入当前处理稿（若当前无打开处理稿，则自动以该图尺寸新建处理稿并进入编辑）；
     - **右键 / `⋯` 菜单新增两项**（在「页面编辑」和「素材处理」的素材库中均可用）：
       - **「送入素材处理」**：若该图片已有 `sourceDocId` 且草稿存在，直接切到「素材处理」并打开原处理稿；否则新建一份以该图尺寸和名称为基础的处理稿；
       - **「在外部程序中编辑」**（L1 往返）：用系统默认或已配置的外部图像编辑器打开该图片原文件并开启热刷新监听。
2. **复用画布几何与吸附内核**：
   - 直接复用 [canvas-geometry.ts](../../src/core/canvas-geometry.ts) 的 `computeViewportTransform`、`pageToScreen`、`screenToPage`、`computeLayerFrame`、`collectSnapTargets`、`solvePositionSnap`，保证用户在「素材处理」与「页面编辑」中拖拽缩放、旋转、吸附对齐、空格抓手平移、滚轮定点缩放的手感完全一致。

---

## 5. 核心创作工作流与交互细节

### 5.1 处理稿生命周期（新建、切换、保存与防丢失）
- **三种进入方式**：
  1. 在「素材库」对任意图片点「送入素材处理」→ 有 `sourceDocId` 则打开原稿，无则按原图尺寸新建一稿；
  2. 在「素材处理」点「新建处理稿」→ 弹出轻量设置（预设：跟随工程尺寸如 `1280×720`、正方形 `1024×1024`、或自定义宽高，背景默认透明）；
  3. 从左栏「处理稿」列表点击工程已有的历史处理稿，随时继续上次未完的修图或拼图。
- **保存与离开守卫**：
  - 处理稿在编辑期间标记 `studioDirty`；顶栏未保存红点/星号与关闭窗口时的 `LeaveDialog` 同时感知 `projectDirty || studioDirty`，避免用户修完图忘保存直接关窗丢失进度。
  - 在「素材处理」模式下按 `Ctrl+S`：保存当前打开的处理稿（`doc.json` + 变更过的蒙版/补色 PNG），若主工程也有未保存改动则一并保存。
  - 在同一会话内切去「页面编辑」或「流程编排」再切回「素材处理」时，内存中的当前处理稿状态保持不丢。

### 5.2 非破坏抠图与拆件（L2 核心）
- **工作原理**：每个 `image` 图层可选挂一张与**源图原始像素等尺寸**的灰度 Alpha 蒙版（白 = 完全不透明，黑 = 完全透明，灰 = 羽化半透明）。图层移动、缩放、旋转时蒙版跟随源图一起变换，**不因缩放变糊，也不改动源素材文件**。
- **工具行为**：
  1. **魔棒去底（`wand`）**：在选中 `image` 图层上点击某像素，按容差（`0..128`，默认 `24`）、连续区域开关（默认开）与轻羽化（`0..12px`，默认 `1px`）生成选区；按 `Delete` 或点工具栏「清除选区」即将选区写入蒙版透明区（也提供「一键点即去底」快捷模式开关，方便快速抠纯色背景）。
  2. **矩形 / 套索选区（`rect-select` / `lasso`）**：支持新建选区、按住 `Shift` 增选、`Alt` 减选、反选、羽化与取消选区（`Ctrl+D`）。
  3. **蒙版擦除（`mask-erase`）与蒙版还原（`mask-restore`）**：圆形笔刷，可调直径（`4..200px`，快捷键 `[` / `]`）与硬度（`0%` 柔边 .. `100%` 硬边）；擦除向蒙版刷黑，还原向蒙版刷白，**随时可恢复被误擦的任何区域**。
  4. **一图拆多件（「选区抠出为新素材」/「导出当前图层为新素材」）**：
     - 框选或魔棒选中人物手臂后，点击「将选区抠出为新素材」→ 自动按选区提取像素、可选自动裁去四周多余透明白边（默认开启，可留 0/2px 边距），直接写入 `assets/` 并归入当前素材箱；
     - 勾选「同时从当前层挖空」时，会把该区域在当前层蒙版上同步擦除，紧接着即可切到补色层把背后露出的背景补上。

### 5.3 简单补色画笔、吸管、简易图形与静态文字
- **补色画笔（`paint`）与吸管（`eyedropper`）**：
  - 吸管从当前合成画布（所有可见层）实时取色；
  - 画笔支持颜色、直径（`1..200px`）、硬度（`0..100%`）、不透明度；当用户选中非 `paint` 层直接下笔时，自动在其上方新建一个「补色层」落笔，**绝不污染原图片素材**；
  - 补色层本身也支持普通像素橡皮擦（擦除补色层像素，不影响下层原图）。
- **简易几何图形（`shape`）**：
  - 支持矩形、圆角矩形、椭圆、直线、箭头；可拖拽生成并用 8 向把手调整；支持填充色（可设为透明）、描边色与线宽、圆角半径。
- **静态文字（`text`）**：
  - 使用 `SharedTextStyle`；画布内双击直接编辑文字内容，右侧栏调整字体、字号、颜色、对齐、行距、描边、投影与底框；
  - 发布成品时随整张画布一并栅格化写入 PNG，确保无字体缺失问题，同时原处理稿仍保留可再次编辑的活文字层。

### 5.4 画布裁剪、一键裁透明边与轻度调色
- **画布裁剪（`crop`）**：拖拽画布裁切框调整最终输出范围，或点击顶栏「一键裁去四周透明白边」（自动计算全部可见层非透明像素包围盒并收紧画布，同时平移各层坐标保持相对位置不变，可单步撤销）。
- **每层独立调修**：亮度、对比度、饱和度、色温、不透明度与 4 种常用混合模式（`normal` / `multiply` / `screen` / `overlay`），均以非破坏参数存储，画布实时合成预览，导出时严格按同一渲染函数输出，保证**所见即所得**。

### 5.5 成品发布与引用页同步更新
处理稿提供 3 个清晰的输出动作（右上/右下发布栏）：
1. **「发布为新素材」**：将当前画布可见层按 `width × height`（可选勾选「导出时自动裁去透明边」）合成 PNG → 写入 `assets/` → 通过主 `CommandService` 执行 `asset.add`（附带 `sourceDocId: doc.id`、归入所选素材箱）→ 若当前稿尚未绑定 `linkedAssetId`，自动将其绑定为默认更新目标。
2. **「更新已链接成品」**（当 `linkedAssetId` 指向的素材仍存在于工程中时高亮可用）：
   - 先自动保存当前处理稿；
   - 将新合成的 PNG 写入新的版本文件，保留素材 ID，更新路径和尺寸并递增 `contentVersion`。主进程清除媒体缓存，旧文件在撤销或重做仍需使用时保留。
   - 工程内所有已引用该素材的页面（`PageCanvas`、`AssetsPanel` 缩略图、阅读预览）**立即看到最新画面**，且保留原图层的摆放与动画关键帧（若画布宽高比发生显著变化，建议按需「发布为新素材」或在页面内重置尺寸）。
3. **「抠出选区 / 导出当前层为新素材」**：不改变当前稿的 `linkedAssetId`，快速把单个拆件（如手臂、道具）按既有 `assets/<uid>.png` 规则另存进素材库。

发布为新素材或拆件时，先写入独立的 PNG，再将素材加入主工程。处理稿、蒙版、补色像素和最终的成品关联一起保存。若添加素材或保存处理稿失败，恢复主工程修订和撤销、重做历史，删除本次新建的 PNG。已有处理稿保留上次保存的内容。

### 5.7 缺失原图兜底
- 若处理稿内某个 `image` 图层引用的源素材被手工移出素材库或磁盘文件缺失，打开处理稿时不得报错崩溃：画布对应位置显示清晰缺失占位框，右侧属性栏允许一键「重新指定源图」，其余图层仍可正常编辑与发布。

### 5.6 L1 外部图像编辑器往返
- 在素材库对任意图片点「在外部程序中编辑」，或在「素材处理」中点击「用外部程序打开源图」：
  - 主进程校验目标路径位于 `<projectRoot>/assets/` 后调用 `shell.openPath`（或用户后续在设置中指定的首选图片编辑器路径）；
  - 启动对该文件的轻量变更监听（防抖 300ms，避免外部软件写入未完成时读到半截文件）；
  - 检测到文件重新保存后，自动重新探测宽高、清理媒体缓存、递增对应 `Asset.contentVersion` 并推送状态更新，画布与素材库自动热刷新。

---

## 6. 撤销栈、素材清理与安全边界

1. **双撤销栈隔离**：
   - `studio` 模式下，`Ctrl+Z` / `Ctrl+Shift+Z` 与顶栏撤销/重做按钮驱动 `StudioHistory`（上限 50 步）；
   - 每次结构变更（移动/调色/显隐/图形/文字）仅存轻量 JSON 快照；每次像素笔触/魔棒改动仅快照**被修改的那 1 张蒙版或补色层位图**（Uint8ClampedArray / ImageData），严格控制内存占用；
   - 切换到 `page` / `flow` 模式时，撤销/重做无缝切回主 `CommandService`。
2. **与「清理未引用素材」（`assets-cleanup`）联动**：
   - [assets.ts](../../src/electron/assets.ts) 在预览和确认时都核对主工程及其历史、磁盘处理稿、当前处理稿及其撤销和重做历史中的图片引用。无法获取处理稿引用时中止清理。
   - 以磁盘文件身份识别大小写别名。确认只适用于对应工程会话、修订和预览清单，候选文件新增或替换后需重新预览。工程保存失败时恢复素材库和历史，保留文件。
   - 清理弹窗单独列出因处理稿及其历史引用而保留的素材数量。即使原图未放上页面，只要还有引用就会保留。
   - 删除处理稿会移除对应的 `studio/<docId>/` 目录。原图在所有引用解除后才进入清理候选清单。
3. **键盘快捷键协作**：
   - 遵循 [keyboard-shortcuts.md](keyboard-shortcuts.md) 的统一输入守卫（`isShortcutInput` 与 `hasWorkbenchModal`），文字编辑框与数值输入框内不误触工具快捷键；
   - 「素材处理」局部快捷键（仅 `mode === 'studio'` 且非输入态生效）：
     - `V` 选择/变换、`M` 矩形选区、`L` 套索、`W` 魔棒、`E` 蒙版擦除、`R` 蒙版还原、`B` 补色画笔、`I` 吸管、`U` 简易图形、`T` 静态文字、`C` 画布裁剪；
     - `[` / `]` 缩小/放大笔刷直径、`Space` 按住临时抓手平移、`Ctrl+D` 取消选区、`Delete` 删除选区像素（有选区时）或删除选中图层（无选区时）。

---

## 7. 主进程 IPC 与核心模块清单

- **新增核心纯逻辑模块（可完整单元测试，无 Electron 依赖）**：
  - `src/core/text-style.ts`：共享文字样式 schema、默认值与 Canvas 渲染辅助；
  - `src/core/studio-model.ts`：`StudioDocument` / `StudioLayer` Zod schema、校验、图层增删改排、受引用 `assetId` 提取、透明边包围盒算法；
  - `src/core/studio-pixel.ts`：魔棒泛洪填充（容差/连续/全局）、套索多边形栅格化、蒙版羽化、软硬笔刷圆斑合成、选区提取与自动裁透明边。
- **主进程存储与外部往返**：
  - `src/electron/studio-storage.ts`：列出/读取/原子保存/删除 `studio/<docId>/` 及其 `masks/`、`paint/` PNG，校验路径安全；
  - `src/electron/external-watch.ts`：外部软件打开与防抖文件变更热刷新；
  - [src/electron/router.ts](../../src/electron/router.ts) & [src/shared/studio.ts](../../src/shared/studio.ts)：新增 `studio-list`、`studio-open`、`studio-save`、`studio-delete`、`studio-publish`、`studio-open-external` 等 IPC。
- **渲染端 UI 模块**：
  - `src/ui/StudioWorkspace.tsx` + `src/ui/studio.css`：三栏工作区骨架、工具条、复用 `AssetsPanel`、处理稿列表与图层面板、右侧动态属性检查器与发布栏；
  - `src/ui/StudioCanvas.tsx`：纯静态合成画布（HTML5 Canvas 2D 实时合成 + SVG 选区蚂蚁线与复用 `canvas-geometry` 的 8 向变换框）；
  - `src/ui/useStudioHistory.ts`：50 步有界专属撤销/重做栈。

---

## 8. 分阶段实施路径（建议拆为 3 个独立可验收阶段）

每阶段均保持单测、构建、既有专项与旧工程兼容全绿，避免一次性大改失控：

### 阶段 1：工作区骨架 + 轻量多层原稿持久化 + 多层拼图与成品链接闭环
1. 扩展 `WorkspaceMode` 支持 `'studio'`，顶栏呈现 `流程编排 | 素材处理 | 页面编辑`；
2. 落地 `studio-model.ts`、`studio-storage.ts`、IPC 与 `studio/<docId>/` 原子存盘；
3. 落地「素材处理」工作区基础 UI：新建/打开/删除处理稿、复用 `AssetsPanel`（支持右键「送入素材处理」与拖图进画布）、多图片图层叠放/8 向变换/翻转/显隐/锁定/调色与混合模式、画布裁剪与「一键裁透明边」、专属撤销栈与离开未保存守卫；
4. 落地「发布为新素材」与「更新已链接成品」（含 `contentVersion` 缓存刷新，页面实时同步）、联动 `assets-cleanup` 保护被处理稿引用的原图；验证 `work-export` 不含任何 `studio/` 文件。

### 阶段 2：非破坏抠图蒙版与绘本拆件闭环
1. 落地 `studio-pixel.ts` 与每图片层懒分配 `masks/<layerId>.png` 存取；
2. 落地魔棒去底（容差/连续/羽化）、矩形与套索选区（增减选/反选/取消选区/蚂蚁线）、蒙版擦除与蒙版还原笔（直径/硬度、`[`/`]` 快捷键）；
3. 落地「将选区抠出为新素材（自动裁透明边 + 可选挖空当前层）」与「导出当前图层为新素材」。

### 阶段 3：补色画笔、简易图形、静态文字与 L1 外部软件热刷新
1. 落地独立补色层（`paint/<layerId>.png`）、补色画笔、像素橡皮与画布吸管；
2. 落地简易几何图形层（矩形/圆角矩形/椭圆/直线/箭头，填充/描边/圆角）；
3. 落地 `src/core/text-style.ts` 与静态文字层（画布双击直编、排版/描边/阴影/底框，为后续 `FB-026` 页面文字直编打好共用底座）；
4. 落地 L1「在外部程序中编辑」与文件监听热刷新；补齐真实桌面专项验收 `scripts/asset-studio-acceptance.mjs`。

---

## 9. 验收标准

1. **三模式切换与隔离**：顶栏可在 `流程编排`、`素材处理`、`页面编辑` 间自由切换；「素材处理」内完全无时间线/播放控件，在其中连续撤销 20 步不影响「页面编辑」的撤销历史。
2. **轻量多层原稿持久与重开**：创建包含多图拼合、抠图蒙版、补色笔、简易图形与静态文字的处理稿，保存并彻底重启软件重新打开工程后，所有图层、蒙版与文字仍可继续非破坏编辑（曾擦除的区域仍可用还原笔刷回）。
3. **拆件与成品链接同步**：从人物图抠出手臂另存为裁边 PNG 进入指定素材箱；对已放到页面上的链接成品回稿调色并点击「更新成品」，切回「页面编辑」立即看到新画面且图层原动画关键帧完好。
4. **安全与兼容不变量**：
   - 旧工程（无 `studio/` 目录、无 `sourceDocId`）正常打开；
   - 运行「清理未引用素材」不会误删被处理稿引用的原图；
   - 「导出成品作品」生成的目录/ZIP 中完全不包含 `studio/` 文件；
   - 外部修改已打开的图片原文件后，素材库与画布在 1 秒内热刷新。
5. **留给实施者的合理裁量项**（已明确边界，实施者可自行定夺细节）：
   - 蚂蚁线动画频率、棋盘格具体色值（跟随当前主题 token）、工具条图标具体 SVG 造型、魔棒大图像素遍历的同步/切片优化策略（只要在 2K 图上交互响应 `< 150ms` 即可）。
