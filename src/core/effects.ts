import type {
  KeyframeEasing,
  Layer,
  Motion,
  OpacityEffect,
  OpacityKeyframe,
  RotationKeyframe,
  ScaleKeyframe,
  TranslationKeyframe,
} from './project';
import type { CropFrame } from './timeline';
import { MILLISECOND, PAGE_TIME_LIMIT, roundMilliseconds, sameMillisecond } from './timeline-model';

/** Property rows exposed by the effects panel. */
export type AnimatableProperty = 'position' | 'scale' | 'rotation' | 'opacity';
/** Built-in effect groups shown in the panel. */
export type EffectGroupId = 'motion' | 'crop' | 'opacity' | 'fade';
/** A selected keyframe, addressed in page-local seconds. */
export type KeyframeSelectionItem = { property: AnimatableProperty; at: number };
/** Crop margins in percent of the source image, matching the PR controls. */
export type CropEdges = { left: number; top: number; right: number; bottom: number };

/** One deterministic frame of every layer effect, in page-local seconds. */
export type SampledLayerEffects = {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  angle: number;
  opacity: number;
  fadeAlpha: number;
  effectiveOpacity: number;
  cropFrame: CropFrame | null;
  motionEnabled: boolean;
  opacityEnabled: boolean;
  cropEnabled: boolean;
  fadeEnabled: boolean;
  hasPositionAnimation: boolean;
  hasScaleAnimation: boolean;
  hasRotationAnimation: boolean;
  hasOpacityAnimation: boolean;
  motionDelay: number;
};

type AnyKeyframe = RotationKeyframe | TranslationKeyframe | ScaleKeyframe | OpacityKeyframe;
type EasedKeyframe = { at: number; easing?: KeyframeEasing };
type PropertyValue = { x: number; y: number } | { x: number; y?: number } | number;

const MAX_KEYFRAMES = 64;
const EDGE_LIMIT = 99.9;
const SCALE_MIN = 0.01;
const SCALE_MAX = 100;
const ANGLE_LIMIT = 3600;

function finiteNumber(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function toMilliseconds(value: number): number {
  return Math.round(value * 1000);
}

function roundPercent(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/**
 * Five PR easing presets. `t` is clamped to [0, 1]; omitted easing is linear.
 * Hold keeps the previous frame until the next key is reached.
 */
export function evaluateEasing(easing: KeyframeEasing | undefined, t: number): number {
  const progress = clamp(finiteNumber(t), 0, 1);
  switch (easing) {
    case 'ease-in':
      return progress * progress * progress;
    case 'ease-out':
      return 1 - (1 - progress) ** 3;
    case 'ease-in-out':
      return progress < 0.5 ? 4 * progress * progress * progress : 1 - (-2 * progress + 2) ** 3 / 2;
    case 'hold':
      return progress < 1 ? 0 : 1;
    default:
      return progress;
  }
}

/**
 * Samples one keyframe track. Values before the first key and after the last
 * key are held; the left key's easing drives each segment.
 */
function sampleKeyframeTrack<K extends EasedKeyframe, V>(
  keys: readonly K[],
  at: number,
  read: (key: K) => V,
  mix: (from: V, to: V, t: number) => V,
): V | undefined {
  if (keys.length === 0) return undefined;
  if (at <= keys[0].at) return read(keys[0]);
  const last = keys[keys.length - 1];
  if (at >= last.at) return read(last);
  for (let index = 1; index < keys.length; index += 1) {
    const right = keys[index];
    if (at > right.at) continue;
    const left = keys[index - 1];
    const span = right.at - left.at;
    const progress = span > 0 ? (at - left.at) / span : 1;
    return mix(read(left), read(right), evaluateEasing(left.easing, progress));
  }
  return read(last);
}

function mixNumber(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

function mixPoint(
  from: { x: number; y: number },
  to: { x: number; y: number },
  t: number,
): { x: number; y: number } {
  return { x: mixNumber(from.x, to.x, t), y: mixNumber(from.y, to.y, t) };
}

function cropFrameFor(layer: Layer): CropFrame | null {
  const crop = layer.crop;
  if (!crop) return null;
  const width = layer.width / crop.width;
  const height = layer.height / crop.height;
  return { width, height, left: -crop.x * width, top: -crop.y * height };
}

/**
 * One-shot sampling used by the editor canvas, the player clock and the effects
 * panel. `elapsed` is the page-local second.
 */
export function sampleLayerEffects(layer: Layer, elapsed: number): SampledLayerEffects {
  const clipLocal = finiteNumber(elapsed) - layer.appearAt;
  const motion = layer.motion;
  const motionEnabled = !!motion && motion.enabled !== false;
  const motionDelay = roundMilliseconds(motion?.delay ?? 0);
  let x = 0;
  let y = 0;
  let scaleX = 1;
  let scaleY = 1;
  let angle = 0;

  if (motionEnabled && motion) {
    const staticScale = motion.staticScale ?? 1;
    scaleX = staticScale;
    scaleY = motion.uniformScale === false ? (motion.staticScaleY ?? staticScale) : staticScale;
    angle = motion.staticAngle ?? 0;
    const motionLocal = clipLocal - motion.delay;
    if (motionLocal >= 0) {
      const translation = sampleKeyframeTrack(
        motion.translate,
        motionLocal,
        (key) => ({ x: key.x, y: key.y }),
        mixPoint,
      );
      if (translation) {
        x = translation.x;
        y = translation.y;
      }
      const rotation = sampleKeyframeTrack(
        motion.rotation,
        motionLocal,
        (key) => key.angle,
        mixNumber,
      );
      if (rotation !== undefined) angle = rotation;
      const sampledScaleX = sampleKeyframeTrack(
        motion.scale,
        motionLocal,
        (key) => key.value,
        mixNumber,
      );
      if (sampledScaleX !== undefined) {
        scaleX = sampledScaleX;
        if (motion.uniformScale === false) {
          const sampledScaleY =
            sampleKeyframeTrack(
              motion.scale,
              motionLocal,
              (key) => key.valueY ?? key.value,
              mixNumber,
            ) ?? sampledScaleX;
          scaleY = sampledScaleY;
        } else {
          scaleY = sampledScaleX;
        }
      }
    }
  }

  const opacityEffect = layer.opacity;
  const opacityEnabled = opacityEffect ? opacityEffect.enabled !== false : true;
  let opacity = 1;
  if (opacityEnabled) {
    opacity = opacityEffect?.value ?? 1;
    const opacityKeys = opacityEffect?.keyframes ?? [];
    if (opacityKeys.length > 0) {
      opacity =
        sampleKeyframeTrack(opacityKeys, clipLocal, (key) => key.value, mixNumber) ?? opacity;
    }
  }

  const fadeEnabled = layer.effect.type === 'fade' && layer.effect.enabled !== false;
  const fadeAlpha = fadeEnabled ? clamp(clipLocal / layer.effect.duration, 0, 1) : 1;
  const cropEnabled = layer.type === 'image' && !!layer.crop && layer.crop.enabled !== false;

  return {
    x,
    y,
    scaleX,
    scaleY,
    angle,
    opacity,
    fadeAlpha,
    effectiveOpacity: opacity * fadeAlpha,
    cropFrame: cropEnabled ? cropFrameFor(layer) : null,
    motionEnabled,
    opacityEnabled,
    cropEnabled,
    fadeEnabled,
    hasPositionAnimation: motionEnabled && motion!.translate.length > 0,
    hasScaleAnimation: motionEnabled && motion!.scale.length > 0,
    hasRotationAnimation: motionEnabled && motion!.rotation.length > 0,
    hasOpacityAnimation: opacityEnabled && (opacityEffect?.keyframes?.length ?? 0) > 0,
    motionDelay,
  };
}

/** Normalized crop rectangle -> PR-style percent margins. */
export function cropToEdges(crop: Layer['crop']): CropEdges {
  if (!crop) return { left: 0, top: 0, right: 0, bottom: 0 };
  let left = clamp(roundPercent(crop.x * 100), 0, EDGE_LIMIT);
  let top = clamp(roundPercent(crop.y * 100), 0, EDGE_LIMIT);
  let right = clamp(roundPercent((1 - crop.x - crop.width) * 100), 0, EDGE_LIMIT);
  let bottom = clamp(roundPercent((1 - crop.y - crop.height) * 100), 0, EDGE_LIMIT);
  if (left + right > EDGE_LIMIT) right = roundPercent(Math.max(0, EDGE_LIMIT - left));
  if (top + bottom > EDGE_LIMIT) bottom = roundPercent(Math.max(0, EDGE_LIMIT - top));
  return { left, top, right, bottom };
}

/**
 * PR-style percent margins -> normalized crop. Sums are capped at 99.9% so the
 * resulting width/height stay at or above the schema's 0.001 minimum.
 */
export function edgesToCrop(edges: CropEdges, enabled?: boolean): NonNullable<Layer['crop']> {
  let left = clamp(roundPercent(finiteNumber(edges.left)), 0, EDGE_LIMIT);
  let top = clamp(roundPercent(finiteNumber(edges.top)), 0, EDGE_LIMIT);
  let right = clamp(roundPercent(finiteNumber(edges.right)), 0, EDGE_LIMIT);
  let bottom = clamp(roundPercent(finiteNumber(edges.bottom)), 0, EDGE_LIMIT);
  if (left + right > EDGE_LIMIT) right = roundPercent(Math.max(0, EDGE_LIMIT - left));
  if (top + bottom > EDGE_LIMIT) bottom = roundPercent(Math.max(0, EDGE_LIMIT - top));
  const width = Math.max(0.001, 1 - (left + right) / 100);
  const height = Math.max(0.001, 1 - (top + bottom) / 100);
  const x = clamp(left / 100, 0, Math.max(0, 1 - width));
  const y = clamp(top / 100, 0, Math.max(0, 1 - height));
  return {
    ...(enabled === undefined ? {} : { enabled }),
    x: roundPercent(x),
    y: roundPercent(y),
    width: roundPercent(width),
    height: roundPercent(height),
  };
}

function propertyDelay(layer: Layer, property: AnimatableProperty): number {
  return property === 'opacity' ? 0 : (layer.motion?.delay ?? 0);
}

function propertyPageRange(
  layer: Layer,
  property: AnimatableProperty,
): { minimum: number; maximum: number } {
  const minimum = layer.appearAt + propertyDelay(layer, property);
  const maximum = layer.duration === null ? PAGE_TIME_LIMIT : layer.appearAt + layer.duration;
  return minimum > maximum ? { minimum: maximum, maximum } : { minimum, maximum };
}

function clampPropertyPageTime(
  layer: Layer,
  property: AnimatableProperty,
  pageTime: number,
): number {
  const { minimum, maximum } = propertyPageRange(layer, property);
  return roundMilliseconds(clamp(finiteNumber(pageTime, minimum), minimum, maximum));
}

function propertyLocalTime(layer: Layer, property: AnimatableProperty, pageTime: number): number {
  const local =
    clampPropertyPageTime(layer, property, pageTime) -
    layer.appearAt -
    propertyDelay(layer, property);
  // A legacy delay longer than the clip leaves no visible motion window; writes
  // still land on the first legal local frame instead of a negative timestamp.
  return roundMilliseconds(Math.max(0, local));
}

function propertyKeyframes(layer: Layer, property: AnimatableProperty): readonly AnyKeyframe[] {
  if (property === 'opacity') return layer.opacity?.keyframes ?? [];
  const motion = layer.motion;
  if (!motion) return [];
  if (property === 'position') return motion.translate;
  return motion[property];
}

function propertyKeyframePageTime(
  layer: Layer,
  property: AnimatableProperty,
  localAt: number,
): number {
  return roundMilliseconds(layer.appearAt + propertyDelay(layer, property) + localAt);
}

function propertyEnabled(layer: Layer, property: AnimatableProperty): boolean {
  if (property === 'opacity') return layer.opacity ? layer.opacity.enabled !== false : false;
  return layer.motion ? layer.motion.enabled !== false : false;
}

function hasPropertyAnimation(layer: Layer, property: AnimatableProperty): boolean {
  return propertyEnabled(layer, property) && propertyKeyframes(layer, property).length > 0;
}

function defaultMotion(): Motion {
  return { delay: 0, duration: 0.1, rotation: [], translate: [], scale: [] };
}

function motionWithDuration(layer: Layer, localAt: number): Motion {
  const motion = layer.motion ?? defaultMotion();
  return {
    ...motion,
    duration: Math.max(0.1, motion.duration, roundMilliseconds(finiteNumber(localAt))),
  };
}

function upsertKeyframe<K extends { at: number }>(
  keys: readonly K[],
  at: number,
  create: (at: number, existing?: K) => K,
): K[] {
  const target = toMilliseconds(at);
  const next = keys.map((key) => ({ ...key }));
  const index = next.findIndex((key) => toMilliseconds(key.at) === target);
  if (index >= 0) {
    next[index] = create(next[index].at, next[index]);
  } else if (next.length < MAX_KEYFRAMES) {
    next.push(create(at));
  } else {
    let nearest = 0;
    for (let position = 1; position < next.length; position += 1) {
      if (Math.abs(next[position].at - at) < Math.abs(next[nearest].at - at)) nearest = position;
    }
    next[nearest] = create(at);
  }
  next.sort((left, right) => left.at - right.at);
  return next;
}

function writeMotionKeyframe(
  layer: Layer,
  property: Exclude<AnimatableProperty, 'opacity'>,
  localAt: number,
  sample: SampledLayerEffects,
): Motion {
  const motion = motionWithDuration(layer, localAt);
  const resolved: Motion = { ...motion, enabled: true };
  if (property === 'position') {
    return {
      ...resolved,
      translate: upsertKeyframe(motion.translate, localAt, (at, existing) => ({
        ...existing,
        at,
        x: sample.x,
        y: sample.y,
      })),
    };
  }
  if (property === 'rotation') {
    return {
      ...resolved,
      rotation: upsertKeyframe(motion.rotation, localAt, (at, existing) => ({
        ...existing,
        at,
        angle: sample.angle,
      })),
    };
  }
  const nonUniform = motion.uniformScale === false;
  return {
    ...resolved,
    scale: upsertKeyframe(motion.scale, localAt, (at, existing) => ({
      ...existing,
      at,
      value: sample.scaleX,
      ...(nonUniform ? { valueY: sample.scaleY } : {}),
    })),
  };
}

function writeOpacityKeyframe(layer: Layer, localAt: number, value: number): OpacityEffect {
  const opacity = layer.opacity ?? { value: 1 };
  return {
    ...opacity,
    enabled: true,
    keyframes: upsertKeyframe(opacity.keyframes ?? [], localAt, (at, existing) => ({
      ...existing,
      at,
      value: clamp(finiteNumber(value, 1), 0, 1),
    })),
  };
}

function removeKeyframes(
  layer: Layer,
  property: AnimatableProperty,
  targetMilliseconds: ReadonlySet<number>,
): Partial<Layer> {
  const keys = propertyKeyframes(layer, property);
  const kept = keys
    .filter(
      (key) =>
        !targetMilliseconds.has(toMilliseconds(propertyKeyframePageTime(layer, property, key.at))),
    )
    .map((key) => ({ ...key }));
  if (kept.length === keys.length) return {};
  if (property === 'opacity') {
    return {
      opacity: { ...(layer.opacity ?? { value: 1 }), keyframes: kept as OpacityKeyframe[] },
    };
  }
  const motion = layer.motion ?? defaultMotion();
  if (property === 'position')
    return { motion: { ...motion, translate: kept as TranslationKeyframe[] } };
  if (property === 'rotation')
    return { motion: { ...motion, rotation: kept as RotationKeyframe[] } };
  return { motion: { ...motion, scale: kept as ScaleKeyframe[] } };
}

/**
 * Stopwatch semantics: off -> on inserts the first frame at the playhead using
 * the current sample; on -> off drops every frame and bakes the current sample
 * into the static fields.
 */
export function togglePropertyAnimation(
  layer: Layer,
  property: AnimatableProperty,
  pageTime: number,
): Partial<Layer> {
  if (!hasPropertyAnimation(layer, property)) {
    const at = clampPropertyPageTime(layer, property, pageTime);
    const sample = sampleLayerEffects(layer, at);
    const localAt = propertyLocalTime(layer, property, at);
    if (property === 'opacity') {
      return { opacity: writeOpacityKeyframe(layer, localAt, sample.opacity) };
    }
    return { motion: writeMotionKeyframe(layer, property, localAt, sample) };
  }

  const at = clampPropertyPageTime(layer, property, pageTime);
  const sample = sampleLayerEffects(layer, at);
  if (property === 'position') {
    const motion = layer.motion ?? defaultMotion();
    return {
      x: layer.x + sample.x,
      y: layer.y + sample.y,
      motion: { ...motion, translate: [] },
    };
  }
  if (property === 'scale') {
    const motion = layer.motion ?? defaultMotion();
    return {
      motion: {
        ...motion,
        scale: [],
        staticScale: sample.scaleX,
        staticScaleY: sample.scaleY,
      },
    };
  }
  if (property === 'rotation') {
    const motion = layer.motion ?? defaultMotion();
    return { motion: { ...motion, rotation: [], staticAngle: sample.angle } };
  }
  const opacity = layer.opacity ?? { value: 1 };
  return { opacity: { ...opacity, value: sample.opacity, keyframes: [] } };
}

/**
 * Applies a panel/canvas value. Static rows write static fields; animated rows
 * upsert a keyframe at the playhead and extend the motion window when needed.
 */
export function setPropertyValueAt(
  layer: Layer,
  property: AnimatableProperty,
  value: PropertyValue,
  pageTime: number,
): Partial<Layer> {
  if (property === 'position') {
    if (typeof value !== 'object' || !('y' in value)) return {};
    const x = finiteNumber(value.x);
    const y = finiteNumber(value.y ?? 0);
    if (!hasPropertyAnimation(layer, property)) return { x, y };
    const localAt = propertyLocalTime(layer, property, pageTime);
    const motion = motionWithDuration(layer, localAt);
    return {
      motion: {
        ...motion,
        enabled: true,
        translate: upsertKeyframe(motion.translate, localAt, (at, existing) => ({
          ...existing,
          at,
          x: x - layer.x,
          y: y - layer.y,
        })),
      },
    };
  }

  if (property === 'scale') {
    if (typeof value !== 'object') return {};
    const width = clamp(finiteNumber(value.x, 1), SCALE_MIN, SCALE_MAX);
    const requestedHeight =
      value.y === undefined ? undefined : clamp(finiteNumber(value.y, width), SCALE_MIN, SCALE_MAX);
    if (!hasPropertyAnimation(layer, property)) {
      const motion = layer.motion ?? defaultMotion();
      return {
        motion: {
          ...motion,
          staticScale: width,
          ...(requestedHeight === undefined ? {} : { staticScaleY: requestedHeight }),
        },
      };
    }
    const localAt = propertyLocalTime(layer, property, pageTime);
    const motion = motionWithDuration(layer, localAt);
    const nonUniform = motion.uniformScale === false;
    return {
      motion: {
        ...motion,
        enabled: true,
        scale: upsertKeyframe(motion.scale, localAt, (at, existing) => ({
          ...existing,
          at,
          value: width,
          ...(nonUniform ? { valueY: requestedHeight ?? existing?.valueY ?? width } : {}),
        })),
      },
    };
  }

  if (property === 'rotation') {
    if (typeof value !== 'number') return {};
    const angle = clamp(finiteNumber(value), -ANGLE_LIMIT, ANGLE_LIMIT);
    if (!hasPropertyAnimation(layer, property)) {
      const motion = layer.motion ?? defaultMotion();
      return { motion: { ...motion, staticAngle: angle } };
    }
    const localAt = propertyLocalTime(layer, property, pageTime);
    const motion = motionWithDuration(layer, localAt);
    return {
      motion: {
        ...motion,
        enabled: true,
        rotation: upsertKeyframe(motion.rotation, localAt, (at, existing) => ({
          ...existing,
          at,
          angle,
        })),
      },
    };
  }

  if (typeof value !== 'number') return {};
  const opacityValue = clamp(finiteNumber(value, 1), 0, 1);
  if (!hasPropertyAnimation(layer, property)) {
    const opacity = layer.opacity ?? { value: 1 };
    return { opacity: { ...opacity, value: opacityValue } };
  }
  const localAt = propertyLocalTime(layer, property, pageTime);
  return { opacity: writeOpacityKeyframe(layer, localAt, opacityValue) };
}

/** Toggles one keyframe at the playhead; missing animation starts it first. */
export function toggleKeyframeAt(
  layer: Layer,
  property: AnimatableProperty,
  pageTime: number,
): Partial<Layer> {
  const at = clampPropertyPageTime(layer, property, pageTime);
  if (!hasPropertyAnimation(layer, property)) return togglePropertyAnimation(layer, property, at);
  const target = toMilliseconds(at);
  const keys = propertyKeyframes(layer, property);
  const existing = keys.find(
    (key) => toMilliseconds(propertyKeyframePageTime(layer, property, key.at)) === target,
  );
  if (existing) return removeKeyframes(layer, property, new Set([target]));
  const sample = sampleLayerEffects(layer, at);
  const localAt = propertyLocalTime(layer, property, at);
  if (property === 'opacity')
    return { opacity: writeOpacityKeyframe(layer, localAt, sample.opacity) };
  return { motion: writeMotionKeyframe(layer, property, localAt, sample) };
}

/** Nearest keyframe strictly before/after the playhead, in page seconds. */
export function findAdjacentKeyframe(
  layer: Layer,
  property: AnimatableProperty,
  pageTime: number,
  direction: 'prev' | 'next',
): number | null {
  const target = toMilliseconds(finiteNumber(pageTime));
  let found: number | null = null;
  for (const key of propertyKeyframes(layer, property)) {
    const pageAt = propertyKeyframePageTime(layer, property, key.at);
    const milliseconds = toMilliseconds(pageAt);
    if (direction === 'prev' && milliseconds < target) {
      if (found === null || pageAt > found) found = pageAt;
    } else if (direction === 'next' && milliseconds > target) {
      if (found === null || pageAt < found) found = pageAt;
    }
  }
  return found;
}

function selectedMilliseconds(
  layer: Layer,
  property: AnimatableProperty,
  items: readonly KeyframeSelectionItem[],
): Set<number> {
  const selected = new Set<number>();
  for (const item of items) {
    if (item.property !== property) continue;
    const { minimum, maximum } = propertyPageRange(layer, property);
    const pageAt = clamp(finiteNumber(item.at, minimum), minimum, maximum);
    selected.add(toMilliseconds(pageAt));
  }
  return selected;
}

/**
 * Moves every selected keyframe by the same delta. Per-track bounds are
 * enforced; a dragged frame replaces any existing frame on the same millisecond.
 */
export function moveKeyframes(
  layer: Layer,
  items: readonly KeyframeSelectionItem[],
  deltaSeconds: number,
): Partial<Layer> {
  if (items.length === 0) return {};
  const delta = finiteNumber(deltaSeconds);
  const touched = new Set<AnimatableProperty>();
  let nextMotion: Motion | null = null;
  let nextOpacity: OpacityEffect | null = null;
  let latestLocal = 0;

  for (const property of ['position', 'scale', 'rotation', 'opacity'] as const) {
    const selected = selectedMilliseconds(layer, property, items);
    if (selected.size === 0) continue;
    const keys = propertyKeyframes(layer, property);
    const moving = keys.filter((key) =>
      selected.has(toMilliseconds(propertyKeyframePageTime(layer, property, key.at))),
    );
    if (moving.length === 0) continue;
    touched.add(property);
    const maximumLocal =
      layer.duration === null
        ? PAGE_TIME_LIMIT - layer.appearAt - propertyDelay(layer, property)
        : layer.duration;
    const kept = new Map<number, AnyKeyframe>();
    for (const key of keys) {
      const pageAt = propertyKeyframePageTime(layer, property, key.at);
      if (!selected.has(toMilliseconds(pageAt))) {
        kept.set(toMilliseconds(key.at), { ...key });
      }
    }
    for (const key of moving) {
      const at = roundMilliseconds(
        clamp(finiteNumber(key.at + delta), 0, Math.max(0, maximumLocal)),
      );
      latestLocal = Math.max(latestLocal, at);
      kept.set(toMilliseconds(at), {
        ...key,
        at,
      } as AnyKeyframe);
    }
    const sorted = [...kept.values()].sort((left, right) => left.at - right.at);
    if (property === 'opacity') {
      nextOpacity = {
        ...(layer.opacity ?? { value: 1 }),
        keyframes: sorted as OpacityKeyframe[],
      };
    } else {
      const base: Motion = nextMotion ?? motionWithDuration(layer, latestLocal);
      const updated: Motion = { ...base, duration: Math.max(base.duration, latestLocal) };
      if (property === 'position') updated.translate = sorted as TranslationKeyframe[];
      else if (property === 'scale') updated.scale = sorted as ScaleKeyframe[];
      else updated.rotation = sorted as RotationKeyframe[];
      nextMotion = updated;
    }
  }

  if (touched.size === 0) return {};
  const patch: Partial<Layer> = {};
  if (nextMotion) patch.motion = nextMotion;
  if (nextOpacity) patch.opacity = nextOpacity;
  return patch;
}

/** Applies one easing preset to every selected keyframe. */
export function setKeyframesEasing(
  layer: Layer,
  items: readonly KeyframeSelectionItem[],
  easing: KeyframeEasing,
): Partial<Layer> {
  if (items.length === 0) return {};
  let motion = layer.motion;
  let opacity = layer.opacity;
  let motionChanged = false;
  let opacityChanged = false;
  for (const property of ['position', 'scale', 'rotation', 'opacity'] as const) {
    const selected = selectedMilliseconds(layer, property, items);
    if (selected.size === 0) continue;
    const keys = propertyKeyframes(layer, property);
    let trackChanged = false;
    const updated = keys.map((key) => {
      const pageAt = propertyKeyframePageTime(layer, property, key.at);
      if (!selected.has(toMilliseconds(pageAt))) return { ...key };
      trackChanged = true;
      return { ...key, easing };
    });
    if (!trackChanged) continue;
    if (property === 'opacity') {
      opacity = { ...(opacity ?? { value: 1 }), keyframes: updated as OpacityKeyframe[] };
      opacityChanged = true;
    } else {
      const base = motion ?? defaultMotion();
      motion =
        property === 'position'
          ? { ...base, translate: updated as TranslationKeyframe[] }
          : property === 'scale'
            ? { ...base, scale: updated as ScaleKeyframe[] }
            : { ...base, rotation: updated as RotationKeyframe[] };
      motionChanged = true;
    }
  }
  if (!motionChanged && !opacityChanged) return {};
  const patch: Partial<Layer> = {};
  if (motionChanged && motion) patch.motion = motion;
  if (opacityChanged && opacity) patch.opacity = opacity;
  return patch;
}

/** Deletes every selected keyframe in one patch. */
export function deleteKeyframes(
  layer: Layer,
  items: readonly KeyframeSelectionItem[],
): Partial<Layer> {
  if (items.length === 0) return {};
  let motion = layer.motion;
  let opacity = layer.opacity;
  let motionChanged = false;
  let opacityChanged = false;
  for (const property of ['position', 'scale', 'rotation', 'opacity'] as const) {
    const selected = selectedMilliseconds(layer, property, items);
    if (selected.size === 0) continue;
    if (property === 'opacity') {
      const keys = opacity?.keyframes ?? [];
      const kept = keys.filter(
        (key) => !selected.has(toMilliseconds(propertyKeyframePageTime(layer, property, key.at))),
      );
      if (kept.length === keys.length) continue;
      opacity = { ...(opacity ?? { value: 1 }), keyframes: kept.map((key) => ({ ...key })) };
      opacityChanged = true;
      continue;
    }
    const base = motion ?? defaultMotion();
    const keys = propertyKeyframes(layer, property);
    const kept = keys.filter(
      (key) => !selected.has(toMilliseconds(propertyKeyframePageTime(layer, property, key.at))),
    );
    if (kept.length === keys.length) continue;
    motion =
      property === 'position'
        ? { ...base, translate: kept.map((key) => ({ ...key })) as TranslationKeyframe[] }
        : property === 'rotation'
          ? { ...base, rotation: kept.map((key) => ({ ...key })) as RotationKeyframe[] }
          : { ...base, scale: kept.map((key) => ({ ...key })) as ScaleKeyframe[] };
    motionChanged = true;
  }
  const patch: Partial<Layer> = {};
  if (motionChanged && motion) patch.motion = motion;
  if (opacityChanged && opacity) patch.opacity = opacity;
  return patch;
}

/** Resets one property row (or the pivot/crop/fade subgroup) to its defaults. */
export function resetEffectProperty(
  layer: Layer,
  property: AnimatableProperty | 'pivot' | 'crop' | 'fade',
): Partial<Layer> {
  if (property === 'position') {
    if (!layer.motion) return {};
    return { motion: { ...layer.motion, translate: [] } };
  }
  if (property === 'scale') {
    const motion = layer.motion ?? defaultMotion();
    return {
      motion: { ...motion, scale: [], staticScale: 1, staticScaleY: 1, uniformScale: true },
    };
  }
  if (property === 'rotation') {
    const motion = layer.motion ?? defaultMotion();
    return { motion: { ...motion, rotation: [], staticAngle: 0 } };
  }
  if (property === 'pivot') return { pivot: { x: 0.5, y: 0.5 } };
  if (property === 'crop') {
    return {
      crop: {
        enabled: layer.crop?.enabled ?? true,
        x: 0,
        y: 0,
        width: 1,
        height: 1,
      },
    };
  }
  if (property === 'fade') return { effect: { ...layer.effect, duration: 0.5 } };
  const opacity = layer.opacity ?? { value: 1 };
  return { opacity: { ...opacity, value: 1, keyframes: [] } };
}

/** Resets a whole effect group in one patch. */
export function resetEffectGroup(layer: Layer, group: EffectGroupId): Partial<Layer> {
  if (group === 'motion') {
    if (!layer.motion) return {};
    return {
      motion: {
        ...layer.motion,
        rotation: [],
        translate: [],
        scale: [],
        staticScale: 1,
        staticScaleY: 1,
        staticAngle: 0,
        uniformScale: true,
      },
    };
  }
  if (group === 'opacity') return resetEffectProperty(layer, 'opacity');
  if (group === 'crop') return resetEffectProperty(layer, 'crop');
  return resetEffectProperty(layer, 'fade');
}

/**
 * Converts a legacy `motion.delay > 0` window into page-relative keyframes.
 * Pre-delay identity is preserved with a steady frame just before the delay.
 */
export function normalizeLegacyMotionDelay(layer: Layer): Partial<Layer> {
  const motion = layer.motion;
  if (!motion || !(motion.delay > 0)) return {};
  const delay = motion.delay;

  const shiftTrack = <K extends { at: number }>(
    keys: readonly K[],
    identity: K,
    isIdentity: (key: K) => boolean,
  ): K[] => {
    if (keys.length === 0) return [];
    const shifted = keys.map((key) => ({
      ...key,
      at: roundMilliseconds(Math.min(PAGE_TIME_LIMIT, key.at + delay)),
    }));
    const needsSteadyFrame =
      keys[0].at === 0 && !isIdentity(keys[0]) && shifted.length < MAX_KEYFRAMES;
    if (needsSteadyFrame) {
      const steadyAt = roundMilliseconds(Math.max(0, delay - MILLISECOND));
      const collides = shifted.some((key) => sameMillisecond(key.at, steadyAt));
      if (!collides) shifted.push({ ...identity, at: steadyAt });
    }
    shifted.sort((left, right) => left.at - right.at);
    return shifted;
  };

  const rotation = shiftTrack(motion.rotation, { at: 0, angle: 0 }, (key) => key.angle === 0);
  const translate = shiftTrack(
    motion.translate,
    { at: 0, x: 0, y: 0 },
    (key) => key.x === 0 && key.y === 0,
  );
  const scale = shiftTrack(
    motion.scale,
    { at: 0, value: 1 },
    (key) => key.value === 1 && (key.valueY === undefined || key.valueY === 1),
  );
  const latest = Math.max(
    0,
    ...rotation.map((key) => key.at),
    ...translate.map((key) => key.at),
    ...scale.map((key) => key.at),
  );
  const duration = roundMilliseconds(
    Math.min(PAGE_TIME_LIMIT, Math.max(0.1, motion.duration + delay, latest)),
  );
  return {
    motion: {
      ...motion,
      delay: 0,
      duration,
      rotation,
      translate,
      scale,
    },
  };
}

/** Deduplicated ascending page times of every enabled effect keyframe. */
export function listLayerKeyframeTimes(layer: Layer): number[] {
  const unique = new Map<number, number>();
  const add = (pageTime: number) => {
    const value = roundMilliseconds(pageTime);
    unique.set(toMilliseconds(value), value);
  };
  const motion = layer.motion;
  if (motion && motion.enabled !== false) {
    for (const track of [motion.rotation, motion.translate, motion.scale]) {
      for (const key of track) add(layer.appearAt + motion.delay + key.at);
    }
  }
  const opacity = layer.opacity;
  if (opacity && opacity.enabled !== false) {
    for (const key of opacity.keyframes ?? []) add(layer.appearAt + key.at);
  }
  return [...unique.values()].sort((left, right) => left - right);
}
