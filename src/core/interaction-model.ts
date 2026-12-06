import { z } from 'zod';
import { MAX_AUDIO_GAIN_DB } from './audio-effects';
// Type-only import: project.ts imports these schemas, while the global audio
// channel contract stays defined in project.ts. The import is erased at runtime
// so the two modules never form a runtime cycle.
import type { GlobalAudioChannel } from './project';

export const MAX_VARIABLES = 200;
export const MAX_DIALOGUE_STYLES = 50;
export const MAX_DIALOGUE_BEATS = 200;
export const MAX_CONDITION_RULES = 16;
export const MAX_VARIABLE_EFFECTS = 16;
export const MAX_HOTSPOTS = 1000;
export const MAX_INTERACTION_NODES = 120;
export const MAX_INTERACTION_EDGES = 240;

const id = z.string().min(1).max(128);
const number = z.number().finite();
/** #RRGGBB or #RRGGBBAA, matching the reader-facing colour contract. */
const color = z.string().regex(/^#([0-9a-f]{6}|[0-9a-f]{8})$/i);
const valueText = z.string().min(1).max(80);

const variableType = z.enum(['number', 'boolean', 'enum']);
const variableValue = z.union([z.number().finite(), z.boolean(), valueText]);
export type VariableType = z.infer<typeof variableType>;
export type VariableValue = z.infer<typeof variableValue>;

const variableDefBase = z.object({
  id,
  name: z.string().min(1).max(80),
  type: variableType,
  initialValue: variableValue,
  /** Only valid for enums: 1..32 non-empty choices. */
  options: z.array(valueText).min(1).max(32).optional(),
  /** Only valid for numbers. */
  min: number.optional(),
  max: number.optional(),
  note: z.string().max(300).optional(),
});

export const variableDefSchema = variableDefBase.strict().superRefine((value, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (value.type === 'number') {
    if (typeof value.initialValue !== 'number') return fail('INVALID_VARIABLE_INITIAL');
    if (value.options) return fail('INVALID_VARIABLE_OPTIONS');
    if (value.min !== undefined && value.max !== undefined && value.min > value.max)
      return fail('INVALID_VARIABLE_RANGE');
    if (value.min !== undefined && value.initialValue < value.min)
      return fail('INVALID_VARIABLE_RANGE');
    if (value.max !== undefined && value.initialValue > value.max)
      return fail('INVALID_VARIABLE_RANGE');
    return;
  }
  if (value.min !== undefined || value.max !== undefined) return fail('INVALID_VARIABLE_RANGE');
  if (value.type === 'boolean') {
    if (typeof value.initialValue !== 'boolean') return fail('INVALID_VARIABLE_INITIAL');
    if (value.options) return fail('INVALID_VARIABLE_OPTIONS');
    return;
  }
  if (typeof value.initialValue !== 'string') return fail('INVALID_VARIABLE_INITIAL');
  if (!value.options?.includes(value.initialValue)) return fail('INVALID_VARIABLE_OPTIONS');
});

export const variablePatchSchema = z
  .object({
    name: z.string().min(1).max(80),
    type: variableType,
    initialValue: variableValue,
    options: z.array(valueText).min(1).max(32).nullable(),
    min: number.nullable(),
    max: number.nullable(),
    note: z.string().max(300).nullable(),
  })
  .partial()
  .strict();

const conditionOp = z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte']);
const conditionRule = z.object({ variableId: id, op: conditionOp, value: variableValue }).strict();
export const conditionExprSchema = z
  .object({
    match: z.enum(['all', 'any']),
    rules: z.array(conditionRule).min(1).max(MAX_CONDITION_RULES),
  })
  .strict();

const variableMutationOp = z.enum(['set', 'add', 'sub', 'toggle']);
export const variableMutationSchema = z
  .object({
    variableId: id,
    op: variableMutationOp,
    value: variableValue.optional(),
    once: z.boolean().optional(),
    onceKey: id.optional(),
  })
  .strict();

const nineSlice = z
  .object({
    top: number.min(0).max(200),
    right: number.min(0).max(200),
    bottom: number.min(0).max(200),
    left: number.min(0).max(200),
  })
  .strict();
export const nineSliceInsetsSchema = nineSlice;

const dialogueStyleBase = z.object({
  id,
  name: z.string().min(1).max(80),
  /** Normalized 0..1 rectangle inside the 1280x720 stage. */
  boxRect: z
    .object({
      x: number.min(0).max(1),
      y: number.min(0).max(1),
      width: number.min(0.01).max(1),
      height: number.min(0.01).max(1),
    })
    .strict(),
  backgroundColor: color,
  borderColor: color,
  borderWidth: number.min(0).max(16),
  borderRadius: number.min(0).max(48),
  padding: z.object({ x: number.min(4).max(64), y: number.min(4).max(64) }).strict(),
  boxAssetId: id.nullable().optional(),
  boxSlice: nineSlice.optional(),
  textColor: color,
  speakerColor: color,
  fontSize: number.min(12).max(64).default(24),
  lineHeight: number.min(1).max(2.4).default(1.5),
  charsPerSecond: number.min(0).max(120).default(32),
  choiceLayout: z.enum(['stack', 'row']).default('stack'),
  choiceBgColor: color,
  choiceTextColor: color,
  choiceBorderColor: color,
  choiceAssetId: id.nullable().optional(),
  choiceSlice: nineSlice.optional(),
  continueAssetId: id.nullable().optional(),
});
export const dialogueStyleSchema = dialogueStyleBase.strict();
export const dialogueStylePatchSchema = dialogueStyleBase
  .omit({ id: true })
  .extend({ boxSlice: nineSlice.nullable(), choiceSlice: nineSlice.nullable() })
  .partial()
  .strict();

const dialogueBeatAfter = z.enum(['next', 'close', 'choices']);
export type DialogueBeatAfter = z.infer<typeof dialogueBeatAfter>;

const dialogueBeatSchema = z
  .object({
    id,
    speaker: z.string().max(80),
    text: z.string().max(2000),
    voiceAssetId: id.nullable().optional(),
    condition: conditionExprSchema.optional(),
    effects: z.array(variableMutationSchema).max(MAX_VARIABLE_EFFECTS).optional(),
    afterBeat: dialogueBeatAfter.optional(),
  })
  .strict();

export const pageDialogueSchema = z
  .object({
    enabled: z.boolean(),
    styleId: id.nullable().optional(),
    autoStart: z.boolean().optional(),
    beats: z
      .array(dialogueBeatSchema)
      .max(MAX_DIALOGUE_BEATS)
      .default(() => []),
    clickStageToAdvance: z.boolean().optional(),
  })
  .strict();

const pageEntryGuardBase = z.object({
  condition: conditionExprSchema,
  onFail: z.enum(['block', 'redirect']),
  fallbackPageId: id.nullable().optional(),
  blockedHint: z.string().max(300).optional(),
});
export const pageEntryGuardSchema = pageEntryGuardBase.strict().superRefine((value, ctx) => {
  if (value.onFail === 'redirect' && !value.fallbackPageId)
    ctx.addIssue({ code: 'custom', message: 'INVALID_ENTRY_GUARD' });
});

const point = z.object({ x: number, y: number }).strict();
const rect = z
  .object({
    x: number,
    y: number,
    width: number.min(0).max(20000),
    height: number.min(0).max(20000),
  })
  .strict();

export const hotspotSchema = z
  .object({
    id,
    name: z.string().min(1).max(120),
    kind: z.enum(['rect', 'polygon', 'layer']),
    rect: rect.optional(),
    points: z.array(point).min(3).max(24).optional(),
    targetLayerId: id.nullable().optional(),
    tooltip: z.string().max(300).optional(),
    visibleCondition: conditionExprSchema.optional(),
    /** Absent means enabled; the reader treats only explicit false as disabled. */
    enabled: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (value.kind === 'rect') {
      if (!value.rect) return fail('INVALID_HOTSPOT_RECT');
      if (value.points || value.targetLayerId) return fail('INVALID_HOTSPOT_SHAPE');
      return;
    }
    if (value.kind === 'polygon') {
      if (!value.points) return fail('INVALID_HOTSPOT_POINTS');
      if (value.rect || value.targetLayerId) return fail('INVALID_HOTSPOT_SHAPE');
      return;
    }
    if (!value.targetLayerId) return fail('INVALID_HOTSPOT_LAYER');
    if (value.rect || value.points) return fail('INVALID_HOTSPOT_SHAPE');
  });

export const hotspotPatchSchema = z
  .object({
    name: z.string().min(1).max(120),
    kind: z.enum(['rect', 'polygon', 'layer']),
    rect: rect.nullable(),
    points: z.array(point).min(3).max(24).nullable(),
    targetLayerId: id.nullable(),
    tooltip: z.string().max(300).nullable(),
    visibleCondition: conditionExprSchema.nullable(),
    enabled: z.boolean(),
  })
  .partial()
  .strict();

const eventTrigger = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('hotspot-click'), hotspotId: id }).strict(),
  z.object({ kind: z.literal('hotspot-hover'), hotspotId: id }).strict(),
  z.object({ kind: z.literal('page-enter') }).strict(),
  z.object({ kind: z.literal('timeline-marker'), markerId: id }).strict(),
]);

const globalAudioChannel = z.enum(['bgm', 'ambience']) satisfies z.ZodType<GlobalAudioChannel>;

const actionBlock = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('mutate-variable'), mutation: variableMutationSchema }).strict(),
  z
    .object({
      kind: z.literal('set-layer-visible'),
      layerId: id,
      mode: z.enum(['show', 'hide', 'toggle']),
    })
    .strict(),
  z
    .object({
      kind: z.literal('play-sfx'),
      assetId: id,
      /** Absent means 0 dB; the reader passes the default to the audio engine. */
      volumeDb: number.min(-60).max(MAX_AUDIO_GAIN_DB).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('set-global-audio'),
      channel: globalAudioChannel,
      cueId: id.nullable(),
    })
    .strict(),
  z.object({ kind: z.literal('jump-beat'), beatId: id }).strict(),
  z.object({ kind: z.literal('show-notice'), message: z.string().min(1).max(300) }).strict(),
]);

const navigateTarget = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('exit'), exitId: id }).strict(),
  z.object({ kind: z.literal('page'), pageId: id }).strict(),
]);

const interactionNode = z.discriminatedUnion('kind', [
  z
    .object({
      id,
      kind: z.literal('event'),
      label: z.string().max(120).optional(),
      x: number,
      y: number,
      trigger: eventTrigger,
    })
    .strict(),
  z
    .object({
      id,
      kind: z.literal('condition'),
      label: z.string().max(120).optional(),
      x: number,
      y: number,
      condition: conditionExprSchema,
    })
    .strict(),
  z
    .object({
      id,
      kind: z.literal('action'),
      label: z.string().max(120).optional(),
      x: number,
      y: number,
      action: actionBlock,
      once: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      id,
      kind: z.literal('navigate'),
      label: z.string().max(120).optional(),
      x: number,
      y: number,
      target: navigateTarget,
    })
    .strict(),
]);

export const interactionEdgeSchema = z
  .object({
    id,
    source: id,
    /** event/action use 'out'; condition uses 'true' | 'false'. */
    sourceHandle: z.enum(['out', 'true', 'false']),
    target: id,
  })
  .strict();

export const pageInteractionGraphSchema = z
  .object({
    nodes: z
      .array(interactionNode)
      .max(MAX_INTERACTION_NODES)
      .default(() => []),
    edges: z
      .array(interactionEdgeSchema)
      .max(MAX_INTERACTION_EDGES)
      .default(() => []),
  })
  .strict();

export type VariableDef = z.infer<typeof variableDefSchema>;
export type VariablePatch = z.infer<typeof variablePatchSchema>;
export type ConditionOp = z.infer<typeof conditionOp>;
export type ConditionRule = z.infer<typeof conditionRule>;
export type ConditionExpr = z.infer<typeof conditionExprSchema>;
export type VariableMutationOp = z.infer<typeof variableMutationOp>;
export type VariableMutation = z.infer<typeof variableMutationSchema>;
export type NineSliceInsets = z.infer<typeof nineSlice>;
export type DialogueStyle = z.infer<typeof dialogueStyleSchema>;
/** Authoring input: fields with schema defaults may be omitted on creation. */
export type DialogueStyleInput = z.input<typeof dialogueStyleSchema>;
export type DialogueStylePatch = z.infer<typeof dialogueStylePatchSchema>;
export type DialogueBeat = z.infer<typeof dialogueBeatSchema>;
export type PageDialogue = z.infer<typeof pageDialogueSchema>;
/** Authoring input: `beats` defaults to an empty list when omitted. */
export type PageDialogueInput = z.input<typeof pageDialogueSchema>;
export type ExitLockedMode = 'hide' | 'disable';
export type PageEntryGuard = z.infer<typeof pageEntryGuardSchema>;
export type HotspotKind = z.infer<typeof hotspotSchema>['kind'];
export type Hotspot = z.infer<typeof hotspotSchema>;
export type HotspotPatch = z.infer<typeof hotspotPatchSchema>;
export type EventBlockTrigger = z.infer<typeof eventTrigger>;
export type ActionBlockOp = z.infer<typeof actionBlock>;
export type NavigateBlockTarget = z.infer<typeof navigateTarget>;
export type InteractionNode = z.infer<typeof interactionNode>;
export type InteractionEdge = z.infer<typeof interactionEdgeSchema>;
export type PageInteractionGraph = z.infer<typeof pageInteractionGraphSchema>;
