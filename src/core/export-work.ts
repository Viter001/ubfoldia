/**
 * 运行包数据内核：把可编辑工程归一化、裁剪并脱敏成只读运行数据（book.json），
 * 同时产出 manifest.json 与分级预检结果（issues）。
 *
 * 边界（见 docs/design/work-export.md 第二节）：
 * - 先经 validateProject 归一化，绝不直接拷贝 project.json（旧版 music/voice 必须先迁移）。
 * - 白名单输出：book 顶层只保留作品身份、画布尺寸、起点、页面与素材；页面剔除
 *   position / markers / groupId，轨道剔除 locked，素材剔除 relativePath，并去除
 *   未引用素材、不可达页面、禁用/纯隐藏/纯静音内容。
 * - 只处理工程内数据；素材 md5、磁盘缺失、目标目录与原子落盘由 Electron 层负责。
 * - 播放端可用 src/player/book.ts 的 toRuntimeProject(book) 恢复 validateProject 认可的只读运行结构
 *   （补齐 position / markers / music / voice / groupId / locked 等工程 schema 必填项）。
 */
import { isPageTransitionActive } from './page-presentation';
import {
  validateProject,
  type Asset,
  type AudioClip,
  type AudioCue,
  type AudioTrack,
  type DialogueStyle,
  type InteractionNode,
  type PageInteractionGraph,
  type VariableDef,
  type GlobalAudioChannel,
  type Layer,
  type ObjectTrack,
  type Page,
  type PageBackgroundStyle,
  type PageEndBehavior,
  type PageGlobalAudioSlot,
  type Project,
} from './project';
import { resolvePageGlobalAudio } from './audio-effects';
import { dialogueStyleAssetIds } from './assets-cleanup';

/** 运行包格式版本，独立于 Studio 应用版本号。 */
export const EXPORT_FORMAT_VERSION = 1;
/** manifest.exportedBy.app 的固定值。 */
export const EXPORT_APP_NAME = 'Ubfoldia';
/** 运行包入口文件名（与首版导出目录结构一致）。 */
export const EXPORT_ENTRY_HTML = 'index.html';
export const EXPORT_ENTRY_BOOK = 'book.json';

/** 预检与导出问题的分级；error 阻断导出，warning 由作者确认后继续。 */
export type ExportIssue = {
  severity: 'error' | 'warning';
  message: string;
  pageId?: string;
  assetId?: string;
};

/** 静态声明的播放能力，供未来播放器判断能否完整还原作品。 */
export type ExportCapability =
  | 'scene-v1'
  | 'audio'
  | 'global-audio'
  | 'audio-effects'
  | 'effects-keyframes'
  | 'crop'
  | 'transitions'
  | 'variables'
  | 'dialogue'
  | 'interaction';

/**
 * 白名单图层：几何、裁剪、锚点、关键帧、动效、进场淡入与文字属性。
 * 剔除 groupId 等编辑态字段；禁用/隐藏图层在裁剪时不进入此结构。
 */
export type ExportLayer = Pick<
  Layer,
  | 'id'
  | 'name'
  | 'type'
  | 'x'
  | 'y'
  | 'width'
  | 'height'
  | 'visible'
  | 'enabled'
  | 'appearAt'
  | 'duration'
  | 'trackId'
  | 'crop'
  | 'pivot'
  | 'flipX'
  | 'flipY'
  | 'motion'
  | 'opacity'
  | 'text'
  | 'textStyle'
  | 'assetId'
  | 'fontSize'
  | 'color'
  | 'align'
  | 'effect'
  | 'enterAnimation'
  | 'exitAnimation'
>;

export type ExportObjectTrack = Pick<ObjectTrack, 'id' | 'name' | 'visible'>;
/** Track state needed by the player; solo/fader only appear when authored. */
export type ExportAudioTrack = Pick<AudioTrack, 'id' | 'name' | 'muted'> &
  Partial<Pick<AudioTrack, 'solo' | 'gainDb'>>;
/** Clip whitelist; the audio-effect extension is spread only when authored. */
export type ExportAudioClip = Pick<
  AudioClip,
  | 'id'
  | 'trackId'
  | 'assetId'
  | 'startAt'
  | 'duration'
  | 'offset'
  | 'volume'
  | 'loop'
  | 'enabled'
  | 'untilPageExit'
> &
  Partial<Pick<AudioClip, 'gainDb' | 'fadeIn' | 'fadeOut' | 'pan' | 'filter' | 'audioEffects'>>;
/** Global card without the authoring-only canvas geometry. */
export type ExportAudioCue = Pick<
  AudioCue,
  | 'id'
  | 'name'
  | 'channel'
  | 'mode'
  | 'assetId'
  | 'volumeDb'
  | 'loop'
  | 'fadeIn'
  | 'fadeOut'
  | 'crossfade'
>;
export type ExportGlobalAudioSlot = Pick<PageGlobalAudioSlot, 'cueId' | 'override' | 'duckDb'>;
export type ExportGlobalAudio = {
  bgm?: ExportGlobalAudioSlot;
  ambience?: ExportGlobalAudioSlot;
};
export type ExportExit = Pick<
  Page['exits'][number],
  'id' | 'label' | 'target' | 'condition' | 'whenLocked' | 'lockedHint' | 'effects'
>;
type RuntimeNode<T = InteractionNode> = T extends InteractionNode
  ? Omit<T, 'x' | 'y' | 'label'>
  : never;
type ExportGraph = { nodes: RuntimeNode[]; edges: PageInteractionGraph['edges'] };
/** 白名单素材元数据；不使用 relativePath，避免泄露作者本机目录结构。 */
export type ExportAsset = Pick<
  Asset,
  'id' | 'kind' | 'path' | 'mime' | 'width' | 'height' | 'duration'
>;

/**
 * 只读运行页面：保留起播与播放所需内容，剔除流程卡片坐标 position、
 * 作者备注 markers、时间线分组 groupId 与轨道 locked。
 */
export type ExportPage = Pick<
  Page,
  'id' | 'name' | 'minimumDuration' | 'transition' | 'background'
> & {
  /** Authored advanced background; absent keeps the legacy solid background. */
  backgroundStyle?: PageBackgroundStyle;
  /** Authored page-end behaviour; absent means hold. */
  endBehavior?: PageEndBehavior;
  layers: ExportLayer[];
  exits: ExportExit[];
  objectTracks: ExportObjectTrack[];
  audioTracks: ExportAudioTrack[];
  audioClips: ExportAudioClip[];
  /** Present only when the page authored a global binding or override. */
  globalAudio?: ExportGlobalAudio;
  entryGuard?: Page['entryGuard'];
  dialogue?: Page['dialogue'];
  hotspots?: Page['hotspots'];
  interactionGraph?: ExportGraph;
  interactionMarkers?: Array<Pick<Page['markers'][number], 'id' | 'at'>>;
};

/**
 * book.json 的只读运行数据。顶层只保留工程身份与运行必需字段，不带 schemaVersion；
 * 播放端用 {@link toRuntimeProject} 还原为 validateProject 可接受的工程结构。
 */
export type ExportBook = {
  id: string;
  name: string;
  revision: number;
  width: number;
  height: number;
  startPageId: string;
  pages: ExportPage[];
  assets: ExportAsset[];
  /** Reachable global cards; absent on projects exported before the audio system. */
  audioCues?: ExportAudioCue[];
  variables?: Array<Omit<VariableDef, 'note'>>;
  dialogueStyles?: DialogueStyle[];
};

/** manifest.json 契约，字段见 docs/design/work-export.md 2.2。 */
export type ExportManifest = {
  formatVersion: number;
  workId: string;
  title: string;
  contentRevision: number;
  exportedAt: string;
  exportedBy: { app: string; version: string };
  entry: { html: string; book: string };
  requiredCapabilities: ExportCapability[];
};

/** 导出的数据统计，供 Electron 层拼装完成摘要（页数、素材数、总大小另计）。 */
export type ExportWorkStats = {
  pages: number;
  layers: number;
  exits: number;
  audioClips: number;
  assets: number;
  imageAssets: number;
  audioAssets: number;
};

/** 预检 + 生成结果；存在阻断项时 book / manifest 为 null。 */
export type ExportWork = {
  book: ExportBook | null;
  manifest: ExportManifest | null;
  issues: ExportIssue[];
};

/** validateProject 的错误码与可读中文说明；未知错误保留原始信息便于定位。 */
const VALIDATION_MESSAGES: Record<string, string> = {
  DUPLICATE_ID: '工程存在重复 ID，无法导出',
  INVALID_START: '起点页指向不存在的页面，无法导出',
  INVALID_TARGET: '出口连接指向无效页面，无法导出',
  INVALID_TRACK: '图层引用了不存在的对象轨道，无法导出',
  INVALID_IMAGE: '图片图层缺少有效图片素材，无法导出',
  INVALID_BACKGROUND_IMAGE: '页面背景图片缺少有效图片素材，无法导出',
  INVALID_CROP: '图片裁剪参数越界，无法导出',
  INVALID_AUDIO: '音频片段或全局音频卡引用了无效音频素材，无法导出',
  INVALID_AUDIO_CUE: '全局音频卡引用了不存在的卡片或通道不匹配，无法导出',
  INVALID_AUDIO_TRACK: '音频片段引用了不存在的音轨，无法导出',
  INVALID_VARIABLE_INITIAL: '隐藏变量初值与类型不匹配，无法导出',
  INVALID_VARIABLE_OPTIONS: '枚举变量选项配置无效，无法导出',
  INVALID_VARIABLE_RANGE: '数字变量上下限范围无效，无法导出',
  INVALID_CONDITION: '条件规则引用了无效变量或运算符，无法导出',
  INVALID_MUTATION: '数值变更引用了无效变量或运算符，无法导出',
  INVALID_ENTRY_GUARD: '页面入口门禁配置无效，无法导出',
  INVALID_DIALOGUE_STYLE: '阅读框样式配置无效，无法导出',
  INVALID_DIALOGUE: '页面阅读框配置无效，无法导出',
  INVALID_HOTSPOT: '画面热区配置无效，无法导出',
  INVALID_GRAPH: '交互逻辑图包含无效引用或连线，无法导出',
  TEXT_ANIMATION_REQUIRES_TEXT: '文字专属的进出场预设只能用于文字图层，无法导出',
  TEXT_STYLE_REQUIRES_TEXT: '文字样式只能用于文字图层，无法导出',
};

function describeInvalidProject(error: unknown): string {
  const code = error instanceof Error ? error.message : '';
  const known = VALIDATION_MESSAGES[code];
  if (known) return known;
  const detail = code.length > 200 ? code.slice(0, 200) + '…' : code;
  return detail ? '工程数据无法通过校验，无法导出：' + detail : '工程数据无法通过校验，无法导出';
}

function trackVisible(page: Page, trackId: string): boolean {
  return page.objectTracks.find((track) => track.id === trackId)?.visible ?? true;
}

function trackMuted(page: Page, trackId: string): boolean {
  const track = page.audioTracks.find((track) => track.id === trackId);
  return !!track?.muted || (page.audioTracks.some((item) => item.solo) && !track?.solo);
}

function toExportLayer(layer: Layer): ExportLayer {
  return {
    id: layer.id,
    name: layer.name,
    type: layer.type,
    x: layer.x,
    y: layer.y,
    width: layer.width,
    height: layer.height,
    visible: layer.visible,
    enabled: layer.enabled,
    appearAt: layer.appearAt,
    duration: layer.duration,
    trackId: layer.trackId,
    crop: layer.crop,
    pivot: layer.pivot,
    ...(layer.flipX ? { flipX: true } : {}),
    ...(layer.flipY ? { flipY: true } : {}),
    motion: layer.motion,
    opacity: layer.opacity,
    ...(layer.text === undefined ? {} : { text: layer.text }),
    // Live text style stays part of the runtime whitelist; an authored null is
    // distinct from a legacy layer that never had the field.
    ...(layer.textStyle === undefined ? {} : { textStyle: layer.textStyle }),
    ...(layer.assetId === undefined ? {} : { assetId: layer.assetId }),
    fontSize: layer.fontSize,
    color: layer.color,
    align: layer.align,
    effect: layer.effect,
    // Preset animations travel only when authored; an explicit null is kept so
    // the runtime can tell "no enter animation" from a legacy never-written layer.
    ...(layer.enterAnimation === undefined ? {} : { enterAnimation: layer.enterAnimation }),
    ...(layer.exitAnimation === undefined ? {} : { exitAnimation: layer.exitAnimation }),
  };
}

function toExportAudioEffects(
  effects: NonNullable<AudioClip['audioEffects']>,
): NonNullable<AudioClip['audioEffects']> {
  return {
    ...effects,
    ...(effects.gainKeyframes === undefined
      ? {}
      : { gainKeyframes: effects.gainKeyframes.map((key) => ({ ...key })) }),
    ...(effects.panKeyframes === undefined
      ? {}
      : { panKeyframes: effects.panKeyframes.map((key) => ({ ...key })) }),
  };
}

function toExportAudioClip(clip: AudioClip): ExportAudioClip {
  return {
    id: clip.id,
    trackId: clip.trackId,
    assetId: clip.assetId,
    startAt: clip.startAt,
    duration: clip.duration,
    offset: clip.offset,
    volume: clip.volume,
    loop: clip.loop,
    enabled: clip.enabled,
    ...(clip.untilPageExit === undefined ? {} : { untilPageExit: clip.untilPageExit }),
    // Audio-effects extensions stay optional so old exports keep the exact
    // pre-audio-system shape.
    ...(clip.gainDb === undefined ? {} : { gainDb: clip.gainDb }),
    ...(clip.fadeIn === undefined ? {} : { fadeIn: { ...clip.fadeIn } }),
    ...(clip.fadeOut === undefined ? {} : { fadeOut: { ...clip.fadeOut } }),
    ...(clip.pan === undefined ? {} : { pan: clip.pan }),
    ...(clip.filter === undefined ? {} : { filter: { ...clip.filter } }),
    ...(clip.audioEffects === undefined
      ? {}
      : { audioEffects: toExportAudioEffects(clip.audioEffects) }),
  };
}

function toExportAudioTrack(track: AudioTrack): ExportAudioTrack {
  return {
    id: track.id,
    name: track.name,
    muted: track.muted,
    ...(track.solo === undefined ? {} : { solo: track.solo }),
    ...(track.gainDb === undefined ? {} : { gainDb: track.gainDb }),
  };
}

/** Strips the authoring-only card geometry (x / y / width / color). */
function toExportAudioCue(cue: AudioCue): ExportAudioCue {
  return {
    id: cue.id,
    name: cue.name,
    channel: cue.channel,
    mode: cue.mode,
    assetId: cue.assetId,
    volumeDb: cue.volumeDb,
    loop: cue.loop,
    fadeIn: cue.fadeIn,
    fadeOut: cue.fadeOut,
    crossfade: cue.crossfade,
  };
}

/** Copies only the authored page binding/override fields. */
function toExportGlobalAudio(page: Page): ExportGlobalAudio | undefined {
  const source = page.globalAudio;
  if (!source) return undefined;
  const result: ExportGlobalAudio = {};
  for (const channel of ['bgm', 'ambience'] as const) {
    const slot = source[channel];
    if (!slot) continue;
    const copy: ExportGlobalAudioSlot = {
      ...(slot.cueId === undefined ? {} : { cueId: slot.cueId }),
      ...(slot.override === undefined ? {} : { override: slot.override }),
      ...(slot.duckDb === undefined ? {} : { duckDb: slot.duckDb }),
    };
    if (Object.keys(copy).length > 0) result[channel] = copy;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function toExportAsset(asset: Asset): ExportAsset {
  return {
    id: asset.id,
    kind: asset.kind,
    path: asset.path,
    mime: asset.mime,
    ...(asset.width === undefined ? {} : { width: asset.width }),
    ...(asset.height === undefined ? {} : { height: asset.height }),
    ...(asset.duration === undefined ? {} : { duration: asset.duration }),
  };
}

/** 从起点沿出口做可达性分析；返回包含起点的页面 ID 集合。 */
function reachablePageIds(project: Project, startPageId: string): Set<string> {
  const byId = new Map(project.pages.map((page) => [page.id, page]));
  const reachable = new Set<string>([startPageId]);
  const queue = [startPageId];
  while (queue.length) {
    const page = byId.get(queue.shift()!);
    if (!page) continue;
    const destinations = page.exits.map(({ target }) => target);
    if (page.entryGuard?.onFail === 'redirect')
      destinations.push(page.entryGuard.fallbackPageId ?? null);
    for (const node of page.interactionGraph?.nodes ?? [])
      if (node.kind === 'navigate' && node.target.kind === 'page')
        destinations.push(node.target.pageId);
    for (const target of destinations) {
      if (!target || reachable.has(target)) continue;
      reachable.add(target);
      queue.push(target);
    }
  }
  return reachable;
}

/**
 * 裁剪单页：去掉禁用、纯隐藏（自身或所在对象轨不可见）图层与禁用/所在音轨静音的
 * 音频片段，再按白名单重建页面结构；只保留仍被引用的轨道。
 */
function buildExportPage(page: Page, styles: readonly DialogueStyle[]): ExportPage {
  const graph = page.interactionGraph;
  const layerIds = new Set(
    page.hotspots?.flatMap((hotspot) =>
      hotspot.kind === 'layer' && hotspot.targetLayerId ? [hotspot.targetLayerId] : [],
    ),
  );
  const markerIds = new Set<string>();
  for (const node of graph?.nodes ?? []) {
    if (node.kind === 'action' && node.action.kind === 'set-layer-visible')
      layerIds.add(node.action.layerId);
    if (node.kind === 'event' && node.trigger.kind === 'timeline-marker')
      markerIds.add(node.trigger.markerId);
  }
  const interactionMarkers = page.markers
    .filter(({ id }) => markerIds.has(id))
    .map(({ id, at }) => ({ id, at }));
  const usesDialogue =
    page.dialogue?.enabled ||
    graph?.nodes.some((node) => node.kind === 'action' && node.action.kind === 'jump-beat');
  const dialogue =
    usesDialogue && page.dialogue
      ? {
          ...page.dialogue,
          styleId:
            (page.dialogue.styleId === undefined
              ? styles[0]
              : styles.find(({ id }) => id === page.dialogue?.styleId)
            )?.id ?? null,
        }
      : undefined;
  const layers = page.layers
    .filter(
      (layer) =>
        layerIds.has(layer.id) ||
        (layer.enabled && layer.visible && trackVisible(page, layer.trackId)),
    )
    .map(toExportLayer);
  const audioClips = page.audioClips
    .filter((clip) => clip.enabled && !trackMuted(page, clip.trackId))
    .map(toExportAudioClip);
  const usedObjectTracks = new Set(layers.map((layer) => layer.trackId));
  const usedAudioTracks = new Set(audioClips.map((clip) => clip.trackId));
  const globalAudio = toExportGlobalAudio(page);
  return {
    id: page.id,
    name: page.name,
    ...(page.minimumDuration === undefined ? {} : { minimumDuration: page.minimumDuration }),
    layers,
    exits: page.exits.map(({ id, label, target, condition, whenLocked, lockedHint, effects }) => ({
      id,
      label,
      target,
      ...(condition === undefined ? {} : { condition }),
      ...(whenLocked === undefined ? {} : { whenLocked }),
      ...(lockedHint === undefined ? {} : { lockedHint }),
      ...(effects === undefined ? {} : { effects }),
    })),
    ...(page.entryGuard
      ? {
          entryGuard:
            page.entryGuard.onFail === 'redirect'
              ? page.entryGuard
              : {
                  condition: page.entryGuard.condition,
                  onFail: 'block' as const,
                  ...(page.entryGuard.blockedHint === undefined
                    ? {}
                    : { blockedHint: page.entryGuard.blockedHint }),
                },
        }
      : {}),
    ...(dialogue ? { dialogue } : {}),
    ...(page.hotspots?.length ? { hotspots: page.hotspots } : {}),
    ...(graph?.nodes.length
      ? {
          interactionGraph: {
            nodes: graph.nodes.map(({ x: _x, y: _y, label: _label, ...node }) => node),
            edges: graph.edges.map(({ id, source, sourceHandle, target }) => ({
              id,
              source,
              sourceHandle,
              target,
            })),
          },
        }
      : {}),
    ...(interactionMarkers.length ? { interactionMarkers } : {}),
    objectTracks: page.objectTracks
      .filter((track) => usedObjectTracks.has(track.id))
      .map((track) => ({ id: track.id, name: track.name, visible: track.visible })),
    audioTracks: page.audioTracks
      .filter((track) => usedAudioTracks.has(track.id))
      .map(toExportAudioTrack),
    audioClips,
    ...(globalAudio === undefined ? {} : { globalAudio }),
    transition: page.transition,
    background: page.background,
    // Advanced backgrounds and end behaviour travel only when authored; old
    // works keep the exact pre-M4.1 page shape.
    ...(page.backgroundStyle == null ? {} : { backgroundStyle: page.backgroundStyle }),
    ...(page.endBehavior === undefined ? {} : { endBehavior: page.endBehavior }),
  };
}

/** 裁剪后重新统计素材引用（页面与全局音频卡，只看可导出的部分）。 */
function collectReferencedAssetIds(
  pages: readonly ExportPage[],
  cues: readonly ExportAudioCue[] = [],
  styles: readonly DialogueStyle[] = [],
): Set<string> {
  const ids = new Set(styles.flatMap(dialogueStyleAssetIds));
  for (const page of pages) {
    for (const layer of page.layers) if (layer.assetId) ids.add(layer.assetId);
    // A background image is a real runtime asset even when no layer cites it.
    if (page.backgroundStyle?.kind === 'image') ids.add(page.backgroundStyle.assetId);
    for (const clip of page.audioClips) ids.add(clip.assetId);
    for (const beat of page.dialogue?.beats ?? [])
      if (beat.voiceAssetId) ids.add(beat.voiceAssetId);
    for (const node of page.interactionGraph?.nodes ?? [])
      if (node.kind === 'action' && node.action.kind === 'play-sfx') ids.add(node.action.assetId);
  }
  for (const cue of cues) if (cue.assetId) ids.add(cue.assetId);
  return ids;
}

/**
 * 收集可达页面直接或继承引用的全局音频卡。继承推导只在可达页子图上进行，
 * 避免把不可达上游页面的卡片带进成品（运行时也只会沿实际访问到的页面携带通道）。
 */
function collectExportedCueIds(project: Project, reachablePages: readonly Page[]): Set<string> {
  const subset: Project = { ...project, pages: [...reachablePages] };
  const ids = new Set<string>();
  for (const page of reachablePages) {
    for (const node of page.interactionGraph?.nodes ?? [])
      if (node.kind === 'action' && node.action.kind === 'set-global-audio' && node.action.cueId)
        ids.add(node.action.cueId);
    for (const channel of ['bgm', 'ambience'] as const satisfies readonly GlobalAudioChannel[]) {
      const direct = page.globalAudio?.[channel]?.cueId;
      if (direct) ids.add(direct);
      const resolution = resolvePageGlobalAudio(subset, page.id, channel);
      if (resolution.kind === 'direct' || resolution.kind === 'inherited')
        ids.add(resolution.cue.id);
      else if (resolution.kind === 'ambiguous')
        for (const candidate of resolution.candidates) ids.add(candidate.cue.id);
    }
  }
  return ids;
}

function referencedVariableIds(pages: readonly ExportPage[]): Set<string> {
  const ids = new Set<string>();
  for (const page of pages) {
    const collect = (item: Pick<ExportExit, 'condition' | 'effects'> | undefined) => {
      for (const rule of item?.condition?.rules ?? []) ids.add(rule.variableId);
      for (const mutation of item?.effects ?? []) ids.add(mutation.variableId);
    };
    collect(page.entryGuard);
    for (const exit of page.exits) collect(exit);
    for (const beat of page.dialogue?.beats ?? []) collect(beat);
    for (const hotspot of page.hotspots ?? []) collect({ condition: hotspot.visibleCondition });
    for (const node of page.interactionGraph?.nodes ?? []) {
      if (node.kind === 'condition') collect(node);
      if (node.kind === 'action' && node.action.kind === 'mutate-variable')
        ids.add(node.action.mutation.variableId);
    }
  }
  return ids;
}

/** True when a page carries any clip/track audio-effect extension. */
function pageHasAudioEffects(page: ExportPage): boolean {
  return (
    page.audioClips.some(
      (clip) =>
        clip.gainDb !== undefined ||
        clip.fadeIn !== undefined ||
        clip.fadeOut !== undefined ||
        clip.pan !== undefined ||
        clip.filter !== undefined ||
        clip.audioEffects !== undefined,
    ) || page.audioTracks.some((track) => track.solo !== undefined || track.gainDb !== undefined)
  );
}

/**
 * 静态能力清单（manifest.requiredCapabilities）：
 * - scene-v1：页面、图层、出口、背景、时间与进场淡入等基础播放语义；
 * - audio：存在可播放音频片段；
 * - effects-keyframes：存在动效或透明度关键帧/静态变换（含 easing 与 bezier）；
 * - crop：存在启用的图片裁剪；
 * - transitions：存在页面级转场（9 种类型，none 不计）。
 */
export function collectRequiredCapabilities(book: ExportBook): ExportCapability[] {
  const capabilities: ExportCapability[] = ['scene-v1'];
  if (book.pages.some((page) => page.audioClips.length > 0)) capabilities.push('audio');
  if (
    (book.audioCues?.length ?? 0) > 0 ||
    book.pages.some(
      (page) =>
        page.globalAudio !== undefined &&
        (page.globalAudio.bgm !== undefined || page.globalAudio.ambience !== undefined),
    )
  )
    capabilities.push('global-audio');
  if (book.pages.some(pageHasAudioEffects)) capabilities.push('audio-effects');
  if (
    book.pages.some((page) =>
      page.layers.some((layer) => layer.motion !== null || layer.opacity !== null),
    )
  )
    capabilities.push('effects-keyframes');
  if (
    book.pages.some((page) =>
      page.layers.some((layer) => layer.crop !== null && layer.crop.enabled !== false),
    )
  )
    capabilities.push('crop');
  if (book.pages.some((page) => isPageTransitionActive(page.transition)))
    capabilities.push('transitions');
  if (book.variables?.length) capabilities.push('variables');
  if (book.pages.some((page) => page.dialogue)) capabilities.push('dialogue');
  if (book.pages.some((page) => page.hotspots?.length || page.interactionGraph?.nodes.length))
    capabilities.push('interaction');
  return capabilities;
}

/** True when pan/filter data will be reduced to plain volume under file://. */
function usesOfflineAudioEffects(page: Pick<ExportPage, 'audioClips'>): boolean {
  return page.audioClips.some((clip) => {
    const panEnabled = clip.audioEffects?.panEnabled !== false;
    return (
      (panEnabled &&
        ((clip.pan !== undefined && clip.pan !== 0) ||
          (clip.audioEffects?.panKeyframes?.length ?? 0) > 0)) ||
      (clip.filter !== undefined && clip.filter.enabled !== false && clip.filter.type !== 'none')
    );
  });
}

/** One exported page's retained audio; tracks and interaction graph stay optional for old callers. */
type RetainedAudioPage = Pick<ExportPage, 'audioClips'> &
  Partial<Pick<ExportPage, 'audioTracks' | 'interactionGraph'>>;

/** True when a clip's effective base gain (static value or keyframes) is above 0 dB. */
function clipUsesPositiveGain(clip: ExportAudioClip): boolean {
  if (clip.audioEffects?.volumeEnabled === false) return false;
  if (clip.gainDb === null) return false;
  const keys = clip.audioEffects?.gainKeyframes;
  return keys?.length ? keys.some((key) => key.value > 0) : (clip.gainDb ?? 0) > 0;
}

/**
 * True when the audio actually kept for one page asks for more than 0 dB.
 *
 * An HTMLAudio element caps `volume` at 1.0, so an exported folder opened by
 * double-click (file://) plays those faders at 0 dB while an HTTP deployment or
 * the desktop player reproduces the full boost. Only retained data counts:
 * cropped clips, their surviving tracks and the global cards that reached the
 * book (including cards inherited through the page graph).
 */
export function usesOfflineBoostedAudio(
  page: RetainedAudioPage,
  cues: readonly Pick<ExportAudioCue, 'assetId' | 'volumeDb'>[] = [],
): boolean {
  if (cues.some((cue) => Boolean(cue.assetId) && cue.volumeDb > 0)) return true;
  if ((page.audioTracks ?? []).some((track) => (track.gainDb ?? 0) > 0)) return true;
  if (
    page.interactionGraph?.nodes.some(
      (node) =>
        node.kind === 'action' &&
        node.action.kind === 'play-sfx' &&
        (node.action.volumeDb ?? 0) > 0,
    )
  )
    return true;
  return page.audioClips.some(clipUsesPositiveGain);
}

/** True when file:// playback reduces authored processing or positive gain. */
export function usesOfflineReducedAudio(
  page: RetainedAudioPage,
  cues: readonly Pick<ExportAudioCue, 'assetId' | 'volumeDb'>[] = [],
): boolean {
  return usesOfflineAudioEffects(page) || usesOfflineBoostedAudio(page, cues);
}

/** 统计导出页数、图层、出口、音频片段与素材数量（图片/音频分别计数）。 */
export function summarizeExportBook(book: ExportBook): ExportWorkStats {
  let layers = 0;
  let exits = 0;
  let audioClips = 0;
  for (const page of book.pages) {
    layers += page.layers.length;
    exits += page.exits.length;
    audioClips += page.audioClips.length;
  }
  const imageAssets = book.assets.filter((asset) => asset.kind === 'image').length;
  return {
    pages: book.pages.length,
    layers,
    exits,
    audioClips,
    assets: book.assets.length,
    imageAssets,
    audioAssets: book.assets.length - imageAssets,
  };
}

/**
 * 预检并生成运行包数据。
 *
 * @param input 工程数据（未知输入先经 validateProject 归一化；不修改入参）。
 * @param appVersion Studio 应用版本，写入 manifest.exportedBy.version。
 * @param exportedAt ISO 8601 时间；缺省用当前时间。
 * @returns book / manifest；存在阻断级 error 时两者为 null，issues 保留全部问题。
 */
export function buildExportWork(
  input: unknown,
  appVersion: string,
  exportedAt?: string,
): ExportWork {
  const issues: ExportIssue[] = [];
  let project: Project;
  try {
    project = validateProject(input);
  } catch (error) {
    issues.push({ severity: 'error', message: describeInvalidProject(error) });
    return { book: null, manifest: null, issues };
  }

  const startPageId = project.startPageId;
  if (!startPageId) {
    issues.push({ severity: 'error', message: '未设置起点页，无法导出作品' });
    return { book: null, manifest: null, issues };
  }

  const reachable = reachablePageIds(project, startPageId);
  for (const page of project.pages) {
    if (reachable.has(page.id)) continue;
    issues.push({
      severity: 'warning',
      pageId: page.id,
      message: '页面「' + page.name + '」从起点不可达，不会包含在导出作品中',
    });
  }
  for (const page of project.pages) {
    if (!reachable.has(page.id)) continue;
    for (const exit of page.exits) {
      if (exit.target) continue;
      issues.push({
        severity: 'warning',
        pageId: page.id,
        message:
          '页面「' + page.name + '」的出口「' + exit.label + '」未连接目标，导出后保持不可用',
      });
    }
  }

  const reachablePages = project.pages.filter((page) => reachable.has(page.id));
  const pages = reachablePages.map((page) => buildExportPage(page, project.dialogueStyles ?? []));
  const styleIds = new Set(pages.map((page) => page.dialogue?.styleId));
  const dialogueStyles = (project.dialogueStyles ?? []).filter(({ id }) => styleIds.has(id));
  const variableIds = referencedVariableIds(pages);
  const variables = (project.variables ?? [])
    .filter(({ id }) => variableIds.has(id))
    .map(({ note: _note, ...variable }) => variable);
  const usedCueIds = collectExportedCueIds(project, reachablePages);
  const audioCues = project.audioCues.filter((cue) => usedCueIds.has(cue.id)).map(toExportAudioCue);
  if (pages.some(usesOfflineAudioEffects))
    issues.push({
      severity: 'warning',
      message:
        '作品使用了声像或声音滤镜：离线双击打开将使用基础音量播放，部署 HTTP 或桌面播放可还原完整声像与滤镜',
    });
  if (pages.some((page) => usesOfflineBoostedAudio(page, audioCues)))
    issues.push({
      severity: 'warning',
      message:
        '作品保留了超过 0 dB 的正增益：离线双击（file://）打开时音量会被限制在 0 dB，部署 HTTP 站点或使用桌面播放器可完整还原正增益',
    });
  const referenced = collectReferencedAssetIds(pages, audioCues, dialogueStyles);
  const book: ExportBook = {
    id: project.id,
    name: project.name,
    revision: project.revision,
    width: project.width,
    height: project.height,
    startPageId,
    pages,
    assets: project.assets
      .filter((asset) => referenced.has(asset.id))
      .map((asset) => toExportAsset(asset)),
    ...(audioCues.length === 0 ? {} : { audioCues }),
    ...(variables.length ? { variables } : {}),
    ...(dialogueStyles.length ? { dialogueStyles } : {}),
  };
  const manifest: ExportManifest = {
    formatVersion: EXPORT_FORMAT_VERSION,
    workId: project.id,
    title: project.name,
    contentRevision: project.revision,
    exportedAt: exportedAt ?? new Date().toISOString(),
    exportedBy: { app: EXPORT_APP_NAME, version: appVersion },
    entry: { html: EXPORT_ENTRY_HTML, book: EXPORT_ENTRY_BOOK },
    requiredCapabilities: collectRequiredCapabilities(book),
  };
  return { book, manifest, issues };
}
