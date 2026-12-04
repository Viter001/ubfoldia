# 第 4 工作区「交互设计」、阅读框与隐藏数值设计稿（`interaction-design`）

**状态：方案 A 三阶段已全部实现并完成全量自动与实机桌面回归，待 001 桌面复验（2026-12-04）。** 关联：[FB-011](../../FEEDBACK.md#fb-011) · [Q-011](../../QUESTIONS.md#q-011) · [Q-020](../../QUESTIONS.md#q-020) · [全局四工作区蓝图](next-capabilities-reference.md) · [构想备忘](interaction-and-audio-ideas.md)。

本文定义 Ubfoldia 全局四工作区的最后一块主力模块 **`交互设计`（`interaction`）**，统一收口以下 4 块能力：
1. **书级隐藏数值表、流程出口/页面入口条件门禁与预览数值调试器**；
2. **书级阅读框/选项栏皮肤（含九宫格贴图）、逐字对白节拍与条件动态选项**；
3. **页面画面热区/可点击图层标绘与分类色标**；
4. **复用 React Flow 的 4 类克制方块可视化逻辑图（事件 → 条件 → 动作 → 路由）**。

所有数据均在 `schemaVersion: 1` 下以可选字段向后兼容扩展；编辑器预览弹窗与 `work-export` 独立离线网页包共用同一套纯前端确定性解释器。

---

## 1. 意图、目标、非目标与反目标

### 1.1 意图（Why）
当前 Ubfoldia 已完成「流程编排（骨架与跨页音频）」「素材处理（静态修图与拼图）」「页面编辑（舞台线性演出与音画关键帧）」。但读者在阅读时仍只能看固定演出并点击页面底部固定出口按钮，缺少交互叙事与视觉小说/绘本最核心的三项能力：
- 角色对白与带皮肤的阅读框/选项栏；
- 画面热点、图层点击与页内动态交互（点物体出对白、切显隐、播音效、改状态）；
- 隐藏数值驱动的剧情门禁、动态增减选项与多分支条件走向。

将这些能力独立为第 4 工作区「交互设计」，可彻底避免与「页面编辑」的线性时间线/关键帧互相纠缠，让作者在「画布分类色标 + 可视化逻辑图」的双向联动下完成交互编排。

### 1.2 目标（Goals）
- **三层舞台解耦**：读者看到的一页仍按「舞台演出层（页面编辑）→ 画面热区触发层 → 阅读框/选项层（交互设计）」自底向上叠加，旧作品零配置时 100% 保持原底部出口栏。
- **隐藏数值与确定性门禁**：支持数字 / 布尔 / 枚举三类书级隐藏变量；支持出口边条件（隐藏自动重排 / 置灰锁定提示）、页面入口门禁（阻止或重定向）与循环防刷分（`once`）。
- **低门槛 + 高上限的可视化交互**：画布直观标绘热区与可点图层并用颜色区分职责；简单“点热区跳页/出对白”可在右侧一步直绑自动生成连通方块，复杂条件分叉直接在 React Flow 逻辑图里拖线。
- **全链路一致**：编辑器预览（含作者专属数值调试器）与 `work-export` 离线目录/ZIP（含双击 `file://` 打开）运行完全一致的纯前端解释器。

### 1.3 非目标（Non-Goals）
- **不做通用脚本语言或图灵完备可视化编程**：不引入自定义 JS/Lua 表达式、`eval`、任意循环节点、函数子图或复杂算术表达式解析器。
- **不做重型存档管理/联网排行榜**：本版仅提供会话级运行态（点击「从头开始」重置全部变量与单次标记）；跨会话多槽位存档留待独立播放器阶段（`Q-012`）。
- **不做复杂富文本/字体内嵌引擎**：阅读框沿用当前系统字体与样式字段，跨端内嵌字体仍归 `Q-029` 跟踪。

### 1.4 反目标（Anti-Goals — 绝不能发生）
1. 绝不破坏旧工程打开与阅读行为：未配置交互数据的工程（含《林间来信》）在编辑、预览、导出后表现与现有版本完全一致。
2. 绝不让读者运行态污染工程 `project.json` 或触发工程 `dirty` / 撤销栈。
3. 绝不让逻辑图成环或页面重定向成环导致浏览器死循环卡死（必须硬性步数上限熔断）。
4. 绝不让「清理未引用素材」误删阅读框皮肤贴图、对白节拍配音或动作块引用的音效，也绝不让 `work-export` 漏拷这些素材。
5. 绝不破坏 `workspaceLayout.ts` 既有的 `edit / flow / review` 预设和 `PANEL_REGISTRY` 契约，也不改变外部 `AGENT_TOOLS` 六工具签名。

---

## 2. 架构与 UI 方案对比（已选方案 A）

| 维度 | 方案 A（已选定）：中区上下可调分屏 + 声明式确定性内核 | 方案 B（未选）：中区单视口三切页 | 方案 C（淘汰）：纯表单触发列表（无节点图） |
| --- | --- | --- | --- |
| 布局结构 | 左栏（对象/变量/阅读框）+ 中上交互画布 + 中下 `[ 逻辑图 ｜ 对白节拍 ]`（可拖分割条/一键收起）+ 右栏检查器 | 左栏 + 单一全高视口切 `[ 画布 ｜ 逻辑图 ｜ 阅读框 ]` + 右栏 | 左栏 + 画布 + 右栏纯表单列表 |
| 双向联动 | **同屏实时高亮**：点画布热区下方对应方块立亮，点方块画布热区闪烁 | 需手动切标签才能对照画布与方块 | 无节点图可视化 |
| 屏幕空间 | 常规 1440×900 舒适；1366×768 靠拖动分割条与一键最大化半区缓解 | 单区满屏但来回切页心智负担重 | 空间紧凑但复杂分支难读 |
| 契合度 | 完整覆盖 001 提出的分类色标 + 可视化连线 + H 分屏操作习惯 | 牺牲核心双向联动体验 | 违背可视化编程核心需求 |

**决策**：001 已确认采用 **方案 A**，并按统一数据模型分 3 个独立可验收阶段推进。

---

## 3. 统一数据模型（`schemaVersion: 1` 向后兼容扩展）

所有新增字段均为可选或带空数组默认值，旧工程读取无需迁移即可通过 `validateProject`。

### 3.1 书级隐藏数值表（`project.variables`）

```ts
export type VariableType = 'number' | 'boolean' | 'enum';
export type VariableValue = number | boolean | string;

export type VariableDef = {
  id: string;
  name: string; // 1..80 字符，用于 UI 显示与条件摘要
  type: VariableType;
  initialValue: VariableValue; // 与 type 严格匹配
  /** 仅 type === 'enum' 时有效，1..32 个非空选项，initialValue 必须命中其中之一 */
  options?: string[];
  /** 仅 type === 'number' 时可选数值上下限 */
  min?: number;
  max?: number;
  note?: string; // 0..300 字符，作者备注（work-export 剥离）
};
```

- 顶层 `projectSchema` 新增：`variables: z.array(variableDefSchema).max(200).default(() => [])`。

### 3.2 通用确定性条件与数值变更（`ConditionExpr` / `VariableMutation`）

```ts
export type ConditionOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte';

export type ConditionRule = {
  variableId: string;
  op: ConditionOp; // boolean/enum 仅允许 eq/neq；number 支持全部 6 种
  value: VariableValue;
};

export type ConditionExpr = {
  /** 'all' = 全部满足（AND）；'any' = 任一满足（OR） */
  match: 'all' | 'any';
  rules: ConditionRule[]; // 1..16 条
};

export type VariableMutationOp = 'set' | 'add' | 'sub' | 'toggle';

export type VariableMutation = {
  variableId: string;
  op: VariableMutationOp; // number: set/add/sub；boolean: set/toggle；enum: set
  value?: VariableValue; // op === 'toggle' 时可省略
  /** 为 true 时，同一运行态会话内该条变更仅首次触发有效（循环页防刷分） */
  once?: boolean;
  /** 可选稳定标识；缺省按所属实体与索引合成 onceKey */
  onceKey?: string;
};
```

### 3.3 出口条件、动态显示与点击效果（扩展 `page.exits[*]`）

在现有 `{ id, label, target }` 基础上追加可选字段：

```ts
export type ExitLockedMode = 'hide' | 'disable';

type PageExitInteractionExtension = {
  /** 可选开放条件；缺省表示始终开放 */
  condition?: ConditionExpr;
  /** 不满足 condition 时策略：hide=隐藏且其余选项自动重排（默认）；disable=置灰占位 */
  whenLocked?: ExitLockedMode;
  /** whenLocked === 'disable' 时展示的提示（如“需要《契约》”或“？？？”） */
  lockedHint?: string;
  /** 点击该出口跳页前执行的数值变更列表（0..16 条） */
  effects?: VariableMutation[];
};
```

### 3.4 页面入口门禁（`page.entryGuard`）

```ts
export type PageEntryGuard = {
  condition: ConditionExpr;
  /** block=阻止进入并停留原页弹出提示；redirect=自动跳转至 fallbackPageId */
  onFail: 'block' | 'redirect';
  /** onFail === 'redirect' 时必填，须指向存在的非自身页面 */
  fallbackPageId?: string | null;
  /** onFail === 'block' 时展示给读者的提示文案 */
  blockedHint?: string;
};
```

### 3.5 书级阅读框皮肤预设（`project.dialogueStyles`）

```ts
export type NineSliceInsets = { top: number; right: number; bottom: number; left: number }; // 0..200 px

export type DialogueStyle = {
  id: string;
  name: string; // 1..80 字符
  /** 阅读框在 1280×720 舞台中的默认矩形区域（百分比 0..1，便于自适应缩放） */
  boxRect: { x: number; y: number; width: number; height: number };
  /** 面板底色/边框（无贴图时的默认终端/经典样式） */
  backgroundColor: string; // #RRGGBB 或 #RRGGBBAA
  borderColor: string;
  borderWidth: number; // 0..16
  borderRadius: number; // 0..48
  padding: { x: number; y: number }; // 4..64
  /** 可选九宫格底图素材（指向工程 image 素材） */
  boxAssetId?: string | null;
  boxSlice?: NineSliceInsets;
  /** 文本排版 */
  textColor: string;
  speakerColor: string;
  fontSize: number; // 12..64，默认 24
  lineHeight: number; // 1.0..2.4，默认 1.5
  /** 逐字速度（字/秒），0 表示立即全显，默认 32 */
  charsPerSecond: number; // 0..120
  /** 选项按钮样式与可选贴图 */
  choiceLayout: 'stack' | 'row'; // 纵向居中叠排（默认）或横向等距
  choiceBgColor: string;
  choiceTextColor: string;
  choiceBorderColor: string;
  choiceAssetId?: string | null;
  choiceSlice?: NineSliceInsets;
  /** 可选继续角标贴图 */
  continueAssetId?: string | null;
};
```

- 顶层 `projectSchema` 新增：`dialogueStyles: z.array(dialogueStyleSchema).max(50).default(() => [])`。
- 编辑器内置一套**默认兜底样式**（不强制写入旧工程 `project.json`；当页面启用阅读框但 `styleId` 未指定或指向空时自动套用内置深色半透明经典框）。

### 3.6 页面阅读框与对白节拍（`page.dialogue`）

```ts
export type DialogueBeatAfter = 'next' | 'close' | 'choices';

export type DialogueBeat = {
  id: string;
  speaker: string; // 0..80 字符，空字符串表示旁白（隐藏说话人铭牌）
  text: string; // 0..2000 字符
  /** 可选节拍配音（指向工程 audio 素材），进入该节拍时播放，切下一句或离页自动停止 */
  voiceAssetId?: string | null;
  /** 可选显示条件：不满足时推进节拍自动跳过本句 */
  condition?: ConditionExpr;
  /** 读完本句推进时执行的数值变更（0..16 条） */
  effects?: VariableMutation[];
  /**
   * 读完本句后的去向（默认 'next'）：
   * - 'next'：继续下一条满足条件的节拍，若已到末尾则展开选项栏；
   * - 'close'：关闭阅读框回到画面探索（用于热区触发的 1～2 句独立互动对白，避免串进后续热区台词）；
   * - 'choices'：立即停在此句并展开当前页动态选项栏。
   */
  afterBeat?: DialogueBeatAfter;
};

export type PageDialogue = {
  enabled: boolean;
  /** 指向 project.dialogueStyles[*].id；缺省使用书级首个样式或内置默认样式 */
  styleId?: string | null;
  /** 进页是否自动展开并播放首条满足条件的节拍（默认 true；纯探索页可设为 false，仅由热区 jump-beat 唤起） */
  autoStart?: boolean;
  /** 本页节拍列表（0..200 条）；若为 0 条但 enabled=true 且 autoStart!==false，直接按该样式呈现动态选项栏 */
  beats: DialogueBeat[];
  /** 是否允许点击舞台空白处推进对白（当该处无热区命中时），默认 true */
  clickStageToAdvance?: boolean;
};
```

- **与原底部出口栏及热区的衔接规则**：
  - `page.dialogue?.enabled !== true`：保持现有 `Player` 底部 `<footer>` 出口按钮不变（仍支持出口 `condition / whenLocked / effects` 动态过滤与置灰）；
  - `page.dialogue?.enabled === true`：阅读框与选项栏直接叠显在 `1280×720` 舞台内，底部 `<footer>` 自动隐藏重复的出口按钮（仅保留状态提示与真正结束页的「从头开始」）；
  - 当阅读框当前处于打开态（正在播放对白或显示选项覆盖层）时，点击阅读框外舞台热区默认拦截（避免边点对白边误触背后物体）；若本句 `afterBeat === 'close'`，读完自动收起阅读框恢复热区点击；
  - `jump-beat` 动作可直接唤起对应节拍（即使 `autoStart === false` 或 `enabled === false` 也可按本页/默认皮肤临时弹框显示；若目标节拍带 `condition` 且当前不满足，则该次 `jump-beat` 安全跳过不弹框）。

### 3.7 页面画面热区与可点图层（`page.hotspots`）

```ts
export type HotspotKind = 'rect' | 'polygon' | 'layer';

export type Hotspot = {
  id: string;
  name: string; // 1..120 字符
  kind: HotspotKind;
  /** kind === 'rect' 时使用（页面像素坐标，基准 1280×720） */
  rect?: { x: number; y: number; width: number; height: number };
  /** kind === 'polygon' 时使用，3..24 个页面像素顶点 */
  points?: Array<{ x: number; y: number }>;
  /** kind === 'layer' 时必填，指向本页已有 Layer.id，命中盒实时跟随该图层采样后的位置与显隐 */
  targetLayerId?: string | null;
  /** 可选悬停提示文案 */
  tooltip?: string;
  /** 可选生效条件：不满足时该热区不可命中（也不显示手型指针） */
  visibleCondition?: ConditionExpr;
  /** 可选初始启用态，默认 true */
  enabled?: boolean;
};
```

### 3.8 页面可视化逻辑图（`page.interactionGraph`）

克制在 **4 类方块**（`event` / `condition` / `action` / `navigate`），绝不做通用脚本节点：

```ts
export type EventBlockTrigger =
  | { kind: 'hotspot-click'; hotspotId: string }
  | { kind: 'hotspot-hover'; hotspotId: string }
  | { kind: 'page-enter' }
  | { kind: 'timeline-marker'; markerId: string };

export type ActionBlockOp =
  | { kind: 'mutate-variable'; mutation: VariableMutation }
  | { kind: 'set-layer-visible'; layerId: string; mode: 'show' | 'hide' | 'toggle' }
  | { kind: 'play-sfx'; assetId: string; volumeDb?: number } // -60..+6, 默认 0
  | { kind: 'set-global-audio'; channel: GlobalAudioChannel; cueId: string | null }
  | { kind: 'jump-beat'; beatId: string } // 跳转到指定对白节拍并展开阅读框
  | { kind: 'show-notice'; message: string }; // 轻量读者提示条

export type NavigateBlockTarget =
  | { kind: 'exit'; exitId: string } // 复用页面出口（走出口条件、效果与目标页门禁）
  | { kind: 'page'; pageId: string }; // 直接跳往目标页（仍走目标页入口门禁）

export type InteractionNode =
  | { id: string; kind: 'event'; label?: string; x: number; y: number; trigger: EventBlockTrigger }
  | { id: string; kind: 'condition'; label?: string; x: number; y: number; condition: ConditionExpr }
  | { id: string; kind: 'action'; label?: string; x: number; y: number; action: ActionBlockOp; once?: boolean }
  | { id: string; kind: 'navigate'; label?: string; x: number; y: number; target: NavigateBlockTarget };

export type InteractionEdge = {
  id: string;
  source: string;
  /** event/action 用 'out'；condition 用 'true' | 'false' */
  sourceHandle: 'out' | 'true' | 'false';
  target: string;
};

export type PageInteractionGraph = {
  nodes: InteractionNode[]; // 0..120 个节点
  edges: InteractionEdge[]; // 0..240 条边
};
```

- **导出剥离**：`work-export` 保留 `nodes`（剔除编辑态坐标 `x, y` 与 `label`）与 `edges`，保证运行包精简且不泄露编辑画布排布。

### 3.9 校验规则（`validateProject` 与 `issues()` 诊断）
- **硬校验（`validateProject` 拒绝非法数据）**：
  - `variables` / `dialogueStyles` / `hotspots` / `beats` / `interactionGraph.nodes` ID 在各自作用域内唯一；
  - `VariableDef.initialValue` 类型匹配 `type`（`enum` 须在 `options` 内；`number` 须在 `[min, max]` 内）；
  - `dialogueStyles` 贴图 ID 须指向存在的 `image` 素材，`beats[*].voiceAssetId` 与 `play-sfx.assetId` 须指向存在的 `audio` 素材；
  - `hotspot(kind='layer').targetLayerId` 须指向本页图层；`entryGuard(onFail='redirect').fallbackPageId` 须指向存在且非自身的页面；
  - `interactionGraph.edges` 两端须指向本页存在的节点，`sourceHandle` 与源节点类型匹配（`navigate` 不可作源节点）。
- **静态诊断告警（`issues()`，不阻断编辑与保存）**：
  - **潜在死路提示**：某页所有出口都挂了 `condition` 且均无无条件出口、同时也没有可修改变量或跳转页面的交互逻辑时，提示「本页全部出口均附带条件，若条件同时不满足读者可能无法继续」；
  - **页面门禁回环提示**：`entryGuard` 的 `redirect` 链路形成环路时标红告警。
- **引用完整性与删除/变更策略（统一契约，保证 `validateProject` 始终通过）**：
  - **`variable.delete` 采用引用拦截（`VARIABLE_IN_USE`）**：若变量仍被任何出口条件/效果、页面门禁、对白节拍、热区显示条件或逻辑方块引用，拒绝删除并列出中文引用位置（与 `asset.delete` 保持一致，避免静默删规则导致门禁意外失效）；`variable.patch` 修改 `type` 或删减枚举值时，若现有引用规则不再兼容同样阻断提示；
  - **其余实体删除采用同一步原子级联清理（单步可撤销）**：
    - `page.delete`：清理引用该页的 `entryGuard.fallbackPageId`（自动切回 `onFail: 'block'`）及 `navigate(kind='page')` 节点；
    - `layer.delete` / `clips.delete`：清理本页指向该图层的 `hotspot(kind='layer')` 及 `set-layer-visible` 节点（及其相连边）；
    - `exit.delete` / `marker.delete` / `audioCue.delete` / `hotspot.delete`：同一步清理指向该 ID 的逻辑节点/边（`set-global-audio` 中被删 `cueId` 置 `null`）；
    - `dialogueStyle.delete`：将引用该样式的页面 `dialogue.styleId` 置 `null` 回退默认样式。

---

## 4. 统一运行时解释器（`src/core/interaction-runtime.ts`）

纯函数模块，零 React / DOM 依赖，便于 100% 单元测试覆盖，并被编辑器 `Player` 与 `work-export` 离线阅读器共同调用。

### 4.1 会话运行态（`InteractionSession`）
```ts
export type InteractionSession = {
  variables: Record<string, VariableValue>;
  triggeredOnce: Set<string>;
  /** 当前页内被动作块动态覆盖显隐的图层（离开本页自动清空） */
  layerVisibility: Record<string, boolean>;
  /** 仅编辑器预览调试器展示的最近 50 条事件轨迹 */
  trace: Array<{ at: number; summary: string }>;
};
```
- 初始值来自 `project.variables[*].initialValue`；每次点击「从头开始」或重开预览弹窗均新建全新 `InteractionSession`，绝不回写 `project`。

### 4.2 进页与门禁结算（事务性语义）
1. **带事务的门禁结算**：从出口点击或 `navigate` 进入目标页时，先在运行态副本上应用 `exit.effects`，再评估目标页 `entryGuard`：
   - 若通过：提交运行态副本并切页；
   - 若 `onFail === 'redirect'`：沿 `fallbackPageId` 重定向并复评新页门禁（最多连续跳转 **8 次**，超过按 `block` 熔断）；重定向成功则提交运行态副本；
   - 若 `onFail === 'block'`：**回滚本次 `exit.effects`**，保持停留在原页并弹出 `blockedHint || '暂不满足进入条件'`（既允许出口先加分/给钥匙再过门，又防止反复点击被锁大门重复扣金币或刷计数）。
   - **首次进入兜底**：阅读器首次打开 `startPageId` 或作者点击「从当前页预览」直接落到某页时（尚无上一页可退回），若该页 `entryGuard` 为 `block` 则自动放行并在调试轨迹记录提醒，避免作者预览受阻。
2. 成功进页后：
   - 清空上一页的 `layerVisibility`；
   - 按拓扑顺序触发所有 `event(kind='page-enter')` 节点；
   - 若 `page.dialogue?.enabled` 且 `page.dialogue.autoStart !== false`：定位首条满足 `condition` 的 `beat`；若存在则启动逐字打字机计时并播放 `voiceAssetId`；若全部节拍均被跳过（或 `beats` 为空），直接展开当前页动态选项栏。
3. 页内播放时钟每跨过一个 `page.markers[*].at`，派发一次 `event(kind='timeline-marker', markerId)`。

### 4.3 阅读框、条件动态选项与无出口页处理
- **逐字显现与推进**：
  - `charsPerSecond > 0` 时按时间逐字显现（逗号/句号/问号/感叹号/省略号自动加轻微停顿）；
  - 点击阅读框（或按 `Space` / `Enter`）：若当前句未显示完 → 立即补全整句；若已完整 → 执行当前 `beat.effects` → 停止当前节拍配音 → 按 `beat.afterBeat`（默认 `'next'`）结算：
    - `'close'`：关闭阅读框回到画面探索；
    - `'choices'`：停在当前句并立即展开当前页动态选项栏；
    - `'next'`：查找下一条满足 `condition` 的节拍；若已无后续节拍则保持末句可见并展开选项栏。
- **动态选项渲染与零出口页区分**：
  - 对 `page.exits` 逐条求值 `condition`：
    - 满足 → 正常可点；
    - 不满足且 `whenLocked === 'hide'`（默认）→ 从 DOM 过滤，剩余选项按 `choiceLayout` 自动居中/等距重排（3 项自然变 2 项，绝不留空洞）；
    - 不满足且 `whenLocked === 'disable'` → 置灰禁用并展示 `lockedHint`（缺省显示「条件未满足」）。
  - **纯探索/解谜页不误报结束**：当页内当前 0 个可见出口时：
    - 若本页存在可触发跳转或修改变量的活跃热区/交互图（例如地图页、需要点热区解锁出口的房间页），**不显示「本次阅读结束」**，改为轻量状态提示「点击画面探索」；
    - 仅当本页既无可用出口、又无任何可推进剧情的活跃热区/交互逻辑时，才显示「本次阅读结束」（`exits.length === 0`）或「当前无可继续选项 · 从头开始」（全部出口被条件隐藏）。

### 4.4 热区命中、图层显隐覆盖与逻辑图执行
- **与图层可见性及时间线窗口的协作规则**：
  - 作者在「页面编辑」中可直接将初始隐藏的互动道具（如「钥匙」）设为 `layer.visible = false`；
  - `export-work.ts` 会自动识别本页 `interactionGraph` 中被 `set-layer-visible` 引用的图层，即使其初始 `layer.visible === false` 仍予保留并拷贝其图片素材（未被交互引用的隐藏图层继续按原规则剥离）；
  - 在 `Scene` 播放态采样中，`session.layerVisibility[layerId]` 优先覆盖 `layer.visible` 与时间线窗口（`show` 强制显出，`hide` 强制隐藏，`toggle` 对当前最终可见态取反），使「点木箱显钥匙」不受初始隐藏或时间线时长截断限制。
- **热区命中与逻辑图执行**：
  - 当阅读框/选项覆盖层未展开时，舞台热区叠加层按逆序（后建在上）命中，跳过 `enabled === false` 或 `visibleCondition` 为假的热区；`kind === 'layer'` 同步检查该图层当前最终可见态（含 `layerVisibility` 覆盖）。
  - 命中 `click` / `hover` 后，从匹配的 `event` 节点出发按广度/队列顺序执行有向边：
    - **熔断上限**：单次事件触发最多执行 **`MAX_GRAPH_STEPS = 64`** 个节点，防止循环连线卡死；
    - **`action` 节点**：若 `node.once` 为真且已存在于 `session.triggeredOnce`，跳过执行；否则执行动作并写入 `trace`；
    - **`set-global-audio`**：调用共享 `AudioPlaybackEngine` 立即切换/停止对应通道；
    - **`play-sfx`**：通过共享 `AudioPlaybackEngine` 播放单次短音效（离线 `file://` 自动走安全降级音量）；
    - **`jump-beat`**：若页面有对应节拍且其 `condition` 满足（或无条件），立即打开阅读框切至该节拍并启动逐字与配音；
    - **`navigate`**：遇到首个有效跳转即停止本轮后续节点执行并进入目标页门禁结算。

### 4.5 编辑器预览「数值调试器」
- 在编辑器预览弹窗顶部（`!reader` 时显示，**导出读者包完全不渲染**）新增可折叠按钮 **`调试数值`**（当工程有变量或逻辑图时默认可见，折叠不挡画面）：
  - 实时列出全部变量，支持直接改数字/切布尔/选枚举并立刻重新评估当前页动态选项与热区显隐；
  - 展示最近 10 条触发轨迹（如 `点击热区「木箱」→ 变量「金币」+10 → 显示图层「钥匙」`）；
  - 提供一键「重置全部变量」。

---

## 5. UI 与交互设计（方案 A）

### 5.1 顶栏四工作区补齐
- [CommandRibbon.tsx](../../src/ui/CommandRibbon.tsx) 右侧工作区切换补齐为 4 项：**`流程编排`** ｜ **`素材处理`** ｜ **`页面编辑`** ｜ **`交互设计`**。
- 点击「交互设计」时：若当前已有选中页直接进入；若当前在流程/素材处理且未选中页面，自动选中 `project.startPageId` 或首页进入（工程无页面时禁用）。
- 顶栏中左在 `interaction` 模式仅保留高价值快捷按钮：**`＋ 矩形热区`**、**`＋ 多边形热区`**、**`＋ 对白节拍`** 与 **`导入素材`**，确保在 1366px～1440px 视口下不产生文字截断。

### 5.2 「交互设计」工作区三栏 + 中区上下分屏
遵循既定终端风格与 8 套主题变量，独立布局（不污染 `PANEL_REGISTRY` 与 `edit/flow/review` 预设）：
1. **左栏（默认 240px，可收起）** — 三个精简页签：
   - **`交互对象`**：本页热区列表（带橙色/青色分类色标）、本页出口条件列表、页面入口门禁入口；
   - **`变量表`**：全书隐藏变量 CRUD（名称、类型、初值、范围/枚举项、备注），点选即看引用次数；
   - **`阅读框`**：全书皮肤预设管理（新建/复制/删除、九宫格贴图与边距设置、字体/颜色/逐字速度）+ 本页启用开关。
2. **中上：交互画布（默认占中区 54% 高度，可拖分割条或一键最大化/收起）**：
   - 复用 `Scene` 渲染当前页 `1280×720` 静态画面（只读舞台，不误拖页面图层），上覆三类**分类色标叠加层**：
     - **橙色虚线框（`#f59e0b`）**：独立矩形/多边形热区（支持画布直接拖拽移动、8 向缩放、多边形加点/拖点）；
     - **青色描边（`#06b6d4`）**：已绑定交互的页面图层；未绑定图层可按住快捷工具点击一键转化为可点图层热区；
     - **紫色预览框（`#a855f7`）**：启用阅读框时实时叠显当前皮肤与选中节拍效果（含选项栏位置预览），支持拖拽框体直接改 `boxRect`。
   - **双向联动**：点击画布上任意热区/可点图层 → 下方逻辑图自动居中并高亮关联的 `event` 方块；点击逻辑图内任意涉及热区/图层的方块 → 上方画布对应元素闪烁高亮。
3. **中下（默认占中区 46% 高度）** — 两个子标签：
   - **`逻辑图`**：复用 `@xyflow/react` 渲染 4 类彩色编码方块（事件-橙 / 条件菱形-琥珀 / 动作-青 / 路由-酸黄），顶部快捷栏提供 **`＋ 事件`** / **`＋ 条件`** / **`＋ 动作`** / **`＋ 跳转`** 与一键整理排布；支持框选移动、拖线连接、`Delete` 删除与单步撤销；
   - **`对白节拍`**：紧凑表格/卡片序列管理本页台词（说话人、正文、配音选择与试听、显示条件徽标、读后数值变更、拖拽/上下按钮调序）。
4. **右栏（默认 300px，可收起）** — 上下文属性检查器：
   - 选中热区时提供 **「一步直绑」** 快捷区（如选择“点击后 → 跳往某页 / 改某变量 / 切图层显隐 / 播音效”），点击确定自动在逻辑图生成连通的 `event → action/navigate` 方块，零门槛上手；
   - 选中逻辑方块、对白节拍、出口条件、页面门禁或变量时，原地展示对应表单。

### 5.3 与「页面编辑」和「流程编排」的轻联动
- **页面编辑画布**：顶部工具条新增一个轻量开关 **`阅读框参考`**（默认关），开启后在画布上以半透明不可点虚线框叠显本页阅读框区域，方便作者摆角色立绘时避免被对话框遮脸。
- **流程编排画布**：
  - 有 `entryGuard` 的页面卡片标题栏旁显示轻量条件锁徽标（悬停看中文条件摘要）；
  - 有 `condition` 的出口行显示菱形条件徽标；
  - 流程视图原有连线、排序与操作 100% 不变。

---

## 6. 命令、素材保护、作品导出与边界

### 6.1 原子命令（全部进 `CommandService`，单步可撤销）
- `variable.add` / `variable.patch` / `variable.delete`（删除或改类型破坏现有引用时按 `VARIABLE_IN_USE` 拦截并报引用位置，避免门禁静默失效）
- `dialogueStyle.add` / `dialogueStyle.patch` / `dialogueStyle.delete`（删除样式时自动将引用该样式的页面 `styleId` 置空回退默认）
- `page.setEntryGuard`（`{ pageId, guard: PageEntryGuard | null }`）
- 扩展既有 `exit.patch`：支持 `condition`、`whenLocked`、`lockedHint`、`effects`
- `dialogue.patch`（`{ pageId, dialogue: PageDialogue | null }`）
- `hotspot.add` / `hotspot.patch` / `hotspot.delete`（删除热区时同步清理引用该热区的 `event` 触发节点及相关边）
- `interactionGraph.set`（`{ pageId, graph: PageInteractionGraph }`，用于节点增删、连线、一步直绑、排布提交，保持单步原子撤销）
- 同步扩展既有 `page.delete`、`layer.delete`、`clips.delete`、`exit.delete`、`marker.delete`、`audioCue.delete` 对交互引用的同一步原子级联清理。

### 6.2 素材引用保护（`src/core/assets-cleanup.ts`）
`referencedAssetIdsInPages` / `assetUsageInPages` / `scanUnusedAssets` 同步统计：
- `project.dialogueStyles[*]` 的 `boxAssetId` / `choiceAssetId` / `continueAssetId`；
- `page.dialogue.beats[*].voiceAssetId`；
- `page.interactionGraph.nodes[*]` 中 `action.kind === 'play-sfx'` 的 `assetId`。
安全删除素材时提示明确中文归属（如“正被阅读框样式「羊皮纸」使用”或“正被《林间来信》交互动作使用”）。

### 6.3 作品导出（`src/core/export-work.ts` & `src/player/book.ts`）
- 白名单仅导出可达页面实际用到的 `dialogueStyles`、`variables` 及相关图片/音频素材，并剥离编辑态字段（`VariableDef.note`、`InteractionNode.x/y/label`）；
- `ExportCapability` 按需补报 `'variables'`、`'dialogue'`、`'interaction'`；
- 旧工程不含上述字段时导出包 JSON 与素材集合 **100% 零变化**；
- `file://` 离线双击打开导出目录时，所有条件、变量、阅读框九宫格、逐字播放、热区点击、逻辑图执行与音效降级均 100% 可用。

---

## 7. 三阶段实施与验收路径

按统一数据模型拆成 3 个顺序递进、每段独立可验证的阶段：

- **阶段 1：核心数据模型、隐藏数值表、流程门禁、条件动态选项与预览数值调试器**
  - 落地 `src/core/project.ts` 完整 schema 与命令、`src/core/interaction-runtime.ts` 解释器、`assets-cleanup.ts` 保护、`export-work.ts` 与 `book.ts` 白名单；
  - 落地「交互设计」第 4 工作区壳子 + 左栏「变量表」+ 出口条件/页面门禁编辑 + 流程画布条件锁徽标 + `Player` 门禁/动态选项与编辑器「数值调试器」；
  - 验收：单测覆盖条件求值、防刷分、重定向防环、导出白名单；真实 Electron 验证 3 选 2 动态选项重排、置灰提示、门禁拦截/重定向、数值调试器实时切换与离线导出。
- **阶段 2：书级阅读框皮肤（九宫格）、逐字对白节拍与页面编辑「阅读框参考」**
  - 落地左栏「阅读框」样式预设管理、中下「对白节拍」编辑、中上画布紫色阅读框拖拽预览、`Player` 舞台内阅读框渲染（九宫格 + 逐字打字机 + 点击补全/推进 + 节拍配音 + 接管动态选项栏）以及「页面编辑」画布防遮脸参考线；
  - 验收：单测与真实 Electron 验证皮肤切换、九宫格贴图、逐字补全推进、条件跳过节拍、节拍配音切句停止及离线导出阅读。
- **阶段 3：画面热区/可点图层色标 + React Flow 4 类方块逻辑图与双向联动**
  - 落地中上画布矩形/多边形热区标绘与可点图层转化（橙/青/紫分类色标）、中下 React Flow 4 类方块逻辑图、右栏「一步直绑」生成连通方块、画布↔逻辑图双向高亮、`Player` 热区命中与全 6 类动作执行（变量、显隐、音效、全局音频切曲、跳对白、提示条）；
  - 验收：新增 `scripts/interaction-design-acceptance.mjs` 完整覆盖四工作区切换、热区绘框、一步直绑、逻辑图拖线、双向高亮、预览交互与离线导出，并跑通全量桌面专项、打包部署至 `E:/Test/Ubfoldia` 与包体复验。

---

## 8. 交由实现者自决的细节（Left to the Builder）
- 逻辑图默认自动排布算法（如简易分层从左到右间距）与节点卡片内部紧凑视觉样式（复用项目现有 CSS 变量即可）；
- 多边形热区绘制时的双击收尾 / Esc 取消手感细节与最小热区尺寸钳制（建议 ≥ 16×16 px）；
- 逐字打字机标点停顿毫秒微调（建议普通字按 `1000 / charsPerSecond`，句末标点 ×3 倍间隔）；
- 九宫格贴图在浏览器端采用标准 CSS `border-image-source` + `border-image-slice` 实现，确保零额外依赖且在 `file://` 与 HTTP 下一致。
