import { z } from 'zod';
import { uid } from './ids';
import {
  conditionExprSchema,
  dialogueStylePatchSchema,
  dialogueStyleSchema,
  hotspotPatchSchema,
  hotspotSchema,
  pageDialogueSchema,
  pageEntryGuardSchema,
  pageInteractionGraphSchema,
  variableDefSchema,
  variableMutationSchema,
  variablePatchSchema,
  MAX_DIALOGUE_STYLES,
  MAX_VARIABLES,
  type ConditionExpr,
  type ConditionRule,
  type DialogueStyle,
  type DialogueStyleInput,
  type DialogueStylePatch,
  type ExitLockedMode,
  type Hotspot,
  type HotspotPatch,
  type InteractionNode,
  type PageDialogue,
  type PageDialogueInput,
  type PageEntryGuard,
  type PageInteractionGraph,
  type VariableDef,
  type VariableMutation,
  type VariablePatch,
} from './interaction-model';
import { BoundedReceiptStore } from './receipts';
import { assetUsageInPages, referencedAssetIdsInPages } from './assets-cleanup';
import {
  MAX_AUDIO_GAIN_DB,
  MIN_AUDIO_GAIN_DB,
  dbToGain,
  gainToDb,
  splitAudioClip,
} from './audio-effects';
import {
  MAX_PAGE_TEXT_LENGTH,
  PAGE_TEXT_DEFAULT_LINE_HEIGHT,
  pageTextStyleSchema,
} from './text-style';
import { isTextAnimationPreset } from './layer-animation';
import {
  DEFAULT_CLIP_SECONDS,
  MILLISECOND,
  MIN_CLIP_SECONDS,
  PAGE_TIME_LIMIT,
  TIME_EPSILON,
  deleteTimelineTrack,
  layersOnTrack,
  clipGroupId,
  clipRefKey,
  clipStart,
  clipTrack,
  findClip,
  groupMembers,
  newAudioClip,
  newAudioTrack,
  newObjectTrack,
  overlaps,
  pageExtent,
  placeAudioTrack,
  placeObjectTrack,
  reorderTimelineTrack,
  roundMilliseconds,
  sortLayersByTrack,
  type ClipRef,
} from './timeline-model';
import {
  pasteRefusalMessage,
  planClipboardPaste,
  type TimelineClipboard,
} from './timeline-clipboard';
export { PAGE_TIME_LIMIT };
/**
 * Public interaction model types (design §3). They live in
 * `interaction-model.ts` so schemas and pure types stay together; project.ts
 * re-exports the whole public surface for commands, runtime, UI and export.
 */
export type {
  ActionBlockOp,
  ConditionExpr,
  ConditionOp,
  ConditionRule,
  DialogueBeat,
  DialogueBeatAfter,
  DialogueStyle,
  DialogueStyleInput,
  DialogueStylePatch,
  EventBlockTrigger,
  ExitLockedMode,
  Hotspot,
  HotspotKind,
  HotspotPatch,
  InteractionEdge,
  InteractionNode,
  NavigateBlockTarget,
  NineSliceInsets,
  PageDialogue,
  PageDialogueInput,
  PageEntryGuard,
  PageInteractionGraph,
  VariableDef,
  VariableMutation,
  VariableMutationOp,
  VariablePatch,
  VariableType,
  VariableValue,
} from './interaction-model';
export const MAX_PROJECT_ASSETS = 10000;
/** Upper bound for author-created asset bins (`assetBins`); old projects have none. */
export const MAX_ASSET_BINS = 500;
/** Root-level bins count as depth 1; nested bins may not exceed this depth. */
export const MAX_BIN_DEPTH = 8;
/** Upper bound for author-created global audio cards (`project.audioCues`). */
export const MAX_AUDIO_CUES = 200;
const id = z.string().min(1).max(128);
const number = z.number().finite();
/** Optional page floor in seconds; old projects omit it and keep prior timing. */
const pageMinimumDuration = number.min(0.1).max(PAGE_TIME_LIMIT);
const effect = z
  .object({
    type: z.enum(['none', 'fade']),
    duration: number.min(0.1).max(3),
    enabled: z.boolean().optional(),
  })
  .strict();
const clipRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('layer'), id }).strict(),
  z.object({ kind: z.literal('audio'), id }).strict(),
]);
const pivot = z.object({ x: number.min(0).max(1), y: number.min(0).max(1) }).strict();
const crop = z
  .object({
    /** Optional bypass switch; older projects omit it and stay enabled. */
    enabled: z.boolean().optional(),
    x: number.min(0).max(1),
    y: number.min(0).max(1),
    width: number.min(0.001).max(1),
    height: number.min(0.001).max(1),
  })
  .strict();
/** Keyframe easing preset; omitted keys are linear. */
export type KeyframeEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'hold' | 'bezier';
/**
 * Normalized cubic-bezier control points `[x1, y1, x2, y2]`; the curve always
 * starts at (0, 0) and ends at (1, 1). `x` stays inside [0, 1] so time never
 * runs backwards, while `y` may leave [0, 1] for anticipation/overshoot.
 */
export type CubicBezier = [number, number, number, number];
export const keyframeEasing = z.enum([
  'linear',
  'ease-in',
  'ease-out',
  'ease-in-out',
  'hold',
  'bezier',
]);
const cubicBezier = z.tuple([
  number.min(0).max(1),
  number.min(-2).max(3),
  number.min(0).max(1),
  number.min(-2).max(3),
]);
const pageColor = z.string().regex(/^#[0-9a-f]{6}$/i);
/**
 * 页面进入转场（页面与转场 §4.1）。与图层 effect 分开建模：图层 effect 仍只有
 * none/fade 且 0.1–3 秒，页面转场才允许 9 种类型与 0.05–5 秒。
 */
export const PAGE_TRANSITION_TYPES = [
  'none',
  'fade',
  'fade-black',
  'fade-white',
  'push',
  'cover',
  'reveal',
  'wipe',
  'zoom',
] as const;
export type PageTransitionType = (typeof PAGE_TRANSITION_TYPES)[number];
export const PAGE_TRANSITION_DIRECTIONS = ['left', 'right', 'up', 'down'] as const;
export const pageTransitionSchema = z
  .object({
    /** 旧工程字段；缺省按启用处理。 */
    enabled: z.boolean().optional(),
    type: z.enum(PAGE_TRANSITION_TYPES),
    /** none 时忽略；有转场时 0.05–5 秒。 */
    duration: number.min(0.05).max(5),
    /** 仅 push / cover / reveal / wipe 生效。 */
    direction: z.enum(PAGE_TRANSITION_DIRECTIONS).optional(),
    /** 缺省 'ease-in-out' 由运行时解释。 */
    easing: keyframeEasing.optional(),
  })
  .strict();
export type PageTransition = z.infer<typeof pageTransitionSchema>;
/**
 * 高级页面背景（页面与转场 §3.1）；缺省时继续只用旧 `page.background`。
 * solid 会同步旧 background；image 的 assetId 与图片图层同口径校验。
 */
export const PAGE_BACKGROUND_FITS = ['cover', 'contain', 'fill'] as const;
export const pageBackgroundStyleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('solid'), color: pageColor }).strict(),
  z
    .object({
      kind: z.literal('gradient'),
      mode: z.enum(['linear', 'radial']),
      /** 线性渐变角度 0–360；径向渐变忽略。 */
      angle: number.min(0).max(360),
      from: pageColor,
      to: pageColor,
    })
    .strict(),
  z
    .object({
      kind: z.literal('image'),
      assetId: id,
      fit: z.enum(PAGE_BACKGROUND_FITS),
      /** 0–1，缺省 1；底层仍衬 `page.background`。 */
      opacity: number.min(0).max(1).optional(),
    })
    .strict(),
]);
export type PageBackgroundStyle = z.infer<typeof pageBackgroundStyleSchema>;
/** 页尾行为（页面与转场 §3.2）；缺省等价 hold。 */
export const PAGE_END_BEHAVIOR_MODES = ['hold', 'auto-next'] as const;
export const pageEndBehaviorSchema = z
  .object({
    mode: z.enum(PAGE_END_BEHAVIOR_MODES),
    /** auto-next 等待秒数；runtime 缺省 0.5，范围 0–30。 */
    delay: number.min(0).max(30).optional(),
  })
  .strict();
export type PageEndBehavior = z.infer<typeof pageEndBehaviorSchema>;
/** PPT 进出场预设 id（含三种文字专属模式）。 */
const layerAnimationPreset = z.enum([
  'none',
  'fade',
  'float',
  'fly',
  'zoom',
  'pop',
  'wipe',
  'typewriter',
  'text-fade-char',
  'text-line',
]);
/**
 * PPT 进出场动画预设与深调参数（text-and-motion §3.2）。全部字段严格校验，
 * 未写入的字段在存档里保持缺省形态，旧工程不会回填。
 */
const layerPresetAnimation = z
  .object({
    /** 旁路开关；缺省为启用。 */
    enabled: z.boolean().optional(),
    preset: layerAnimationPreset,
    duration: number.min(0.05).max(30),
    /** 适用于 float / fly / wipe。 */
    direction: z.enum(['up', 'down', 'left', 'right']).optional(),
    distance: number.min(0).max(10000).optional(),
    scaleFrom: number.min(0.01).max(10).optional(),
    easing: keyframeEasing.optional(),
    bezier: cubicBezier.optional(),
    /** 深调：进入时的视觉角度增量（度），±360。 */
    angleFrom: number.min(-360).max(360).optional(),
    /** 深调：弹性阻尼，0 = 最大过冲，1 = 无过冲。 */
    damping: number.min(0).max(1).optional(),
    /** 深调：文字逐字显现的柔滑过渡强度 0..1。 */
    textSoftness: number.min(0).max(1).optional(),
  })
  .strict();
/** 一个进出场预设的存档形态（schemaVersion 1 的可选增量）。 */
export type LayerPresetAnimation = z.infer<typeof layerPresetAnimation>;
export type LayerAnimationPresetId = LayerPresetAnimation['preset'];
/**
 * Spatial tangent handle of a translation keyframe, in page logical pixels and
 * relative to the key's own `(x, y)` (text-and-motion §4.1). Absent or `null`
 * means no handle, i.e. a straight segment / sharp corner.
 */
export const spatialHandle = z
  .object({ dx: number.min(-10000).max(10000), dy: number.min(-10000).max(10000) })
  .strict();
export type SpatialHandle = z.infer<typeof spatialHandle>;
const rotationKeyframe = z
  .object({
    at: number.min(0).max(PAGE_TIME_LIMIT),
    angle: number.min(-3600).max(3600),
    easing: keyframeEasing.optional(),
    bezier: cubicBezier.optional(),
  })
  .strict();
const translationKeyframe = z
  .object({
    at: number.min(0).max(PAGE_TIME_LIMIT),
    x: number.min(-20000).max(20000),
    y: number.min(-20000).max(20000),
    easing: keyframeEasing.optional(),
    bezier: cubicBezier.optional(),
    /** In-tangent control point towards the previous segment. */
    inHandle: spatialHandle.nullable().optional(),
    /** Out-tangent control point towards the next segment. */
    outHandle: spatialHandle.nullable().optional(),
  })
  .strict();
const scaleKeyframe = z
  .object({
    at: number.min(0).max(PAGE_TIME_LIMIT),
    value: number.min(0.01).max(100),
    valueY: number.min(0.01).max(100).optional(),
    easing: keyframeEasing.optional(),
    bezier: cubicBezier.optional(),
  })
  .strict();
const opacityKeyframe = z
  .object({
    at: number.min(0).max(PAGE_TIME_LIMIT),
    value: number.min(0).max(1),
    easing: keyframeEasing.optional(),
    bezier: cubicBezier.optional(),
  })
  .strict();
const opacity = z
  .object({
    /** Optional bypass switch; older projects omit it and stay enabled. */
    enabled: z.boolean().optional(),
    value: number.min(0).max(1),
    keyframes: z.array(opacityKeyframe).max(64).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    let previous = -Infinity;
    for (let index = 0; index < (value.keyframes ?? []).length; index += 1) {
      const key = value.keyframes![index];
      if (key.at <= previous)
        ctx.addIssue({
          code: 'custom',
          path: ['keyframes', index, 'at'],
          message: 'KEYFRAME_ORDER',
        });
      previous = key.at;
    }
  });
const motion = z
  .object({
    /** Optional bypass switch; omitted means enabled for legacy projects. */
    enabled: z.boolean().optional(),
    delay: number.min(0).max(PAGE_TIME_LIMIT),
    duration: number.min(0.1).max(PAGE_TIME_LIMIT),
    /** Optional non-uniform scale switch; omitted means uniform. */
    uniformScale: z.boolean().optional(),
    /** Static scale applied whenever the scale track is not animating. */
    staticScale: number.min(0.01).max(100).optional(),
    /** Optional independent height scale; ignored while uniformScale is on. */
    staticScaleY: number.min(0.01).max(100).optional(),
    /** Static rotation applied whenever the rotation track is not animating. */
    staticAngle: number.min(-3600).max(3600).optional(),
    rotation: z
      .array(rotationKeyframe)
      .max(64)
      .default(() => []),
    translate: z
      .array(translationKeyframe)
      .max(64)
      .default(() => []),
    scale: z
      .array(scaleKeyframe)
      .max(64)
      .default(() => []),
  })
  .strict()
  .superRefine((value, ctx) => {
    // Keyframe-less motion is valid: it carries static scale/rotation and an
    // explicit enabled switch without inventing placeholder keyframes.
    for (const [name, keys] of [
      ['rotation', value.rotation],
      ['translate', value.translate],
      ['scale', value.scale],
    ] as const) {
      let previous = -Infinity;
      for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index];
        if (key.at > value.duration)
          ctx.addIssue({
            code: 'custom',
            path: [name, index, 'at'],
            message: 'KEYFRAME_OUT_OF_RANGE',
          });
        if (key.at <= previous)
          ctx.addIssue({
            code: 'custom',
            path: [name, index, 'at'],
            message: 'KEYFRAME_ORDER',
          });
        previous = key.at;
      }
    }
  });
const layer = z
  .object({
    id,
    name: z.string().max(300),
    type: z.enum(['text', 'image']),
    x: number,
    y: number,
    width: number.positive().max(20000),
    height: number.positive().max(20000),
    visible: z.boolean(),
    /** Optional mirror switches; absent keeps legacy orientation and JSON shape. */
    flipX: z.boolean().optional(),
    flipY: z.boolean().optional(),
    /** Author lock: refuses every edit except a strict single-field unlock. */
    locked: z.boolean().optional(),
    /** Playback switch: a disabled clip keeps its timeline slot but never plays. */
    enabled: z.boolean().default(true),
    /** Timeline group shared with other clips on the same page; null = ungrouped. */
    groupId: z.string().min(1).max(128).nullable().default(null),
    /** Page-local second at which the layer's clip starts. */
    appearAt: number.min(0).max(PAGE_TIME_LIMIT).default(0),
    /** Clip length; null keeps legacy open-ended clips alive until the page ends. */
    duration: number.min(0.1).max(PAGE_TIME_LIMIT).nullable().default(null),
    /** Object track that owns this clip; '' is normalised to a default track. */
    trackId: z.string().max(128).default(''),
    /** Normalized source rectangle for a non-destructive image crop. */
    crop: crop.nullable().default(null),
    /** Normalized rotation/scale origin inside the layer frame. */
    pivot: pivot.default(() => ({ x: 0.5, y: 0.5 })),
    /** Delayed position, rotation and scale keyframes, relative to page entry. */
    motion: motion.nullable().default(null),
    /** Optional opacity effect; null keeps the layer fully opaque. */
    opacity: opacity.nullable().default(null),
    text: z.string().max(MAX_PAGE_TEXT_LENGTH).optional(),
    /** Incremental live-text style; absent keeps every legacy layer untouched. */
    textStyle: pageTextStyleSchema.nullable().optional(),
    assetId: id.optional(),
    fontSize: number.min(1).max(500),
    color: z.string().regex(/^#[0-9a-f]{6}$/i),
    align: z.enum(['left', 'center', 'right']),
    effect,
    /** PPT 进场预设；缺省读取旧 effect fade，显式 null 表示不进场。 */
    enterAnimation: layerPresetAnimation.nullable().optional(),
    /** PPT 出场预设；缺省表示不自动出场。 */
    exitAnimation: layerPresetAnimation.nullable().optional(),
  })
  .strict();
const track = z
  .object({
    assetId: id,
    volume: number.min(0).max(1),
    /** Page-local second at which this track starts; old projects omit it. */
    startAt: number.min(0).max(PAGE_TIME_LIMIT).default(0),
  })
  .strict()
  .nullable();
const objectTrack = z
  .object({
    id,
    name: z.string().min(1).max(300),
    locked: z.boolean().default(false),
    visible: z.boolean().default(true),
  })
  .strict();
const audioTrack = z
  .object({
    id,
    name: z.string().min(1).max(300),
    muted: z.boolean().default(false),
    locked: z.boolean().default(false),
    /** Solo switch; absent keeps the legacy behaviour (not soloed). */
    solo: z.boolean().optional(),
    /** Track fader in decibels; absent means 0 dB. */
    gainDb: number.min(MIN_AUDIO_GAIN_DB).max(MAX_AUDIO_GAIN_DB).optional(),
  })
  .strict();
/** Fixed global channels: background music and ambience never fight each other. */
export type GlobalAudioChannel = 'bgm' | 'ambience';
export type AudioFadeCurve = 'linear' | 'equal-power';
export type AudioFilterType = 'none' | 'muffled' | 'phone' | 'reverb';
const audioFade = z
  .object({
    /** Ramp length in seconds; the sampler clamps it to the clip duration. */
    duration: number.min(0).max(PAGE_TIME_LIMIT),
    curve: z.enum(['linear', 'equal-power']).default('equal-power'),
  })
  .strict();
const audioFilter = z
  .object({
    type: z.enum(['none', 'muffled', 'phone', 'reverb']),
    /** Filter cutoff strength or wet mix; 0..1. */
    mix: number.min(0).max(1).default(0.7),
    enabled: z.boolean().default(true),
  })
  .strict();
const audioKeyframe = z
  .object({
    /** Page-local second, matching design 3.3; moves shift it by the clip delta. */
    time: number.min(0).max(PAGE_TIME_LIMIT),
    /** dB for the volume track, -1..1 for the pan track; clamped while sampling. */
    value: number,
    easing: keyframeEasing.optional(),
    bezier: cubicBezier.optional(),
  })
  .strict();
const audioKeyframeTrack = z.array(audioKeyframe).max(64);
const audioClipEffects = z
  .object({
    volumeEnabled: z.boolean().optional(),
    panEnabled: z.boolean().optional(),
    gainKeyframes: audioKeyframeTrack.optional(),
    panKeyframes: audioKeyframeTrack.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    for (const [name, keys] of [
      ['gainKeyframes', value.gainKeyframes ?? []],
      ['panKeyframes', value.panKeyframes ?? []],
    ] as const) {
      let previous = -Infinity;
      for (let index = 0; index < keys.length; index += 1) {
        if (keys[index].time <= previous)
          ctx.addIssue({
            code: 'custom',
            path: [name, index, 'time'],
            message: 'KEYFRAME_ORDER',
          });
        previous = keys[index].time;
      }
    }
  });
const audioClip = z
  .object({
    id,
    trackId: id,
    assetId: id,
    startAt: number.min(0).max(PAGE_TIME_LIMIT),
    /** 0.05 is the smallest piece `audio.split` may produce (design 5.2). */
    duration: number.min(0.05).max(PAGE_TIME_LIMIT),
    offset: number.min(0).max(PAGE_TIME_LIMIT).default(0),
    volume: number.min(0).max(1).default(0.8),
    loop: z.boolean().default(false),
    enabled: z.boolean().default(true),
    groupId: z.string().min(1).max(128).nullable().default(null),
    legacyCue: z.enum(['music', 'voice']).optional(),
    untilPageExit: z.boolean().optional(),
    /** Static dB gain; null means silence. Absent on legacy clips (use volume). */
    gainDb: number.min(MIN_AUDIO_GAIN_DB).max(MAX_AUDIO_GAIN_DB).nullable().optional(),
    fadeIn: audioFade.optional(),
    fadeOut: audioFade.optional(),
    /** Stereo balance; -1 left, 0 center, +1 right. */
    pan: number.min(-1).max(1).optional(),
    filter: audioFilter.optional(),
    audioEffects: audioClipEffects.optional(),
  })
  .strict();
const pageMarker = z
  .object({
    id,
    /** Absolute page-local second; clip moves never shift a marker. */
    at: number.min(0).max(PAGE_TIME_LIMIT),
    label: z.string().min(1).max(300).default('标记'),
    color: z
      .string()
      .regex(/^#[0-9a-f]{6}$/i)
      .default('#ffd166'),
    note: z.string().max(4000).default(''),
  })
  .strict();
/** One global-audio channel binding on a page; absent members keep prior state. */
const pageGlobalAudioSlot = z
  .object({
    /** null/undefined means "not connected", keep travelling with the previous page. */
    cueId: id.nullable().optional(),
    override: z.enum(['follow', 'duck', 'ignore']).optional(),
    /** Attenuation used when override === 'duck' (-40..0 dB). */
    duckDb: number.min(-40).max(0).optional(),
  })
  .strict();
const pageGlobalAudio = z
  .object({
    bgm: pageGlobalAudioSlot.optional(),
    ambience: pageGlobalAudioSlot.optional(),
  })
  .strict();
/** Exit extended by the interaction design; every new field stays optional. */
const pageExit = z
  .object({
    id,
    label: z.string().max(300),
    target: id.nullable(),
    condition: conditionExprSchema.optional(),
    whenLocked: z.enum(['hide', 'disable']).optional(),
    lockedHint: z.string().max(300).optional(),
    effects: z.array(variableMutationSchema).max(16).optional(),
  })
  .strict();
const page = z
  .object({
    id,
    name: z.string().min(1).max(300),
    position: z.object({ x: number, y: number }).strict(),
    /** Authoring floor in seconds; content may extend the page beyond it. */
    minimumDuration: pageMinimumDuration.optional(),
    layers: z.array(layer).max(1000),
    exits: z.array(pageExit).max(1000),
    music: track,
    voice: track,
    /** Object tracks, ordered front-most first. */
    objectTracks: z
      .array(objectTrack)
      .max(1000)
      .default(() => []),
    /** Audio tracks, ordered top-most first; new tracks are appended. */
    audioTracks: z
      .array(audioTrack)
      .max(64)
      .default(() => []),
    /** Saved audio cues; each one references a generic audio track. */
    audioClips: z
      .array(audioClip)
      .max(4000)
      .default(() => []),
    /** Page markers, kept with the project and edited through marker.*. */
    markers: z
      .array(pageMarker)
      .max(500)
      .default(() => []),
    /** Per-channel global audio binding and single-page override; absent on old pages. */
    globalAudio: pageGlobalAudio.optional(),
    /** Optional entry gate evaluated before the page can be entered. */
    entryGuard: pageEntryGuardSchema.optional(),
    /** Optional in-stage dialogue presentation for this page. */
    dialogue: pageDialogueSchema.optional(),
    /** Optional clickable stage regions; page-local order is back-to-front. */
    hotspots: z.array(hotspotSchema).max(1000).optional(),
    /** Optional four-block interaction graph; exported without authoring coordinates. */
    interactionGraph: pageInteractionGraphSchema.optional(),
    transition: pageTransitionSchema,
    background: pageColor,
    /** 高级背景；缺省沿用 background，旧工程序列化不回填。null 表示显式清除。 */
    backgroundStyle: pageBackgroundStyleSchema.nullable().optional(),
    /** 页尾行为；缺省等价 hold，旧工程序列化不回填。 */
    endBehavior: pageEndBehaviorSchema.optional(),
  })
  .strict();
const clipboardLayerSchema = layer.omit({
  id: true,
  trackId: true,
  appearAt: true,
  groupId: true,
});
const clipboardAudioSchema = audioClip.omit({
  id: true,
  trackId: true,
  startAt: true,
  groupId: true,
});
const clipboardEntrySchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('layer'),
      trackId: id,
      /** Start offset from the earliest copied clip (seconds, gaps included). */
      offset: number.min(0).max(PAGE_TIME_LIMIT),
      groupKey: id.nullable().default(null),
      layer: clipboardLayerSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('audio'),
      trackId: id,
      offset: number.min(0).max(PAGE_TIME_LIMIT),
      groupKey: id.nullable().default(null),
      /** Original page time of the copied clip, used to shift page-time keys. */
      sourceStartAt: number.min(0).max(PAGE_TIME_LIMIT).optional(),
      audio: clipboardAudioSchema,
    })
    .strict(),
]);
const clipboardSchema = z
  .object({
    projectId: id,
    pageId: id,
    span: number.min(0).max(PAGE_TIME_LIMIT),
    entries: z.array(clipboardEntrySchema).min(1).max(5000),
  })
  .strict();
/**
 * Author-only asset bin (folder). Names are trimmed 1..120 characters; a null
 * parentId places the bin at the root. Old projects omit the whole array and
 * therefore keep their assets in the root.
 */
const assetBinName = z
  .string()
  .min(1)
  .max(120)
  .refine((value) => value.trim().length > 0, { message: 'INVALID_BIN_NAME' });
const assetBin = z.object({ id, name: assetBinName, parentId: id.nullable() }).strict();
const asset = z
  .object({
    id,
    name: z.string(),
    kind: z.enum(['image', 'audio']),
    path: z.string().regex(/^assets\/[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp|mp3|wav|m4a)$/),
    mime: z.string(),
    /** Folder-relative path captured by folder import; optional for old projects. */
    relativePath: z.string().min(1).max(2000).optional(),
    /** Owning asset bin; undefined/null keeps the asset in the project root. */
    binId: id.nullable().optional(),
    width: number.positive().optional(),
    height: number.positive().optional(),
    duration: number.nonnegative().optional(),
    /** 由「素材处理」处理稿发布时记录来源稿 ID，用于回稿再编辑与更新成品。 */
    sourceDocId: id.optional(),
    /** 原地更新成品或外部热刷新时递增，用于刷新渲染层图片缓存。 */
    contentVersion: z.number().int().nonnegative().optional(),
  })
  .strict();
/**
 * Author-only global audio card shown in the flow "audio view": one persistent
 * BGM/ambience track decision bound to pages through `page.globalAudio`.
 * Coordinates describe the card only and never decide ownership.
 */
const audioCue = z
  .object({
    id,
    name: z.string().min(1).max(300),
    channel: z.enum(['bgm', 'ambience']),
    mode: z.enum(['play', 'stop']),
    /** Required for 'play' (audio asset); must stay null for 'stop'. */
    assetId: id.nullable(),
    volumeDb: number.min(MIN_AUDIO_GAIN_DB).max(MAX_AUDIO_GAIN_DB).default(0),
    loop: z.boolean().default(true),
    fadeIn: number.min(0).max(15).default(0.4),
    fadeOut: number.min(0).max(15).default(0.6),
    crossfade: number.min(0).max(15).default(0.8),
    /** Audio-view card geometry (stripped by work-export). */
    x: number.default(0),
    y: number.default(0),
    width: number.min(180).max(2400).default(320),
    color: z
      .string()
      .regex(/^#[0-9a-f]{6}$/i)
      .optional(),
  })
  .strict();
export const projectSchema = z
  .object({
    schemaVersion: z.literal(1),
    id,
    name: z.string().min(1).max(300),
    revision: z.number().int().nonnegative(),
    width: number.int().min(200).max(4096),
    height: number.int().min(200).max(4096),
    startPageId: id.nullable(),
    pages: z.array(page).max(1000),
    assets: z.array(asset).max(MAX_PROJECT_ASSETS),
    /** Optional nested asset bins; absent in every project saved before v0.4. */
    assetBins: z
      .array(assetBin)
      .max(MAX_ASSET_BINS)
      .default(() => []),
    /** Global BGM/ambience cards; absent in projects saved before the audio system. */
    audioCues: z
      .array(audioCue)
      .max(MAX_AUDIO_CUES)
      .default(() => []),
    /** Book-level hidden variables; absent on projects saved before interaction. */
    variables: z
      .array(variableDefSchema)
      .max(MAX_VARIABLES)
      .default(() => []),
    /** Book-level dialogue frame skins; absent on projects saved before interaction. */
    dialogueStyles: z
      .array(dialogueStyleSchema)
      .max(MAX_DIALOGUE_STYLES)
      .default(() => []),
  })
  .strict();
const pagePatchSchema = z
  .object({
    name: z.string().min(1).max(300),
    position: z.object({ x: number, y: number }).strict(),
    minimumDuration: pageMinimumDuration,
    music: track,
    voice: track,
    transition: pageTransitionSchema,
    background: pageColor,
    /** null 清除高级背景；solid 会同步 background。 */
    backgroundStyle: pageBackgroundStyleSchema.nullable(),
    /** null 恢复缺省 hold。 */
    endBehavior: pageEndBehaviorSchema.nullable(),
  })
  .partial()
  .strict();
const batchPagePatchSchema = z
  .object({
    transition: pageTransitionSchema,
    background: pageColor,
    backgroundStyle: pageBackgroundStyleSchema.nullable(),
    endBehavior: pageEndBehaviorSchema.nullable(),
  })
  .partial()
  .strict();
const layerPatchSchema = z
  .object({
    name: z.string().max(300),
    x: number,
    y: number,
    width: number.positive().max(20000),
    height: number.positive().max(20000),
    visible: z.boolean(),
    flipX: z.boolean(),
    flipY: z.boolean(),
    locked: z.boolean(),
    appearAt: number.min(0).max(PAGE_TIME_LIMIT),
    duration: number.min(0.1).max(PAGE_TIME_LIMIT).nullable(),
    trackId: z.string().min(1).max(128),
    enabled: z.boolean(),
    crop: crop.nullable(),
    pivot,
    motion: motion.nullable(),
    opacity: opacity.nullable(),
    text: z.string().max(MAX_PAGE_TEXT_LENGTH),
    assetId: id,
    fontSize: number.min(1).max(500),
    color: z.string().regex(/^#[0-9a-f]{6}$/i),
    align: z.enum(['left', 'center', 'right']),
    textStyle: pageTextStyleSchema.nullable(),
    effect,
    enterAnimation: layerPresetAnimation.nullable(),
    exitAnimation: layerPresetAnimation.nullable(),
  })
  .partial()
  .strict();
/** T tool drag frame; only text layers accept it. */
const layerTextBoxFrameSchema = z
  .object({
    x: number,
    y: number,
    width: number.positive().max(20000),
    height: number.positive().max(20000),
  })
  .strict();
const layerTextBoxSchema = z
  .object({
    writingMode: z.enum(['horizontal', 'vertical']).optional(),
    /** Present means a dragged area text box; absent means point text. */
    frame: layerTextBoxFrameSchema.optional(),
  })
  .strict();
const commandSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('page.add'),
      name: z.string().min(1).max(300),
      assetId: id.optional(),
    })
    .strict(),
  z.object({ type: z.literal('page.delete'), pageId: id }).strict(),
  z.object({ type: z.literal('page.patch'), pageId: id, patch: pagePatchSchema }).strict(),
  z.object({ type: z.literal('start.set'), pageId: id.nullable() }).strict(),
  z
    .object({
      type: z.literal('exit.add'),
      pageId: id,
      label: z.string().max(300),
      target: id.nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal('exit.patch'),
      pageId: id,
      exitId: id,
      label: z.string().max(300).optional(),
      target: id.nullable().optional(),
      condition: conditionExprSchema.nullable().optional(),
      whenLocked: z.enum(['hide', 'disable']).nullable().optional(),
      lockedHint: z.string().max(300).nullable().optional(),
      effects: z.array(variableMutationSchema).max(16).nullable().optional(),
    })
    .strict(),
  z.object({ type: z.literal('exit.delete'), pageId: id, exitId: id }).strict(),
  z
    .object({
      type: z.literal('layer.add'),
      pageId: id,
      kind: z.enum(['text', 'image']),
      assetId: id.optional(),
      /** Playhead second used as the new clip start. */
      at: number.min(0).max(PAGE_TIME_LIMIT).optional(),
      duration: number.min(0.1).max(PAGE_TIME_LIMIT).optional(),
      trackId: id.optional(),
      /** Page coordinates the new clip's center is placed at (canvas drop). */
      center: z.object({ x: number, y: number }).strict().optional(),
      /** T-tool text box payload; rejected for image layers. */
      textBox: layerTextBoxSchema.optional(),
    })
    .strict(),
  z
    .object({ type: z.literal('layer.patch'), pageId: id, layerId: id, patch: layerPatchSchema })
    .strict(),
  z.object({ type: z.literal('layer.delete'), pageId: id, layerId: id }).strict(),
  z.object({ type: z.literal('layer.move'), pageId: id, layerId: id, delta: number }).strict(),
  z.object({ type: z.literal('layer.duplicate'), pageId: id, layerId: id }).strict(),
  z
    .object({
      type: z.literal('layer.reorder'),
      pageId: id,
      layerId: id,
      /** Final zero-based index in page.layers (0 = back-most, tail = front). */
      targetIndex: z.number().int().min(0).max(1000),
    })
    .strict(),
  z
    .object({
      type: z.literal('layers.batchPatch'),
      pageId: id,
      /** One patch per layer; duplicate ids are rejected as a whole batch. */
      updates: z
        .array(z.object({ layerId: id, patch: layerPatchSchema }).strict())
        .min(1)
        .max(1000),
    })
    .strict(),
  z
    .object({
      type: z.literal('pages.move'),
      updates: z
        .array(
          z
            .object({
              pageId: id,
              position: z.object({ x: number, y: number }).strict(),
            })
            .strict(),
        )
        .min(1)
        .max(1000),
    })
    .strict(),
  z
    .object({
      type: z.literal('pages.patch'),
      pageIds: z.array(id).min(1).max(1000),
      patch: batchPagePatchSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('bin.add'),
      name: z.string().min(1).max(120),
      parentId: id.nullable().optional(),
      id: id.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('bins.add'),
      bins: z
        .array(
          z
            .object({
              id,
              name: z.string().min(1).max(120),
              parentId: id.nullable(),
            })
            .strict(),
        )
        .min(1)
        .max(MAX_ASSET_BINS),
    })
    .strict(),
  z
    .object({
      type: z.literal('bin.patch'),
      binId: id,
      patch: z
        .object({ name: z.string().min(1).max(120), parentId: id.nullable() })
        .partial()
        .strict(),
    })
    .strict(),
  z.object({ type: z.literal('bin.delete'), binId: id }).strict(),
  z
    .object({
      type: z.literal('asset.patch'),
      assetId: id,
      patch: z
        .object({
          name: z.string().min(1).max(300),
          binId: id.nullable(),
          /** 成品更新时允许切换为新的不可变版本化文件路径（保留旧文件供撤销）。 */
          path: z.string().regex(/^assets\/[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp|mp3|wav|m4a)$/),
          width: number.positive(),
          height: number.positive(),
          contentVersion: z.number().int().nonnegative(),
          sourceDocId: id,
        })
        .partial()
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('asset.move'),
      assetIds: z.array(id).min(1).max(5000),
      binId: id.nullable(),
    })
    .strict(),
  z.object({ type: z.literal('asset.delete'), assetIds: z.array(id).min(1).max(5000) }).strict(),
  z.object({ type: z.literal('asset.add'), asset }).strict(),
  z
    .object({
      type: z.literal('track.add'),
      pageId: id,
      group: z.enum(['object', 'audio']),
    })
    .strict(),
  z
    .object({
      type: z.literal('track.delete'),
      pageId: id,
      group: z.enum(['object', 'audio']),
      trackId: id,
    })
    .strict(),
  z
    .object({
      type: z.literal('track.reorder'),
      pageId: id,
      group: z.enum(['object', 'audio']),
      trackId: id,
      /** Final zero-based top-to-bottom index inside the track family. */
      toIndex: z.number().int().min(0).max(999),
    })
    .strict(),
  z
    .object({
      type: z.literal('track.patch'),
      pageId: id,
      group: z.enum(['object', 'audio']),
      trackId: id,
      patch: z
        .object({
          name: z.string().min(1).max(300),
          locked: z.boolean(),
          visible: z.boolean(),
          muted: z.boolean(),
          solo: z.boolean(),
          gainDb: number.min(MIN_AUDIO_GAIN_DB).max(MAX_AUDIO_GAIN_DB),
        })
        .partial()
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('audio.add'),
      pageId: id,
      assetId: id,
      trackId: id.optional(),
      at: number.min(0).max(PAGE_TIME_LIMIT).optional(),
      duration: number.min(0.1).max(PAGE_TIME_LIMIT).optional(),
      volume: number.min(0).max(1).optional(),
      loop: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('audio.patch'),
      pageId: id,
      clipId: id,
      patch: z
        .object({
          trackId: id,
          startAt: number.min(0).max(PAGE_TIME_LIMIT),
          /** A split can leave a 0.05 s piece; keep it editable. */
          duration: number.min(0.05).max(PAGE_TIME_LIMIT),
          offset: number.min(0).max(PAGE_TIME_LIMIT),
          volume: number.min(0).max(1),
          loop: z.boolean(),
          enabled: z.boolean(),
          /** Static dB gain; null mutes. Writing it also syncs `volume`. */
          gainDb: number.min(MIN_AUDIO_GAIN_DB).max(MAX_AUDIO_GAIN_DB).nullable(),
          fadeIn: audioFade,
          fadeOut: audioFade,
          pan: number.min(-1).max(1),
          filter: audioFilter,
          audioEffects: audioClipEffects,
        })
        .partial()
        .strict(),
    })
    .strict(),
  z.object({ type: z.literal('audio.delete'), pageId: id, clipId: id }).strict(),
  z
    .object({
      type: z.literal('audioCue.add'),
      channel: z.enum(['bgm', 'ambience']),
      mode: z.enum(['play', 'stop']).optional(),
      assetId: id.optional(),
      name: z.string().min(1).max(300).optional(),
      volumeDb: number.min(MIN_AUDIO_GAIN_DB).max(MAX_AUDIO_GAIN_DB).optional(),
      loop: z.boolean().optional(),
      fadeIn: number.min(0).max(15).optional(),
      fadeOut: number.min(0).max(15).optional(),
      crossfade: number.min(0).max(15).optional(),
      x: number.optional(),
      y: number.optional(),
      width: number.min(180).max(2400).optional(),
      color: z
        .string()
        .regex(/^#[0-9a-f]{6}$/i)
        .optional(),
      /** Optional caller-supplied id for fixtures and duplicated cards. */
      id: id.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('audioCue.patch'),
      cueId: id,
      patch: z
        .object({
          name: z.string().min(1).max(300),
          channel: z.enum(['bgm', 'ambience']),
          mode: z.enum(['play', 'stop']),
          assetId: id.nullable(),
          volumeDb: number.min(MIN_AUDIO_GAIN_DB).max(MAX_AUDIO_GAIN_DB),
          loop: z.boolean(),
          fadeIn: number.min(0).max(15),
          fadeOut: number.min(0).max(15),
          crossfade: number.min(0).max(15),
          x: number,
          y: number,
          width: number.min(180).max(2400),
          color: z
            .string()
            .regex(/^#[0-9a-f]{6}$/i)
            .nullable(),
        })
        .partial()
        .strict(),
    })
    .strict(),
  z.object({ type: z.literal('audioCue.delete'), cueId: id }).strict(),
  z
    .object({
      type: z.literal('globalAudio.assign'),
      pageIds: z.array(id).min(1).max(1000),
      channel: z.enum(['bgm', 'ambience']),
      cueId: id.nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal('globalAudio.override'),
      pageId: id,
      channel: z.enum(['bgm', 'ambience']),
      override: z.enum(['follow', 'duck', 'ignore']),
      duckDb: number.min(-40).max(0).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('audio.split'),
      pageId: id,
      clipId: id,
      at: number.min(0).max(PAGE_TIME_LIMIT),
    })
    .strict(),
  z
    .object({
      type: z.literal('marker.add'),
      pageId: id,
      at: number.min(0).max(PAGE_TIME_LIMIT),
      label: z.string().min(1).max(300).optional(),
      color: z
        .string()
        .regex(/^#[0-9a-f]{6}$/i)
        .optional(),
      note: z.string().max(4000).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('marker.patch'),
      pageId: id,
      markerId: id,
      patch: z
        .object({
          at: number.min(0).max(PAGE_TIME_LIMIT),
          label: z.string().min(1).max(300),
          color: z.string().regex(/^#[0-9a-f]{6}$/i),
          note: z.string().max(4000),
        })
        .partial()
        .strict(),
    })
    .strict(),
  z.object({ type: z.literal('marker.delete'), pageId: id, markerId: id }).strict(),
  z
    .object({
      type: z.literal('clips.delete'),
      pageId: id,
      clips: z.array(clipRefSchema).min(1).max(5000),
    })
    .strict(),
  z
    .object({
      type: z.literal('clips.setEnabled'),
      pageId: id,
      clips: z.array(clipRefSchema).min(1).max(5000),
      enabled: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal('clips.group'),
      pageId: id,
      clips: z.array(clipRefSchema).min(2).max(5000),
    })
    .strict(),
  z
    .object({
      type: z.literal('clips.ungroup'),
      pageId: id,
      clips: z.array(clipRefSchema).min(1).max(5000),
    })
    .strict(),
  z
    .object({
      type: z.literal('clips.move'),
      pageId: id,
      moves: z
        .array(
          z
            .object({
              clip: clipRefSchema,
              start: number.min(0).max(PAGE_TIME_LIMIT),
              trackId: id.optional(),
            })
            .strict(),
        )
        .min(1)
        .max(5000),
    })
    .strict(),
  z
    .object({
      type: z.literal('clips.paste'),
      pageId: id,
      at: number.min(0).max(PAGE_TIME_LIMIT),
      clipboard: clipboardSchema,
    })
    .strict(),
  z.object({ type: z.literal('variable.add'), variable: variableDefSchema }).strict(),
  z
    .object({ type: z.literal('variable.patch'), variableId: id, patch: variablePatchSchema })
    .strict(),
  z.object({ type: z.literal('variable.delete'), variableId: id }).strict(),
  z.object({ type: z.literal('dialogueStyle.add'), dialogueStyle: dialogueStyleSchema }).strict(),
  z
    .object({
      type: z.literal('dialogueStyle.patch'),
      styleId: id,
      patch: dialogueStylePatchSchema,
    })
    .strict(),
  z.object({ type: z.literal('dialogueStyle.delete'), styleId: id }).strict(),
  z
    .object({
      type: z.literal('page.setEntryGuard'),
      pageId: id,
      guard: pageEntryGuardSchema.nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal('dialogue.patch'),
      pageId: id,
      dialogue: pageDialogueSchema.nullable(),
    })
    .strict(),
  z.object({ type: z.literal('hotspot.add'), pageId: id, hotspot: hotspotSchema }).strict(),
  z
    .object({
      type: z.literal('hotspot.patch'),
      pageId: id,
      hotspotId: id,
      patch: hotspotPatchSchema,
    })
    .strict(),
  z.object({ type: z.literal('hotspot.delete'), pageId: id, hotspotId: id }).strict(),
  z
    .object({
      type: z.literal('interactionGraph.set'),
      pageId: id,
      graph: pageInteractionGraphSchema,
    })
    .strict(),
]);
const commandTypes = new Set([
  'page.add',
  'page.delete',
  'page.patch',
  'start.set',
  'exit.add',
  'exit.patch',
  'exit.delete',
  'layer.add',
  'layer.patch',
  'layer.delete',
  'layer.move',
  'layer.duplicate',
  'layer.reorder',
  'layers.batchPatch',
  'pages.move',
  'pages.patch',
  'bin.add',
  'bins.add',
  'bin.patch',
  'bin.delete',
  'asset.patch',
  'asset.move',
  'asset.delete',
  'asset.add',
  'track.add',
  'track.delete',
  'track.reorder',
  'track.patch',
  'audio.add',
  'audio.patch',
  'audio.delete',
  'audioCue.add',
  'audioCue.patch',
  'audioCue.delete',
  'globalAudio.assign',
  'globalAudio.override',
  'audio.split',
  'marker.add',
  'marker.patch',
  'marker.delete',
  'clips.delete',
  'clips.setEnabled',
  'clips.group',
  'clips.ungroup',
  'clips.move',
  'clips.paste',
  'variable.add',
  'variable.patch',
  'variable.delete',
  'dialogueStyle.add',
  'dialogueStyle.patch',
  'dialogueStyle.delete',
  'page.setEntryGuard',
  'dialogue.patch',
  'hotspot.add',
  'hotspot.patch',
  'hotspot.delete',
  'interactionGraph.set',
]);
function parseCommand(input: unknown): Command {
  const type =
    typeof input === 'object' && input !== null ? (input as { type?: unknown }).type : undefined;
  if (typeof type !== 'string' || !commandTypes.has(type)) throw Error('未知命令');
  const parsed = commandSchema.safeParse(input);
  if (!parsed.success) throw Error('INVALID_COMMAND');
  const command = parsed.data;
  if (command.type === 'track.patch') {
    const unsupported = command.group === 'object' ? ['muted', 'solo', 'gainDb'] : ['visible'];
    if (unsupported.some((key) => key in command.patch)) throw Error('INVALID_COMMAND');
  }
  return command as Command;
}
export type Project = z.infer<typeof projectSchema>;
export type Page = Project['pages'][number];
export type Layer = Page['layers'][number];
/** Fields a layer.patch (and each layers.batchPatch update) may change. */
export type LayerPatch = Partial<Omit<Layer, 'id' | 'type' | 'groupId'>>;
/** Live-text increment type (schema lives in text-style.ts); commands/UI share it. */
export type { PageTextStyle } from './text-style';
export type Asset = Project['assets'][number];
/** Author-only asset bin (folder) nested through `parentId`. */
export type AssetBin = Project['assetBins'][number];
/** Non-destructive source rectangle; all values are normalized to the image. */
export type Crop = NonNullable<Layer['crop']>;
/** Delayed position/rotation/scale keyframes, relative to page entry. */
export type Motion = NonNullable<Layer['motion']>;
/** Optional static opacity effect. */
export type OpacityEffect = NonNullable<Layer['opacity']>;
export type RotationKeyframe = z.infer<typeof rotationKeyframe>;
export type TranslationKeyframe = z.infer<typeof translationKeyframe>;
export type ScaleKeyframe = z.infer<typeof scaleKeyframe>;
export type OpacityKeyframe = z.infer<typeof opacityKeyframe>;
/** Page audio track, including its page-local start offset. */
export type Track = NonNullable<Page['music']>;
export type ObjectTrack = Page['objectTracks'][number];
export type AudioTrack = Page['audioTracks'][number];
export type AudioClip = Page['audioClips'][number];
/** One global audio card (BGM/ambience/stop) authored in the flow audio view. */
export type AudioCue = z.infer<typeof audioCue>;
export type PageGlobalAudioSlot = z.infer<typeof pageGlobalAudioSlot>;
export type PageGlobalAudio = z.infer<typeof pageGlobalAudio>;
export type PageGlobalAudioOverride = NonNullable<PageGlobalAudioSlot['override']>;
export type AudioKeyframe = z.infer<typeof audioKeyframe>;
export type AudioFade = z.infer<typeof audioFade>;
export type AudioFilter = z.infer<typeof audioFilter>;
/** Page marker; absolute page-local second, never shifted by clip moves. */
export type PageMarker = Page['markers'][number];
/** Input track accepted by page.patch; startAt defaults to 0 when omitted. */
export type TrackInput = Omit<Track, 'startAt'> & { startAt?: number };
export type Envelope = { projectId: string; requestId: string; expectedRevision: number };
/** Optional T-tool text box accepted by layer.add (design text-and-motion §2.1). */
export type LayerTextBox = {
  writingMode?: 'horizontal' | 'vertical';
  frame?: { x: number; y: number; width: number; height: number };
};
export type Command =
  | { type: 'page.add'; name: string; assetId?: string }
  | { type: 'page.delete'; pageId: string }
  | {
      type: 'page.patch';
      pageId: string;
      patch: Partial<
        Pick<Page, 'name' | 'position' | 'transition' | 'background' | 'minimumDuration'>
      > & {
        music?: TrackInput | null;
        voice?: TrackInput | null;
        /** null 清除高级背景；solid 会同步 background。 */
        backgroundStyle?: PageBackgroundStyle | null;
        /** null 恢复缺省 hold。 */
        endBehavior?: PageEndBehavior | null;
      };
    }
  | { type: 'start.set'; pageId: string | null }
  | { type: 'exit.add'; pageId: string; label: string; target: string | null }
  | {
      type: 'exit.patch';
      pageId: string;
      exitId: string;
      label?: string;
      target?: string | null;
      /** null clears the optional gate on this exit. */
      condition?: ConditionExpr | null;
      whenLocked?: ExitLockedMode | null;
      lockedHint?: string | null;
      effects?: VariableMutation[] | null;
    }
  | { type: 'exit.delete'; pageId: string; exitId: string }
  | {
      type: 'layer.add';
      pageId: string;
      kind: 'text' | 'image';
      assetId?: string;
      at?: number;
      duration?: number;
      trackId?: string;
      center?: { x: number; y: number };
      /** T-tool text box payload; only valid when kind === 'text'. */
      textBox?: LayerTextBox;
    }
  | {
      type: 'layer.patch';
      pageId: string;
      layerId: string;
      patch: LayerPatch;
    }
  | { type: 'layer.delete'; pageId: string; layerId: string }
  | { type: 'layer.move'; pageId: string; layerId: string; delta: number }
  | { type: 'layer.duplicate'; pageId: string; layerId: string }
  | { type: 'layer.reorder'; pageId: string; layerId: string; targetIndex: number }
  | {
      type: 'layers.batchPatch';
      pageId: string;
      updates: Array<{ layerId: string; patch: LayerPatch }>;
    }
  | {
      type: 'pages.move';
      updates: Array<{ pageId: string; position: { x: number; y: number } }>;
    }
  | {
      type: 'pages.patch';
      pageIds: string[];
      patch: {
        transition?: Page['transition'];
        background?: string;
        backgroundStyle?: PageBackgroundStyle | null;
        endBehavior?: PageEndBehavior | null;
      };
    }
  | { type: 'bin.add'; name: string; parentId?: string | null; id?: string }
  | { type: 'bins.add'; bins: Array<{ id: string; name: string; parentId: string | null }> }
  | { type: 'bin.patch'; binId: string; patch: { name?: string; parentId?: string | null } }
  | { type: 'bin.delete'; binId: string }
  | {
      type: 'asset.patch';
      assetId: string;
      patch: {
        name?: string;
        binId?: string | null;
        path?: string;
        width?: number;
        height?: number;
        contentVersion?: number;
        sourceDocId?: string;
      };
    }
  | { type: 'asset.move'; assetIds: string[]; binId: string | null }
  | { type: 'asset.delete'; assetIds: string[] }
  | { type: 'asset.add'; asset: Asset }
  | { type: 'track.delete'; pageId: string; group: 'object' | 'audio'; trackId: string }
  | { type: 'track.add'; pageId: string; group: 'object' | 'audio' }
  | {
      type: 'track.reorder';
      pageId: string;
      group: 'object' | 'audio';
      trackId: string;
      toIndex: number;
    }
  | {
      type: 'track.patch';
      pageId: string;
      group: 'object' | 'audio';
      trackId: string;
      patch: Partial<Pick<ObjectTrack, 'name' | 'locked' | 'visible'>> &
        Partial<Pick<AudioTrack, 'name' | 'muted' | 'solo' | 'gainDb'>>;
    }
  | {
      type: 'audio.add';
      pageId: string;
      assetId: string;
      trackId?: string;
      at?: number;
      duration?: number;
      volume?: number;
      loop?: boolean;
    }
  | {
      type: 'audio.patch';
      pageId: string;
      clipId: string;
      patch: Partial<
        Pick<
          AudioClip,
          | 'trackId'
          | 'startAt'
          | 'duration'
          | 'offset'
          | 'volume'
          | 'loop'
          | 'enabled'
          | 'gainDb'
          | 'fadeIn'
          | 'fadeOut'
          | 'pan'
          | 'filter'
          | 'audioEffects'
        >
      >;
    }
  | { type: 'audio.delete'; pageId: string; clipId: string }
  | {
      type: 'audioCue.add';
      channel: GlobalAudioChannel;
      mode?: AudioCue['mode'];
      assetId?: string;
      name?: string;
      volumeDb?: number;
      loop?: boolean;
      fadeIn?: number;
      fadeOut?: number;
      crossfade?: number;
      x?: number;
      y?: number;
      width?: number;
      color?: string;
      id?: string;
    }
  | {
      type: 'audioCue.patch';
      cueId: string;
      patch: Partial<
        Pick<
          AudioCue,
          | 'name'
          | 'channel'
          | 'mode'
          | 'assetId'
          | 'volumeDb'
          | 'loop'
          | 'fadeIn'
          | 'fadeOut'
          | 'crossfade'
          | 'x'
          | 'y'
          | 'width'
        >
      > & { color?: string | null };
    }
  | { type: 'audioCue.delete'; cueId: string }
  | {
      type: 'globalAudio.assign';
      pageIds: string[];
      channel: GlobalAudioChannel;
      cueId: string | null;
    }
  | {
      type: 'globalAudio.override';
      pageId: string;
      channel: GlobalAudioChannel;
      override: PageGlobalAudioOverride;
      duckDb?: number;
    }
  | { type: 'audio.split'; pageId: string; clipId: string; at: number }
  | {
      type: 'marker.add';
      pageId: string;
      at: number;
      label?: string;
      color?: string;
      note?: string;
    }
  | {
      type: 'marker.patch';
      pageId: string;
      markerId: string;
      patch: Partial<Pick<PageMarker, 'at' | 'label' | 'color' | 'note'>>;
    }
  | { type: 'marker.delete'; pageId: string; markerId: string }
  | { type: 'clips.delete'; pageId: string; clips: ClipRef[] }
  | { type: 'clips.setEnabled'; pageId: string; clips: ClipRef[]; enabled: boolean }
  | { type: 'clips.group'; pageId: string; clips: ClipRef[] }
  | { type: 'clips.ungroup'; pageId: string; clips: ClipRef[] }
  | {
      type: 'clips.move';
      pageId: string;
      moves: Array<{ clip: ClipRef; start: number; trackId?: string }>;
    }
  | { type: 'clips.paste'; pageId: string; at: number; clipboard: TimelineClipboard }
  | { type: 'variable.add'; variable: VariableDef }
  | { type: 'variable.patch'; variableId: string; patch: VariablePatch }
  | { type: 'variable.delete'; variableId: string }
  | { type: 'dialogueStyle.add'; dialogueStyle: DialogueStyleInput }
  | { type: 'dialogueStyle.patch'; styleId: string; patch: DialogueStylePatch }
  | { type: 'dialogueStyle.delete'; styleId: string }
  | { type: 'page.setEntryGuard'; pageId: string; guard: PageEntryGuard | null }
  | { type: 'dialogue.patch'; pageId: string; dialogue: PageDialogueInput | null }
  | { type: 'hotspot.add'; pageId: string; hotspot: Hotspot }
  | { type: 'hotspot.patch'; pageId: string; hotspotId: string; patch: HotspotPatch }
  | { type: 'hotspot.delete'; pageId: string; hotspotId: string }
  | { type: 'interactionGraph.set'; pageId: string; graph: PageInteractionGraph };
export { uid };
export function createProject(name: string, width: number, height: number): Project {
  return validateProject({
    schemaVersion: 1,
    id: uid(),
    name,
    revision: 0,
    width,
    height,
    startPageId: null,
    pages: [],
    assets: [],
  });
}
function assignDefaultTracks(page: Page, assets: Map<string, Asset>) {
  if (!page.objectTracks.length)
    page.objectTracks = Array.from({ length: Math.max(3, page.layers.length) }, () =>
      newObjectTrack(),
    );
  if (!page.audioTracks.length) page.audioTracks = Array.from({ length: 3 }, () => newAudioTrack());
  // Old pages stored one music and one voice cue. Move them onto the generic
  // tracks once; after that the legacy fields stay empty for compatibility.
  for (const [kind, track] of [
    ['music', page.music],
    ['voice', page.voice],
  ] as const) {
    if (!track) continue;
    const index = kind === 'music' ? 0 : 1;
    const duration = Math.max(
      MIN_CLIP_SECONDS,
      Math.min(PAGE_TIME_LIMIT, assets.get(track.assetId)?.duration || DEFAULT_CLIP_SECONDS),
    );
    while (!page.audioTracks[index]) page.audioTracks.push(newAudioTrack());
    page.audioClips.push({
      ...newAudioClip({
        trackId: page.audioTracks[index].id,
        assetId: track.assetId,
        startAt: track.startAt,
        duration,
        volume: track.volume,
        loop: kind === 'music',
      }),
      legacyCue: kind,
      untilPageExit: kind === 'music',
    });
    page[kind] = null;
  }
  const valid = new Set(page.objectTracks.map((track) => track.id));
  for (const layer of page.layers) if (!valid.has(layer.trackId)) layer.trackId = '';
  // Assign from the front-most layer backwards so the old flat stack keeps its
  // visual order while each legacy layer lands on a distinct track.
  const missing = page.layers.filter((layer) => !layer.trackId);
  if (missing.length) {
    // Index occupied tracks once instead of rescanning every track and layer
    // per missing layer; an already-assigned page never builds these indexes.
    const occupied = new Set<string>();
    for (const layer of page.layers) if (layer.trackId) occupied.add(layer.trackId);
    const free = page.objectTracks.filter((track) => !occupied.has(track.id));
    let nextFree = 0;
    for (let index = missing.length - 1; index >= 0; index -= 1) {
      let track = free[nextFree];
      if (track) nextFree += 1;
      else {
        track = newObjectTrack();
        page.objectTracks.push(track);
      }
      missing[index].trackId = track.id;
    }
  }
  sortLayersByTrack(page);
  const audioTracks = new Set(page.audioTracks.map((track) => track.id));
  for (const clip of page.audioClips) if (!audioTracks.has(clip.trackId)) clip.trackId = '';
  const missingAudio = page.audioClips.filter((clip) => !clip.trackId);
  for (const clip of missingAudio) {
    const track = placeAudioTrack(page, clip.startAt, clip.duration);
    clip.trackId = track.id;
  }
}

/**
 * A timeline group needs at least two clips. Deleting members through any
 * command leaves the survivors; validation then drops the stale group id so a
 * reopen never reports a one-member group.
 */
function normalizeClipGroups(page: Page): void {
  const counts = new Map<string, number>();
  for (const clip of [...page.layers, ...page.audioClips]) {
    if (!clip.groupId) continue;
    counts.set(clip.groupId, (counts.get(clip.groupId) ?? 0) + 1);
  }
  for (const clip of [...page.layers, ...page.audioClips])
    if (clip.groupId && (counts.get(clip.groupId) ?? 0) < 2) clip.groupId = null;
}

function conditionRuleValid(definition: VariableDef, rule: ConditionRule): boolean {
  if (definition.type === 'number')
    return typeof rule.value === 'number' && Number.isFinite(rule.value);
  if (rule.op !== 'eq' && rule.op !== 'neq') return false;
  if (definition.type === 'boolean') return typeof rule.value === 'boolean';
  return typeof rule.value === 'string' && (definition.options ?? []).includes(rule.value);
}

function mutationValid(definition: VariableDef, mutation: VariableMutation): boolean {
  if (definition.type === 'number')
    return (
      mutation.op !== 'toggle' &&
      typeof mutation.value === 'number' &&
      Number.isFinite(mutation.value)
    );
  if (definition.type === 'boolean')
    return (
      mutation.op === 'toggle' || (mutation.op === 'set' && typeof mutation.value === 'boolean')
    );
  return (
    mutation.op === 'set' &&
    typeof mutation.value === 'string' &&
    (definition.options ?? []).includes(mutation.value)
  );
}

type VariableReference = {
  /** Chinese authoring location used by VARIABLE_IN_USE diagnostics. */
  location: string;
  /** True when the referenced rule/mutation stays valid for the new definition. */
  compatible: (definition: VariableDef) => boolean;
};

/** Walks every place a hidden variable can be cited by the interaction model. */
function variableReferences(project: Project, variableId: string): VariableReference[] {
  const references: VariableReference[] = [];
  const addCondition = (location: string, condition: ConditionExpr | undefined) => {
    if (!condition) return;
    const rules = condition.rules.filter((rule) => rule.variableId === variableId);
    if (!rules.length) return;
    references.push({
      location,
      compatible: (definition) => rules.every((rule) => conditionRuleValid(definition, rule)),
    });
  };
  const addMutations = (location: string, mutations: readonly VariableMutation[] | undefined) => {
    if (!mutations) return;
    const items = mutations.filter((mutation) => mutation.variableId === variableId);
    if (!items.length) return;
    references.push({
      location,
      compatible: (definition) => items.every((mutation) => mutationValid(definition, mutation)),
    });
  };
  for (const page of project.pages) {
    const prefix = '页面「' + page.name + '」';
    if (page.entryGuard) addCondition(prefix + '入口门禁', page.entryGuard.condition);
    for (const exit of page.exits) {
      const label = exit.label || '未命名';
      addCondition(prefix + '出口「' + label + '」条件', exit.condition);
      addMutations(prefix + '出口「' + label + '」效果', exit.effects);
    }
    page.dialogue?.beats.forEach((beat, index) => {
      const label = beat.speaker ? '「' + beat.speaker + '」' : '第' + (index + 1) + '句';
      addCondition(prefix + '对白节拍' + label + '条件', beat.condition);
      addMutations(prefix + '对白节拍' + label + '效果', beat.effects);
    });
    for (const hotspot of page.hotspots ?? [])
      addCondition(prefix + '热区「' + hotspot.name + '」显示条件', hotspot.visibleCondition);
    for (const node of page.interactionGraph?.nodes ?? []) {
      if (node.kind === 'condition')
        addCondition(
          prefix + '逻辑图条件方块' + (node.label ? '「' + node.label + '」' : ''),
          node.condition,
        );
      if (node.kind === 'action' && node.action.kind === 'mutate-variable')
        addMutations(prefix + '逻辑图动作方块' + (node.label ? '「' + node.label + '」' : ''), [
          node.action.mutation,
        ]);
    }
  }
  return references;
}

function variableInUseError(
  definition: VariableDef,
  references: readonly VariableReference[],
  action: 'delete' | 'patch',
): Error {
  const locations = [...new Set(references.map((reference) => reference.location))].join('、');
  const heading = 'VARIABLE_IN_USE：变量「' + definition.name + '」';
  return Error(
    action === 'delete'
      ? heading + '正被 ' + locations + ' 使用，请先移除引用再删除'
      : heading + '修改后将使 ' + locations + ' 失效，请先调整这些引用',
  );
}

function assertConditionReferences(
  condition: ConditionExpr | undefined,
  variables: ReadonlyMap<string, VariableDef>,
): void {
  if (!condition) return;
  for (const rule of condition.rules) {
    const definition = variables.get(rule.variableId);
    if (!definition) throw Error('VARIABLE_NOT_FOUND');
    if (!conditionRuleValid(definition, rule)) throw Error('INVALID_CONDITION');
  }
}

function assertMutationReferences(
  mutations: readonly VariableMutation[] | undefined,
  variables: ReadonlyMap<string, VariableDef>,
): void {
  for (const mutation of mutations ?? []) {
    const definition = variables.get(mutation.variableId);
    if (!definition) throw Error('VARIABLE_NOT_FOUND');
    if (!mutationValid(definition, mutation)) throw Error('INVALID_MUTATION');
  }
}

/** Hard reference checks for the optional page-level interaction extensions. */
function validateInteractionPage(
  page: Page,
  variables: ReadonlyMap<string, VariableDef>,
  styles: ReadonlyMap<string, DialogueStyle>,
  assets: ReadonlyMap<string, Asset>,
  pages: ReadonlyMap<string, Page>,
  cues: ReadonlyMap<string, AudioCue>,
): void {
  if (page.entryGuard) {
    assertConditionReferences(page.entryGuard.condition, variables);
    if (page.entryGuard.onFail === 'redirect') {
      const fallback = page.entryGuard.fallbackPageId;
      if (!fallback || fallback === page.id || !pages.has(fallback))
        throw Error('INVALID_ENTRY_GUARD');
    }
  }
  for (const exit of page.exits) {
    assertConditionReferences(exit.condition, variables);
    assertMutationReferences(exit.effects, variables);
  }
  const layerIds = new Set(page.layers.map((layer) => layer.id));
  const hotspotIds = new Set<string>();
  for (const hotspot of page.hotspots ?? []) {
    if (hotspotIds.has(hotspot.id)) throw Error('DUPLICATE_ID');
    hotspotIds.add(hotspot.id);
    assertConditionReferences(hotspot.visibleCondition, variables);
    if (hotspot.kind === 'layer') {
      if (!hotspot.targetLayerId || !layerIds.has(hotspot.targetLayerId))
        throw Error('INVALID_HOTSPOT');
    }
  }
  const beatIds = new Set<string>();
  if (page.dialogue) {
    if (page.dialogue.styleId != null && !styles.has(page.dialogue.styleId))
      throw Error('DIALOGUE_STYLE_NOT_FOUND');
    for (const beat of page.dialogue.beats) {
      if (beatIds.has(beat.id)) throw Error('DUPLICATE_ID');
      beatIds.add(beat.id);
      if (beat.voiceAssetId && assets.get(beat.voiceAssetId)?.kind !== 'audio')
        throw Error('INVALID_DIALOGUE');
      assertConditionReferences(beat.condition, variables);
      assertMutationReferences(beat.effects, variables);
    }
  }
  const graph = page.interactionGraph;
  if (!graph) return;
  const nodes = new Map<string, InteractionNode>();
  for (const node of graph.nodes) {
    if (nodes.has(node.id)) throw Error('DUPLICATE_ID');
    nodes.set(node.id, node);
  }
  const edgeIds = new Set<string>();
  for (const edge of graph.edges) {
    if (edgeIds.has(edge.id)) throw Error('DUPLICATE_ID');
    edgeIds.add(edge.id);
    const source = nodes.get(edge.source);
    if (!source || !nodes.has(edge.target)) throw Error('INVALID_GRAPH');
    if (source.kind === 'navigate') throw Error('INVALID_GRAPH');
    const handles = source.kind === 'condition' ? ['true', 'false'] : ['out'];
    if (!handles.includes(edge.sourceHandle)) throw Error('INVALID_GRAPH');
  }
  for (const node of graph.nodes) {
    if (node.kind === 'condition') {
      assertConditionReferences(node.condition, variables);
      continue;
    }
    if (node.kind === 'event') {
      const trigger = node.trigger;
      if (
        (trigger.kind === 'hotspot-click' || trigger.kind === 'hotspot-hover') &&
        !hotspotIds.has(trigger.hotspotId)
      )
        throw Error('INVALID_GRAPH');
      if (
        trigger.kind === 'timeline-marker' &&
        !page.markers.some((marker) => marker.id === trigger.markerId)
      )
        throw Error('INVALID_GRAPH');
      continue;
    }
    if (node.kind === 'navigate') {
      if (node.target.kind === 'page' && !pages.has(node.target.pageId))
        throw Error('INVALID_GRAPH');
      if (node.target.kind === 'exit') {
        const exitId = node.target.exitId;
        if (!page.exits.some((exit) => exit.id === exitId)) throw Error('INVALID_GRAPH');
      }
      continue;
    }
    const action = node.action;
    if (action.kind === 'mutate-variable') assertMutationReferences([action.mutation], variables);
    else if (action.kind === 'set-layer-visible') {
      if (!layerIds.has(action.layerId)) throw Error('INVALID_GRAPH');
    } else if (action.kind === 'play-sfx') {
      if (assets.get(action.assetId)?.kind !== 'audio') throw Error('INVALID_GRAPH');
    } else if (action.kind === 'set-global-audio') {
      if (action.cueId) {
        const cue = cues.get(action.cueId);
        if (!cue || cue.channel !== action.channel) throw Error('INVALID_GRAPH');
      }
    } else if (action.kind === 'jump-beat' && !beatIds.has(action.beatId)) {
      throw Error('INVALID_GRAPH');
    }
  }
}

export function validateProject(input: unknown): Project {
  const p = projectSchema.parse(input);
  const legacyAssets = new Map(p.assets.map((asset) => [asset.id, asset]));
  for (const page of p.pages) assignDefaultTracks(page, legacyAssets);
  for (const page of p.pages) normalizeClipGroups(page);
  const ids = new Set<string>();
  for (const item of [
    p,
    ...p.pages,
    ...p.assets,
    ...p.assetBins,
    ...p.audioCues,
    ...p.pages.flatMap((x) => [
      ...x.layers,
      ...x.exits,
      ...x.objectTracks,
      ...x.audioTracks,
      ...x.audioClips,
      ...x.markers,
    ]),
  ]) {
    if (ids.has(item.id)) throw Error('DUPLICATE_ID');
    ids.add(item.id);
  }
  const pages = new Set(p.pages.map((x) => x.id)),
    assets = new Map(p.assets.map((x) => [x.id, x]));
  if (p.startPageId && !pages.has(p.startPageId)) throw Error('INVALID_START');
  // Global audio cards must point at real audio assets; stop cards carry none.
  const cues = new Map<string, AudioCue>();
  for (const cue of p.audioCues) {
    if (cue.mode === 'play') {
      if (!cue.assetId || assets.get(cue.assetId)?.kind !== 'audio') throw Error('INVALID_AUDIO');
    } else if (cue.assetId !== null) throw Error('INVALID_AUDIO_CUE');
    cues.set(cue.id, cue);
  }
  for (const page of p.pages) {
    for (const channel of ['bgm', 'ambience'] as const) {
      const cueId = page.globalAudio?.[channel]?.cueId;
      if (!cueId) continue;
      const cue = cues.get(cueId);
      if (!cue || cue.channel !== channel) throw Error('INVALID_AUDIO_CUE');
    }
  }
  const pageById = new Map(p.pages.map((page) => [page.id, page]));
  const variables = new Map<string, VariableDef>();
  for (const variable of p.variables) {
    if (variables.has(variable.id)) throw Error('DUPLICATE_ID');
    variables.set(variable.id, variable);
  }
  const dialogueStyles = new Map<string, DialogueStyle>();
  for (const style of p.dialogueStyles) {
    if (dialogueStyles.has(style.id)) throw Error('DUPLICATE_ID');
    for (const assetId of [style.boxAssetId, style.choiceAssetId, style.continueAssetId])
      if (assetId && assets.get(assetId)?.kind !== 'image') throw Error('INVALID_DIALOGUE_STYLE');
    dialogueStyles.set(style.id, style);
  }
  // Asset bins stay shallow enough for an author to navigate and never form a
  // cycle; every asset must point at an existing bin (old assets have none).
  const binDepths = new Map<string, number>();
  const binById = new Map(p.assetBins.map((bin) => [bin.id, bin]));
  const binDepth = (binId: string): number => {
    const cached = binDepths.get(binId);
    if (cached !== undefined) return cached;
    const chain: string[] = [];
    const seen = new Set<string>();
    let current: string | null = binId;
    while (current) {
      if (seen.has(current)) throw Error('INVALID_BIN_TREE');
      seen.add(current);
      const bin = binById.get(current);
      if (!bin) throw Error('INVALID_BIN_PARENT');
      chain.push(current);
      current = bin.parentId;
    }
    chain.forEach((id, index) => binDepths.set(id, chain.length - index));
    return chain.length;
  };
  for (const bin of p.assetBins)
    if (binDepth(bin.id) > MAX_BIN_DEPTH) throw Error('INVALID_BIN_DEPTH');
  for (const asset of p.assets)
    if (asset.binId && !binById.has(asset.binId)) throw Error('INVALID_BIN');
  for (const page of p.pages) {
    // A solid advanced background always mirrors the legacy colour so existing
    // surfaces (flow cards, thumbnails) that only read `background` stay in sync.
    if (page.backgroundStyle?.kind === 'solid') page.background = page.backgroundStyle.color;
    // Page background images use the same reference check as image layers.
    if (
      page.backgroundStyle?.kind === 'image' &&
      assets.get(page.backgroundStyle.assetId)?.kind !== 'image'
    )
      throw Error('INVALID_BACKGROUND_IMAGE');
    for (const e of page.exits)
      if (e.target === page.id || (e.target && !pages.has(e.target))) throw Error('INVALID_TARGET');
    const trackIds = new Set(page.objectTracks.map((track) => track.id));
    for (const l of page.layers) {
      if (!trackIds.has(l.trackId)) throw Error('INVALID_TRACK');
      if (l.type === 'image' && (!l.assetId || assets.get(l.assetId)?.kind !== 'image'))
        throw Error('INVALID_IMAGE');
      if (l.crop) {
        if (l.type !== 'image') throw Error('INVALID_CROP');
        if (l.crop.x + l.crop.width > 1 + 1e-9 || l.crop.y + l.crop.height > 1 + 1e-9)
          throw Error('INVALID_CROP');
      }
      if (l.textStyle && l.type !== 'text') throw Error('TEXT_STYLE_REQUIRES_TEXT');
      // Text-only presets never ride on an image layer; old projects cannot carry
      // these new fields, so reopening legacy work is unaffected.
      for (const animation of [l.enterAnimation, l.exitAnimation])
        if (animation && l.type !== 'text' && isTextAnimationPreset(animation.preset))
          throw Error('TEXT_ANIMATION_REQUIRES_TEXT');
    }
    for (const t of [page.music, page.voice])
      if (t && assets.get(t.assetId)?.kind !== 'audio') throw Error('INVALID_AUDIO');
    const audioTrackIds = new Set(page.audioTracks.map((track) => track.id));
    for (const clip of page.audioClips) {
      if (!audioTrackIds.has(clip.trackId)) throw Error('INVALID_AUDIO_TRACK');
      if (assets.get(clip.assetId)?.kind !== 'audio') throw Error('INVALID_AUDIO');
    }
    validateInteractionPage(page, variables, dialogueStyles, assets, pageById, cues);
  }
  return p;
}

function newLayer(
  p: Project,
  kind: 'text' | 'image',
  assetId?: string,
  at = 0,
  duration = DEFAULT_CLIP_SECONDS,
): Layer {
  const a = p.assets.find((x) => x.id === assetId);
  if (kind === 'image' && a?.kind !== 'image') throw Error('图片素材不存在');
  const ratio =
    kind === 'image'
      ? Math.min(p.width / (a!.width || p.width), p.height / (a!.height || p.height))
      : 1;
  return {
    id: uid(),
    name: kind === 'text' ? '文字' : a!.name,
    type: kind,
    x: kind === 'text' ? 80 : 0,
    y: kind === 'text' ? 80 : 0,
    width: kind === 'text' ? Math.min(640, p.width - 80) : (a!.width || p.width) * ratio,
    height: kind === 'text' ? 120 : (a!.height || p.height) * ratio,
    visible: true,
    enabled: true,
    groupId: null,
    appearAt: at,
    duration,
    trackId: '',
    crop: null,
    pivot: { x: 0.5, y: 0.5 },
    motion: null,
    opacity: null,
    ...(kind === 'image' ? { assetId } : { text: '在这里写下你的故事' }),
    fontSize: 40,
    color: '#283b35',
    align: 'left',
    effect: { type: 'none', duration: 0.5 },
  };
}

/** A static copy keeps its content; only the name gains a readable suffix. */
function duplicateLayerName(name: string): string {
  const base = name.trim() || '图层';
  return (base + ' 副本').slice(0, 300);
}

/** Trim + non-empty gate shared by bin commands; the schema already caps length. */
function binName(input: string): string {
  const name = input.trim();
  if (!name) throw Error('INVALID_BIN_NAME');
  return name;
}

/** Depth of a bin, counting the root level as 1 (a null id is the root: 0). */
function binDepthIn(bins: readonly AssetBin[], binId: string | null): number {
  let depth = 0;
  let current = binId;
  const seen = new Set<string>();
  while (current) {
    if (seen.has(current)) throw Error('INVALID_BIN_TREE');
    seen.add(current);
    const bin = bins.find((item) => item.id === current);
    if (!bin) throw Error('INVALID_BIN_PARENT');
    depth += 1;
    current = bin.parentId;
  }
  return depth;
}

/** Deepest level inside a bin's subtree (1 for a leaf). */
function binSubtreeHeight(bins: readonly AssetBin[], binId: string): number {
  const visited = new Set<string>();
  let height = 0;
  let frontier = [binId];
  while (frontier.length) {
    height += 1;
    const next: string[] = [];
    for (const parent of frontier) {
      if (visited.has(parent)) continue;
      visited.add(parent);
      for (const bin of bins)
        if (bin.parentId === parent && !visited.has(bin.id)) next.push(bin.id);
    }
    frontier = next;
  }
  return height;
}

function requireBin(bins: readonly AssetBin[], binId: string): AssetBin {
  const bin = bins.find((item) => item.id === binId);
  if (!bin) throw Error('INVALID_BIN');
  return bin;
}

/** Reparenting must not point at self/descendant, lose the parent, or over-deepen. */
function assertMoveBin(
  bins: readonly AssetBin[],
  binId: string,
  targetParentId: string | null,
): void {
  if (targetParentId === binId) throw Error('INVALID_BIN_MOVE');
  if (targetParentId !== null) requireBin(bins, targetParentId);
  const seen = new Set<string>();
  let current = targetParentId;
  while (current) {
    if (seen.has(current)) throw Error('INVALID_BIN_TREE');
    seen.add(current);
    if (current === binId) throw Error('INVALID_BIN_MOVE');
    current = bins.find((item) => item.id === current)?.parentId ?? null;
  }
  if (binDepthIn(bins, targetParentId) + binSubtreeHeight(bins, binId) > MAX_BIN_DEPTH)
    throw Error('INVALID_BIN_DEPTH');
}

function uniqueAssetIds(assetIds: readonly string[]): Set<string> {
  const seen = new Set<string>();
  for (const assetId of assetIds) {
    if (seen.has(assetId)) throw Error('DUPLICATE_ASSET');
    seen.add(assetId);
  }
  return seen;
}

function uniqueClipRefs(refs: readonly ClipRef[]): ClipRef[] {
  const seen = new Set<string>();
  const unique: ClipRef[] = [];
  for (const ref of refs) {
    const key = clipRefKey(ref);
    if (seen.has(key)) throw Error('DUPLICATE_CLIP');
    seen.add(key);
    unique.push(ref);
  }
  return unique;
}

function lockedTrackError(track: { name: string }): Error {
  return Error('LOCKED_TRACK：' + track.name);
}

function lockedLayerError(layer: { name: string }): Error {
  return Error('LOCKED_LAYER：' + layer.name);
}

/** Text-only presets are rejected on image layers by the command layer too. */
function assertLayerAnimationKind(layer: Layer, patch: LayerPatch): void {
  if (layer.type === 'text') return;
  for (const key of ['enterAnimation', 'exitAnimation'] as const) {
    const animation = patch[key];
    if (animation && isTextAnimationPreset(animation.preset))
      throw Error('TEXT_ANIMATION_REQUIRES_TEXT');
  }
}

/** The only patch a locked layer accepts: exactly one field, locked: false. */
function isStrictLayerUnlock(patch: LayerPatch): boolean {
  const keys = Object.keys(patch);
  return keys.length === 1 && keys[0] === 'locked' && patch.locked === false;
}

/** Rejects edits to locked layers; audio refs and unlocked layers pass through. */
function requireUnlockedLayerRefs(page: Page, refs: readonly ClipRef[]): void {
  for (const ref of refs) {
    if (ref.kind !== 'layer') continue;
    const layer = page.layers.find((item) => item.id === ref.id);
    if (layer?.locked) throw lockedLayerError(layer);
  }
}

/**
 * True when a validated patch would actually change any field. Optional
 * booleans treat "absent" as false so a redundant unlock/mirror write is a
 * no-op rather than a needless undo step.
 */
function layerPatchChanges(layer: Layer, patch: LayerPatch): boolean {
  const current = layer as unknown as Record<string, unknown>;
  for (const [key, next] of Object.entries(patch)) {
    if (next === undefined) continue;
    const value = current[key];
    if (key === 'locked' || key === 'flipX' || key === 'flipY') {
      if (Boolean(value) !== Boolean(next)) return true;
    } else if (JSON.stringify(value) !== JSON.stringify(next)) return true;
  }
  return false;
}

type LayerPatchApplyOptions = {
  /** Batch callers skip a member whose source/target track is locked. */
  skipLockedTracks?: boolean;
  /** Batch callers avoid writing (and undoing) an identical patch. */
  skipNoOp?: boolean;
  /** A batch validates the complete placement after all its patches are applied. */
  deferOverlapCheck?: boolean;
};

function layerPatchMovesClip(patch: LayerPatch): boolean {
  return (
    patch.trackId !== undefined || patch.appearAt !== undefined || patch.duration !== undefined
  );
}

function assertLayerFitsTrack(page: Page, layer: Layer): void {
  const range = { start: layer.appearAt, end: layer.appearAt + (layer.duration ?? Infinity) };
  if (
    layersOnTrack(page, layer.trackId).some(
      (other) =>
        other.id !== layer.id &&
        overlaps(range, {
          start: other.appearAt,
          end: other.appearAt + (other.duration ?? Infinity),
        }),
    )
  )
    throw Error('CLIP_OVERLAP');
}

/**
 * Shared layer.patch engine: rounds time fields, enforces track locks and
 * same-track overlap, then writes the patch. Batch callers can skip track-lock
 * members instead of refusing the whole command; direct layer.patch always
 * throws. Returns null when skipped by a track lock, false for a skipped no-op.
 */
function isStrictLayerEnabledPatch(patch: LayerPatch): boolean {
  const keys = Object.keys(patch).filter((key) => patch[key as keyof LayerPatch] !== undefined);
  return keys.length === 1 && keys[0] === 'enabled';
}

function applyLayerPatch(
  page: Page,
  layer: Layer,
  input: LayerPatch,
  options: LayerPatchApplyOptions = {},
): boolean | null {
  const patch = { ...input };
  if (patch.textStyle && layer.type !== 'text') throw Error('TEXT_STYLE_REQUIRES_TEXT');
  // Writing enterAnimation retires the legacy single fade in the same
  // transaction, even for null / none / disabled writes and even when an effect
  // is supplied alongside; otherwise the canvas would fade twice.
  if (patch.enterAnimation !== undefined) patch.effect = { type: 'none' as const, duration: 0.4 };
  assertLayerAnimationKind(layer, patch);
  if (patch.appearAt !== undefined) patch.appearAt = roundMilliseconds(patch.appearAt);
  if (patch.duration !== undefined && patch.duration !== null)
    patch.duration = roundMilliseconds(patch.duration);
  const currentTrack = page.objectTracks.find((track) => track.id === layer.trackId);
  const targetTrack =
    patch.trackId !== undefined
      ? page.objectTracks.find((track) => track.id === patch.trackId)
      : undefined;
  if (patch.trackId !== undefined && !targetTrack) throw Error('INVALID_TRACK');
  const movesClip = layerPatchMovesClip(patch);
  if (currentTrack?.locked) {
    if (options.skipLockedTracks) return null;
    // Keep the timeline playback switch and explicit layer unlock reachable on
    // a locked object track; every structural/content/effect edit is refused.
    if (!isStrictLayerEnabledPatch(patch) && !isStrictLayerUnlock(patch))
      throw Error('LOCKED_TRACK');
  }
  if (targetTrack && targetTrack.id !== layer.trackId && targetTrack.locked) {
    if (options.skipLockedTracks) return null;
    throw Error('LOCKED_TRACK');
  }
  if (movesClip && !options.deferOverlapCheck) assertLayerFitsTrack(page, { ...layer, ...patch });
  if (options.skipNoOp && !layerPatchChanges(layer, patch)) return false;
  Object.assign(layer, patch);
  if (patch.trackId !== undefined) sortLayersByTrack(page);
  return true;
}

/**
 * Shifts one page-time keyframe track by a clip move. Keys pushed outside the
 * page are dropped and duplicates at a clamped millisecond are collapsed, so the
 * strict ascending-order validation always holds.
 */
function shiftAudioKeyframes(
  keys: readonly AudioKeyframe[] | undefined,
  delta: number,
): AudioKeyframe[] | undefined {
  if (!keys) return keys;
  if (!delta) return keys.map((key) => ({ ...key }));
  const seen = new Set<number>();
  const shifted: AudioKeyframe[] = [];
  for (const key of keys) {
    const time = roundMilliseconds(key.time + delta);
    if (time < 0 || time > PAGE_TIME_LIMIT) continue;
    const slot = Math.round(time * 1000);
    if (seen.has(slot)) continue;
    seen.add(slot);
    shifted.push({ ...key, time });
  }
  shifted.sort((left, right) => left.time - right.time);
  return shifted;
}

/** Keeps page-time keyframes aligned with the clip when its start moves. */
function shiftAudioClipKeyframes(clip: AudioClip, delta: number): void {
  if (!delta || !clip.audioEffects) return;
  const effects = clip.audioEffects;
  if (effects.gainKeyframes)
    effects.gainKeyframes = shiftAudioKeyframes(effects.gainKeyframes, delta);
  if (effects.panKeyframes) effects.panKeyframes = shiftAudioKeyframes(effects.panKeyframes, delta);
}

/** Removes one cue binding from a page channel slot and prunes empty slots. */
function clearGlobalAudioBinding(page: Page, channel: GlobalAudioChannel, cueId: string): void {
  const audio = page.globalAudio;
  const slot = audio?.[channel];
  if (!audio || !slot || slot.cueId !== cueId) return;
  delete slot.cueId;
  if (slot.override === undefined && slot.duckDb === undefined) delete audio[channel];
}

function requireUnlockedClips(page: Page, refs: readonly ClipRef[]): void {
  // Layer locks are stronger than track locks (they apply on every track), so
  // check them first; unlocked legacy layers keep the pre-existing track flow.
  requireUnlockedLayerRefs(page, refs);
  for (const ref of refs) {
    const track = clipTrack(page, ref);
    if (track?.locked) throw lockedTrackError(track);
  }
}

type TrackRange = { start: number; end: number; moved: boolean };

/** Sweep sorted final ranges; refuse when a moved clip collides with anything. */
function assertTrackRanges(trackName: string, ranges: TrackRange[]): void {
  ranges.sort((left, right) => left.start - right.start);
  let maxEnd = Number.NEGATIVE_INFINITY;
  let maxMoved = false;
  for (const range of ranges) {
    if (range.start < maxEnd - TIME_EPSILON && (range.moved || maxMoved))
      throw Error('CLIP_OVERLAP：' + trackName);
    if (range.end > maxEnd) {
      maxEnd = range.end;
      maxMoved = range.moved;
    }
  }
}

type ClipMoveInput = { clip: ClipRef; start: number; trackId?: string };

/**
 * Batch timeline move, used for multi-selection and whole-group drags so the
 * operation stays one undo step. Validates every landing position (lock, group
 * integrity, overlap) before writing anything.
 */
function applyClipMoves(page: Page, moves: readonly ClipMoveInput[]): void {
  const finals = new Map<
    string,
    {
      ref: ClipRef;
      start: number;
      trackId: string;
      originalStart: number;
    }
  >();
  for (const move of moves) {
    const key = clipRefKey(move.clip);
    if (finals.has(key)) throw Error('DUPLICATE_CLIP');
    const clip = findClip(page, move.clip);
    if (!clip) throw Error('CLIP_NOT_FOUND');
    if (move.clip.kind === 'layer' && (clip as Layer).locked) throw lockedLayerError(clip as Layer);
    const targetTrackId = move.trackId ?? clip.trackId;
    const targetTrack =
      move.clip.kind === 'layer'
        ? page.objectTracks.find((track) => track.id === targetTrackId)
        : page.audioTracks.find((track) => track.id === targetTrackId);
    if (!targetTrack) throw Error('INVALID_TRACK');
    const sourceTrack = clipTrack(page, move.clip);
    if (sourceTrack?.locked) throw lockedTrackError(sourceTrack);
    if (targetTrackId !== clip.trackId && targetTrack.locked) throw lockedTrackError(targetTrack);
    const originalStart = clipStart(page, move.clip);
    if (originalStart === null) throw Error('CLIP_NOT_FOUND');
    finals.set(key, {
      ref: move.clip,
      start: roundMilliseconds(move.start),
      trackId: targetTrackId,
      originalStart,
    });
  }
  const byGroup = new Map<string, string[]>();
  for (const final of finals.values()) {
    const groupId = clipGroupId(page, final.ref);
    if (!groupId) continue;
    const keys = byGroup.get(groupId) ?? [];
    keys.push(clipRefKey(final.ref));
    byGroup.set(groupId, keys);
  }
  for (const [groupId, keys] of byGroup) {
    const members = groupMembers(page, groupId);
    if (members.length !== keys.length) throw Error('GROUP_MOVE');
    const deltas = members.map((member) => {
      const final = finals.get(clipRefKey(member));
      const start = clipStart(page, member);
      if (!final || start === null) throw Error('GROUP_MOVE');
      return final.start - start;
    });
    // One authoring millisecond of slack: rounded landing times can differ by
    // a fraction of a millisecond for legacy sub-millisecond starts.
    if (deltas.some((delta) => Math.abs(delta - deltas[0]) > MILLISECOND))
      throw Error('GROUP_MOVE');
  }
  const extent = pageExtent(page);
  const destinationRanges = new Map<string, TrackRange[]>();
  for (const final of finals.values()) destinationRanges.set(final.trackId, []);
  for (const layer of page.layers) {
    const final = finals.get(clipRefKey({ kind: 'layer', id: layer.id }));
    const start = final?.start ?? layer.appearAt;
    destinationRanges.get(final?.trackId ?? layer.trackId)?.push({
      start,
      end: layer.duration === null ? Math.max(extent, start) : start + layer.duration,
      moved: Boolean(final),
    });
  }
  for (const clip of page.audioClips) {
    const final = finals.get(clipRefKey({ kind: 'audio', id: clip.id }));
    const start = final?.start ?? clip.startAt;
    destinationRanges.get(final?.trackId ?? clip.trackId)?.push({
      start,
      end: start + clip.duration,
      moved: Boolean(final),
    });
  }
  for (const track of [...page.objectTracks, ...page.audioTracks]) {
    const ranges = destinationRanges.get(track.id);
    if (ranges) assertTrackRanges(track.name, ranges);
  }
  let touchedLayers = false;
  for (const final of finals.values()) {
    if (final.ref.kind === 'layer') {
      const layer = page.layers.find((item) => item.id === final.ref.id)!;
      layer.appearAt = final.start;
      layer.trackId = final.trackId;
      touchedLayers = true;
    } else {
      const clip = page.audioClips.find((item) => item.id === final.ref.id)!;
      const delta = final.start - clip.startAt;
      clip.startAt = final.start;
      clip.trackId = final.trackId;
      if (delta) shiftAudioClipKeyframes(clip, delta);
    }
  }
  if (touchedLayers) sortLayersByTrack(page);
}

/**
 * Moves one layer to a final index in page.layers while preserving the
 * object-track stacking invariant. Same-track moves and an unlocked,
 * non-overlapping target track are exact; otherwise a fresh track is inserted
 * directly in front of or behind the target track and sortLayersByTrack picks
 * the nearest legal slot.
 */
function applyLayerReorder(page: Page, layerId: string, targetIndex: number): boolean {
  const from = page.layers.findIndex((layer) => layer.id === layerId);
  if (from < 0) throw Error('LAYER_NOT_FOUND：图层不存在');
  if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= page.layers.length)
    throw Error('INVALID_LAYER_INDEX');
  if (targetIndex === from) return false;
  const layer = page.layers[from];
  if (layer.locked) throw lockedLayerError(layer);
  const sourceTrack = page.objectTracks.find((track) => track.id === layer.trackId);
  if (!sourceTrack) throw Error('INVALID_TRACK');
  if (sourceTrack.locked) throw lockedTrackError(sourceTrack);
  const targetLayer = page.layers[targetIndex];
  const targetTrack = page.objectTracks.find((track) => track.id === targetLayer.trackId);
  if (!targetTrack) throw Error('INVALID_TRACK');
  const movingFront = targetIndex > from;
  const range = {
    start: layer.appearAt,
    end: layer.appearAt + (layer.duration ?? Number.POSITIVE_INFINITY),
  };
  const canReuse =
    !targetTrack.locked &&
    !layersOnTrack(page, targetTrack.id).some(
      (other) =>
        other.id !== layer.id &&
        overlaps(range, {
          start: other.appearAt,
          end: other.appearAt + (other.duration ?? Number.POSITIVE_INFINITY),
        }),
    );
  if (canReuse) layer.trackId = targetTrack.id;
  else {
    const track = newObjectTrack();
    track.visible = sourceTrack.visible;
    const trackIndex = page.objectTracks.findIndex((item) => item.id === targetTrack.id);
    // Front of the target track when moving towards the front, behind it when
    // moving back; never split the target track or its clips.
    page.objectTracks.splice(trackIndex + (movingFront ? 0 : 1), 0, track);
    layer.trackId = track.id;
  }
  const rest = page.layers.filter((item) => item.id !== layer.id);
  rest.splice(targetIndex, 0, layer);
  page.layers = rest;
  sortLayersByTrack(page);
  return true;
}

/**
 * Shared presentation patch for page.patch and pages.patch. Only an explicit
 * `background` write from an existing entry point clears the advanced style;
 * a patch that touches other fields never clears it. A solid style mirrors the
 * legacy `background` colour so old surfaces stay visually in sync.
 */
/** Deep structural equality for plain JSON-compatible project records, ignoring key order. */
function sameJsonValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => sameJsonValue(item, b[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined);
  const rightKeys = Object.keys(right).filter((key) => right[key] !== undefined);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(right, key) && sameJsonValue(left[key], right[key]),
  );
}

function applyPagePresentation(
  page: Page,
  patch: {
    background?: string;
    backgroundStyle?: PageBackgroundStyle | null;
    endBehavior?: PageEndBehavior | null;
  },
): void {
  if (patch.background !== undefined) page.background = patch.background;
  if (patch.backgroundStyle !== undefined) {
    page.backgroundStyle = structuredClone(patch.backgroundStyle);
    if (page.backgroundStyle?.kind === 'solid') page.background = page.backgroundStyle.color;
  } else if (patch.background !== undefined && page.backgroundStyle !== undefined) {
    page.backgroundStyle = null;
  }
  if (patch.endBehavior !== undefined) {
    if (patch.endBehavior === null) delete page.endBehavior;
    else page.endBehavior = structuredClone(patch.endBehavior);
  }
}

/** Removes graph nodes plus every edge touching them (one atomic cascade step). */
function removeInteractionNodes(
  page: Page,
  shouldRemove: (node: InteractionNode) => boolean,
): void {
  const graph = page.interactionGraph;
  if (!graph) return;
  const removed = new Set(graph.nodes.filter((node) => shouldRemove(node)).map((node) => node.id));
  if (!removed.size) return;
  graph.nodes = graph.nodes.filter((node) => !removed.has(node.id));
  graph.edges = graph.edges.filter(
    (edge) => !removed.has(edge.source) && !removed.has(edge.target),
  );
}

/** Cleans hotspots and set-layer-visible nodes that point at a deleted layer. */
function removeLayerInteraction(page: Page, layerId: string): void {
  const removedHotspots = new Set<string>();
  if (page.hotspots) {
    page.hotspots = page.hotspots.filter((hotspot) => {
      if (hotspot.kind === 'layer' && hotspot.targetLayerId === layerId) {
        removedHotspots.add(hotspot.id);
        return false;
      }
      return true;
    });
  }
  removeInteractionNodes(
    page,
    (node) =>
      (node.kind === 'event' &&
        (node.trigger.kind === 'hotspot-click' || node.trigger.kind === 'hotspot-hover') &&
        removedHotspots.has(node.trigger.hotspotId)) ||
      (node.kind === 'action' &&
        node.action.kind === 'set-layer-visible' &&
        node.action.layerId === layerId),
  );
}

function freezeVersion<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeVersion(child);
    Object.freeze(value);
  }
  return value;
}

export class CommandService {
  private current: Project;
  get version(): Project {
    return this.current;
  }
  get project(): Project {
    if (Object.isFrozen(this.current)) this.current = this.snapshot();
    return this.current;
  }
  private past: Project[] = [];
  private future: Project[] = [];
  private receipts: BoundedReceiptStore<{ id?: string; revision: number }>;
  constructor(project: Project, options?: { maxReceipts?: number }) {
    this.current = freezeVersion(validateProject(project));
    this.receipts = new BoundedReceiptStore(options?.maxReceipts);
  }
  get receiptCount() {
    return this.receipts.size;
  }
  get historyVersions(): readonly Project[] {
    return [...this.past, ...this.future];
  }
  /**
   * For serialized, internal (receipt-free) commands that also need a disk write.
   * A normal undo would enqueue the failed version and lose the previous redo branch.
   */
  async withHistoryRollback<T>(operation: () => Promise<T>): Promise<T> {
    const current = this.current;
    const past = [...this.past];
    const future = [...this.future];
    try {
      return await operation();
    } catch (error) {
      this.current = current;
      this.past = past;
      this.future = future;
      throw error;
    }
  }
  pruneAssets(assetIds: readonly string[]): Asset[] {
    if (!assetIds.length) return [];
    const protectedIds = referencedAssetIdsInPages(
      this.current.pages,
      this.current.audioCues,
      this.current.dialogueStyles,
    );
    for (const version of this.historyVersions) {
      for (const id of referencedAssetIdsInPages(
        version.pages,
        version.audioCues,
        version.dialogueStyles,
      ))
        protectedIds.add(id);
    }
    const dropIds = new Set(assetIds.filter((id) => !protectedIds.has(id)));
    if (!dropIds.size) return [];
    const pruned = this.current.assets.filter((asset) => dropIds.has(asset.id));
    if (!pruned.length) return [];
    const next = this.snapshot();
    next.assets = next.assets.filter((asset) => !dropIds.has(asset.id));
    next.revision = this.current.revision + 1;
    this.past = this.past.map((version) =>
      version.assets.some((asset) => dropIds.has(asset.id))
        ? freezeVersion({
            ...structuredClone(version),
            assets: version.assets.filter((asset) => !dropIds.has(asset.id)),
          })
        : version,
    );
    this.future = this.future.map((version) =>
      version.assets.some((asset) => dropIds.has(asset.id))
        ? freezeVersion({
            ...structuredClone(version),
            assets: version.assets.filter((asset) => !dropIds.has(asset.id)),
          })
        : version,
    );
    this.current = freezeVersion(validateProject(next));
    return pruned;
  }
  snapshot() {
    return structuredClone(this.version);
  }
  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
  execute(input: Command, envelope?: Envelope): { id?: string; revision: number } {
    const command = parseCommand(input);
    const signature = JSON.stringify(command);
    if (envelope !== undefined) {
      if (!envelope || typeof envelope !== 'object') throw Error('INVALID_ENVELOPE');
      if (envelope.projectId !== this.version.id) throw Error('PROJECT_MISMATCH');
      if (
        typeof envelope.requestId !== 'string' ||
        !envelope.requestId ||
        envelope.requestId.length > 128
      )
        throw Error('INVALID_REQUEST_ID');
      if (!Number.isInteger(envelope.expectedRevision) || envelope.expectedRevision < 0)
        throw Error('INVALID_ENVELOPE');
      const prior = this.receipts.get(envelope.requestId);
      if (prior) {
        if (prior.signature !== signature) throw Error('REQUEST_REUSED');
        return prior.result;
      }
      if (envelope.expectedRevision !== this.version.revision)
        throw Error('REVISION_CONFLICT：请重新读取工程');
    }
    const externallyMutable = !Object.isFrozen(this.version);
    const previous = externallyMutable ? freezeVersion(this.snapshot()) : this.version;
    const metadataOnly =
      !externallyMutable &&
      command.type === 'page.patch' &&
      Object.entries(command.patch).every(
        ([key, value]) =>
          value !== undefined && ['name', 'position', 'background', 'transition'].includes(key),
      );
    const p = {
      ...previous,
      pages: [...previous.pages],
      assets: previous.assets,
      audioCues: previous.audioCues,
    };
    let resultId: string | undefined;
    let noChange = false;
    const getPage = (i: string) => {
      const index = p.pages.findIndex((page) => page.id === i);
      if (index < 0) throw Error('页面不存在');
      const page = p.pages[index];
      if (Object.isFrozen(page))
        p.pages[index] = metadataOnly ? { ...page } : structuredClone(page);
      return p.pages[index];
    };
    switch (command.type) {
      case 'page.add': {
        const n: Page = {
          id: uid(),
          name: command.name,
          position: {
            x: 80 + (p.pages.length % 3) * 350,
            y: 80 + Math.floor(p.pages.length / 3) * 300,
          },
          layers: [],
          exits: [],
          music: null,
          voice: null,
          objectTracks: Array.from({ length: 3 }, () => newObjectTrack()),
          audioTracks: Array.from({ length: 3 }, () => newAudioTrack()),
          audioClips: [],
          markers: [],
          transition: { type: 'none', duration: 0.5 },
          background: '#faf8f2',
        };
        if (command.assetId) {
          const l = newLayer(p, 'image', command.assetId);
          l.trackId = placeObjectTrack(n, 0, l.duration ?? DEFAULT_CLIP_SECONDS).id;
          n.layers.push(l);
        }
        p.pages.push(n);
        if (p.pages.length === 1) p.startPageId = n.id;
        resultId = n.id;
        break;
      }
      case 'page.delete': {
        getPage(command.pageId);
        const remaining = p.pages
          .filter((page) => page.id !== command.pageId)
          .map((page) => page.id);
        p.pages = p.pages.filter((x) => x.id !== command.pageId);
        for (const pageId of remaining) {
          const pg = getPage(pageId);
          const removedExitIds = new Set<string>();
          if (pg.exits.some((exit) => exit.target === command.pageId)) {
            for (const exit of pg.exits) {
              if (exit.target === command.pageId) removedExitIds.add(exit.id);
            }
            pg.exits = pg.exits.filter((exit) => exit.target !== command.pageId);
          }
          if (
            pg.entryGuard?.onFail === 'redirect' &&
            pg.entryGuard.fallbackPageId === command.pageId
          ) {
            pg.entryGuard.onFail = 'block';
            delete pg.entryGuard.fallbackPageId;
          }
          removeInteractionNodes(
            pg,
            (node) =>
              node.kind === 'navigate' &&
              ((node.target.kind === 'page' && node.target.pageId === command.pageId) ||
                (node.target.kind === 'exit' && removedExitIds.has(node.target.exitId))),
          );
        }
        if (p.startPageId === command.pageId) p.startPageId = null;
        break;
      }
      case 'page.patch': {
        const pg = getPage(command.pageId);
        const before = structuredClone(pg);
        const { music, voice, background, backgroundStyle, endBehavior, ...rest } = command.patch;
        if (rest.minimumDuration !== undefined)
          rest.minimumDuration = roundMilliseconds(rest.minimumDuration);
        Object.assign(pg, rest);
        applyPagePresentation(pg, { background, backgroundStyle, endBehavior });
        for (const [kind, input] of [
          ['music', music],
          ['voice', voice],
        ] as const) {
          if (input === undefined) continue;
          // Keep a legacy cue on the track it already used, even after track
          // reordering moved that track away from the old music/voice index.
          const previousCue = pg.audioClips.find((clip) => clip.legacyCue === kind);
          pg.audioClips = pg.audioClips.filter((clip) => clip.legacyCue !== kind);
          if (input) {
            const duration = Math.max(
              MIN_CLIP_SECONDS,
              Math.min(
                PAGE_TIME_LIMIT,
                p.assets.find((asset) => asset.id === input.assetId)?.duration ||
                  DEFAULT_CLIP_SECONDS,
              ),
            );
            const startAt = roundMilliseconds(input.startAt ?? 0);
            const track = placeAudioTrack(
              pg,
              startAt,
              duration,
              previousCue?.trackId ?? pg.audioTracks[kind === 'music' ? 0 : 1]?.id,
            );
            pg.audioClips.push({
              ...newAudioClip({
                trackId: track.id,
                assetId: input.assetId,
                startAt,
                duration,
                volume: input.volume,
                loop: kind === 'music',
              }),
              legacyCue: kind,
              untilPageExit: kind === 'music',
            });
          }
        }
        if (sameJsonValue(before, pg)) noChange = true;
        break;
      }
      case 'start.set':
        if (command.pageId) getPage(command.pageId);
        p.startPageId = command.pageId;
        break;
      case 'exit.add': {
        const pg = getPage(command.pageId);
        const e = { id: uid(), label: command.label, target: command.target };
        pg.exits.push(e);
        resultId = e.id;
        break;
      }
      case 'exit.patch': {
        const e = getPage(command.pageId).exits.find((x) => x.id === command.exitId);
        if (!e) throw Error('出口不存在');
        if (command.label !== undefined) e.label = command.label;
        if (command.target !== undefined) e.target = command.target;
        // Optional gate fields live in the existing flat patch shape; a null
        // value removes the configuration so legacy exits keep their shape.
        if (command.condition !== undefined) {
          if (command.condition === null) delete e.condition;
          else e.condition = structuredClone(command.condition);
        }
        if (command.whenLocked !== undefined) {
          if (command.whenLocked === null) delete e.whenLocked;
          else e.whenLocked = command.whenLocked;
        }
        if (command.lockedHint !== undefined) {
          if (command.lockedHint === null) delete e.lockedHint;
          else e.lockedHint = command.lockedHint;
        }
        if (command.effects !== undefined) {
          if (command.effects === null) delete e.effects;
          else e.effects = structuredClone(command.effects);
        }
        break;
      }
      case 'exit.delete': {
        const pg = getPage(command.pageId);
        if (!pg.exits.some((e) => e.id === command.exitId)) throw Error('出口不存在');
        pg.exits = pg.exits.filter((e) => e.id !== command.exitId);
        removeInteractionNodes(
          pg,
          (node) =>
            node.kind === 'navigate' &&
            node.target.kind === 'exit' &&
            node.target.exitId === command.exitId,
        );
        break;
      }
      case 'layer.add': {
        const pg = getPage(command.pageId);
        if (command.textBox && command.kind !== 'text') throw Error('TEXT_BOX_REQUIRES_TEXT');
        const at = roundMilliseconds(command.at ?? 0);
        const duration = roundMilliseconds(command.duration ?? DEFAULT_CLIP_SECONDS);
        const l = newLayer(p, command.kind, command.assetId, at, duration);
        if (command.textBox) {
          // T tool: an exact dragged frame wins over `center`; a point box keeps
          // the legacy drop-centering maths but uses the real point-box size.
          const { writingMode = 'horizontal', frame } = command.textBox;
          l.text = '';
          l.textStyle = { writingMode, frameMode: frame ? 'area' : 'point' };
          if (frame) {
            l.x = frame.x;
            l.y = frame.y;
            l.width = frame.width;
            l.height = frame.height;
          } else {
            l.width = Math.min(480, p.width * 0.5);
            l.height = Math.max(1, Math.round(l.fontSize * PAGE_TEXT_DEFAULT_LINE_HEIGHT));
            if (command.center) {
              l.x = command.center.x - l.width / 2;
              l.y = command.center.y - l.height / 2;
            }
          }
        } else if (command.center) {
          // Canvas drops center the clip under the pointer; the size maths stay
          // here so the UI never repeats the fitting algorithm.
          l.x = command.center.x - l.width / 2;
          l.y = command.center.y - l.height / 2;
        }
        l.trackId = placeObjectTrack(pg, at, duration, command.trackId).id;
        pg.layers.push(l);
        sortLayersByTrack(pg);
        resultId = l.id;
        break;
      }
      case 'layer.patch': {
        const pg = getPage(command.pageId);
        const l = pg.layers.find((x) => x.id === command.layerId);
        if (!l) throw Error('图层不存在');
        if (l.locked && !isStrictLayerUnlock(command.patch)) throw lockedLayerError(l);
        applyLayerPatch(pg, l, command.patch);
        break;
      }
      case 'layer.reorder': {
        if (!applyLayerReorder(getPage(command.pageId), command.layerId, command.targetIndex))
          noChange = true;
        break;
      }
      case 'layers.batchPatch': {
        const pg = getPage(command.pageId);
        const seen = new Set<string>();
        for (const update of command.updates) {
          if (seen.has(update.layerId)) throw Error('DUPLICATE_LAYER');
          seen.add(update.layerId);
        }
        // Lock decisions use the state at the start of the batch, so one
        // command is one undo boundary even when it contains an unlock.
        const layerLocks = new Map(pg.layers.map((layer) => [layer.id, Boolean(layer.locked)]));
        const changedClips: Layer[] = [];
        let applied = false;
        for (const update of command.updates) {
          const layer = pg.layers.find((item) => item.id === update.layerId);
          if (!layer) throw Error('LAYER_NOT_FOUND：图层不存在');
          if (layerLocks.get(layer.id)) {
            if (!isStrictLayerUnlock(update.patch)) continue;
            if (layer.locked !== false) {
              layer.locked = false;
              applied = true;
            }
            continue;
          }
          const changed = applyLayerPatch(pg, layer, update.patch, {
            skipLockedTracks: true,
            skipNoOp: true,
            deferOverlapCheck: true,
          });
          if (changed !== true) continue;
          applied = true;
          if (layerPatchMovesClip(update.patch)) changedClips.push(layer);
        }
        for (const layer of changedClips) assertLayerFitsTrack(pg, layer);
        if (!applied) noChange = true;
        break;
      }
      case 'layer.delete': {
        const pg = getPage(command.pageId);
        const l = pg.layers.find((item) => item.id === command.layerId);
        if (!l) throw Error('图层不存在');
        if (l.locked) throw lockedLayerError(l);
        if (pg.objectTracks.find((track) => track.id === l.trackId)?.locked)
          throw Error('LOCKED_TRACK');
        pg.layers = pg.layers.filter((item) => item.id !== command.layerId);
        removeLayerInteraction(pg, command.layerId);
        break;
      }
      case 'layer.move': {
        const pg = getPage(command.pageId);
        const l = pg.layers.find((item) => item.id === command.layerId);
        if (!l) throw Error('图层不存在');
        if (l.locked) throw lockedLayerError(l);
        const index = pg.objectTracks.findIndex((track) => track.id === l.trackId);
        if (index < 0) throw Error('INVALID_TRACK');
        const target = index - Math.sign(command.delta);
        if (target < 0 || target >= pg.objectTracks.length || target === index) break;
        if (pg.objectTracks[index].locked || pg.objectTracks[target].locked)
          throw Error('LOCKED_TRACK');
        const targetId = pg.objectTracks[target].id;
        const range = { start: l.appearAt, end: l.appearAt + (l.duration ?? Infinity) };
        const occupied = layersOnTrack(pg, targetId).some((other) =>
          overlaps(range, {
            start: other.appearAt,
            end: other.appearAt + (other.duration ?? Infinity),
          }),
        );
        if (occupied) {
          const track = newObjectTrack();
          pg.objectTracks.splice(target + (target > index ? 1 : 0), 0, track);
          l.trackId = track.id;
        } else l.trackId = targetId;
        sortLayersByTrack(pg);
        break;
      }
      case 'layer.duplicate': {
        const pg = getPage(command.pageId);
        const source = pg.layers.find((item) => item.id === command.layerId);
        if (!source) throw Error('图层不存在');
        if (source.locked) throw lockedLayerError(source);
        const sourceTrack = pg.objectTracks.find((track) => track.id === source.trackId);
        if (!sourceTrack) throw Error('INVALID_TRACK');
        if (sourceTrack.locked) throw lockedTrackError(sourceTrack);
        // A static in-place copy: fresh id, its own object track inserted directly
        // in front of the source track, cleared group and lock. Times, poses and
        // content stay untouched, so no other clip on the page is pushed.
        const track = newObjectTrack();
        track.visible = sourceTrack.visible;
        const trackIndex = pg.objectTracks.findIndex((item) => item.id === sourceTrack.id);
        pg.objectTracks.splice(trackIndex, 0, track);
        const copy: Layer = {
          ...structuredClone(source),
          id: uid(),
          name: duplicateLayerName(source.name),
          trackId: track.id,
          groupId: null,
          locked: false,
        };
        pg.layers.push(copy);
        sortLayersByTrack(pg);
        resultId = copy.id;
        break;
      }
      case 'track.add': {
        const pg = getPage(command.pageId);
        if (command.group === 'object') {
          const track = newObjectTrack();
          pg.objectTracks.unshift(track);
          resultId = track.id;
        } else {
          const track = newAudioTrack();
          pg.audioTracks.push(track);
          resultId = track.id;
        }
        break;
      }
      case 'track.delete': {
        const pg = getPage(command.pageId);
        if (command.group === 'object') {
          const track = pg.objectTracks.find((item) => item.id === command.trackId);
          // A track delete cascades its clips; deleting a locked layer is a
          // bypass even when the track itself is unlocked.
          if (track && !track.locked) {
            const lockedLayer = pg.layers.find(
              (layer) => layer.trackId === track.id && layer.locked,
            );
            if (lockedLayer) throw lockedLayerError(lockedLayer);
          }
        }
        const result = deleteTimelineTrack(pg, command.group, command.trackId);
        if (!result.ok) throw Error(result.reason);
        if (command.group === 'object') {
          for (const layerId of result.removedClipIds) removeLayerInteraction(pg, layerId);
        }
        break;
      }
      case 'track.reorder': {
        const pg = getPage(command.pageId);
        if (command.group === 'object') {
          const fromIndex = pg.objectTracks.findIndex((item) => item.id === command.trackId);
          const track = fromIndex >= 0 ? pg.objectTracks[fromIndex] : undefined;
          if (track && !track.locked && fromIndex !== command.toIndex) {
            const lockedLayer = pg.layers.find(
              (layer) => layer.trackId === track.id && layer.locked,
            );
            if (lockedLayer) throw lockedLayerError(lockedLayer);
          }
        }
        const result = reorderTimelineTrack(pg, command.group, command.trackId, command.toIndex);
        if (!result.ok) throw Error(result.reason);
        break;
      }
      case 'track.patch': {
        const pg = getPage(command.pageId);
        if (command.group === 'object') {
          const track = pg.objectTracks.find((item) => item.id === command.trackId);
          if (!track) throw Error('INVALID_TRACK');
          if (command.patch.name !== undefined) track.name = command.patch.name;
          if (command.patch.locked !== undefined) track.locked = command.patch.locked;
          if (command.patch.visible !== undefined) track.visible = command.patch.visible;
        } else {
          const track = pg.audioTracks.find((item) => item.id === command.trackId);
          if (!track) throw Error('INVALID_TRACK');
          if (command.patch.name !== undefined) track.name = command.patch.name;
          if (command.patch.locked !== undefined) track.locked = command.patch.locked;
          if (command.patch.muted !== undefined) track.muted = command.patch.muted;
          if (command.patch.solo !== undefined) track.solo = command.patch.solo;
          if (command.patch.gainDb !== undefined) track.gainDb = command.patch.gainDb;
        }
        break;
      }
      case 'audio.add': {
        const pg = getPage(command.pageId);
        const asset = p.assets.find((item) => item.id === command.assetId);
        if (asset?.kind !== 'audio') throw Error('INVALID_AUDIO');
        const at = roundMilliseconds(command.at ?? 0);
        const duration = roundMilliseconds(
          command.duration ??
            (asset.duration && asset.duration > 0 ? asset.duration : DEFAULT_CLIP_SECONDS),
        );
        if (command.trackId) {
          const preferred = pg.audioTracks.find((item) => item.id === command.trackId);
          if (!preferred) throw Error('INVALID_AUDIO_TRACK');
          if (preferred.locked) throw Error('LOCKED_TRACK');
        }
        const track = placeAudioTrack(pg, at, duration, command.trackId);
        const clip = newAudioClip({
          trackId: track.id,
          assetId: command.assetId,
          startAt: at,
          duration,
          volume: command.volume,
          loop: command.loop ?? false,
        });
        pg.audioClips.push(clip);
        resultId = clip.id;
        break;
      }
      case 'audio.patch': {
        const pg = getPage(command.pageId);
        const clip = pg.audioClips.find((item) => item.id === command.clipId);
        if (!clip) throw Error('音频片段不存在');
        const patch = { ...command.patch };
        if (patch.startAt !== undefined) patch.startAt = roundMilliseconds(patch.startAt);
        if (patch.duration !== undefined) patch.duration = roundMilliseconds(patch.duration);
        if (patch.offset !== undefined) patch.offset = roundMilliseconds(patch.offset);
        // New dB UI writes also keep the legacy linear `volume` truthful, and a
        // legacy volume write keeps an already-migrated dB value in sync.
        if (patch.gainDb !== undefined) {
          patch.volume = Math.max(0, Math.min(1, dbToGain(patch.gainDb)));
        } else if (patch.volume !== undefined && clip.gainDb !== undefined) {
          patch.gainDb = gainToDb(patch.volume);
        }
        if (patch.trackId !== undefined) {
          if (!pg.audioTracks.some((track) => track.id === patch.trackId))
            throw Error('INVALID_AUDIO_TRACK');
        }
        const changesTiming = ['trackId', 'startAt', 'offset', 'duration'].some(
          (key) => key in patch,
        );
        if (
          changesTiming &&
          pg.audioTracks.some(
            (track) => track.locked && (track.id === clip.trackId || track.id === patch.trackId),
          )
        )
          throw Error('LOCKED_TRACK');
        const moved = { ...clip, ...patch };
        if (
          pg.audioClips.some(
            (other) =>
              other.id !== clip.id &&
              other.trackId === moved.trackId &&
              overlaps(
                { start: moved.startAt, end: moved.startAt + moved.duration },
                { start: other.startAt, end: other.startAt + other.duration },
              ),
          )
        )
          throw Error('CLIP_OVERLAP');
        if (patch.duration !== undefined || patch.loop !== undefined) delete clip.untilPageExit;
        const startDelta =
          patch.startAt !== undefined ? roundMilliseconds(patch.startAt) - clip.startAt : 0;
        // Dragging the left edge advances startAt and offset together: the source
        // content stays anchored, so only the difference moves the keyframes.
        const offsetDelta =
          patch.offset !== undefined ? roundMilliseconds(patch.offset) - clip.offset : 0;
        Object.assign(clip, patch);
        const keyShift = roundMilliseconds(startDelta - offsetDelta);
        if (keyShift) shiftAudioClipKeyframes(clip, keyShift);
        // A non-empty gain envelope is an explicit request to hear the clip, so it
        // lifts a previous -Infinity mute even when the caller only writes keys.
        if (
          patch.gainDb === undefined &&
          clip.gainDb === null &&
          (patch.audioEffects?.gainKeyframes?.length ?? 0) > 0
        ) {
          clip.gainDb = 0;
          clip.volume = 1;
        }
        break;
      }
      case 'audio.delete': {
        const pg = getPage(command.pageId);
        const target = pg.audioClips.find((clip) => clip.id === command.clipId);
        if (!target) throw Error('音频片段不存在');
        if (pg.audioTracks.find((track) => track.id === target.trackId)?.locked)
          throw Error('LOCKED_TRACK');
        pg.audioClips = pg.audioClips.filter((clip) => clip.id !== command.clipId);
        break;
      }
      case 'audioCue.add': {
        if (p.audioCues.length >= MAX_AUDIO_CUES) throw Error('AUDIO_CUE_LIMIT');
        const channel = command.channel;
        const mode = command.mode ?? 'play';
        const assetId = mode === 'stop' ? null : (command.assetId ?? null);
        if (
          mode === 'play' &&
          (!assetId || p.assets.find((asset) => asset.id === assetId)?.kind !== 'audio')
        )
          throw Error('INVALID_AUDIO');
        const name = command.name?.trim();
        const cue: AudioCue = {
          id: command.id ?? uid(),
          name: name || (mode === 'stop' ? '淡出停止' : channel === 'bgm' ? '背景音乐' : '环境音'),
          channel,
          mode,
          assetId,
          volumeDb: command.volumeDb ?? 0,
          loop: command.loop ?? true,
          fadeIn: command.fadeIn ?? 0.4,
          fadeOut: command.fadeOut ?? 0.6,
          crossfade: command.crossfade ?? 0.8,
          x: command.x ?? 0,
          y: command.y ?? 0,
          width: command.width ?? 320,
          ...(command.color ? { color: command.color } : {}),
        };
        p.audioCues = [...p.audioCues, cue];
        resultId = cue.id;
        break;
      }
      case 'audioCue.patch': {
        const cue = p.audioCues.find((item) => item.id === command.cueId);
        if (!cue) throw Error('AUDIO_CUE_NOT_FOUND');
        const patch = command.patch;
        const next: AudioCue = { ...cue };
        if (patch.name !== undefined) {
          const name = patch.name.trim();
          if (!name) throw Error('INVALID_CUE_NAME');
          next.name = name;
        }
        if (patch.channel !== undefined) next.channel = patch.channel;
        if (patch.mode !== undefined) next.mode = patch.mode;
        if (patch.assetId !== undefined) next.assetId = patch.assetId;
        if (patch.volumeDb !== undefined) next.volumeDb = patch.volumeDb;
        if (patch.loop !== undefined) next.loop = patch.loop;
        if (patch.fadeIn !== undefined) next.fadeIn = patch.fadeIn;
        if (patch.fadeOut !== undefined) next.fadeOut = patch.fadeOut;
        if (patch.crossfade !== undefined) next.crossfade = patch.crossfade;
        if (patch.x !== undefined) next.x = patch.x;
        if (patch.y !== undefined) next.y = patch.y;
        if (patch.width !== undefined) next.width = patch.width;
        if (patch.color !== undefined) {
          if (patch.color === null) delete next.color;
          else next.color = patch.color;
        }
        if (next.mode === 'stop') next.assetId = null;
        else if (
          !next.assetId ||
          p.assets.find((asset) => asset.id === next.assetId)?.kind !== 'audio'
        )
          throw Error('INVALID_AUDIO');
        p.audioCues = p.audioCues.map((item) => (item.id === cue.id ? next : item));
        // A channel switch invalidates old-channel page bindings and graph actions in the same step.
        if (next.channel !== cue.channel) {
          for (const pageId of p.pages.map((page) => page.id)) {
            const page = p.pages.find((item) => item.id === pageId)!;
            if (page.globalAudio?.[cue.channel]?.cueId === cue.id)
              clearGlobalAudioBinding(getPage(pageId), cue.channel, cue.id);
            const hasGraphRef = (page.interactionGraph?.nodes ?? []).some(
              (node) =>
                node.kind === 'action' &&
                node.action.kind === 'set-global-audio' &&
                node.action.cueId === cue.id,
            );
            if (hasGraphRef) {
              for (const node of getPage(pageId).interactionGraph?.nodes ?? []) {
                if (
                  node.kind === 'action' &&
                  node.action.kind === 'set-global-audio' &&
                  node.action.cueId === cue.id
                )
                  node.action.cueId = null;
              }
            }
          }
        }
        resultId = cue.id;
        break;
      }
      case 'audioCue.delete': {
        const cue = p.audioCues.find((item) => item.id === command.cueId);
        if (!cue) throw Error('AUDIO_CUE_NOT_FOUND');
        p.audioCues = p.audioCues.filter((item) => item.id !== cue.id);
        for (const pageId of p.pages.map((page) => page.id)) {
          for (const channel of ['bgm', 'ambience'] as const) {
            const page = p.pages.find((item) => item.id === pageId)!;
            if (page.globalAudio?.[channel]?.cueId === cue.id)
              clearGlobalAudioBinding(getPage(pageId), channel, cue.id);
          }
        }
        // set-global-audio nodes stay valid by falling back to "stop this channel".
        for (const pageId of p.pages.map((page) => page.id)) {
          const page = getPage(pageId);
          for (const node of page.interactionGraph?.nodes ?? [])
            if (
              node.kind === 'action' &&
              node.action.kind === 'set-global-audio' &&
              node.action.cueId === cue.id
            )
              node.action.cueId = null;
        }
        resultId = cue.id;
        break;
      }
      case 'globalAudio.assign': {
        const cue = command.cueId
          ? (p.audioCues.find((item) => item.id === command.cueId) ?? null)
          : null;
        if (command.cueId && !cue) throw Error('AUDIO_CUE_NOT_FOUND');
        if (cue && cue.channel !== command.channel) throw Error('INVALID_AUDIO_CUE');
        const seen = new Set<string>();
        for (const pageId of command.pageIds) {
          if (seen.has(pageId)) throw Error('DUPLICATE_PAGE');
          seen.add(pageId);
          if (!p.pages.some((page) => page.id === pageId)) throw Error('页面不存在');
        }
        for (const pageId of command.pageIds) {
          const page = getPage(pageId);
          const audio = page.globalAudio ?? (page.globalAudio = {});
          if (command.cueId) {
            const slot = audio[command.channel] ?? (audio[command.channel] = {});
            slot.cueId = command.cueId;
          } else if (audio[command.channel]) {
            const slot = audio[command.channel]!;
            delete slot.cueId;
            if (slot.override === undefined && slot.duckDb === undefined)
              delete audio[command.channel];
          }
        }
        resultId = command.cueId ?? undefined;
        break;
      }
      case 'globalAudio.override': {
        const page = getPage(command.pageId);
        const existing = page.globalAudio?.[command.channel];
        const sameOverride = (existing?.override ?? 'follow') === command.override;
        const sameDuck = command.duckDb === undefined || existing?.duckDb === command.duckDb;
        if (sameOverride && sameDuck) {
          noChange = true;
          break;
        }
        const audio = page.globalAudio ?? (page.globalAudio = {});
        const slot = audio[command.channel] ?? (audio[command.channel] = {});
        slot.override = command.override;
        if (command.duckDb !== undefined) slot.duckDb = command.duckDb;
        break;
      }
      case 'audio.split': {
        const page = getPage(command.pageId);
        const index = page.audioClips.findIndex((clip) => clip.id === command.clipId);
        if (index < 0) throw Error('音频片段不存在');
        const clip = page.audioClips[index];
        if (page.audioTracks.find((track) => track.id === clip.trackId)?.locked)
          throw Error('LOCKED_TRACK');
        const assetDuration = p.assets.find((asset) => asset.id === clip.assetId)?.duration;
        const { left, right } = splitAudioClip(clip, command.at, { assetDuration });
        const leftRange = { start: left.startAt, end: left.startAt + left.duration };
        const rightRange = { start: right.startAt, end: right.startAt + right.duration };
        for (const other of page.audioClips) {
          if (other.id === clip.id || other.trackId !== clip.trackId) continue;
          const range = { start: other.startAt, end: other.startAt + other.duration };
          if (overlaps(leftRange, range) || overlaps(rightRange, range))
            throw Error('CLIP_OVERLAP');
        }
        page.audioClips[index] = left;
        page.audioClips.push(right);
        resultId = right.id;
        break;
      }
      case 'marker.add': {
        const pg = getPage(command.pageId);
        const marker: PageMarker = {
          id: uid(),
          at: roundMilliseconds(command.at),
          label: command.label ?? '标记',
          color: command.color ?? '#ffd166',
          note: command.note ?? '',
        };
        pg.markers.push(marker);
        resultId = marker.id;
        break;
      }
      case 'marker.patch': {
        const pg = getPage(command.pageId);
        const marker = pg.markers.find((item) => item.id === command.markerId);
        if (!marker) throw Error('MARKER_NOT_FOUND');
        if (command.patch.at !== undefined) marker.at = roundMilliseconds(command.patch.at);
        if (command.patch.label !== undefined) marker.label = command.patch.label;
        if (command.patch.color !== undefined) marker.color = command.patch.color;
        if (command.patch.note !== undefined) marker.note = command.patch.note;
        break;
      }
      case 'marker.delete': {
        const pg = getPage(command.pageId);
        if (!pg.markers.some((item) => item.id === command.markerId))
          throw Error('MARKER_NOT_FOUND');
        pg.markers = pg.markers.filter((item) => item.id !== command.markerId);
        removeInteractionNodes(
          pg,
          (node) =>
            node.kind === 'event' &&
            node.trigger.kind === 'timeline-marker' &&
            node.trigger.markerId === command.markerId,
        );
        break;
      }
      case 'clips.delete': {
        const pg = getPage(command.pageId);
        const refs = uniqueClipRefs(command.clips);
        for (const ref of refs) if (!findClip(pg, ref)) throw Error('CLIP_NOT_FOUND');
        requireUnlockedClips(pg, refs);
        const layerIds = new Set(refs.filter((ref) => ref.kind === 'layer').map((ref) => ref.id));
        const audioIds = new Set(refs.filter((ref) => ref.kind === 'audio').map((ref) => ref.id));
        pg.layers = pg.layers.filter((layer) => !layerIds.has(layer.id));
        pg.audioClips = pg.audioClips.filter((clip) => !audioIds.has(clip.id));
        for (const layerId of layerIds) removeLayerInteraction(pg, layerId);
        break;
      }
      case 'clips.setEnabled': {
        const pg = getPage(command.pageId);
        const refs = uniqueClipRefs(command.clips);
        for (const ref of refs) if (!findClip(pg, ref)) throw Error('CLIP_NOT_FOUND');
        requireUnlockedLayerRefs(pg, refs);
        for (const ref of refs) findClip(pg, ref)!.enabled = command.enabled;
        break;
      }
      case 'clips.group': {
        const pg = getPage(command.pageId);
        const refs = uniqueClipRefs(command.clips);
        for (const ref of refs) {
          if (!findClip(pg, ref)) throw Error('CLIP_NOT_FOUND');
          if (clipGroupId(pg, ref)) throw Error('ALREADY_GROUPED');
        }
        requireUnlockedLayerRefs(pg, refs);
        const groupId = uid();
        for (const ref of refs) findClip(pg, ref)!.groupId = groupId;
        resultId = groupId;
        break;
      }
      case 'clips.ungroup': {
        const pg = getPage(command.pageId);
        const refs = uniqueClipRefs(command.clips);
        const groupIds = new Set<string>();
        for (const ref of refs) {
          if (!findClip(pg, ref)) throw Error('CLIP_NOT_FOUND');
          const groupId = clipGroupId(pg, ref);
          if (groupId) groupIds.add(groupId);
        }
        if (!groupIds.size) throw Error('NOT_GROUPED');
        requireUnlockedLayerRefs(pg, refs);
        // Ungrouping touches every member of the selected groups, so an
        // unlocked selection must not silently clear a locked member's group.
        for (const layer of pg.layers)
          if (layer.groupId && groupIds.has(layer.groupId) && layer.locked)
            throw lockedLayerError(layer);
        for (const clip of [...pg.layers, ...pg.audioClips])
          if (clip.groupId && groupIds.has(clip.groupId)) clip.groupId = null;
        break;
      }
      case 'clips.move': {
        applyClipMoves(getPage(command.pageId), command.moves);
        break;
      }
      case 'clips.paste': {
        const pg = getPage(command.pageId);
        if (command.clipboard.projectId !== p.id) throw Error('PROJECT_MISMATCH');
        const plan = planClipboardPaste(pg, command.clipboard, command.at);
        if (!plan.ok) throw Error(pasteRefusalMessage(plan));
        // Paste pushes unrelated clips forward; a locked layer must not be
        // shifted as a side effect of pasting elsewhere on its track.
        for (const move of plan.moves) {
          if (move.kind !== 'layer') continue;
          const layer = pg.layers.find((item) => item.id === move.id);
          if (layer?.locked) throw lockedLayerError(layer);
        }
        for (const move of plan.moves) {
          if (move.kind === 'layer') {
            const layer = pg.layers.find((item) => item.id === move.id);
            if (layer) layer.appearAt = roundMilliseconds(move.start);
          } else {
            const clip = pg.audioClips.find((item) => item.id === move.id);
            if (clip) {
              const delta = roundMilliseconds(move.start) - clip.startAt;
              clip.startAt = roundMilliseconds(move.start);
              if (delta) shiftAudioClipKeyframes(clip, delta);
            }
          }
        }
        const created: Array<{ kind: 'layer'; layer: Layer } | { kind: 'audio'; clip: AudioClip }> =
          [];
        for (const slot of plan.clips) {
          if (slot.kind === 'layer') {
            const copy = structuredClone(slot.layer);
            if (copy.locked) copy.locked = false;
            const layer: Layer = {
              ...copy,
              id: uid(),
              trackId: slot.trackId,
              appearAt: roundMilliseconds(slot.startAt),
              groupId: null,
            };
            pg.layers.push(layer);
            created.push({ kind: 'layer', layer });
          } else {
            const startAt = roundMilliseconds(slot.startAt);
            const clip: AudioClip = {
              ...structuredClone(slot.audio),
              id: uid(),
              trackId: slot.trackId,
              startAt,
              groupId: null,
            };
            const delta =
              slot.sourceStartAt === undefined
                ? 0
                : roundMilliseconds(startAt - slot.sourceStartAt);
            if (delta) shiftAudioClipKeyframes(clip, delta);
            delete clip.legacyCue;
            delete clip.untilPageExit;
            pg.audioClips.push(clip);
            created.push({ kind: 'audio', clip });
          }
        }
        for (const group of plan.groups) {
          const groupId = uid();
          for (const index of group.indexes) {
            const item = created[index];
            if (!item) continue;
            if (item.kind === 'layer') item.layer.groupId = groupId;
            else item.clip.groupId = groupId;
          }
        }
        sortLayersByTrack(pg);
        const first = created[0];
        resultId = first ? (first.kind === 'layer' ? first.layer.id : first.clip.id) : undefined;
        break;
      }
      case 'variable.add': {
        if (p.variables.length >= MAX_VARIABLES) throw Error('VARIABLE_LIMIT');
        if (p.variables.some((variable) => variable.id === command.variable.id))
          throw Error('DUPLICATE_ID');
        const variable = structuredClone(command.variable);
        p.variables = [...p.variables, variable];
        resultId = variable.id;
        break;
      }
      case 'variable.patch': {
        const index = p.variables.findIndex((variable) => variable.id === command.variableId);
        if (index < 0) throw Error('VARIABLE_NOT_FOUND');
        const previous = p.variables[index];
        const next: VariableDef = structuredClone(previous);
        const patch = command.patch;
        if (patch.name !== undefined) next.name = patch.name;
        if (patch.type !== undefined) next.type = patch.type;
        if (patch.initialValue !== undefined) next.initialValue = patch.initialValue;
        // A type switch drops fields that no longer apply unless the caller
        // explicitly sends replacements; this keeps partial UI patches usable.
        if (patch.type !== undefined && patch.type !== previous.type) {
          if (patch.type !== 'enum' && !('options' in patch)) delete next.options;
          if (patch.type !== 'number') {
            if (!('min' in patch)) delete next.min;
            if (!('max' in patch)) delete next.max;
          }
        }
        if ('options' in patch) {
          if (patch.options == null) delete next.options;
          else next.options = [...patch.options];
        }
        if ('min' in patch) {
          if (patch.min == null) delete next.min;
          else next.min = patch.min;
        }
        if ('max' in patch) {
          if (patch.max == null) delete next.max;
          else next.max = patch.max;
        }
        if ('note' in patch) {
          if (patch.note == null) delete next.note;
          else next.note = patch.note;
        }
        variableDefSchema.parse(next);
        const incompatible = variableReferences(p, command.variableId).filter(
          (reference) => !reference.compatible(next),
        );
        if (incompatible.length) throw variableInUseError(next, incompatible, 'patch');
        p.variables = p.variables.map((variable, itemIndex) =>
          itemIndex === index ? next : variable,
        );
        resultId = next.id;
        break;
      }
      case 'variable.delete': {
        const definition = p.variables.find((variable) => variable.id === command.variableId);
        if (!definition) throw Error('VARIABLE_NOT_FOUND');
        const references = variableReferences(p, command.variableId);
        if (references.length) throw variableInUseError(definition, references, 'delete');
        p.variables = p.variables.filter((variable) => variable.id !== command.variableId);
        resultId = definition.id;
        break;
      }
      case 'dialogueStyle.add': {
        if (p.dialogueStyles.length >= MAX_DIALOGUE_STYLES) throw Error('DIALOGUE_STYLE_LIMIT');
        if (p.dialogueStyles.some((style) => style.id === command.dialogueStyle.id))
          throw Error('DUPLICATE_ID');
        const style = structuredClone(dialogueStyleSchema.parse(command.dialogueStyle));
        p.dialogueStyles = [...p.dialogueStyles, style];
        resultId = style.id;
        break;
      }
      case 'dialogueStyle.patch': {
        const index = p.dialogueStyles.findIndex((style) => style.id === command.styleId);
        if (index < 0) throw Error('DIALOGUE_STYLE_NOT_FOUND');
        const next: DialogueStyle = structuredClone(p.dialogueStyles[index]);
        for (const [key, value] of Object.entries(command.patch)) {
          if (value === undefined || key === 'id') continue;
          if ((key === 'boxSlice' || key === 'choiceSlice') && value === null) {
            delete next[key];
            continue;
          }
          (next as unknown as Record<string, unknown>)[key] = structuredClone(value);
        }
        dialogueStyleSchema.parse(next);
        p.dialogueStyles = p.dialogueStyles.map((style, itemIndex) =>
          itemIndex === index ? next : style,
        );
        resultId = next.id;
        break;
      }
      case 'dialogueStyle.delete': {
        if (!p.dialogueStyles.some((style) => style.id === command.styleId))
          throw Error('DIALOGUE_STYLE_NOT_FOUND');
        p.dialogueStyles = p.dialogueStyles.filter((style) => style.id !== command.styleId);
        for (const pageId of p.pages.map((page) => page.id)) {
          const pg = getPage(pageId);
          if (pg.dialogue?.styleId === command.styleId) pg.dialogue.styleId = null;
        }
        resultId = command.styleId;
        break;
      }
      case 'page.setEntryGuard': {
        const pg = getPage(command.pageId);
        if (command.guard === null) delete pg.entryGuard;
        else pg.entryGuard = structuredClone(command.guard);
        resultId = pg.id;
        break;
      }
      case 'dialogue.patch': {
        const pg = getPage(command.pageId);
        if (command.dialogue === null) delete pg.dialogue;
        else pg.dialogue = structuredClone(pageDialogueSchema.parse(command.dialogue));
        const beatIds = new Set(pg.dialogue?.beats.map((beat) => beat.id) ?? []);
        removeInteractionNodes(
          pg,
          (node) =>
            node.kind === 'action' &&
            node.action.kind === 'jump-beat' &&
            !beatIds.has(node.action.beatId),
        );
        resultId = pg.id;
        break;
      }
      case 'hotspot.add': {
        const pg = getPage(command.pageId);
        if ((pg.hotspots?.length ?? 0) >= 1000) throw Error('HOTSPOT_LIMIT');
        if (pg.hotspots?.some((hotspot) => hotspot.id === command.hotspot.id))
          throw Error('DUPLICATE_ID');
        const hotspot = structuredClone(command.hotspot);
        pg.hotspots = pg.hotspots ? [...pg.hotspots, hotspot] : [hotspot];
        resultId = hotspot.id;
        break;
      }
      case 'hotspot.patch': {
        const pg = getPage(command.pageId);
        const index = pg.hotspots?.findIndex((hotspot) => hotspot.id === command.hotspotId) ?? -1;
        if (index < 0) throw Error('HOTSPOT_NOT_FOUND');
        const previous = pg.hotspots![index];
        const next: Hotspot = structuredClone(previous);
        const patch = command.patch;
        if (patch.name !== undefined) next.name = patch.name;
        if (patch.kind !== undefined) next.kind = patch.kind;
        if (patch.kind !== undefined && patch.kind !== previous.kind) {
          if (patch.kind !== 'rect' && !('rect' in patch)) delete next.rect;
          if (patch.kind !== 'polygon' && !('points' in patch)) delete next.points;
          if (patch.kind !== 'layer' && !('targetLayerId' in patch)) delete next.targetLayerId;
        }
        if ('rect' in patch) {
          if (patch.rect == null) delete next.rect;
          else next.rect = { ...patch.rect };
        }
        if ('points' in patch) {
          if (patch.points == null) delete next.points;
          else next.points = patch.points.map((point) => ({ ...point }));
        }
        if ('targetLayerId' in patch) {
          if (patch.targetLayerId == null) delete next.targetLayerId;
          else next.targetLayerId = patch.targetLayerId;
        }
        if ('tooltip' in patch) {
          if (patch.tooltip == null) delete next.tooltip;
          else next.tooltip = patch.tooltip;
        }
        if ('visibleCondition' in patch) {
          if (patch.visibleCondition == null) delete next.visibleCondition;
          else next.visibleCondition = structuredClone(patch.visibleCondition);
        }
        if (patch.enabled !== undefined) next.enabled = patch.enabled;
        hotspotSchema.parse(next);
        pg.hotspots = pg.hotspots!.map((hotspot, itemIndex) =>
          itemIndex === index ? next : hotspot,
        );
        resultId = next.id;
        break;
      }
      case 'hotspot.delete': {
        const pg = getPage(command.pageId);
        if (!pg.hotspots?.some((hotspot) => hotspot.id === command.hotspotId))
          throw Error('HOTSPOT_NOT_FOUND');
        pg.hotspots = pg.hotspots.filter((hotspot) => hotspot.id !== command.hotspotId);
        removeInteractionNodes(
          pg,
          (node) =>
            node.kind === 'event' &&
            (node.trigger.kind === 'hotspot-click' || node.trigger.kind === 'hotspot-hover') &&
            node.trigger.hotspotId === command.hotspotId,
        );
        resultId = command.hotspotId;
        break;
      }
      case 'interactionGraph.set': {
        const pg = getPage(command.pageId);
        pg.interactionGraph = structuredClone(command.graph);
        resultId = pg.id;
        break;
      }
      case 'pages.move': {
        const seen = new Set<string>();
        for (const update of command.updates) {
          if (seen.has(update.pageId)) throw Error('DUPLICATE_PAGE');
          seen.add(update.pageId);
          Object.assign(getPage(update.pageId).position, update.position);
        }
        break;
      }
      case 'pages.patch': {
        // Validate the whole batch before touching any page so a bad page id
        // never leaves a partially patched batch behind.
        const seen = new Set<string>();
        const targets = command.pageIds.map((pageId) => {
          if (seen.has(pageId)) throw Error('DUPLICATE_PAGE');
          seen.add(pageId);
          return getPage(pageId);
        });
        const before = targets.map((pg) => structuredClone(pg));
        const { transition, background, backgroundStyle, endBehavior } = command.patch;
        for (const pg of targets) {
          if (transition !== undefined) pg.transition = structuredClone(transition);
          applyPagePresentation(pg, { background, backgroundStyle, endBehavior });
        }
        if (targets.every((pg, index) => sameJsonValue(before[index], pg))) noChange = true;
        break;
      }
      case 'bin.add': {
        const parentId = command.parentId ?? null;
        if (parentId !== null) requireBin(p.assetBins, parentId);
        if (binDepthIn(p.assetBins, parentId) + 1 > MAX_BIN_DEPTH) throw Error('INVALID_BIN_DEPTH');
        if (p.assetBins.length >= MAX_ASSET_BINS) throw Error('BIN_LIMIT');
        const bin: AssetBin = { id: command.id ?? uid(), name: binName(command.name), parentId };
        p.assetBins = [...p.assetBins, bin];
        resultId = bin.id;
        break;
      }
      case 'bins.add': {
        const known = new Set(p.assetBins.map((bin) => bin.id));
        const additions: AssetBin[] = command.bins.map((entry) => {
          if (known.has(entry.id)) throw Error('DUPLICATE_ID');
          known.add(entry.id);
          return { id: entry.id, name: binName(entry.name), parentId: entry.parentId };
        });
        const planned = new Set(additions.map((bin) => bin.id));
        for (const bin of additions) {
          if (bin.parentId === null) continue;
          if (!p.assetBins.some((item) => item.id === bin.parentId) && !planned.has(bin.parentId))
            throw Error('INVALID_BIN_PARENT');
        }
        const all = [...p.assetBins, ...additions];
        if (all.length > MAX_ASSET_BINS) throw Error('BIN_LIMIT');
        for (const bin of additions)
          if (binDepthIn(all, bin.id) > MAX_BIN_DEPTH) throw Error('INVALID_BIN_DEPTH');
        p.assetBins = all;
        resultId = additions[0].id;
        break;
      }
      case 'bin.patch': {
        const bin = requireBin(p.assetBins, command.binId);
        const next: AssetBin = { ...bin };
        if (command.patch.name !== undefined) next.name = binName(command.patch.name);
        if (command.patch.parentId !== undefined) {
          assertMoveBin(p.assetBins, bin.id, command.patch.parentId);
          next.parentId = command.patch.parentId;
        }
        p.assetBins = p.assetBins.map((item) => (item.id === bin.id ? next : item));
        resultId = bin.id;
        break;
      }
      case 'bin.delete': {
        const bin = requireBin(p.assetBins, command.binId);
        // Children and assets move up to the parent; nothing is deleted with
        // the bin, and the whole move is one undo step.
        p.assetBins = p.assetBins
          .filter((item) => item.id !== bin.id)
          .map((item) => (item.parentId === bin.id ? { ...item, parentId: bin.parentId } : item));
        p.assets = p.assets.map((asset) =>
          asset.binId === bin.id ? { ...asset, binId: bin.parentId } : asset,
        );
        resultId = bin.id;
        break;
      }
      case 'asset.patch': {
        const asset = p.assets.find((item) => item.id === command.assetId);
        if (!asset) throw Error('ASSET_NOT_FOUND');
        const next: Asset = { ...asset };
        if (command.patch.name !== undefined) {
          const name = command.patch.name.trim();
          if (!name) throw Error('INVALID_ASSET_NAME');
          next.name = name;
          const inheritedName = (layer: Layer) =>
            layer.assetId === asset.id && layer.name === asset.name;
          for (const page of p.pages) {
            if (!page.layers.some(inheritedName)) continue;
            for (const layer of getPage(page.id).layers) {
              if (inheritedName(layer)) layer.name = name;
            }
          }
        }
        if (command.patch.binId !== undefined) {
          if (command.patch.binId !== null) requireBin(p.assetBins, command.patch.binId);
          next.binId = command.patch.binId;
        }
        // 成品更新只改这一条素材；旧版本文件留在 assets/ 供撤销/重做恢复像素。
        if (command.patch.path !== undefined) next.path = command.patch.path;
        if (command.patch.width !== undefined) next.width = command.patch.width;
        if (command.patch.height !== undefined) next.height = command.patch.height;
        if (command.patch.contentVersion !== undefined)
          next.contentVersion = command.patch.contentVersion;
        if (command.patch.sourceDocId !== undefined) next.sourceDocId = command.patch.sourceDocId;
        p.assets = p.assets.map((item) => (item.id === asset.id ? next : item));
        resultId = asset.id;
        break;
      }
      case 'asset.move': {
        const ids = uniqueAssetIds(command.assetIds);
        for (const assetId of ids)
          if (!p.assets.some((asset) => asset.id === assetId)) throw Error('ASSET_NOT_FOUND');
        if (command.binId !== null) requireBin(p.assetBins, command.binId);
        p.assets = p.assets.map((asset) =>
          ids.has(asset.id) ? { ...asset, binId: command.binId } : asset,
        );
        resultId = command.assetIds[0];
        break;
      }
      case 'asset.delete': {
        const ids = uniqueAssetIds(command.assetIds);
        for (const assetId of ids)
          if (!p.assets.some((asset) => asset.id === assetId)) throw Error('ASSET_NOT_FOUND');
        const usage = assetUsageInPages(p.pages, p.audioCues, p.dialogueStyles);
        const blocked: string[] = [];
        for (const asset of p.assets) {
          if (!ids.has(asset.id)) continue;
          const entry = usage.get(asset.id);
          if (!entry?.totalRefs) continue;
          const reasons: string[] = [];
          const interactionPages = entry.interactionPages ?? [];
          if (entry.pages.length)
            reasons.push(
              '正被《' + entry.pages.map((page) => page.pageName).join('》《') + '》使用',
            );
          if (interactionPages.length)
            reasons.push(
              '正被《' +
                interactionPages.map((page) => page.pageName).join('》《') +
                '》对白或交互动作使用',
            );
          const cues = entry.cues ?? [];
          if (cues.length)
            reasons.push(
              '正被全局音频卡「' + cues.map((cue) => cue.cueName).join('」「') + '」使用',
            );
          const styles = entry.dialogueStyles ?? [];
          if (styles.length)
            reasons.push(
              '正被阅读框样式「' + styles.map((style) => style.styleName).join('」「') + '」使用',
            );
          if (!reasons.length) continue;
          blocked.push('「' + asset.name + '」' + reasons.join('；'));
        }
        if (blocked.length)
          throw Error('ASSET_IN_USE：' + blocked.join('；') + '，请先解除引用再删除');
        // Only the library entry is removed: the disk file stays so Ctrl+Z can
        // restore it, and physical cleanup keeps handling the bytes later.
        p.assets = p.assets.filter((asset) => !ids.has(asset.id));
        resultId = command.assetIds[0];
        break;
      }
      case 'asset.add':
        p.assets = [...p.assets, command.asset];
        resultId = command.asset.id;
        break;
      default:
        throw Error('未知命令');
    }
    if (noChange) {
      const result = { revision: this.version.revision };
      if (envelope)
        this.receipts.set(
          envelope.requestId,
          { signature, expectedRevision: envelope.expectedRevision, result },
          this.version.revision,
        );
      return result;
    }
    p.revision++;
    const validated = metadataOnly ? p : validateProject(p);
    if (!metadataOnly && !externallyMutable) {
      validated.pages = validated.pages.map((page, index) =>
        Object.isFrozen(p.pages[index]) ? p.pages[index] : page,
      );
      if (p.assets === previous.assets) validated.assets = previous.assets;
      if (p.assetBins === previous.assetBins) validated.assetBins = previous.assetBins;
      if (p.audioCues === previous.audioCues) validated.audioCues = previous.audioCues;
      if (p.variables === previous.variables) validated.variables = previous.variables;
      if (p.dialogueStyles === previous.dialogueStyles)
        validated.dialogueStyles = previous.dialogueStyles;
    }
    if (!metadataOnly) {
      // Normalizing a group after deleting an unlocked clip can otherwise
      // clear the group of a locked survivor without checking its lock.
      for (const page of validated.pages) {
        if (Object.isFrozen(page)) continue;
        const original = previous.pages.find((item) => item.id === page.id);
        for (const member of original?.layers ?? []) {
          if (!member.locked || !member.groupId) continue;
          const survivor = page.layers.find((item) => item.id === member.id);
          if (survivor && survivor.groupId !== member.groupId) throw lockedLayerError(member);
        }
      }
    }
    this.past.push(previous);
    if (this.past.length > 100) this.past.shift();
    this.future = [];
    this.current = freezeVersion(validated);
    const result = { id: resultId, revision: p.revision };
    if (envelope) {
      this.receipts.set(
        envelope.requestId,
        { signature, expectedRevision: envelope.expectedRevision, result },
        p.revision,
      );
    }
    return result;
  }
  undo() {
    if (!this.canUndo) return;
    this.future.push(Object.isFrozen(this.version) ? this.version : freezeVersion(this.snapshot()));
    this.current = Object.freeze({ ...this.past.pop()!, revision: this.version.revision + 1 });
  }
  redo() {
    if (!this.canRedo) return;
    this.past.push(Object.isFrozen(this.version) ? this.version : freezeVersion(this.snapshot()));
    this.current = Object.freeze({ ...this.future.pop()!, revision: this.version.revision + 1 });
  }
}
export function issues(p: Project): Map<string, string[]> {
  const result = new Map(p.pages.map((pg) => [pg.id, [] as string[]]));
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id)) return;
    const page = p.pages.find((pg) => pg.id === id);
    if (!page) return;
    seen.add(id);
    for (const exit of page.exits) if (exit.target) visit(exit.target);
    if (page.entryGuard?.onFail === 'redirect' && page.entryGuard.fallbackPageId)
      visit(page.entryGuard.fallbackPageId);
    for (const node of page.interactionGraph?.nodes ?? [])
      if (node.kind === 'navigate' && node.target.kind === 'page') visit(node.target.pageId);
  };
  if (p.startPageId) visit(p.startPageId);
  for (const pg of p.pages) {
    if (!seen.has(pg.id)) result.get(pg.id)!.push('从起点不可达');
    if (pg.exits.some((e) => !e.target)) result.get(pg.id)!.push('有未连接出口');
    // A page whose every exit is conditional may become a soft dead end when
    // nothing reachable on the page can change a variable or navigate on its own.
    if (pg.exits.length && pg.exits.every((exit) => exit.condition)) {
      const graph = pg.interactionGraph;
      const reachableNodes = new Set<string>();
      const nodeQueue = (graph?.nodes ?? [])
        .filter((node) => node.kind === 'event')
        .map((node) => node.id);
      for (let i = 0; i < nodeQueue.length; i++) {
        const currentId = nodeQueue[i];
        if (reachableNodes.has(currentId)) continue;
        reachableNodes.add(currentId);
        for (const edge of graph?.edges ?? []) {
          if (edge.source === currentId && !reachableNodes.has(edge.target))
            nodeQueue.push(edge.target);
        }
      }
      const hasGraphProgress = (graph?.nodes ?? []).some(
        (node) =>
          reachableNodes.has(node.id) &&
          ((node.kind === 'navigate' && node.target.kind === 'page') ||
            (node.kind === 'action' && node.action.kind === 'mutate-variable')),
      );
      const hasDialogueProgress =
        pg.dialogue?.enabled === true &&
        pg.dialogue.beats.some((beat) => (beat.effects?.length ?? 0) > 0);
      if (!hasGraphProgress && !hasDialogueProgress)
        result.get(pg.id)!.push('本页全部出口均附带条件，若条件同时不满足读者可能无法继续');
    }
  }
  // Follow redirect fallbacks and flag every page caught in a cycle.
  const redirect = new Map<string, string>();
  for (const page of p.pages) {
    const guard = page.entryGuard;
    if (guard?.onFail === 'redirect' && guard.fallbackPageId)
      redirect.set(page.id, guard.fallbackPageId);
  }
  const reported = new Set<string>();
  for (const page of p.pages) {
    const chain: string[] = [];
    const positions = new Map<string, number>();
    let current: string | undefined = page.id;
    while (current && redirect.has(current) && !positions.has(current)) {
      positions.set(current, chain.length);
      chain.push(current);
      current = redirect.get(current);
    }
    if (!current || !positions.has(current)) continue;
    const cycle = chain.slice(positions.get(current));
    const key = [...cycle].sort().join('|');
    if (reported.has(key)) continue;
    reported.add(key);
    const names = cycle.map((id) => p.pages.find((item) => item.id === id)?.name ?? id);
    const message = '页面门禁重定向形成环路：' + names.join(' → ');
    for (const id of cycle) result.get(id)!.push(message);
  }
  return result;
}
