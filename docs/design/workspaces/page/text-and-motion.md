# PR 画布文字与艺术字、PPT 进出场动画与钢笔运动轨道设计（阶段 3）

**所属工作区**：[「页面编辑」工作区总设计](WORKSPACE.md)  
**关联反馈**：[FB-026](../../../FEEDBACK.md#fb-026) · [D-100](../../../DISCUSSION-LOG.md#d-100)  
**状态**　M3.1–M3.3（第 2–4 节）已通过桌面自动化验收，阶段 3 待作者实机复验。[M3.3 验收证据](../../../../.agent/runs/20261208-page-m3-3/checkpoint.md)

---

## 1. 模块范围与职责

本文档覆盖阶段 3 的 3 项创作表现力核心能力：
1. **PR 风格画布文字工具与艺术字样式**：点击起字 / 拖拽拉框创建自动换行文本框、画布双击直编、接入并扩展 `src/core/text-style.ts` 实现渐变/描边/阴影/底框与一键艺术字预设；
2. **PPT 风格一键进出场动画预设 + 效果控件深调**：涵盖图片与文字高频进出场预设（含文字专属逐字/逐行浮现）、时间线片头片尾直观标段、效果控件深度调参，并完全向后兼容老工程 `layer.effect` 淡入；
3. **钢笔 `P` / 形状轨道工具绘制与调整「动画运动轨道」**：直接在画布上绘制空间贝塞尔运动曲线或生成椭圆/矩形/弧线轨道，与现有 `motion.translate` 关键帧无缝打通。

---

## 2. PR 风格画布文字工具与艺术字（`FB-026`）

### 2.1 画布直操（对标 PR 文字工具 `T`）
- **创建文字**：在 `tools` 面板切到 `文字工具（T）`（角标可切横排 / 竖排）：
  - **单击画布**：在点击点生成默认宽度的点文字框（初始宽度 `min(480, canvasWidth * 0.5)`，高度随内容自适应），立即进入画布行内输入态（带闪烁光标，支持中文 IME 组合输入）；
  - **按住拖拽画布**：拉出虚线预览框并实时吸附参考线/网格/画布边缘，松手即按所拉矩形创建固定宽度**自动换行文本框**并直接进入输入态。
- **画布双击直编**：在默认选择工具 `V` 下，双击画布上任意未锁定的文字图层即进入原位直编；编辑期间屏蔽全局单键快捷键（复用现有输入焦点守卫），点击框外或按 `Esc`（或 `Ctrl+Enter`）提交修改为**单步撤销**（内容未变则不产生空撤销）。
- **文本框缩放与吸附**：选中文字图层拖左右中点手柄调整折行宽度、拖四角同步缩放尺寸，移动与缩放共用 `canvas-geometry.ts` 的边缘、中心、参考线与网格吸附。

### 2.2 艺术字样式扩展与渲染架构（复用 `src/core/text-style.ts`）
在保持 `schemaVersion: 1` 与「素材处理」`sharedTextStyleSchema` 100% 兼容（不破坏 `StudioTextLayer` 的 `.strict()` 校验）的前提下，在 `layer` 上新增独立可选字段 **`textStyle?: PageTextStyle | null`**。为彻底避免数据双份冲突，**`PageTextStyle` 不重复包含 `text / fontSize / color / align`**（这 4 项继续唯一归属 `Layer` 顶层字段，所有既有命令、Agent 与单测零受影响），`textStyle` 仅承载增量艺术字与排版字段：

- **增量排版**：
  - `fontFamily`：提供 6 套跨平台安全字体族预设（黑体无衬线、宋体衬线、楷体手写、圆体柔和、粗标题黑、等宽终端）+ 自定义回退链；
  - `fontWeight`（`normal | bold`）、`fontStyle`（`normal | italic`）、`lineHeight`（`0.5 ～ 5`）、`letterSpacing`（`-10 ～ 100 px`）、`writingMode`（`'horizontal' | 'vertical'` 竖排开关）。
- **艺术字表现**：
  - **文字填充**：默认用 `layer.color` 纯色；配置可选 **线性渐变填充** `gradient?: { angle: number; stops: Array<{ offset: number; color: string }> } | null` 时优先按渐变渲染（如鎏金标题、落日渐层）；
  - **描边**：`strokeColor` + `strokeWidth`（`0 ～ 24 px`）；
  - **投影 / 外发光**：`shadow`（`color / blur / offsetX / offsetY`，偏移归零即柔和外发光）；
  - **可选底框**：`box`（`fill / stroke / strokeWidth / radius / paddingX / paddingY`，便于做绘本牌匾、标签或画面注释条）；
  - `presetId?: string | null`（记录最近套用的艺术字预设标识，便于高亮回显）。
- **一键艺术字预设（置入「图层」面板文字区顶部）**：
  - 内置 6–8 套绘本高频艺术字快捷卡（如「鎏金绘本标题」「贴纸粗白边」「暖墨宣纸楷」「深夜霓虹发光」「复古报刊底框」「柔和手账标」），单击一键写入对应 `color` + `textStyle`（单步撤销），随后仍可自由微调每一项参数。
- **三端一致渲染引擎（SVG 渲染 + 透明行内直编覆盖）**：
  - 活文字图层在编辑器画布、预览弹窗与 `work-export` 离线网页中统一通过**内联 SVG** 渲染：利用 SVG 原生 `paint-order: stroke fill` + `stroke-linejoin: round` 实现真正无毛刺的圆角外描边，同时无冲突组合 `<linearGradient>`、`<filter>` 投影、`writing-mode: vertical-rl` 竖排与逐字 `<tspan opacity>` 显现（规避 HTML CSS `-webkit-text-stroke` 居中截字与 `background-clip: text` 破坏投影的浏览器限制）；
  - 双击进入画布行内编辑时，在文本框原位叠加对齐的透明 `<textarea>` 承接输入与中文 IME，提交后立即切回 SVG 精准渲染。`Studio` 的 Canvas 2D `drawSharedText` 本阶段保持独立不受影响（第 3 站按需扩展）。

---

## 3. PPT 风格进出场动画预设 + 效果控件深调

### 3.1 心智模型：两层入口、同一份数据
遵循 001 确定的 PPT 预设 + PR 深调思路：
- **快捷层（一键套用，调参空间小）**：在「图层」静态区底部或「效果控件」顶部提供**「进场动画」/「出场动画」预设网格**，点卡片一键套用，只露 3 个高频参数：**预设类型、方向（如适用）、时长（秒）**。
- **深度层（在「效果控件」的 `进场动画` / `出场动画` 效果组内）**：提供完整细调参数（位移距离 px、起始/结束缩放比、起始角度、弹性阻尼、缓动曲线或自定义贝塞尔，文字逐字显现还可调显现模式与柔滑过渡），并可与现有 `motion / crop / opacity` 关键帧**叠加合成**。

### 3.2 预设清单（`LayerPresetAnimation`）

```ts
export type LayerAnimationPresetId =
  | 'none'
  | 'fade'           // 淡入 / 淡出
  | 'float'          // 浮入 / 浮出（短距轻缓位移 + 透明度）
  | 'fly'            // 飞入 / 飞出（从画布外或大位移滑入/出）
  | 'zoom'           // 缩放进入 / 缩放退出
  | 'pop'            // 弹性弹入 / 弹性弹出（带轻微过冲）
  | 'wipe'           // 方向擦除（clip-path 展开/收起）
  | 'typewriter'     // 【文字专属】逐字浮现（按字数进度硬切显现）
  | 'text-fade-char' // 【文字专属】逐字柔和淡入
  | 'text-line';     // 【文字专属】逐行浮现

export type LayerPresetAnimation = {
  enabled?: boolean;                // 旁路开关，缺省 true
  preset: LayerAnimationPresetId;
  duration: number;                 // 0.05 ～ 30 秒，采样时自动钳制不超过片段可用时长
  direction?: 'up' | 'down' | 'left' | 'right'; // 适用于 float / fly / wipe
  distance?: number;                // 像素位移幅度（float 默认 48px，fly 默认画布边）
  scaleFrom?: number;               // 适用于 zoom / pop（默认 0.7 / 0.4）
  easing?: KeyframeEasing;          // 缺省按预设默认缓动（如 ease-out / back-out）
  bezier?: CubicBezier;
  angleFrom?: number;               // 离场端角度增量，-360 ～ 360 度
  damping?: number;                 // 弹性阻尼，0 ～ 1，1 时无过冲
  textSoftness?: number;            // 逐字淡入与逐行浮现的柔化，0 ～ 1
};
```

- **向后兼容旧 `layer.effect`（单一真相源）**：
  - `layer` 新增可选 `enterAnimation?: LayerPresetAnimation | null`、`exitAnimation?: LayerPresetAnimation | null`；
  - 若旧工程某图层 `enterAnimation === undefined` 且 `layer.effect.type === 'fade'`，读取时投影成线性淡入。原工程保留旧淡入曲线。新增有效出场后，进场和出场随同一个片段窗口按比例压缩，效果控件、时间线标段与画面共用边界。
  - 用户通过新版面板修改进场动画时，明确写入 `enterAnimation` 并**将旧 `layer.effect` 归位为 `{ type: 'none', duration: 0.4 }`**，正式在 `EffectControlsPanel` 退役旧独立 `fade` 组（改由统一的「进场动画 / 出场动画」组替代），彻底杜绝双重淡入与双数据源漂移。
- **文字逐字显现、统一页长基准与画布编辑保护**：
  - 逐字浮现按 Unicode 字素分段，逐行浮现按排版后的行或竖排列分段。两个模式都按实际进出场窗口分配给每个单元。默认逐字浮现在线性时钟上每满一个字素时段显示一个字，方便拖动播放头与配音波形对拍。
  - **统一 `pageDuration` 基准**：编辑器与播放器统一使用 **`pagePlaybackDuration(project, page)`** 驱动“直到页尾（`duration: null`）”图层的出场动画；若开放尾图层配置了有效 `exitAnimation`（或 `enterAnimation`），`pagePlaybackDuration` 至少覆盖 `appearAt + enterDuration + exitDuration`，保证纯静态页也能完整播完进出场动画且双端严格一致；
  - `sampleLayerEffects(layer, elapsed, pageDuration?, stage?)` 分离**基础运动姿态**（`x / y / scaleX / scaleY / angle / opacity`）与**进出场叠加渲染值**（`enterExit: { dx, dy, scale, angle, alpha, clipInset, textProgress }`）。画布尺寸用于默认飞入飞出距离。画布缩放、旋转与拖动手柄都编辑基础姿态。选中图层在进出场不可见或飞出视野时，基础位置仍显示可操作的虚线选框和手柄。
- **时间线片头/片尾可视化标段**：
  - 在 `PageTimeline` 的对象片段条内部，左右两端分别用斜纹/半透明色块标出 `enterAnimation` 与 `exitAnimation` 时长区间，并支持**直接拖拽区间内边界修改进出场时长**（与音频片段淡入淡出角拖手一致，松手单步撤销）。
- **叠加合成规则（`src/core/effects.ts`）**：
  - 位置叠加：`finalX = sampledX + enterOffsetX + exitOffsetX`（`Y` 同理）；
  - 缩放相乘：`finalScaleX = sampledScaleX * enterScale * exitScale`；
  - 角度相加，基础旋转叠加进出场角度增量；
  - 透明度相乘：`finalOpacity = sampledOpacity * enterAlpha * exitAlpha`；
  - 擦除裁剪：以 CSS `clip-path: inset(...)` 叠加在图层容器上，不破坏非破坏性图片 `crop`。

---

## 4. 钢笔 `P` / 形状轨道工具绘制与调整「动画运动轨道」

### 4.1 数据扩展（`schemaVersion: 1` 零破坏）
在 `motion.translate[]` 的每个 `TranslationKeyframe` 上新增两个可选空间控制点（相对该关键帧 `(x, y)` 的画布像素偏移）：

```ts
export type SpatialHandle = { dx: number; dy: number }; // 范围 [-10000, 10000]
// TranslationKeyframe 新增可选字段：
inHandle?: SpatialHandle | null;   // 入切线手柄（指向前一段曲线）
outHandle?: SpatialHandle | null;  // 出切线手柄（指向后一段曲线）
```

- **向后兼容**：旧工程所有 `translate` 关键帧均无 `inHandle / outHandle`，采样器按原线性插值计算，行为 100% 不变。
- **空间三次贝塞尔采样**：当相邻两帧 `K0(x0, y0)` 与 `K1(x1, y1)` 至少一端存在非零手柄时，控制点取 `P0 = (x0, y0)`、`P1 = P0 + K0.outHandle`（缺省为 `P0`）、`P2 = P3 + K1.inHandle`（缺省为 `P3`）、`P3 = (x1, y1)`，在时间缓动值 `u = evaluateEasing(...)` 下求值空间三次贝塞尔点 `B(u)`（并通过预采样小段折线表实现近似恒定弧长速率，避免控制柄拉长时物体忽快忽慢）。

### 4.2 画布交互（`tools` 面板 `P` 钢笔与 `U` 形状轨道）
1. **钢笔轨道工具（`P`）**：
   - 选中一个图层后切到 `P`，画布自动开启该图层的运动轨道叠加层；
   - **单击画布空白处**：在轨道末尾追加一个新路径点（自动按当前播放头或末帧 + `0.5s` 分配时间，开启 `motion.translate` 动画，单步撤销）；
   - **按住拖拽落点**：直接拉出对称的平滑贝塞尔切线手柄，画出弧线飞行轨道；
   - **拖动已有路径点 / 切线手柄**：实时预览平滑曲线，松手提交单步撤销；
   - **切至「转换路径点」子工具（或按住 `Alt` 点路径点）**：在尖角（清除手柄）与平滑曲线（对称拉出手柄）间切换，也可按住 `Alt` 单独掰断一侧手柄做折返弧线；
   - **悬停路径线段点击**：在曲线中段按几何比例插值插入一个新路径关键帧（保持原曲线形状不变）。
2. **形状轨道工具（`U`）**：
   - 子工具提供 3 种绘本常用轨迹模板：**椭圆环绕轨道**（如萤火虫/星光环绕）、**矩形巡游轨道**（如巡逻/框绕）、**弧线摆动轨道**（如抛物线/轻舟漂浮）；
   - 在画布上按住拖拽拉出轨道范围（支持 `Shift` 正圆/正方形与参考线吸附），松手即以单步撤销为选中图层生成一组带精确圆弧控制柄（`κ ≈ 0.55228`）的 `motion.translate` 关键帧，并可随后用钢笔 `P` 或时间线/曲线编辑器继续微调时长与节奏！

---

## 5. 命令、撤销与验收清单

- **命令扩展**：
  - `layer.patch` 接受 `textStyle`、`enterAnimation`、`exitAnimation`（与 `motion.translate` 含空间手柄）；
  - 钢笔追加/插点/拖拽手柄与形状轨道生成均走单步 `layer.patch` 命令，一次 `Ctrl+Z` 完整撤销。
- **单测与桌面专项验收**：
  1. `text-style.ts` 扩展单测（渐变、斜体、竖排、艺术字预设回退与旧图层兼容）；
  2. `effects.ts` 进出场采样单测（9 种预设、进出场重叠时长自动压缩、与运动/不透明度关键帧叠加、旧 `effect.type === 'fade'` 兼容无双重淡入、逐字浮现按 Unicode 字素准确计数）；
  3. 空间三次贝塞尔轨道采样单测（无手柄线性等价、有手柄精确过端点与中点弧长均匀、椭圆轨道拟合精度）；
  4. 真实 Electron 验收：工具 `T` 拖拽拉文本框并双击改字 + 套用艺术字预设；套用「弹入」与「逐字浮现」预设并拖动时间线片头标段调时长、核对播放头半程显示半数文字；工具 `P` 画曲线运动轨道与工具 `U` 画椭圆环绕轨道，验证播放沿弧线平滑移动与预览/导出一致。
