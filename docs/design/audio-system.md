# 全局音频与音频效果体系设计稿（`audio-system`）

**状态：方案 A 已实现，待 001 复验（2026-12-03）。** 关联：[Q-023](../../QUESTIONS.md#q-023) · [FB-010](../../FEEDBACK.md#fb-010) · [FB-015](../../FEEDBACK.md#fb-015) · [交互与音频构想备忘](interaction-and-audio-ideas.md)。

本文定义 Ubfoldia 的完整音频架构升级：在「流程编排」中引入独立的**「音频视图」与可横跨多列的长方形音频卡片**实现跨页长音频宏观编排，在「页面编辑」时间线同步呈现**「全局音频轨」**与片段波形/剪裁/淡入淡出拖手，并将对标 Premiere Pro 的**音频组件效果（分贝 `dB`、关键帧包络、淡入淡出、声像、滤镜）**收编进既有「效果控件」面板，同时正式退役旧版右侧「音频」占位标签。

---

## 1. 意图与目标

### 1.1 要解决的核心问题
1. **跨页配乐断档**：当前 [Playback.tsx](../../src/player/Playback.tsx) 在每次翻页（`navigate`）时无条件停止所有音频，无法让一首背景音乐或环境音自然横跨多个章节页面不中断播放。
2. **音频表现粗糙**：当前 [timeline-sound.ts](../../src/ui/timeline-sound.ts) 与播放端只用裸 `HTMLAudioElement.volume`（`0..1`），缺少专业剪辑常用的分贝（`dB`）与正向增益、音量关键帧包络（如配音时压低 BGM）、淡入淡出斜坡、左右声像和基础空间滤镜，也没有波形预览和一键剪开。
3. **入口分散与老占位标签冗余**：旧版右侧栏「音频」标签只是把片段参数折叠成原始数字框，与「时间线」「效果控件」重复割裂。

### 1.2 目标（Goals）
- **宏观清晰不串线**：在「流程编排」提供 **`[ 流程视图 ｜ 音频视图 ]`** 双视图切换；流程视图保持 100% 纯净不显示音频卡片，音频视图里用可横跨多列的长方形音频卡 + 一键框选绑定页面，一眼看清全书配乐版图。
- **微观同步可微调**：在「页面编辑」时间线顶部固定同步一条只读归属、可覆写策略的**「全局音频轨」**（跟随 / 本页压低 / 本页忽略），页内局部音轨继续负责台词配音与动作卡点。
- **效果控件音画合一**：选中画面图层看视觉效果，选中音频片段看音频效果（分贝 `dB` 关键帧与曲线编辑器、淡入淡出、声像、轻量滤镜、偏移/循环），正式退役旧右侧「音频」占位标签。
- **全链路一致与向后兼容**：保持 `schemaVersion: 1` 旧工程 100% 兼容；编辑器预览、预览弹窗与 `work-export` 离线网页成品包共用同一套播放语义（含 `file://` 双击离线安全降级，绝不因浏览器 CORS 静音）。

### 1.3 非目标与反目标（Non-Goals & Anti-Goals）
- **不做重型 DAW（数字音频工作站）**：不引入多段 EQ 参量均衡器、压缩/限幅器插件链、MIDI 编曲、麦克风录音或外部音频转码（FFmpeg）。
- **反目标（绝不能发生）**：
  1. 绝不以“音频卡片几何坐标覆盖页面”来隐式决定归属——防止在流程视图整理排序或移动卡片后整书配乐悄然错乱；
  2. 绝不在流程视图中堆砌音频连线干扰叙事结构阅读；
  3. 绝不让「清理未引用素材」误删仅被全局音频卡引用的 BGM/环境音文件，也绝不让 `work-export` 漏拷贝全局音频卡素材；
  4. 绝不让离线双击 `file://` 导出的成品网页因 Web Audio 跨域限制变成静音。

---

## 2. 架构方案对比与已选路线

| 维度 | 方案 A（已选定）：显式绑定关系 + 自由跨列音频卡 | 方案 B（已淘汰）：纯几何矩形覆盖判定 |
| --- | --- | --- |
| 归属依据 | `project.audioCues` + `page.globalAudio` 显式引用 `cueId` | 按音频卡矩形框在画布上覆盖到的页面实时计算 |
| 整理排序与移动卡片 | 在流程视图拖页或一键整理排序，配乐归属 100% 稳定不变 | 整理排序或微移卡片即导致页面脱框、配乐错乱丢失 |
| 同列多分支支线 | 同一层级列上下两条支线（如和平线/危机线）可分别连不同 BGM 卡 | 矩形框难以区分同列交错的支线页面 |
| 撤销与扩展 | 框选 N 页一键绑定 = 1 条原子撤销命令；未来「交互设计」可直接按 `cueId` 条件切曲 | 无法稳定引用音频卡状态，交互扩展困难 |

**最终决策**：采用 **方案 A**。

---

## 3. 数据模型（`schemaVersion: 1` 向后兼容扩展）

所有新增字段均带默认值或为可选字段，旧工程打开行为 100% 不变。

### 3.1 工程级全局音频卡（`project.audioCues`）

```ts
export type GlobalAudioChannel = 'bgm' | 'ambience';

export type AudioCue = {
  id: string;
  name: string;
  /** 固定两条全局通道：背景音乐 / 环境音，互不冲突 */
  channel: GlobalAudioChannel;
  /** 'play' = 播放/切换曲目；'stop' = 淡出停止该通道 */
  mode: 'play' | 'stop';
  /** mode === 'play' 时必填，指向工程内 audio 类型 Asset */
  assetId: string | null;
  /** 基础增益（分贝），-60 .. +6，默认 0 */
  volumeDb: number;
  /** 默认 true */
  loop: boolean;
  /** 从静音起播时的淡入秒数（0 .. 15，默认 0.4） */
  fadeIn: number;
  /** 停止时的淡出秒数（0 .. 15，默认 0.6） */
  fadeOut: number;
  /** 与上一页不同曲目切换时的交叉淡化秒数（0 .. 15，默认 0.8） */
  crossfade: number;
  /** 音频视图中的长方形卡片几何信息（仅作者态，work-export 剥离） */
  x: number;
  y: number;
  width: number; // 180 .. 2400，默认 320，可拖拽左右边横跨多个层级列
  /** 可选主题色标，缺省按通道着色（BGM 暖琥珀/酸黄，环境音青蓝，停止卡中性灰） */
  color?: string;
};
```

- 顶层 `projectSchema` 新增 `audioCues: z.array(audioCueSchema).max(200).default(() => [])`。
- 校验规则（`validateProject`）：
  - `audioCues` ID 全局唯一；
  - `mode === 'play'` 时 `assetId` 必须指向存在的 `audio` 素材；`mode === 'stop'` 时 `assetId` 必须为 `null`；
  - 每页 `globalAudio[channel].cueId` 若非空，必须指向存在的且同 `channel` 的 `AudioCue`。

### 3.2 页面级全局音频引用与单页覆写（`page.globalAudio`）

```ts
export type PageGlobalAudioOverride = 'follow' | 'duck' | 'ignore';

export type PageGlobalAudioSlot = {
  /** 显式绑定的音频卡 ID；null / undefined 表示未连卡，默认沿用上一页不断档 */
  cueId?: string | null;
  /** 单页微调策略：follow 跟随（默认）/ duck 本页压低音量 / ignore 本页忽略静音 */
  override?: PageGlobalAudioOverride;
  /** override === 'duck' 时的衰减分贝（-40 .. 0，默认 -8） */
  duckDb?: number;
};

export type PageGlobalAudio = {
  bgm?: PageGlobalAudioSlot;
  ambience?: PageGlobalAudioSlot;
};
```

### 3.3 音频片段与音频轨效果扩展（`AudioClip` / `AudioTrack`）

```ts
export type AudioFadeCurve = 'linear' | 'equal-power';

export type AudioFade = {
  duration: number; // 0 .. PAGE_TIME_LIMIT，运行时自动钳制不超过 clip.duration
  curve: AudioFadeCurve;
};

export type AudioFilterType = 'none' | 'muffled' | 'phone' | 'reverb';

export type AudioFilter = {
  type: AudioFilterType;
  /** 0 .. 1，默认 0.7（控制滤波截止强度或湿声比例） */
  mix: number;
  enabled: boolean;
};

export type AudioKeyframe = {
  /** 相对于页面 0 秒或片段起点（与现有图层关键帧保持一致：页面秒数，跟随片段移动自动偏移） */
  time: number;
  value: number;
  easing: KeyframeEasing; // 复用 effects.ts 既有 5 预设 + 'bezier'
  bezier?: [number, number, number, number];
};

// AudioClip 新增可选字段（不删旧 volume，保证旧工程与兼容读取零破坏）：
type AudioClipEffectsExtension = {
  /** 静态分贝增益：-60 .. +6，null 表示 -∞（静音）；缺省由旧 clip.volume 自动换算 */
  gainDb?: number | null;
  fadeIn?: AudioFade;
  fadeOut?: AudioFade;
  /** 左右声像：-1（全左）.. 0（居中）.. +1（全右），默认 0 */
  pan?: number;
  filter?: AudioFilter;
  /** 可选动画关键帧与分组旁路（直接复用效果控件双栏与曲线编辑器） */
  audioEffects?: {
    volumeEnabled?: boolean;
    panEnabled?: boolean;
    gainKeyframes?: AudioKeyframe[];
    panKeyframes?: AudioKeyframe[];
  };
};

// AudioTrack 新增可选字段：
type AudioTrackExtension = {
  /** 独奏开关：当页内任意音频轨开启 solo 时，仅未静音的 solo 轨发声 */
  solo?: boolean;
  /** 轨道推子增益（分贝）：-60 .. +6，默认 0 */
  gainDb?: number;
};
```

- **旧字段兼容约定**：
  - 分贝与线性增益换算统一放在 `src/core/audio-effects.ts`：
    - `dbToGain(db)`：`db === null || db <= -60 ? 0 : Math.pow(10, db / 20)`（`0 dB = 1.0`，`+6 dB ≈ 2.0`，`-6 dB ≈ 0.5`）；
    - `gainToDb(volume)`：`volume <= 0.001 ? null : clamp(20 * Math.log10(volume), -60, 6)`。
  - 当旧工程只有 `clip.volume` 而无 `clip.gainDb` 时，读取自动按 `gainToDb(clip.volume)` 呈现；当新 UI 写入 `gainDb` 时，同步将 `clip.volume` 维持在 `clamp(dbToGain(gainDb), 0, 1)`，避免任何旧读取路径失真。
  - `AudioClip` 关键帧时间单位与图层运动关键帧保持一致（均以**页面时刻**存储，拖动音频片段时自动随 `delta` 平移，剪开片段时按切点正确分割两侧关键帧）。

---

## 4. 跨页全局音频播放规则（确定性语义）

### 4.1 真实多页阅读态（预览弹窗 & 导出播放器）
播放器维护每个全局通道（`bgm` / `ambience`）的持久化活体状态 `{ activeAssetId, activeCueId, currentGainDb, voice }`，**生命周期独立于单页切换**（翻页 `navigate()` 只清理上一页的局部 `audioClips`，不销毁全局通道）。

进入目标页 `targetPage` 时，对每个通道独立结算：

1. **若 `slot.override === 'ignore'`** → 平滑淡出（默认 `0.5s`）并停止当前通道声音。
2. **否则若 `slot.cueId` 指向一张 `AudioCue`**：
   - 若 `cue.mode === 'stop'` → 按 `cue.fadeOut` 平滑淡出并停止当前通道声音。
   - 若 `cue.mode === 'play'`：
     - 计算目标增益：`targetDb = cue.volumeDb + (slot.override === 'duck' ? (slot.duckDb ?? -8) : 0)`；
     - **同曲无缝续播**：若当前通道正在播放的 `activeAssetId === cue.assetId`（无论来自同一张卡、另一张卡，还是经分支回连/循环回到前面页面），**绝不重启、保持播放进度不断档**，仅在 `0.25s` 内将音量平滑过渡到 `targetDb`；
     - **换曲交叉淡化**：若当前通道正在播放另一首曲子，按 `cue.crossfade` 秒将旧曲平滑淡出、新曲从头平滑淡入至 `targetDb`；
     - **静音起播**：若当前通道未播放，按 `cue.fadeIn` 秒淡入至 `targetDb`（按 `cue.loop` 循环）。
3. **否则（本页未连接任何音频卡，且非 `ignore`）**：
   - **沿用上一页**：若当前通道有声音在播，继续不断档播放；若 `override === 'duck'` 则在 `0.25s` 内压低 `duckDb`，若 `override === 'follow'` 则平滑恢复到原音频卡的 `volumeDb`。

### 4.2 单页编辑态预览与「从当前页预览」的继承推导
纯函数 `resolvePageGlobalAudio(project, pageId, channel)`（位于 `src/core/audio-effects.ts`）：
1. 本页设为 `ignore` → 返回 `{ kind: 'none', slot }`。其余情况下，本页显式绑定 `cueId` → 返回 `{ kind: 'direct', cue, slot }`。
2. 本页未绑定 `cueId` → 沿 `pages[*].exits` 反向查找来路上最近分配的音频卡。经过 `ignore` 页时停止搜索该分支，遇到已访问的页面则跳过。
   - 若所有可达上游收敛到同一张卡 → 返回 `{ kind: 'inherited', cue, fromPageName, slot }`（在单页编辑预览与「从当前页预览」中直接按该继承曲起播，并提示“沿用自《某某页》”）；
   - 若多条上游分支带入不同曲目 → 返回 `{ kind: 'ambiguous', candidates, slot }`（时间线全局轨清晰提示“多分支汇合：播放时按实际来路续播”，单页试听默认取首个候选或允许作者临时切试听项）；
   - 若上游全程无配乐 → 返回 `{ kind: 'none', slot }`。

---

## 5. 界面与交互设计

### 5.1 「流程编排」双视图切换（`流程视图` ｜ `音频视图`）

- **入口**：在 [FlowWorkspace.tsx](../../src/ui/FlowWorkspace.tsx) 顶部工具条新增分段开关 **`[ 流程视图 ｜ 音频视图 ]`**（本地会话视图态，不改工程 `dirty` 或撤销栈；默认进入 `流程视图`）。
- **流程视图**：**零变化、零干扰**——完全隐藏所有音频卡片与音频连线，保持现有叙事卡片、四类方向连线、层级列、小地图与整理排序原汁原味。
- **音频视图**：
  1. **页面与叙事线降噪**：既有页面卡片留在原坐标（只读位置，避免误拖乱布局，仍支持点击选中与 `Shift` 框选/`Ctrl` 多选），叙事连线自动降暗至低透明背景参考线且不拦截点击。
  2. **长方形音频卡片（`AudioCueNode`）**：
     - 顶部动作条提供：`＋ 新建 BGM 卡`、`＋ 新建环境音卡`、`＋ 淡出停止卡`；也支持直接从素材选择弹窗快速建卡；
     - 卡片呈清晰横向长方形，**左右边缘带拉伸把手，可自由拉宽横跨多个层级列**，上方显示通道徽标（`🎵 BGM` / `🌧 环境音` / `🔇 停止`）、曲名/卡名、分贝读数、交叉淡化时长，内置行内 **`▶ / ■` 试听按钮**；
     - 卡片底边/右侧提供连接端口，支持直接拖线连到单个页面卡片。
  3. **一键框选批量绑定（核心高效路径）**：
     - 方式一（先框页再连卡）：用既有的 `Shift + 拖动框选`（或 `Ctrl + 单击`）选中一片章节页面 → 画布浮动操作条与右侧检查器立刻出现 **`批量连接音频卡`**（按 BGM / 环境音分别选择目标音频卡，一键「连接已选 N 页」或「解除已选 N 页绑定」），单步撤销；
     - 方式二（先选卡再批绑）：选中某张音频卡后，点击右侧「框选/点选目标页」或直接拖线连接页面；
     - **视觉反馈**：选中某张音频卡时，所有归属于它的页面卡片外框同步高亮同色描边，连接线高亮；连到同通道新卡时自动替换旧归属，确保同页同通道永不冲突。
  4. **右侧音频卡属性检查器**（选中音频卡时 `FlowInspector` 显示）：
     - 卡片名称、通道切换（BGM / 环境音）、模式（播放曲目 / 淡出停止）、选择音频素材（带搜索与试听）、基础分贝 `dB`、循环开关、淡入/淡出/交叉淡化秒数、颜色标签、已连接页面列表（点击可定位，支持单项解绑）、删除音频卡。

### 5.2 「页面编辑」时间线升级（全局轨 + 波形 + 淡入淡出拖手 + 剪开 + 独奏）

1. **同步「全局音频轨」区（位于音频轨区域顶部，视觉与局部音轨清晰区分）**：
   - 展示 `全局 BGM` 与 `全局环境音` 两条精简轨道条（无音乐且未配置时可紧凑单行收起，不挤占画布空间）；
   - 显示当前页生效来源（如 `🎵 森林夜曲 · 来自流程音频卡` / `🎵 森林夜曲 · 沿用自《入林》` / `无全局配乐`），点击曲名可快速跳到「流程编排 → 音频视图」聚焦对应音频卡；
   - 轨头提供单页覆写快捷切换：**`跟随`** ｜ **`压低 (-8dB)`**（可调数值）｜ **`忽略`**，以及编辑态**「预览时听全局轨」**静音开关（仅影响本机编辑试听，不改作品数据）。
2. **局部音频片段升级**：
   - **轻量波形预览**：片段内部绘制归一化振幅波形（`src/ui/audio-waveform.ts` 异步解码并按 `assetId` 缓存峰值数组；解码失败或大文件未就绪时优雅退化为干净中线，绝不阻塞主线程）；
   - **淡入 / 淡出角拖手**：音频片段左上角、右上角提供小三角拖手，拖拽直接调整 `fadeIn.duration` / `fadeOut.duration`，同时在片段上绘制半透明斜坡遮罩直观预览淡入淡出区间；
   - **一键剪开片段**：选中音频片段后，点击时间线工具条剪刀按钮（或右键「在播放头处剪开」/ 快捷键），若播放头位于片段内部（距两端至少 `0.05s`），在播放头处精确拆成左右两段（自动换算右段 `offset`、合理保留两侧关键帧与淡入淡出，1 步撤销）。
3. **音频轨头升级**：
   - 在既有静音（`M`）和锁定（🔒）旁，新增 **独奏（`S`）** 开关与紧凑 **轨道分贝滑调（`0.0 dB`）**。

### 5.3 「效果控件」无缝接入音频效果（并退役旧右侧「音频」标签）

- **上下文自动切换**：
  - 选中图层（图片/文字）→ [EffectControlsPanel.tsx](../../src/ui/EffectControlsPanel.tsx) 保持现有视觉效果视图不变；
  - 选中时间线上的音频片段 → `EffectControlsPanel` 自动切换为 **PR 风格双栏音频效果视图**（左栏可折叠属性树，右栏严格行对齐的片段关键帧迷你时间线 + 可展开数值贝塞尔曲线编辑器）：
    - **`fx 音量`**（旁路开关）：
      - 音量分贝（`-∞` / `-60.0 ～ +6.0 dB` 滑调输入 + 秒表关键帧 + 曲线编辑）
      - 静音开关
    - **`fx 淡入淡出`**：
      - 片头淡入时长（秒）+ 曲线（`等功率` / `线性`）
      - 片尾淡出时长（秒）+ 曲线（`等功率` / `线性`）
    - **`fx 声像（Pan）`**（旁路开关）：
      - 左右平衡（`-100% 左 ～ 0% 中 ～ +100% 右` 滑调输入 + 秒表关键帧 + 曲线编辑）
    - **`fx 声音滤镜`**（旁路开关）：
      - 预设下拉：`无` / `隔墙闷声（低通）` / `电话回忆（带通）` / `轻空间回声`
      - 强度 / 混合度（`0% ～ 100%`）
    - **`片段基础`**（折叠区）：
      - 起点、时长、源内偏移、逐片循环、启用开关、行内试听/移除
- **退役旧右侧「音频」占位标签**：
  - 从 `PANEL_REGISTRY` 与默认 `PAGE_RIGHT` 中移除旧 `'audio'` 标签，删除 [PageInspector.tsx](../../src/ui/PageInspector.tsx) 中对应的重复表单块；
  - [workspaceLayout.ts](../../src/ui/workspaceLayout.ts) 的 `normalizeLayout` 对旧本机配置里残留的 `'audio'` ID 自动静默清理并回退至有效标签，零报错迁移。

---

## 6. 统一音频播放内核与离线降级（`src/player/audio-engine.ts`）

编辑器（`usePagePlayback`）与阅读器（`Playback.tsx` / 导出成品）共用一套 `AudioPlaybackEngine`，确保“编辑听到的 = 读者听到的”：

1. **Web Audio 完整管线（Electron 编辑器 & HTTP 网页）**：
   - 共享懒创建 `AudioContext`（在首次用户点击/播放手势后 `resume()`）；
   - 每路活跃音频构建节点链：
     `AudioNode源 → BiquadFilter / 轻量反馈延迟回声(干湿混合) → StereoPannerNode → ClipGainNode → TrackGainNode → MasterGainNode → destination`；
   - **音量与声像关键帧采样**：纯函数 `sampleAudioClip(clip, pageTime)`（`src/core/audio-effects.ts`）统一计算当前时刻的 `gain`（合并静态 `gainDb` / 关键帧曲线 × 淡入淡出包络 × 轨道 `gainDb`）与 `pan`，播放期间按时钟平滑调度（`setTargetAtTime` / 短帧步进）避免爆音（click/pop）。
2. **离线 `file://` 双击安全降级（导出目录直接打开 `index.html`）**：
   - 当检测到 `location.protocol === 'file:'` 且 `createMediaElementSource` 受浏览器不透明源限制时，自动切换至 **HTMLAudio 包络降级模式**：
     - 直接驱动 `HTMLAudioElement.volume`（通过 rAF 调度淡入、淡出、交叉淡化、压低 Ducking 与 `≤ 0 dB` 音量关键帧）；
     - 超出 `0 dB` 正向增益安全钳制到 `1.0`，声像/滤镜在纯 `file://` 下温和降级不报错、**绝不静音**（并在 `work-export` 预检中当作品使用了音频滤镜/声像时给出一条非阻断提示：“离线双击打开将使用基础音量播放，部署 HTTP 或桌面播放可还原完整声像与滤镜”）。

---

## 7. 命令、撤销、清理与导出边界

### 7.1 新增原子命令（全部进主 `CommandService`，单步可撤销）
- `audioCue.add` / `audioCue.patch` / `audioCue.delete`（删除音频卡时同一步清理所有页面对其 `cueId` 的引用）
- `globalAudio.assign`（`{ pageIds, channel, cueId }`，框选批量绑定/解绑单步撤销）
- `globalAudio.override`（`{ pageId, channel, override, duckDb? }`）
- `audio.split`（`{ pageId, clipId, at }`，在播放头处拆分音频片段并保留两侧关键帧）
- 扩展既有 `audio.patch` 与 `track.patch` 支持 `gainDb`、`fadeIn`、`fadeOut`、`pan`、`filter`、`audioEffects`、`solo`。

### 7.2 与素材库、清理、作品导出及 Agent 的边界
- **素材引用与清理保护**：[assets-cleanup.ts](../../src/core/assets-cleanup.ts) 的 `referencedAssetIdsInPages` / `assetUsageInPages` / `scanUnusedAssets` 升级为同时统计 `project.audioCues[*].assetId`：
  - 素材库「查看引用」与安全删除拦截明确显示“正被全局音频卡「森林夜曲」使用”；
  - 「清理未引用素材」绝不误删被全局音频卡引用的音频文件。
- **作品导出（`work-export.ts` & `src/player/book.ts`）**：
  - 白名单导出：仅导出被可达页面直接或继承引用的 `audioCues`（剔除编辑态坐标 `x, y, width, color`），保留 `page.globalAudio` 及 `AudioClip`/`AudioTrack` 的全部音频效果字段，并将关联音频素材一并复制进成品包；
  - `ExportCapability` 按需补报 `'global-audio'` 与 `'audio-effects'`；
  - 旧作品不含这些字段时导出包结构零变化。
- **外部 Agent**：`AGENT_TOOLS` 六工具签名与行为保持不变。

---

## 8. 分阶段实施路径（建议拆为 3 个独立可验收阶段）

### 阶段 1：核心音频模型 + 流程「音频视图」与跨页全局播放/导出闭环
1. 在 `src/core/project.ts` 与新模块 `src/core/audio-effects.ts` 落地 `audioCues`、`page.globalAudio`、命令（`audioCue.*`、`globalAudio.*`）、`resolvePageGlobalAudio` 继承推导与 `assets-cleanup` 引用保护；
2. 在 [FlowWorkspace.tsx](../../src/ui/FlowWorkspace.tsx) 与 [FlowInspector.tsx](../../src/ui/FlowInspector.tsx) 落地 `[ 流程视图 ｜ 音频视图 ]` 切换、可横跨多列拉伸的长方形音频卡、一键框选批量绑定/拖拽连线与音频卡检查器；
3. 在 [PageTimeline.tsx](../../src/ui/PageTimeline.tsx) 接入顶部同步「全局音频轨」（跟随 / 压低 / 忽略 / 预览静音开关）；
4. 在 [Playback.tsx](../../src/player/Playback.tsx)、[export-work.ts](../../src/core/export-work.ts) 与 [book.ts](../../src/player/book.ts) 接入跨页持久化全局音频通道（同曲无缝续播、换曲交叉淡化、压低与淡出停止），确保导出目录/ZIP 同样生效。

### 阶段 2：统一音频引擎 + PR 风格「效果控件（音频视图）」+ 退役旧右侧音频标签
1. 在 `src/core/project.ts` 与 `src/core/audio-effects.ts` 扩展 `AudioClip`（`gainDb`、`fadeIn`、`fadeOut`、`pan`、`filter`、`audioEffects` 关键帧）、`AudioTrack`（`solo`、`gainDb`）及 `audio.split` 命令；
2. 落地统一播放引擎 `src/player/audio-engine.ts`（Web Audio 完整效果链 + 离线 `file://` rAF 音量包络安全降级），替换分散在 `timeline-sound.ts` 与 `Playback.tsx` 的裸 `new Audio()` 逻辑；
3. 在 [PageWorkspace.tsx](../../src/ui/PageWorkspace.tsx) 透传 `selectedAudioClipId`，升级 [EffectControlsPanel.tsx](../../src/ui/EffectControlsPanel.tsx) 支持音频双栏效果视图（分贝关键帧与曲线编辑、淡入淡出、声像、滤镜与片段基础属性）；
4. 从 `PANEL_REGISTRY` / `PageInspector.tsx` 正式退役旧版右侧「音频」占位标签，确保旧布局无报错迁移。

### 阶段 3：时间线波形、淡入淡出角拖手、轨道独奏推子与全链路桌面验收
1. 新增 `src/ui/audio-waveform.ts` 轻量波形缓存解码，在时间线音频片段内绘制波形；
2. 落地片段左上/右上角淡入淡出可拖拽手柄、工具条/右键「在播放头处剪开」入口、音频轨头 `S` 独奏开关与轨道 `dB` 滑调；
3. 新增真实 Electron 专项 `scripts/audio-system-acceptance.mjs`（覆盖双视图隔离、跨列音频卡拉伸、框选批量绑定与撤销、页内全局轨覆写、跨页同曲续播/换曲淡化、音频分贝关键帧与剪开、退役旧标签迁移、清理保护与离线导出验证）。

---

## 9. 验收标准

1. **流程双视图零干扰**：`流程视图` 完全不出现音频卡或音频连线；切到 `音频视图` 后叙事连线退为低对比背景线，可新建并横向拉伸跨列音频卡，通过 Shift 框选多页一键绑定并在 1 次 `Ctrl+Z` 中完整撤销；返回 `流程视图` 一键整理排序后，页面配乐归属不发生任何偏移。
2. **跨页播放与单页覆写**：多页连续阅读时，同曲跨页不断档续播，换曲平滑交叉淡化，连到「停止卡」平滑淡出；单页时间线顶部「全局音频轨」实时反映绑定/继承状态，切至「压低」或「忽略」在预览与导出成品中均准确生效。
3. **音频效果与时间线操控**：选中时间线音频片段后「效果控件」自动切换音频视图，支持 `-∞ ～ +6 dB` 关键帧与曲线编辑、声像关键帧、淡入淡出与 3 种轻量滤镜；时间线支持波形显示、片段角拖手调淡入淡出、播放头一键剪开、轨道独奏 `S` 与轨道 `dB`；旧版右侧「音频」标签已退役且旧本机布局重载不报错。
4. **安全与兼容不变量**：
   - 旧工程（无 `audioCues`、`globalAudio`、`gainDb`）无损打开与播放；
   - 仅被全局音频卡引用的音频素材在素材库受引用保护，不会被「清理未引用素材」误删；
   - `work-export` 导出的目录/ZIP 包含全局音频素材且剥离卡片坐标，离线双击 `file://` 与 HTTP 均可稳定发声不静音；
   - 外部 Agent 六工具保持零回归。
5. **留给实施者的合理裁量项**：
   - 音频卡默认调色板具体色值（跟随当前 8 套主题 token 保证对比度）、波形采样点密度（如每 4px 一个峰值柱）、以及 `reverb` 轻回声的具体脉冲响应/延迟参数（自然柔和、无刺耳金属感即可）。
