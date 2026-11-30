# 效果控件第二阶段设计 · 速率与数值曲线编辑器

**状态：第二阶段已实现、完成全量单元与 27 项桌面专项验证并打包部署至 `E:/Test/Ubfoldia`，待 001 桌面复验（2026-11-30）。** 归属模块：`effects`（[效果控件面板第一版设计](effects.md)的第二阶段扩展）。关联事项：`Q-026`。

---

## 1. 目标、非目标与已确认边界

### 1.1 目标（Why & What）

在已初步验收的第一版「效果控件」双栏面板基础上，激活属性行左侧预留的 `▸` 折叠箭头，为 4 条可动画属性（`位置`、`缩放`、`旋转`、`不透明度`）提供**行内可展开的「数值图 + 速率图」双模式贝塞尔曲线编辑器**：

1. **突破 5 种固定预设**：支持在任意相邻关键帧之间拖拽自定义三次贝塞尔手柄（`cubic-bezier(x1, y1, x2, y2)`），自由塑造慢进快出、急停缓冲、轻微过冲回弹等绘本动效节奏，同时保留现有 5 种预设作为快捷模板。
2. **PR 手感 + 直观读数兼得（001 已确认方案 A）**：
   - `位置`（X/Y 二维复合属性）默认展示**速率图**（纵轴为运动速率 `px/s`，左栏实时显示当前播放头速率与纵轴上下界，直接复现 PR 效果控件手感）；
   - `缩放`、`旋转`、`不透明度` 默认展示**数值图**（纵轴为真实属性值，可直接上下拖关键帧调值并拖手柄塑形），并支持通过 `[ 数值 | 速率 ]` 一键切换。
3. **与第一版零漂移融合、零破坏兼容**：曲线区嵌在同一个单滚动容器 `.effects-body` 网格中，共用时间尺、播放头、缩放范围条、吸附与撤销栈；工程文件继续保持 **`schemaVersion: 1`** 向后兼容，不破坏旧工程与外部 MCP 六工具。

### 1.2 明确非目标（本阶段不做）

- 空间运动路径贝塞尔编辑（画布上的二维弯曲位移轨迹；本阶段仅编辑**时间插值曲线**）；
- 将 `位置` 拆分为独立 X/Y 两条各自带独立关键帧轨道的分离维度（`position` 仍保持单一 `translate[]` 关键帧数组）；
- `锚点`、`裁剪`、`进场淡入` 的关键帧化（仍保持静态参数）；
- 多属性叠加在同一个全局大图里混合显示（本阶段采用 PR 式按属性行独立展开，保证与上方关键帧点 1:1 垂直对齐）；
- 效果排序、通用滤镜注册表与 `schemaVersion: 2` 迁移。

### 1.3 反目标（什么情况算失败）

- 展开曲线区后，下方曲线关键帧点与上方泳道里的关键帧菱形出现横向错位（误差 > 2 px）；
- 拖拽一次贝塞尔手柄产生多条撤销记录，或拖出非法值导致图层透明度变成负数／缩放变成 0 或翻转；
- 已有旧工程或仅使用 5 种预设的工程采样结果发生任何变化；
- 暗色／浅色 8 套主题下曲线、手柄或网格线低对比看不清。

---

## 2. 方案取舍（Approaches Considered）

- **方案 A（001 采纳）：时间贝塞尔速率图 + 数值图双模式切换（`[ 数值 | 速率 ]`）**
  - 在 `schemaVersion: 1` 关键帧上增加可选 `bezier?: [number, number, number, number]`，`位置` 默认速率图，单值属性默认数值图，两者共享同一套自定义三次贝塞尔插值数据。
  - 权衡：兼顾 PR 速率手感与单值属性数值直觉，数据结构极简且 100% 向后兼容。
- **方案 B（放弃）：纯 PR 速率图**
  - 所有属性仅能看速率，调缩放／旋转／不透明度时不能在曲线上直接拖动关键帧数值。
- **方案 C（放弃）：纯 AE 数值图（含位置 X/Y 拆分曲线）**
  - `位置` 拆红绿双线易重叠拥挤，且偏离 001 参考的 PR 速率图交互心智。

---

## 3. 数据模型与数学引擎（`schemaVersion: 1` 向后兼容）

### 3.1 Schema 扩展（`src/core/project.ts`）

保持 `schemaVersion: 1` 不变，仅做严格校验的可选字段扩展：

```ts
export type KeyframeEasing =
  | 'linear'
  | 'ease-in'
  | 'ease-out'
  | 'ease-in-out'
  | 'hold'
  | 'bezier';

/** 归一化三次贝塞尔控制点 [x1, y1, x2, y2]，起点固定 (0,0)，终点固定 (1,1) */
export type CubicBezier = [number, number, number, number];
```

4 类关键帧（`rotationKeyframe`、`translationKeyframe`、`scaleKeyframe`、`opacityKeyframe`）统一增加可选字段：

```ts
bezier: z
  .tuple([
    number.min(0).max(1),  // x1 ∈ [0, 1]，保证时间单调递增
    number.min(-2).max(3), // y1 ∈ [-2, 3]，允许轻微预备／过冲回弹
    number.min(0).max(1),  // x2 ∈ [0, 1]
    number.min(-2).max(3), // y2 ∈ [-2, 3]
  ])
  .optional()
```

**兼容规则**：
1. 现有 5 种预设（`linear`、`ease-in`、`ease-out`、`ease-in-out`、`hold`）继续使用第一版精确解析公式，旧工程与已有 327 项单测结果 100% 保持位级一致。
2. 仅当 `easing === 'bezier'` 且 `bezier` 有效时，启用三次贝塞尔求值；若 `easing === 'bezier'` 但缺失 `bezier`，安全回退到 `[0.42, 0, 0.58, 1]`。
3. 当用户通过右键菜单或预设按钮将帧切回 5 种预设之一时，清除 `bezier` 字段（`undefined`），保持 JSON 干净。
4. **过冲安全钳制**：插值完成后，`sampleLayerEffects`、`samplePropertyCurve` 与 `samplePropertyReadoutAt` 对最终输出执行统一合法域钳制：`opacity ∈ [0, 1]`（显示 `0%..100%`）、`scaleX / scaleY ∈ [0.01, 100]`（显示 `1%..10000%`）、`angle ∈ [-3600, 3600]`，保证画布渲染与曲线图读数 100% 一致（平台段速率为 `0`）。

### 3.2 纯数学与曲线采样 API（`src/core/effects.ts`）

扩展纯函数模块（零 React / Electron 依赖），供渲染、曲线 UI 与单测共用：

1. **`PRESET_BEZIER`**（非退化基准映射，确保初始手柄永远伸出关键帧圆点之外且无 `0/0` 奇点）：
   - `linear`: `[1 / 3, 1 / 3, 2 / 3, 2 / 3]`（数学上精确恒等于 `y = t`，同时 `P1/P2` 位于段内 1/3 与 2/3 处，新建线性帧展开曲线后立即可直接抓取拖柄）；
   - `ease-in`: `[0.67, 0, 0.8, 0.4]`（起端斜率 `0`、末端斜率 `(1-0.4)/(1-0.8) = 3`，与解析 `t³` 首尾切线一致）；
   - `ease-out`: `[0.2, 0.6, 0.33, 1]`（起端斜率 `3`、末端斜率 `0`，与解析 `1-(1-t)³` 首尾切线一致）；
   - `ease-in-out`: `[0.42, 0, 0.58, 1]`；
   - `hold`: 不提供手柄（阶跃段不可拉贝塞尔）。
2. **`evaluateCubicBezier(bezier: CubicBezier, t: number): number`**：
   - 对 `t ∈ [0, 1]`，求解 `Bx(u) = t`（8 步 Newton-Raphson，斜率过小或越界时自动退化至 20 步二分法，精度 `≤ 1e-6`），返回 `By(u)`。
   - 更新 `evaluateEasing(easing, t, bezier?)` 支持传入可选 `bezier`；`sampleKeyframeTrack` 透传 `left.bezier`。
3. **`evaluateEasingDerivative(easing: KeyframeEasing | undefined, t: number, bezier?: CubicBezier): number`**：
   - 返回归一化进度对归一化时间的导数 `dp/dt`：
     - `linear`：`1`；`hold`：`0`；
     - `ease-in`：`3t²`；`ease-out`：`3(1-t)²`；`ease-in-out`：`t < 0.5 ? 12t² : 12(1-t)²`；
     - `bezier`：内部点为 `By'(u) / Bx'(u)`；**边界退化保护**——当 `u ≤ 1e-6` 且 `x1 ≤ 1e-4` 时退化取极限 `y1 > 1e-4 ? 50 : y2 / max(1e-4, x2)`，当 `1 - u ≤ 1e-6` 且 `1 - x2 ≤ 1e-4` 时退化取极限 `(1 - y2) > 1e-4 ? 50 : (1 - y1) / max(1e-4, 1 - x1)`，避免手写 `[0, 0, 1, 1]` 在端点出现虚假跌零尖刺；结果统一钳制在 `[-50, 50]`。
4. **`samplePropertyCurve(layer, property, mode, samplesPerSegment = 24)`**：
   - 输出统一结构 `PropertyCurveData`（**分段存储**，避免速率图在关键帧跳变处连出虚假斜线）：
     ```ts
     export type PropertyCurvePoint = {
       pageAt: number;
       value: number;
       secondaryValue?: number;
     };
     export type PropertyCurveSegment = {
       index: number;          // 起点关键帧索引 i（对应段 [k_i, k_{i+1}]）
       startPageAt: number;
       endPageAt: number;
       easing: KeyframeEasing;
       bezier: CubicBezier | null; // hold 时为 null，其余返回有效或基准 PRESET_BEZIER
       averageSpeed: number;   // |ΔV| / Δt（仅速率图与手柄换算使用）
       startSpeed: number;     // 段起点瞬时速率
       endSpeed: number;       // 段终点瞬时速率
       points: PropertyCurvePoint[];
     };
     export type PropertyCurveNode = {
       index: number;
       pageAt: number;
       localAt: number;
       value: number;          // 数值图：主属性值；速率图：固定为 0（停靠底轴，与 PR 一致）
       secondaryValue?: number;
       easing: KeyframeEasing;
       bezier?: CubicBezier;
     };
     export type PropertyCurveData = {
       property: AnimatableProperty;
       mode: 'value' | 'speed';
       unit: string;
       minY: number;
       maxY: number;
       nodes: PropertyCurveNode[];
       segments: PropertyCurveSegment[];
     };
     ```
   - **各属性纵轴与坐标语义（设计明确裁定）**：
     - **速率模式（`speed`）**：统一使用非负瞬时速率 `|ΔV / Δt| * |dp/dt|`，`nodes[i].value` 固定为 `0`（PR 底轴风格）；`segments` 分段绘制，段间跳变处由 UI 用半透明竖直虚线连接：
       - `position`：`hypot(dx, dy) / Δt * |dp/dt|`（`px/s`）；
       - `scale`：等比时 `|ΔscaleX * 100| / Δt * |dp/dt|`，非等比时 `hypot(ΔscaleX * 100, ΔscaleY * 100) / Δt * |dp/dt|`（`%/s`）；
       - `rotation`：`|Δangle| / Δt * |dp/dt|`（`°/s`）；
       - `opacity`：`|Δopacity * 100| / Δt * |dp/dt|`（`%/s`；过冲进入 `[0, 100]` 截断平台区时瞬时速率归 `0`）。
     - **数值模式（`value`）**：
       - `position`：采用**画布绝对坐标**（`layer.x + key.x`、`layer.y + key.y`，与上方 `位置 X / Y` 输入框完全一致），作为**只读双通道（X / Y）波形预览**（不展示贝塞尔手柄，仅允许横向拖动关键帧改时，并在区角提示「切换至速率模式可拖拽贝塞尔手柄」）；
       - `scale`：主曲线 `宽 %`（`1..10000`），非等比时附带次曲线 `secondaryValue = 高 %`；
       - `rotation`：`angle`（`-3600..3600°`）；
       - `opacity`：`value * 100`（`0..100%`，已钳制）。
   - **纵轴范围 `minY / maxY` 规则**：
     - 速率图：`minY = 0`，`maxY = max(100, peakSpeed * 1.15)`（若全部段静止则 `[0, 100]`）。
     - 数值图：
       - `opacity` 无过冲手柄时默认固定 `[0, 100]`（避免出现 `-12%..112%` 的奇怪标尺）；若当前存在过冲手柄超出 `[0, 100]`，UI 额外留出可视手柄视口余量并画 `0% / 100%` 边界参考线；
       - 其他属性在 `[dataMin, dataMax]` 上下各留 12% 留白；若所有帧值相同，按默认跨度展开（位置 `±100`、缩放 `±25`、旋转 `±45`）。
5. **`samplePropertyReadoutAt(layer, property, pageTime, mode)`**：
   - 返回当前播放头处的瞬时速率或绝对数值（与上方输入框和曲线图同源、同钳制），供左栏实时展示。
6. **`setKeyframeBezier(layer, property, pageAt, bezier: CubicBezier): Partial<Layer>`**：
   - 将指定关键帧设为 `easing: 'bezier'` 并写入钳制后的 `bezier` 元组；同时将 `setKeyframesEasing` 更新为：切换到任意 5 种预设时自动清除 `bezier` 字段。
7. **`setKeyframeValueAndTime(layer, property, oldPageAt, nextPageAt, nextValue): Partial<Layer>`**：
   - 供数值图直接拖动关键帧节点使用：在一次 `LayerPatch` 内同时更新该帧的时间（钳制在片段合法范围，并与前后相邻帧保持至少 `1 ms` 间距防止吞帧）与主通道数值（缩放按 `%` 转 `0.01..100`，不透明度转 `0..1`，非等比缩放保留 `valueY`）。

---

## 4. 双栏界面结构与交互设计

### 4.1 布局草图（与 PR 截图及第一版网格无缝衔接）

```text
┌──────────────────────────────────────────────────────────┬─────────────────────────────────────────────┐
│ ▾ ⏱ 位置          X 329.3   Y 165.3     ◀ ◆ ▶     [↩]   │    ◆                 ◆                      │
├──────────────────────────────────────────────────────────┼─────────────────────────────────────────────┤
│ [ 数值 | ●速率 ]                              1200.0     │        ╭───────╮                            │
│ 速率：653.5 px/秒                               ↕        │       ╱   ○───●  (PR 速率手柄 P1 / P2)       │
│ [线][入][出][入出][定]                           0.0     │  ────●───────────●─────                     │
├──────────────────────────────────────────────────────────┼─────────────────────────────────────────────┤
│ ▸ ⏱ 缩放            100.0 %             ◀ ◇ ▶     [↩]   │                                             │
```

- **行对齐不变量**：展开的曲线区是紧跟在父属性行下方的一条 `.effects-row.effects-graph-row`，同样采用 `grid-template-columns: var(--effects-left-width) minmax(0, 1fr)`，与上方 `.effects-lane` 共用完全相同的 `timeToX`（含 `LANE_INSET = 12px`）、缩放视野 `view`、播放头竖线与吸附参考线。
- **展开／折叠触发**：
  - 激活属性行左侧 `▸` 按钮（切换为 `▾`），支持同时展开多个属性。
  - 若当前属性关键帧数 `< 2`，仍允许点击展开，右栏显示轻量空态提示：`至少添加 2 个关键帧后可编辑过渡曲线`。
  - 窄宽模式（`< 460px`）下，右栏隐藏，`▸` 按钮保持禁用并提示 `拖宽面板或移至中下区以使用曲线编辑器`。
- **可调曲线区高度**：默认 `116px`，通过左栏纵轴中间 `↕` 柄在 `84px .. 240px` 内拖拽调整。

### 4.2 左栏信息与快捷控件（`.effects-graph-left`）

1. **顶部模式切换**：`[ 数值 | 速率 ]` 分段开关（`position` 默认 `速率`，其余 3 项默认 `数值`）。
2. **中部实时读数**：速率模式展示 `速率：{value} {unit}`；数值模式展示 `数值：{value}{unit}`（非等比缩放展示 `宽 / 高`，位置展示 `X / Y`）。
3. **底部 5 预设快捷条**：`线` / `入` / `出` / `入出` / `定` 5 个紧凑按钮，**始终作用于当前曲线区激活段对应的起点关键帧**（解析规则：若当前属性选中了多个关键帧，作用于其中所有非末帧；若仅选中了末帧 `k_{n-1}`，自动作用于它所结束的激活段起点 `k_{n-2}`；若未选中任何帧，作用于播放头所在段或第 1 段 `k_0`），保证点击任意预设按钮都立即看到当前激活曲线的变化。若当前段为自定义 `bezier`，显示 `自定义` 状态标识。
4. **右侧纵轴标尺列**：顶部 `maxY`、中间 `↕` 高度柄、底部 `minY`（`tabular-nums`，右对齐贴近分隔线）。

### 4.3 右栏 SVG 交互规范（`.effects-graph-canvas`）

1. **网格与曲线绘制**：
   - 背景网格：顶／中／底 3 条 `--hairline` 水平参考线（数值图若包含 `0` 或 `opacity` 过冲边界，额外绘制淡虚线）。
   - 曲线样式：每段独立 `<path>`，主曲线 `stroke: var(--accent)`（`1.75px`）；次曲线（非等比高 / 位置 Y）`stroke: var(--track-obj)` 虚线；速率图段间跳变处与 `hold` 阶跃处绘制半透明竖直虚线连接。
   - 关键帧圆点：命中区 `≥ 14×14px`，选中态放大并带高亮外环；单击同步选中上方泳道对应关键帧，双击跳转播放头，右键弹出与上方一致的缓动／删除菜单。
2. **贝塞尔手柄（`P1` 出手柄 / `P2` 入手柄）精确几何**：
   - **显示条件**：除 `position` 数值图与 `hold` 段外，对每个激活段 `[k_i, k_{i+1}]`（`k_i` 或 `k_{i+1}` 被选中；若未选帧则默认高亮播放头所在段或第 1 段）展示 `P1` 与 `P2`。
   - **数值图手柄映射（`scale` / `rotation` / `opacity`）**：
     - `P1` 位于 `(t0 + x1 · Δt, v0 + y1 · Δv)`，`P2` 位于 `(t0 + x2 · Δt, v0 + y2 · Δv)`；
     - 拖动反解 `(x1, y1)` / `(x2, y2)`，钳制 `x ∈ [0.02, 0.98]`、`y ∈ [-2, 3]`（当 `Δv === 0` 时仅水平更新 `x`，纵轴停留在 `v0`）。
   - **速率图手柄映射（PR 真切线几何，适用全部 4 项属性）**：
     - 设段均速 `v_avg = |ΔV| / Δt`，段首尾瞬时速率 `v_start = clamp(v_avg · y1 / max(0.05, x1), 0, maxY)`、`v_end = clamp(v_avg · (1 - y2) / max(0.05, 1 - x2), 0, maxY)`；
     - 视觉绘制：`P1` 从段首速率点 `(t0, v_start)` 水平伸出至 `(t0 + x1 · Δt, v_start)`，`P2` 从段尾速率点 `(t1, v_end)` 水平伸出至 `(t0 + x2 · Δt, v_end)`（当 `v_start > 0` 或 `v_end > 0` 时用淡竖线连通底轴关键帧点）；
     - 拖动反解：
       - 拖动 `P1` 至 `(t_target, v_target)`：`x1 = clamp((t_target - t0) / Δt, 0.05, 0.95)`，`v = max(0, v_target)`，`y1 = clamp((v / v_avg) · x1, 0, 3)`；
       - 拖动 `P2` 至 `(t_target, v_target)`：`x2 = clamp((t_target - t0) / Δt, 0.05, 0.95)`，`v = max(0, v_target)`，`y2 = clamp(1 - (v / v_avg) · (1 - x2), -2, 1)`；
       - 效果：**沿底轴左右拉 `P1`/`P2` 保持初／末速为 0 并调节加减速尖峰（100% 复现 PR 手感）；向上拉 `P1` 提高初速、向上拉 `P2` 提高末速（绝不拖出图表底部）**。若该段原先在数值图存在过冲（`y1 < 0` 或 `y2 > 1`），在速率图中按非负速率展示，拖动速率柄时自然收敛回非过冲区间 `[0, 1]`。
   - **单步撤销与实时反馈**：拖动期间组件本地 `draftGraph` 60fps 实时重绘 SVG 与左栏读数，鼠标松开提交**唯一一次** `layer.patch`，`Ctrl+Z` 一步撤回；双击任意手柄重置该段为 `ease-in-out`。
3. **关键帧节点直接拖拽**：
   - **数值图（`scale` / `rotation` / `opacity`）**：拖动圆点可自由改时间（X）与主通道数值（Y）；按住 `Shift` 锁定纯纵向或纯横向；横向复用 `6px` 吸附（`Alt` 禁用），时间钳制在相邻帧内侧 `±1ms`。
   - **速率图（及 `position` 数值图）**：拖动圆点仅水平改时间（与上方关键帧泳道一致）。

---

## 5. 验收标准与测试覆盖

### 5.1 单元测试（`tests/effects-core.test.ts` 与 `tests/project.test.ts`）

- `evaluateCubicBezier`：边界 `t = 0 / 1`、非退化线性 `[1/3, 1/3, 2/3, 2/3]` 精确等于 `t`、`ease-in-out [0.42, 0, 0.58, 1]`、极端陡峭控制点收敛精度 `≤ 1e-5`、过冲控制点输出；
- 过冲安全钳制：`sampleLayerEffects` 与 `samplePropertyCurve` 下 `opacity` 严格 `∈ [0, 1]`、`scale` 严格 `∈ [0.01, 100]`；
- `evaluateEasingDerivative`：5 种预设 + 自定义 `bezier` + 退化端点 `[0, 0, 1, 1]` 无跌零尖刺；
- `samplePropertyCurve`：分段 `segments` 结构、速率图 `nodes[i].value === 0`、`position` 数值图绝对坐标、非等比缩放双通道、`opacity` 默认 `[0, 100]` 标尺；
- `setKeyframeBezier`、`setKeyframeValueAndTime`（含 `±1ms` 防吞帧钳制）、`setKeyframesEasing` 切回预设清除 `bezier`、旧工程零破坏兼容与 Zod 非法 `bezier` 拒绝。

### 5.2 真实 Electron 桌面专项（扩展 `scripts/effects-panel-acceptance.mjs`）

1. 展开 `位置` 曲线区：默认 `速率` 模式，验证 SVG 分段曲线渲染、关键帧节点与上方菱形横向误差 `≤ 2px`、左栏显示 `速率：` 与纵轴上下界。
2. 拖动贝塞尔手柄 `P1`（含向右拉大影响度与向上拉高初速）：验证 `easing === 'bezier'` 与合法 `bezier` 元组持久化、`Ctrl+Z` 单步撤回、`Ctrl+Shift+Z` 恢复。
3. 展开 `缩放` 或 `不透明度` 曲线区：默认 `数值` 模式，切换 `[ 数值 | 速率 ]` 正常，纵向拖动关键帧圆点改值且单步撤销正常；选中末帧时点底栏预设快捷条直接更新当前激活段；保存并重开工程后自定义 `bezier` 完整还原。
4. 实机截图复核暗色（`tui-lime` / `wuling-jade`）与浅色（`porcelain-cyan` / `claude-paper`）主题下展开曲线编辑器时的对比度、手柄清晰度与对齐质量。

---

## 6. 留给实施者与 DSH 分工的边界

- **组件拆分**：独立新建 `src/ui/EffectCurveEditor.tsx`，在 `EffectControlsPanel.tsx` 接入展开状态与网格行，样式归入 `src/ui/effects.css`。
- **DSH Flash 分工边界**（遵循 `.agent/rules/001-codex-dsh.md`，使用新落地的 `npm run test:sandbox`）：
  - 任务 1（派给 `ds-flash`）：`src/core/project.ts` schema 扩展 + `src/core/effects.ts` 贝塞尔数学／导数／分段曲线采样与写回 API + `tests/effects-core.test.ts` 与 `tests/project.test.ts` 单测；
  - 任务 2（主持者负责）：`src/ui/EffectCurveEditor.tsx`、`src/ui/EffectControlsPanel.tsx` 集成、`src/ui/effects.css`、Electron 验收扩展、多主题实机截图审阅、自动打包部署 `E:\Test\Ubfoldia` 与 `project-maintainer` L0 同步。
