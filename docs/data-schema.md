# 工程数据模型与命令参考（`schemaVersion: 1`）

本文档整理自 `src/core/project.ts`、`src/core/text-style.ts`、`src/core/interaction-model.ts`、`src/core/audio-effects.ts` 与 `src/core/export-work.ts`，用于指导二次开发、MCP 扩展、脚本校验与离线运行包理解。

---

## 1. 工程顶层结构（`project.json`）

所有工程校验通过 Zod 严格模式（`.strict()`）执行；**未知 `schemaVersion`、未知字段或非法引用会被拒绝加载/修改**。新特性均以可选字段在 `schemaVersion: 1` 内渐进扩展，旧工程无需破坏性迁移。

| 字段 | 类型 | 约束与说明 |
| --- | --- | --- |
| `schemaVersion` | `1` | 固定字面量 `1` |
| `id` | `string` | 工程唯一标识（`1..128` 字） |
| `name` | `string` | 工程名（`1..300` 字） |
| `revision` | `integer` | 非负递增修订号，每次成功执行命令自增 `1`（供乐观锁与幂等检查） |
| `width` / `height` | `integer` | 画布逻辑尺寸（`200..4096`） |
| `startPageId` | `string \| null` | 起点页面 ID；草稿允许为 `null`，但导出作品前必须指定 |
| `pages` | `Page[]` | 最多 `1000` 页 |
| `assets` | `Asset[]` | 最多 `10000` 项，相对路径正则 `^assets/[a-zA-Z0-9_-]+\.(png\|jpg\|jpeg\|webp\|mp3\|wav\|m4a)$` |
| `assetBins` | `AssetBin[]` | 可选嵌套素材箱（最多 `500` 个，最大深度 `8` 级，根级 `parentId: null`） |
| `audioCues` | `AudioCue[]` | 可选跨页全局音频卡（最多 `200` 张，`bgm` / `ambience` 通道，`play` / `stop` 模式） |
| `variables` | `VariableDef[]` | 可选书级隐藏数值（最多 `200` 个，类型 `number` / `boolean` / `enum`） |
| `dialogueStyles` | `DialogueStyle[]` | 可选阅读框皮肤定义（最多 `50` 套，支持九宫格贴图 `NineSliceInsets`） |

> 像素处理稿不写入 `project.json`，而是按处理稿 ID 保存在工程同级 `studio/` 目录；成品发布为 PNG 后作为标准 `Asset`（携带可选 `sourceDocId` 与 `contentVersion`）归档进 `assets/`。

---

## 2. 页面实体（`Page`）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` / `name` | `string` | 页面标识与名称（`1..300` 字） |
| `position` | `{ x, y }` | 流程编排画布坐标（仅编辑态，导出时剔除） |
| `minimumDuration` | `number?` | 可选页时长下限（`0.1..3600` 秒） |
| `layers` | `Layer[]` | 图层列表（最多 `1000` 个，数组索引 `0` 为最底层，尾部在最前） |
| `exits` | `PageExit[]` | 出口列表（最多 `1000` 个），含 `label`、`target` 及可选 `condition`、`whenLocked`（`hide` / `disable`）、`lockedHint`、`effects` |
| `objectTracks` | `ObjectTrack[]` | 对象轨（最多 `1000` 条，从前到后排序，含 `locked`、`visible`） |
| `audioTracks` | `AudioTrack[]` | 本地音频轨（最多 `64` 条，含 `muted`、`locked`、`solo?`、`gainDb?`） |
| `audioClips` | `AudioClip[]` | 本地音频片段（最多 `4000` 个，时长 `0.05..3600` 秒，支持增益、淡变、声像、滤镜、关键帧） |
| `markers` | `PageMarker[]` | 页面绝对时刻标记（最多 `500` 个，仅编辑态，导出剔除） |
| `globalAudio` | `{ bgm?, ambience? }` | 跨页音频通道绑定与单页覆写：`cueId`、`override`（`follow` / `duck` / `ignore`）、`duckDb`（`-40..0`） |
| `entryGuard` | `PageEntryGuard?` | 页面入口条件门禁 |
| `dialogue` | `PageDialogue?` | 本页逐字对白节拍（最多 `200` 拍，每拍含 `after: 'next' \| 'close' \| 'choices'`） |
| `hotspots` | `Hotspot[]?` | 画布矩形/多边形热区（最多 `1000` 个，从后到前排序） |
| `interactionGraph` | `PageInteractionGraph?` | 四类方块逻辑图（最多 `120` 节点、`240` 连线；导出时剔除编辑坐标） |
| `background` | `#RRGGBB` | 基础纯色底色（兼容旧工程） |
| `backgroundStyle` | `PageBackgroundStyle \| null?` | 可选高级背景：`solid`、`gradient`（`linear` / `radial`、`angle: 0..360`、`from` / `to`）、`image`（`assetId`、`fit: cover \| contain \| fill`、`opacity: 0..1`） |
| `transition` | `PageTransition` | 入页转场：`type`（`none` / `fade` / `fade-black` / `fade-white` / `push` / `cover` / `reveal` / `wipe` / `zoom`）、`duration`（`0.05..5` 秒）、`direction?`、`easing?`、`enabled?` |
| `endBehavior` | `PageEndBehavior?` | 页尾行为：`mode`（`hold` / `auto-next`）、`delay?`（`0..30` 秒，缺省 `0.5`） |
| `music` / `voice` | `Track \| null` | 旧版双音轨兼容字段（加载与导出前经归一化迁移） |

---

## 3. 图层、动效与活文字（`Layer`）

- **时间与组织**：`appearAt`（`0..3600` 秒，精度 `1 ms`）、`duration`（`0.1..3600` 或 `null` 表示持续到页尾）、`trackId`、`groupId`、`enabled`（播放开关）、`visible`（可见开关）、`locked`（图层自锁）。
- **静态几何与外观**：`type`（`text` / `image`）、`x`、`y`、`width`、`height`（`<= 20000`）、`flipX?`、`flipY?`、`pivot`（归一化 `0..1` 锚点，默认 `0.5, 0.5`）、`crop`（非破坏性归一化裁剪框）。
- **运动轨迹与关键帧（`motion`）**：
  - 支持旁路开关 `enabled?`、`delay`、`duration`、`uniformScale?`、`staticScale?`、`staticScaleY?`、`staticAngle?`；
  - `rotation` / `translate` / `scale` 每轨最多 `64` 个关键帧，按 `at` 严格递增且不超过 `motion.duration`；
  - 每个关键帧支持缓动 `easing`（`linear` / `ease-in` / `ease-out` / `ease-in-out` / `hold` / `bezier`）与归一化三次贝塞尔控制点 `[x1, y1, x2, y2]`（`x ∈ [0, 1]`，`y ∈ [-2, 3]` 支持预备/过冲）；
  - `translate` 关键帧额外支持空间贝塞尔切线手柄 `inHandle` / `outHandle`（相对节点自身的 `{ dx, dy }`，范围 `±10000`）。
- **不透明度（`opacity`）**：支持旁路开关 `enabled?`、基础值 `value`（`0..1`）与最多 `64` 个关键帧。
- **一键进出场动效（`enterAnimation` / `exitAnimation`）**：
  - 预设枚举（10 种）：`none`、`fade`、`float`、`fly`、`zoom`、`pop`、`wipe`、`typewriter`、`text-fade-char`、`text-line`（后三种文字显现预设仅允许用于 `type === 'text'`）；
  - 参数：`duration`（`0.05..30` 秒）、`direction?`、`distance?`、`scaleFrom?`、`easing?`、`bezier?`、`angleFrom?`（`±360°`）、`damping?`（`0..1`）、`textSoftness?`（`0..1`）。
- **活文字样式（`textStyle`）**：
  - 仅允许用于文字图层（向图片图层写入 `textStyle` 会被 `validateProject` 与命令层拒绝）；
  - 顶层 `text`（上限 `100000` 字）、`fontSize`（`1..500`）、`color`、`align` 为兼容主字段；`textStyle` 增量扩展字重、斜体、字体回退链（经 `safeFontFamilyStack` 过滤防 CSS 注入）、行高、字距、横/竖排（`writingMode`）、点文字/框文字模式（`frameMode`）、纯色/多色标渐变填充、描边、阴影与圆角底框。

---

## 4. 音频参数边界

| 常量 / 字段 | 范围与语义 |
| --- | --- |
| `MIN_AUDIO_GAIN_DB` / `MAX_AUDIO_GAIN_DB` | `-60 dB` ～ `+15 dB`（`+15 dB` 约 `5.62×` 线性增益）；`gainDb: null` 表示静音（`-∞`） |
| `MIN_AUDIO_SPLIT_SECONDS` | `0.05` 秒（`audio.split` 切分后任一片段的最小时长） |
| `fadeIn` / `fadeOut` | `{ duration, curve: 'linear' \| 'equal-power' }` |
| `pan` | `-1`（左）～ `+1`（右），`0` 居中 |
| `filter` | `{ type: 'none' \| 'muffled' \| 'phone' \| 'reverb', mix: 0..1, enabled }` |
| `audioEffects` | `volumeEnabled?`、`panEnabled?`、`gainKeyframes`（最多 `64` 帧）、`panKeyframes`（最多 `64` 帧），时间基准为页内秒 |

---

## 5. `CommandService` 命令清册

所有对工程的写操作都必须通过 `CommandService.execute(command)` 执行，自动完成 Zod 校验、业务规则校验、版本 `revision` 递增与撤销栈入栈。当前共注册 **58 个命令**：

| 领域 | 命令列表 |
| --- | --- |
| **页面与流程（9）** | `page.add`、`page.delete`、`page.patch`、`start.set`、`exit.add`、`exit.patch`、`exit.delete`、`pages.move`、`pages.patch` |
| **图层与排版（7）** | `layer.add`、`layer.patch`、`layer.delete`、`layer.move`、`layer.duplicate`、`layer.reorder`、`layers.batchPatch` |
| **素材与素材箱（8）** | `bin.add`、`bins.add`、`bin.patch`、`bin.delete`、`asset.add`、`asset.patch`、`asset.move`、`asset.delete` |
| **轨道与本地音频（8）** | `track.add`、`track.delete`、`track.reorder`、`track.patch`、`audio.add`、`audio.patch`、`audio.delete`、`audio.split` |
| **跨页全局音频（5）** | `audioCue.add`、`audioCue.patch`、`audioCue.delete`、`globalAudio.assign`、`globalAudio.override` |
| **标记与时间线编组/剪贴板（9）** | `marker.add`、`marker.patch`、`marker.delete`、`clips.delete`、`clips.setEnabled`、`clips.group`、`clips.ungroup`、`clips.move`、`clips.paste` |
| **交互设计（12）** | `variable.add`、`variable.patch`、`variable.delete`、`dialogueStyle.add`、`dialogueStyle.patch`、`dialogueStyle.delete`、`page.setEntryGuard`、`dialogue.patch`、`hotspot.add`、`hotspot.patch`、`hotspot.delete`、`interactionGraph.set`（出口门禁与效果复用 `exit.patch`） |

### 关键业务校验规则

1. **图层自锁（`layer.locked`）**：处于自锁状态的图层拒绝除「仅解锁 `locked: false`」以外的全部改写，拒绝删除、重排、所在轨道删除/排序及剪贴板覆盖；粘贴副本自动清除 `locked`。
2. **轨道锁（`track.locked`）**：锁轨拒绝该轨上所有结构改动（位移、裁剪、增删、贴入），但允许该轨上**未自锁**的图层/音频切换 `enabled` 播放开关。
3. **跨字段约束**：`track.patch` 严格区分对象轨（仅允许 `name` / `locked` / `visible`）与音频轨（仅允许 `name` / `locked` / `muted` / `solo` / `gainDb`）；图片图层禁止携带 `textBox`、`textStyle` 或文字专属动画预设。
4. **外部 Agent 信封（`Envelope`）**：外部 MCP 写工具统一包裹 `{ projectId, requestId, expectedRevision }`，由 `AgentService` 结合 `BoundedReceiptStore` 校验冲突（`REVISION_CONFLICT`）与重放幂等性（`REQUEST_REUSED`）。

---

## 6. 离线运行包格式（`book.json` & `manifest.json`）

导出作品由 `src/core/export-work.ts` 归一化与脱敏生成（独立格式版本 `EXPORT_FORMAT_VERSION = 1`）：

- **白名单裁剪**：从 `startPageId` 做可达图遍历，丢弃不可达页面、未引用素材、被禁用/纯隐藏/纯静音内容，以及 `position`、`markers`、`groupId`、`locked`、`relativePath`、全局音频卡画布坐标与逻辑图节点坐标等编辑态字段。
- **能力声明（`ExportCapability`）**：在 `manifest.json` 中静态声明作品所需播放能力（`scene-v1`、`audio`、`global-audio`、`audio-effects`、`effects-keyframes`、`crop`、`transitions`、`variables`、`dialogue`、`interaction`）。
- **只读还原**：离线播放器通过 `src/player/book.ts` 的 `toRuntimeProject(book)` 将只读 `book.json` 补齐默认占位后送入与桌面预览完全一致的 `Playback` 内核渲染。
