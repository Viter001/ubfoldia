# 高阶「页面与转场」模板库与全链路同步设计（阶段 4）

**所属工作区**：[「页面编辑」工作区总设计](WORKSPACE.md)  
**关联反馈**：[FB-036](../../../FEEDBACK.md#fb-036) · [D-100](../../../DISCUSSION-LOG.md#d-100)  
**状态**　M4.1 已完成本地实现与阶段 4 / M1–M4 整体审查修复（含 43 项桌面专项、Edge `file://`／HTTP 与独立便携 EXE 验收），待作者桌面复验。[M4.1 验收](../../../acceptance.md#page-m4-1-20261210)

---

## 1. 模块范围与职责

本文档覆盖阶段 4 的 3 项收口能力：
1. **合并重整右栏「页面与转场」面板（`page`）**：取代原几乎空白的 `页面` 与 `转场` 两个分散标签，提供页面名、升级背景（纯色 / 渐变 / 图片）、页尾行为与高阶转场选择器；
2. **PPT 风格高阶「转场」预设模板库（`TransitionPresetPicker`）**：调好一套模块参数后可实时预览翻页，并支持一键把当前调好的模块复用到多个所选页面；其数据与组件契约直接面向第 2 站「流程编排」的卡片拖拽拼装，零返工复用；
3. **播放器与 `work-export` 离线阅读器全链路同步**。图层翻转、艺术字、PPT 进出场与逐字浮现、空间贝塞尔轨道、图片／渐变背景、翻页转场与自动翻页共用运行语义。作品保留 `+15 dB` 和音频参数，Electron 与 HTTP 播放使用完整增益和主总线限幅，双击 HTML 沿用 0 dB 上限并在导出前提示。

---

## 2. 右栏「页面与转场」面板结构（`page`）

- 合并原 `page` 与 `transition` 两个标签，通过 `PANEL_ALIASES: { transition: 'page' }` 静默迁移旧布局，成为右栏默认唯一清爽面板：

```text
┌─ 页面与转场 ──────────────────────────────────┐
│ 页面名称  [ 林间门厅                        ] │
│                                               │
│ ── 页面背景 ───────────────────────────────── │
│ 模式：[ 纯色 | 渐变 | 图片 ]                  │
│  · 纯色：色块选择 + Hex                       │
│  · 渐变：线性/径向 + 角度 + 起止双色          │
│  · 图片：从素材库选图 + 填充(铺满/适配/拉伸)  │
│                                               │
│ ── 进入本页转场（复用 TransitionPresetPicker）│
│ [无] [淡入] [黑场] [白场] [推入]              │
│ [覆盖] [揭开] [擦除] [缩放]                   │
│ 方向：[←][→][↑][↓]   时长：[ 0.6s ]          │
│ 节奏：[柔和缓出 ▾]   [ ▶ 预览转场 ]           │
│ [ 复用到指定页面… ]（勾选多页一键应用此模块） │
│                                               │
│ ── 页尾行为 ───────────────────────────────── │
│ 播完后：[ 保持末帧（等待读者翻页） ▾ ]        │
│   （选「自动翻至唯一出口」时显示延时 0.5s）   │
└───────────────────────────────────────────────┘
```

---

## 3. 页面背景升级与页尾行为（`schemaVersion: 1`）

### 3.1 页面背景（`page.backgroundStyle`）
- 保留原 `page.background`（`#rrggbb` 字符串）不变以 100% 兼容旧工程与流程卡片缩略色；
- 新增可选 `page.backgroundStyle?: PageBackgroundStyle | null`：
  ```ts
  export type PageBackgroundStyle =
    | { kind: 'solid'; color: string }
    | {
        kind: 'gradient';
        mode: 'linear' | 'radial';
        angle: number; // 0..360，linear 时生效
        from: string;
        to: string;
      }
    | {
        kind: 'image';
        assetId: string;
        fit: 'cover' | 'contain' | 'fill';
        opacity?: number; // 0..1，缺省 1，底层仍衬 page.background
      };
  ```
- **与 `page.background` 的同步与校验规则**：
  - 当 `backgroundStyle` 设为 `{ kind: 'solid', color }` 时同步更新 `page.background = color`；当外部调用（如 `FlowInspector` 或 Agent）直接修改 `page.background` 时，自动清空 `page.backgroundStyle = null`，保证旧入口永远生效不出现视觉覆写冲突；
  - `backgroundStyle.kind === 'image'` 的 `assetId` 按图片图层同等口径在 `validateProject` 中校验存在性（缺失物理文件时走素材缺失与导出预检阻断）。
- **素材保护与导出闭环**：
  - `src/core/assets-cleanup.ts` 统计引用时必须扫描 `page.backgroundStyle.kind === 'image'` 的 `assetId`，列入 `pages` 引用列表；
  - `asset.delete` 阻止删除被任何页面背景引用的图片；
  - `src/core/export-work.ts` 导出白名单必须拷入该背景图素材，并在预检中对缺失背景图报阻断级错误（中文提示）。

### 3.2 页尾行为（`page.endBehavior`）
- 新增可选 `page.endBehavior?: { mode: 'hold' | 'auto-next'; delay?: number }`（缺省 `{ mode: 'hold' }`，与现有所有作品完全一致）：
  - `hold`：本页时间线播完后保持末帧，等待读者点击选项/热区/对白推进；
  - `auto-next`：仅当当前页**未开启阻塞性对白层**且**当前可用有效出口恰好为 1 条**时触发（若页面没有定时动画即 `pagePlaybackDuration === 0`，直接从 `0s` 起计 `delay`；由作者显式开启，不被普通静态图层或非阻塞元素误拦截）。等待 `delay`（默认 `0.5s`，范围 `0 ～ 30s`）后自动触发该出口翻页，仍严格经过出口条件、变量副作用、目标页 `entryGuard` 与环路步数熔断保护。

---

## 4. PPT 风格高阶「转场」预设模板库（`TransitionPresetPicker`）

### 4.1 数据模型扩展（`page.transition`）
保留 `page.transition` 字段位置，向后兼容旧 `{ type: 'none' | 'fade', duration: number }`，扩展为：

```ts
export type PageTransitionType =
  | 'none'        // 无（瞬切）
  | 'fade'        // 交叉淡入淡出
  | 'fade-black'  // 经黑场淡入淡出（电影幕间感）
  | 'fade-white'  // 经白场闪白过渡（回忆/梦境感）
  | 'push'        // 推入（新页把旧页推出画面）
  | 'cover'       // 覆盖（新页滑盖在旧页上方）
  | 'reveal'      // 揭开（旧页滑走露出下方新页）
  | 'wipe'        // 方向擦除（边缘线扫过切页）
  | 'zoom';       // 缩放切入（镜头推进感）

export type PageTransition = {
  /** 保留可选 enabled 字段以 100% 兼容旧工程 .strict() 校验。 */
  enabled?: boolean;
  type: PageTransitionType;
  duration: number;                                 // 0.05 ～ 5 秒（none 时忽略）
  direction?: 'left' | 'right' | 'up' | 'down';     // push / cover / reveal / wipe 生效
  easing?: KeyframeEasing;                          // 缺省 'ease-in-out'
};
```

### 4.2 “调好模块参数 → 一键复用到所选页面”工作流
严格落实 001 的工作流设计：
1. **调好一套模块**：在 `TransitionPresetPicker` 中先选定模板（如 `黑场过渡`），在面板内调好整套参数（如 `时长 0.8s`、`缓出`、`方向 ←`），面板内置的**「▶ 预览转场」**直接在小预览框（或主画布）用“上一页/占位幕 → 当前页”实时播放一遍真实 CSS/动画转场效果，所见即所得。
2. **复用至多页（复用既有 `pages.patch` 命令，不重复造新命令）**：
   - 在「页面编辑」：当前页改动实时生效（单步撤销），同时提供**「复用到指定页面…」**弹窗勾选任意其他页面（或全选所有页），点击确认即通过既有 **`pages.patch`**（`{ pageIds, patch: { transition } }`）以单步撤销将这套调好的转场模块批量写入目标页；同步更新 `FlowInspector` 使其正确识别并保留全部 9 种转场类型与 `0.05 ～ 5s` 时长范围；
   - **面向上层「流程编排」的零返工复用契约（第 2 站直接接入）**：
     - `TransitionPresetPicker` 导出纯粹的受控组件接口：`{ value: PageTransition; onChange; onApplyToSelected?: (t: PageTransition) => void; draggablePayload?: boolean }`；
     - 第 2 站「流程编排」侧栏直接挂载同一个 `TransitionPresetPicker`，作者调好模块后：① 直接**拖拽该模块**放到任意流程卡片上完成“卡扣拼装”，或 ② 多选几张流程卡片后点击**「复用到所选页面」**一键批量拼装；之后点击单张流程卡片上的转场卡扣即可单独覆写该页参数，底层读写完全同一份 `page.transition`。

---

## 5. 播放器与 `work-export` 离线阅读器全链路同步

### 5.1 真实双页转场渲染（`src/player/Playback.tsx`）
- 改造播放器切页管线：从页 A 跳往页 B 时，在 `duration` 期间同时保留「离场页 A 快照层」与「入场页 B 舞台层」，按 `pageB.transition` 执行确定性动画：
  - `fade`：B 透明度 `0 → 1` 叠在 A 上；
  - `fade-black` / `fade-white`：前半段 A 淡向纯黑/纯白幕布，后半段从黑/白幕布淡入 B；
  - `push`：A 与 B 沿 `direction` 同步平移（如 `left` 时 B 从 `100% → 0`，A 从 `0 → -100%`）；
  - `cover`：A 不动，B 沿 `direction` 滑入覆盖；
  - `reveal`：B 静置于下层，A 沿 `direction` 滑出揭开 B；
  - `wipe`：B 以 `clip-path: inset(...)` 沿 `direction` 扫过覆盖 A；
  - `zoom`：B 从 `scale(1.08), opacity: 0` 推进至 `scale(1), opacity: 1`，同时 A 柔和淡出。
- **双页转场时机与中断安全**：
  - 转场开始瞬间即以入场页 B 为新活动页并启动其时钟、全局音频切换与 `page-enter` 事件，同时将离场页 A 的视觉层冻结在离场瞬间叠加执行转场退场，避免转场期间画面死僵 0.6s 再突然起动；
  - 若读者在转场进行中快速再次点击翻页或点击「从头开始」，立即取消当前转场计时器、清理离场页 A 快照层并进入最新目标状态，绝不卡死在半透明中间态。
  - 001 在 M4.1 实施中确认由新页立即接管交互和音频，并允许再次切页中断过渡。

### 5.2 全链路离线导出核对（`src/core/export-work.ts`）
确认导出白名单与独立读者运行时完整包含并正确运行第 1–4 阶段全部新数据：
- 页面 `backgroundStyle`（含背景图片素材拷贝与预检）；
- 页面扩展 `transition` 与 `endBehavior`；
- 图层 `flipX / flipY`、`textStyle`（艺术字与竖排）、`enterAnimation / exitAnimation`（含逐字浮现）、`motion.translate` 空间贝塞尔手柄；
- 音频保留 `+15 dB` 数据。001 确认 Electron 和 HTTP 播放使用完整增益与主总线软限幅。双击 `file://` 的 HTML 时上限为 0 dB，导出前提示；
- **严格隔离**：绝不导出编辑器标尺、参考线、网格或图层 `locked` 以外的无用编辑态临时数据。

---

## 6. 验收清单

1. **单测**：
   - `page.transition`（9 种类型 + 方向 + 缓动）、`page.backgroundStyle`（纯色/渐变/图片）、`page.endBehavior` 的 schema 校验与旧工程零破坏回归；
   - `assets-cleanup` 与 `export-work` 对页面背景图的引用保护、删除拦截、缺失阻断与白名单打包单测；
   - `pages.patch` 批量复用转场与单步撤销单测。
2. **真实 Electron 桌面与离线导出专项**：
   - 合并后右栏仅显示「页面与转场」，旧布局 `transition` 自动迁入无幽灵标签；
   - 设置图片背景、调好「黑场过渡 `0.6s`」并一键复用到多页后撤销验证；
   - 编辑器预览弹窗 + `work-export` 导出目录在真实 Edge（`file://` 与 HTTP）完整跑通图片背景、艺术字、PPT 进出场、逐字浮现、曲线运动轨道、翻页转场与自动翻页，零控制台报错；
   - `acceptance.mjs all` 当前名单内全部专项与 `smoke.mjs` 通过，实机目检暗色／浅色主题截图。
