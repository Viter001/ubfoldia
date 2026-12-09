import type {
  CubicBezier,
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
import {
  getLayerAnimation,
  getLayerAnimationWindows,
  identityLayerAnimationDelta,
  isLayerAnimationActive,
  isTextAnimationPreset,
  layerAnimationDelta,
  layerAnimationEasing,
  type LayerAnimationDelta,
  type LayerAnimationPhase,
  type LayerAnimationTextProgress,
} from './layer-animation';
import { MILLISECOND, PAGE_TIME_LIMIT, roundMilliseconds, sameMillisecond } from './timeline-model';
import {
  hasSpatialHandle,
  sampleSpatialSegment,
  spatialCurveFor,
  spatialCurveLength,
  type SpatialPoint,
} from './spatial-motion';

/** Enter/exit overlay deltas, kept separate from the base motion pose. */
export type LayerEnterExitSample = LayerAnimationDelta;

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
  /** Enter/exit overlay; multiplied/added onto the base pose by the renderer. */
  enterExit: LayerEnterExitSample;
};

type AnyKeyframe = RotationKeyframe | TranslationKeyframe | ScaleKeyframe | OpacityKeyframe;
type EasedKeyframe = { at: number; easing?: KeyframeEasing; bezier?: CubicBezier };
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
 * Non-degenerate handle presets that mirror the analytic easings. `linear` keeps
 * both handles at 1/3 and 2/3 so a freshly expanded segment is grabbable right
 * away, and no preset degenerates to a 0/0 tangent. `hold` is a step and has no
 * handle at all.
 */
export const PRESET_BEZIER: Record<Exclude<KeyframeEasing, 'hold' | 'bezier'>, CubicBezier> = {
  linear: [1 / 3, 1 / 3, 2 / 3, 2 / 3],
  'ease-in': [0.67, 0, 0.8, 0.4],
  'ease-out': [0.2, 0.6, 0.33, 1],
  'ease-in-out': [0.42, 0, 0.58, 1],
};

/** Residual the bezier solver must reach, i.e. `|Bx(u) - t| <= 1e-6`. */
const BEZIER_EPSILON = 1e-6;
/** Clamp applied to every evaluated tangent so readouts stay finite. */
const BEZIER_DERIVATIVE_LIMIT = 50;
/** Newton-Raphson steps before falling back to bisection. */
const BEZIER_NEWTON_STEPS = 8;
/** Bisection halvings that always run; more only while the residual is too big. */
const BEZIER_BISECTION_STEPS = 20;
const BEZIER_BISECTION_MAX_STEPS = 64;
const BEZIER_STEP = 0.0001;

function normalizeBezier(bezier: CubicBezier): CubicBezier {
  return [
    clamp(finiteNumber(bezier[0]), 0, 1),
    clamp(finiteNumber(bezier[1]), -2, 3),
    clamp(finiteNumber(bezier[2]), 0, 1),
    clamp(finiteNumber(bezier[3]), -2, 3),
  ];
}

/** One axis of a cubic bezier whose endpoints are pinned to 0 and 1. */
function bezierAxis(u: number, first: number, second: number): number {
  const inverse = 1 - u;
  return 3 * inverse * inverse * u * first + 3 * inverse * u * u * second + u * u * u;
}

/** First derivative of {@link bezierAxis}. */
function bezierAxisSlope(u: number, first: number, second: number): number {
  const inverse = 1 - u;
  return (
    3 * inverse * inverse * first + 6 * inverse * u * (second - first) + 3 * u * u * (1 - second)
  );
}

/**
 * Solves `Bx(u) = progress`. Eight Newton-Raphson steps handle the common case;
 * a tiny or out-of-range slope (and any step that leaves [0, 1]) degrades to
 * bisection, which always runs the documented 20 halvings and keeps going only
 * while the residual is still above 1e-6. Bisection is monotonic because
 * `x1, x2 ∈ [0, 1]`, so `Bx` never decreases.
 */
function solveBezierProgress(bezier: CubicBezier, progress: number): number {
  const x1 = bezier[0];
  const x2 = bezier[2];
  let u = progress;
  for (let step = 0; step < BEZIER_NEWTON_STEPS; step += 1) {
    const error = bezierAxis(u, x1, x2) - progress;
    if (Math.abs(error) <= BEZIER_EPSILON) return clamp(u, 0, 1);
    const slope = bezierAxisSlope(u, x1, x2);
    if (!Number.isFinite(slope) || Math.abs(slope) < BEZIER_EPSILON) break;
    const next = u - error / slope;
    if (!Number.isFinite(next) || next <= 0 || next >= 1) break;
    u = next;
  }
  let low = 0;
  let high = 1;
  u = progress;
  for (let step = 0; step < BEZIER_BISECTION_MAX_STEPS; step += 1) {
    u = (low + high) / 2;
    const error = bezierAxis(u, x1, x2) - progress;
    if (Math.abs(error) <= BEZIER_EPSILON) return u;
    if (error < 0) low = u;
    else high = u;
    if (step + 1 >= BEZIER_BISECTION_STEPS && high - low <= 1e-12) break;
  }
  return u;
}

/**
 * Evaluates the normalized cubic bezier `[x1, y1, x2, y2]` at time `t`.
 * Control points are clamped to the schema ranges; the output may leave [0, 1]
 * when a handle overshoots.
 */
export function evaluateCubicBezier(bezier: CubicBezier, t: number): number {
  const progress = clamp(finiteNumber(t), 0, 1);
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  const points = normalizeBezier(bezier);
  const u = solveBezierProgress(points, progress);
  return bezierAxis(u, points[1], points[3]);
}

/**
 * Normalized progress derivative `dBy/dBx` of a bezier easing. Hand-written
 * control points such as `[0, 0, 1, 1]` would divide by ~0 at the endpoints, so
 * those two positions use the analytic limit instead and never dip to zero.
 */
function bezierProgressDerivative(bezier: CubicBezier, progress: number): number {
  const points = normalizeBezier(bezier);
  const x1 = points[0];
  const y1 = points[1];
  const x2 = points[2];
  const y2 = points[3];
  const u = clamp(solveBezierProgress(points, progress), 0, 1);
  let slope: number;
  if (u <= BEZIER_EPSILON && x1 <= BEZIER_STEP) {
    slope = y1 > BEZIER_STEP ? BEZIER_DERIVATIVE_LIMIT : y2 / Math.max(BEZIER_STEP, x2);
  } else if (1 - u <= BEZIER_EPSILON && 1 - x2 <= BEZIER_STEP) {
    slope =
      1 - y2 > BEZIER_STEP ? BEZIER_DERIVATIVE_LIMIT : (1 - y1) / Math.max(BEZIER_STEP, 1 - x1);
  } else {
    slope = bezierAxisSlope(u, y1, y2) / Math.max(1e-3, bezierAxisSlope(u, x1, x2));
  }
  return clamp(
    Number.isFinite(slope) ? slope : 0,
    -BEZIER_DERIVATIVE_LIMIT,
    BEZIER_DERIVATIVE_LIMIT,
  );
}

/**
 * Five PR easing presets plus the custom `bezier` easing. `t` is clamped to
 * [0, 1]; omitted easing is linear. Hold keeps the previous frame until the next
 * key is reached. The preset formulas are bit-for-bit the first-version ones so
 * existing projects keep sampling identically.
 */
export function evaluateEasing(
  easing: KeyframeEasing | undefined,
  t: number,
  bezier?: CubicBezier,
): number {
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
    case 'bezier':
      // A missing handle set falls back to ease-in-out, matching the design doc.
      return evaluateCubicBezier(bezier ?? PRESET_BEZIER['ease-in-out'], progress);
    default:
      return progress;
  }
}

/**
 * Normalized derivative `dp/dt` of an easing, used by the speed graph. The
 * analytic presets are exact; `bezier` differentiates the solved curve.
 */
export function evaluateEasingDerivative(
  easing: KeyframeEasing | undefined,
  t: number,
  bezier?: CubicBezier,
): number {
  const progress = clamp(finiteNumber(t), 0, 1);
  switch (easing) {
    case 'ease-in':
      return 3 * progress * progress;
    case 'ease-out':
      return 3 * (1 - progress) * (1 - progress);
    case 'ease-in-out':
      return progress < 0.5 ? 12 * progress * progress : 12 * (1 - progress) * (1 - progress);
    case 'hold':
      return 0;
    case 'bezier':
      return bezierProgressDerivative(bezier ?? PRESET_BEZIER['ease-in-out'], progress);
    default:
      return 1;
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
    return mix(read(left), read(right), evaluateEasing(left.easing, progress, left.bezier));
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

/**
 * Samples the translation track in one place. Without a single non-zero spatial
 * handle this is exactly the first-version `sampleKeyframeTrack` + `mixPoint`
 * path, so old projects keep their linear/easing/hold/delay behaviour
 * bit-for-bit. A handled segment evaluates the segment curve at the parameter
 * whose arc length matches the already-eased time fraction, which keeps travel
 * speed even when a handle stretches the curve.
 */
function sampleTranslationTrack(
  keys: readonly TranslationKeyframe[],
  at: number,
): SpatialPoint | undefined {
  if (!keys.some(hasSpatialHandle)) {
    return sampleKeyframeTrack(keys, at, (key) => ({ x: key.x, y: key.y }), mixPoint);
  }
  if (keys.length === 0) return undefined;
  if (at <= keys[0].at) return { x: keys[0].x, y: keys[0].y };
  const last = keys[keys.length - 1];
  if (at >= last.at) return { x: last.x, y: last.y };
  for (let index = 1; index < keys.length; index += 1) {
    const right = keys[index];
    if (at > right.at) continue;
    const left = keys[index - 1];
    const span = right.at - left.at;
    const progress = span > 0 ? (at - left.at) / span : 1;
    const eased = evaluateEasing(left.easing, progress, left.bezier);
    return sampleSpatialSegment(left, right, eased) ?? mixPoint(left, right, eased);
  }
  return { x: last.x, y: last.y };
}

function cropFrameFor(layer: Layer): CropFrame | null {
  const crop = layer.crop;
  if (!crop) return null;
  const width = layer.width / crop.width;
  const height = layer.height / crop.height;
  return { width, height, left: -crop.x * width, top: -crop.y * height };
}

/**
 * Samples one phase of the enter/exit preset in page-local seconds.
 *
 * An unchanged legacy fade keeps its original ramp. When an authored exit
 * shares the clip, both animations use the visible, possibly compressed
 * windows. The exit reverses time so the same curve plays backwards.
 */
export function sampleLayerAnimation(
  layer: Layer,
  phase: LayerAnimationPhase,
  elapsed: number,
  pageDuration?: number,
  stage?: { width: number; height: number },
): LayerAnimationDelta {
  const animation = getLayerAnimation(layer, phase);
  if (!isLayerAnimationActive(animation)) return identityLayerAnimationDelta();
  if (isTextAnimationPreset(animation.preset) && layer.type !== 'text')
    return identityLayerAnimationDelta();
  const legacyFade =
    phase === 'enter' &&
    layer.enterAnimation === undefined &&
    layer.effect.type === 'fade' &&
    layer.effect.enabled !== false;
  const windows = getLayerAnimationWindows(layer, pageDuration);
  if (legacyFade && !windows.exit) {
    const duration = layer.effect.duration > 0 ? layer.effect.duration : 1;
    const alpha = clamp((finiteNumber(elapsed) - layer.appearAt) / duration, 0, 1);
    return { ...identityLayerAnimationDelta(), alpha };
  }
  const window = windows[phase];
  if (!window || window.duration <= 0) return identityLayerAnimationDelta();
  const at = finiteNumber(elapsed, window.start);
  // Outside its own window a phase is a strict identity: an exit that has not
  // started must not claim the textProgress/alpha slot before the enter runs.
  if (phase === 'exit' ? at < window.start : at > window.end) return identityLayerAnimationDelta();
  const progress = clamp((at - window.start) / window.duration, 0, 1);
  // Exit reverses time within the same curve: present = ease(1 - exitProgress).
  const eased = evaluateEasing(
    layerAnimationEasing(animation),
    phase === 'enter' ? progress : 1 - progress,
    animation.bezier,
  );
  return layerAnimationDelta(animation, phase, eased, layer, stage);
}

function combineClipInsets(
  left: [number, number, number, number] | null,
  right: [number, number, number, number] | null,
): [number, number, number, number] | null {
  if (!left) return right;
  if (!right) return left;
  return [
    Math.max(left[0], right[0]),
    Math.max(left[1], right[1]),
    Math.max(left[2], right[2]),
    Math.max(left[3], right[3]),
  ];
}

function composeEnterExit(
  enter: LayerAnimationDelta,
  exit: LayerAnimationDelta,
): LayerEnterExitSample {
  return {
    dx: enter.dx + exit.dx,
    dy: enter.dy + exit.dy,
    scale: clamp(enter.scale * exit.scale, SCALE_MIN, SCALE_MAX),
    angle: clamp(enter.angle + exit.angle, -ANGLE_LIMIT, ANGLE_LIMIT),
    alpha: clamp(enter.alpha * exit.alpha, 0, 1),
    clipInset: combineClipInsets(enter.clipInset, exit.clipInset),
    textProgress: (exit.textProgress ?? enter.textProgress) as LayerAnimationTextProgress | null,
  };
}

/**
 * One-shot sampling used by the editor canvas, the player clock and the effects
 * panel. `elapsed` is the page-local second; `pageDuration` is the real
 * pagePlaybackDuration used to place an open-ended clip's exit animation.
 */
export function sampleLayerEffects(
  layer: Layer,
  elapsed: number,
  pageDuration?: number,
  stage?: { width: number; height: number },
): SampledLayerEffects {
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
      const translation = sampleTranslationTrack(motion.translate, motionLocal);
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

  // The legacy fade is a single source of truth: it only runs while no
  // enterAnimation was ever authored (explicit null counts as authored).
  const fadeEnabled =
    layer.enterAnimation === undefined &&
    layer.effect.type === 'fade' &&
    layer.effect.enabled !== false;
  const cropEnabled = layer.type === 'image' && !!layer.crop && layer.crop.enabled !== false;

  // Overshooting handles may push a sampled value outside its legal domain. The
  // clamp happens once, here, so the canvas, the panel inputs and the curve
  // editor all read the exact same number.
  scaleX = clamp(scaleX, SCALE_MIN, SCALE_MAX);
  scaleY = clamp(scaleY, SCALE_MIN, SCALE_MAX);
  angle = clamp(angle, -ANGLE_LIMIT, ANGLE_LIMIT);
  opacity = clamp(opacity, 0, 1);

  const enter = sampleLayerAnimation(layer, 'enter', elapsed, pageDuration, stage);
  const enterExit = composeEnterExit(
    enter,
    sampleLayerAnimation(layer, 'exit', elapsed, pageDuration, stage),
  );

  return {
    x,
    y,
    scaleX,
    scaleY,
    angle,
    opacity,
    fadeAlpha: fadeEnabled ? enter.alpha : 1,
    // One opacity multiply: the legacy fade is already folded into enterExit.alpha.
    effectiveOpacity: opacity * enterExit.alpha,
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
    enterExit,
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
      if (easing === 'bezier') return { ...key, easing };
      // A preset has no handles; dropping the old control points keeps the JSON
      // clean and prevents a later switch from resurrecting stale geometry.
      const next = { ...key, easing };
      delete next.bezier;
      return next;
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

/** Rounds a handle value to four decimals and normalizes `-0`. */
function roundBezierValue(value: number): number {
  const rounded = Math.round(value * 10_000) / 10_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Clamps handles to the schema ranges and rounds them to four decimals. */
function normalizeBezierHandle(bezier: CubicBezier): CubicBezier {
  return [
    roundBezierValue(clamp(finiteNumber(bezier[0]), 0, 1)),
    roundBezierValue(clamp(finiteNumber(bezier[1]), -2, 3)),
    roundBezierValue(clamp(finiteNumber(bezier[2]), 0, 1)),
    roundBezierValue(clamp(finiteNumber(bezier[3]), -2, 3)),
  ];
}

/** Rebuilds one property track and returns the matching layer patch. */
function patchPropertyTrack(
  layer: Layer,
  property: AnimatableProperty,
  keys: readonly AnyKeyframe[],
): Partial<Layer> {
  if (property === 'opacity') {
    return {
      opacity: { ...(layer.opacity ?? { value: 1 }), keyframes: keys as OpacityKeyframe[] },
    };
  }
  const motion = layer.motion ?? defaultMotion();
  if (property === 'position') {
    return { motion: { ...motion, translate: keys as TranslationKeyframe[] } };
  }
  if (property === 'rotation') {
    return { motion: { ...motion, rotation: keys as RotationKeyframe[] } };
  }
  return { motion: { ...motion, scale: keys as ScaleKeyframe[] } };
}

/**
 * Turns one keyframe into a custom bezier key: `easing: 'bezier'` plus the
 * clamped handle tuple. A time with no keyframe answers with an empty patch.
 */
export function setKeyframeBezier(
  layer: Layer,
  property: AnimatableProperty,
  pageAt: number,
  bezier: CubicBezier,
): Partial<Layer> {
  const target = toMilliseconds(clampPropertyPageTime(layer, property, pageAt));
  const next = normalizeBezierHandle(bezier);
  let changed = false;
  const updated = propertyKeyframes(layer, property).map((key) => {
    if (toMilliseconds(propertyKeyframePageTime(layer, property, key.at)) !== target) {
      return { ...key };
    }
    changed = true;
    return { ...key, easing: 'bezier' as KeyframeEasing, bezier: next };
  });
  if (!changed) return {};
  return patchPropertyTrack(layer, property, updated);
}

/**
 * Moves one keyframe in time and rewrites its primary value in a single patch —
 * the numeric graph's drag commit. `position` frames only move: their stored
 * offset stays because the absolute coordinate belongs to the layer.
 */
export function setKeyframeValueAndTime(
  layer: Layer,
  property: AnimatableProperty,
  oldPageAt: number,
  nextPageAt: number,
  nextValue: number,
): Partial<Layer> {
  const keys = propertyKeyframes(layer, property);
  const target = toMilliseconds(clampPropertyPageTime(layer, property, oldPageAt));
  const index = keys.findIndex(
    (key) => toMilliseconds(propertyKeyframePageTime(layer, property, key.at)) === target,
  );
  if (index < 0) return {};

  const { minimum, maximum } = propertyPageRange(layer, property);
  const previous = index > 0 ? propertyKeyframePageTime(layer, property, keys[index - 1].at) : null;
  const upcoming =
    index + 1 < keys.length ? propertyKeyframePageTime(layer, property, keys[index + 1].at) : null;
  const low = Math.max(minimum, previous === null ? minimum : previous + MILLISECOND);
  const high = Math.min(maximum, upcoming === null ? maximum : upcoming - MILLISECOND);
  // Neighbours one millisecond apart leave no free slot; keep the frame in place
  // rather than swallowing a neighbouring key.
  const pageAt =
    low > high
      ? propertyKeyframePageTime(layer, property, keys[index].at)
      : roundMilliseconds(clamp(finiteNumber(nextPageAt, minimum), low, high));
  const localAt = propertyLocalTime(layer, property, pageAt);

  const moved = { ...keys[index], at: localAt } as AnyKeyframe;
  if (property === 'scale') {
    const percent = clamp(finiteNumber(nextValue, 1), SCALE_MIN * 100, SCALE_MAX * 100);
    (moved as ScaleKeyframe).value = roundPercent(percent / 100);
  } else if (property === 'rotation') {
    (moved as RotationKeyframe).angle = roundPercent(
      clamp(finiteNumber(nextValue), -ANGLE_LIMIT, ANGLE_LIMIT),
    );
  } else if (property === 'opacity') {
    (moved as OpacityKeyframe).value = roundPercent(clamp(finiteNumber(nextValue) / 100, 0, 1));
  }

  const kept = new Map<number, AnyKeyframe>();
  for (let position = 0; position < keys.length; position += 1) {
    if (position !== index) kept.set(toMilliseconds(keys[position].at), { ...keys[position] });
  }
  kept.set(toMilliseconds(localAt), moved);
  const sorted = [...kept.values()].sort((left, right) => left.at - right.at);

  if (property === 'opacity') {
    return {
      opacity: { ...(layer.opacity ?? { value: 1 }), keyframes: sorted as OpacityKeyframe[] },
    };
  }
  // Graph drags may push a frame past the current motion window; extend it.
  const motion: Motion = { ...motionWithDuration(layer, localAt) };
  if (property === 'position') motion.translate = sorted as TranslationKeyframe[];
  else if (property === 'rotation') motion.rotation = sorted as RotationKeyframe[];
  else motion.scale = sorted as ScaleKeyframe[];
  return { motion };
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

/** Curve editor graph modes: absolute values or PR-style speeds. */
export type CurveGraphMode = 'value' | 'speed';
/** One sampled point along a property segment. */
export type PropertyCurvePoint = { pageAt: number; value: number; secondaryValue?: number };
/**
 * One `[k_i, k_i+1]` segment. Segments are stored separately so a speed jump at
 * a keyframe never draws a fake diagonal line between two graph curves.
 */
export type PropertyCurveSegment = {
  index: number;
  startPageAt: number;
  endPageAt: number;
  easing: KeyframeEasing;
  /** `null` for `hold`; otherwise the stored pair or its `PRESET_BEZIER` baseline. */
  bezier: CubicBezier | null;
  /** `|ΔV| / Δt` of the segment, used by the speed graph and handle math. */
  averageSpeed: number;
  startSpeed: number;
  endSpeed: number;
  points: PropertyCurvePoint[];
};
/** One keyframe node; speed mode parks every node on the bottom axis. */
export type PropertyCurveNode = {
  index: number;
  pageAt: number;
  localAt: number;
  value: number;
  secondaryValue?: number;
  easing: KeyframeEasing;
  bezier?: CubicBezier;
};
/** Everything the curve editor needs for one property row. */
export type PropertyCurveData = {
  property: AnimatableProperty;
  mode: CurveGraphMode;
  unit: string;
  minY: number;
  maxY: number;
  nodes: PropertyCurveNode[];
  segments: PropertyCurveSegment[];
};
/** Live readout shown in the curve editor's left column. */
export type PropertyReadout = { value: number; secondaryValue?: number; unit: string };

type CurveChannelValues = { primary: number; secondary?: number };

/**
 * Display values of one keyframe: absolute canvas pixels for `position`, percent
 * for `scale`/`opacity` and degrees for `rotation`, matching the panel inputs.
 */
function curveChannelValues(
  layer: Layer,
  property: AnimatableProperty,
  key: AnyKeyframe,
): CurveChannelValues {
  if (property === 'position') {
    const translation = key as TranslationKeyframe;
    return { primary: layer.x + translation.x, secondary: layer.y + translation.y };
  }
  if (property === 'scale') {
    const scale = key as ScaleKeyframe;
    const primary = scale.value * 100;
    if (layer.motion?.uniformScale !== false) return { primary };
    return { primary, secondary: (scale.valueY ?? scale.value) * 100 };
  }
  if (property === 'rotation') return { primary: (key as RotationKeyframe).angle };
  return { primary: (key as OpacityKeyframe).value * 100 };
}

function clampCurveChannel(property: AnimatableProperty, channel: number): number {
  if (property === 'scale') return clamp(channel, SCALE_MIN * 100, SCALE_MAX * 100);
  if (property === 'rotation') return clamp(channel, -ANGLE_LIMIT, ANGLE_LIMIT);
  if (property === 'opacity') return clamp(channel, 0, 100);
  return channel;
}

function curveUnit(property: AnimatableProperty, mode: CurveGraphMode): string {
  const base = property === 'position' ? 'px' : property === 'rotation' ? '°' : '%';
  return mode === 'speed' ? `${base}/s` : base;
}

/** Distance travelled by one segment in display units (px, % or °). */
function curveSegmentDistance(
  property: AnimatableProperty,
  deltaPrimary: number,
  deltaSecondary: number | null,
): number {
  if (property === 'position') return Math.hypot(deltaPrimary, deltaSecondary ?? 0);
  if (property === 'scale' && deltaSecondary !== null) {
    return Math.hypot(deltaPrimary, deltaSecondary);
  }
  return Math.abs(deltaPrimary);
}

/** Handles a segment exposes: `null` for hold, the stored pair, else the preset. */
function curveSegmentBezier(
  easing: KeyframeEasing,
  bezier: CubicBezier | undefined,
): CubicBezier | null {
  if (easing === 'hold') return null;
  if (easing === 'bezier') return bezier ?? PRESET_BEZIER['ease-in-out'];
  return PRESET_BEZIER[easing];
}

function curveNodeReadout(
  layer: Layer,
  property: AnimatableProperty,
  key: AnyKeyframe,
  mode: CurveGraphMode,
  unit: string,
): PropertyReadout {
  const readout: PropertyReadout = { value: 0, unit };
  if (mode === 'speed') return readout;
  const values = curveChannelValues(layer, property, key);
  readout.value = clampCurveChannel(property, values.primary);
  if (values.secondary !== undefined) {
    readout.secondaryValue = clampCurveChannel(property, values.secondary);
  }
  return readout;
}

function curveSegmentReadout(
  layer: Layer,
  property: AnimatableProperty,
  left: AnyKeyframe,
  right: AnyKeyframe,
  localAt: number,
  mode: CurveGraphMode,
  unit: string,
): PropertyReadout {
  const from = curveChannelValues(layer, property, left);
  const to = curveChannelValues(layer, property, right);
  const easing = left.easing ?? 'linear';
  const bezier = curveSegmentBezier(easing, left.bezier);
  const span = Math.max(0, right.at - left.at);
  const progress = span > 0 ? clamp((localAt - left.at) / span, 0, 1) : 1;
  const eased = evaluateEasing(easing, progress, bezier ?? undefined);
  const deltaPrimary = to.primary - from.primary;
  const rawPrimary = from.primary + deltaPrimary * eased;
  const spatialCurve =
    property === 'position'
      ? spatialCurveFor(left as TranslationKeyframe, right as TranslationKeyframe)
      : null;
  const readout: PropertyReadout = { value: 0, unit };
  if (mode === 'speed') {
    const deltaSecondary =
      from.secondary === undefined || to.secondary === undefined
        ? null
        : to.secondary - from.secondary;
    const distance = spatialCurve
      ? spatialCurveLength(spatialCurve)
      : curveSegmentDistance(property, deltaPrimary, deltaSecondary);
    const derivative = Math.abs(evaluateEasingDerivative(easing, progress, bezier ?? undefined));
    let speed = span > 0 ? (Math.abs(distance) / span) * derivative : 0;
    // An overshooting opacity curve sits on a clamped plateau there: no motion.
    if (property === 'opacity' && (rawPrimary < 0 || rawPrimary > 100)) speed = 0;
    readout.value = speed;
    return readout;
  }
  if (spatialCurve) {
    const pt = sampleSpatialSegment(
      left as TranslationKeyframe,
      right as TranslationKeyframe,
      eased,
    );
    if (pt) {
      readout.value = layer.x + pt.x;
      readout.secondaryValue = layer.y + pt.y;
      return readout;
    }
  }
  readout.value = clampCurveChannel(property, rawPrimary);
  if (from.secondary !== undefined && to.secondary !== undefined) {
    readout.secondaryValue = clampCurveChannel(
      property,
      from.secondary + (to.secondary - from.secondary) * eased,
    );
  }
  return readout;
}

/** Readout when a row has no animation at all: the static canvas value. */
function staticPropertyReadout(
  layer: Layer,
  property: AnimatableProperty,
  sample: SampledLayerEffects,
  mode: CurveGraphMode,
  unit: string,
): PropertyReadout {
  if (mode === 'speed') return { value: 0, unit };
  if (property === 'position') {
    return { value: layer.x + sample.x, secondaryValue: layer.y + sample.y, unit };
  }
  if (property === 'scale') {
    const readout: PropertyReadout = { value: sample.scaleX * 100, unit };
    if (layer.motion?.uniformScale === false) readout.secondaryValue = sample.scaleY * 100;
    return readout;
  }
  if (property === 'rotation') return { value: sample.angle, unit };
  return { value: sample.opacity * 100, unit };
}

/**
 * Samples one property row for the curve editor. `value` mode reports the
 * clamped absolute value in panel units; `speed` mode reports the instantaneous
 * `|ΔV| / Δt * |dp/dt|` in units per second and parks every node on the bottom
 * axis, exactly like Premiere's speed graph.
 */
export function samplePropertyCurve(
  layer: Layer,
  property: AnimatableProperty,
  mode: CurveGraphMode,
  samplesPerSegment = 24,
): PropertyCurveData {
  const keys = propertyKeyframes(layer, property);
  const steps = Math.max(1, Math.round(finiteNumber(samplesPerSegment, 24)));
  const nodes: PropertyCurveNode[] = keys.map((key, index) => {
    const values = curveChannelValues(layer, property, key);
    const node: PropertyCurveNode = {
      index,
      pageAt: propertyKeyframePageTime(layer, property, key.at),
      localAt: key.at,
      value: mode === 'speed' ? 0 : clampCurveChannel(property, values.primary),
      easing: key.easing ?? 'linear',
    };
    if (mode === 'value' && values.secondary !== undefined) {
      node.secondaryValue = clampCurveChannel(property, values.secondary);
    }
    if (key.bezier) node.bezier = [...key.bezier] as CubicBezier;
    return node;
  });

  const segments: PropertyCurveSegment[] = [];
  for (let index = 0; index + 1 < keys.length; index += 1) {
    const left = keys[index];
    const right = keys[index + 1];
    const easing = left.easing ?? 'linear';
    const bezier = curveSegmentBezier(easing, left.bezier);
    const from = curveChannelValues(layer, property, left);
    const to = curveChannelValues(layer, property, right);
    const deltaPrimary = to.primary - from.primary;
    const deltaSecondary =
      from.secondary === undefined || to.secondary === undefined
        ? null
        : to.secondary - from.secondary;
    const spatialCurve =
      property === 'position'
        ? spatialCurveFor(left as TranslationKeyframe, right as TranslationKeyframe)
        : null;
    const span = Math.max(0, right.at - left.at);
    const segmentDistance = spatialCurve
      ? spatialCurveLength(spatialCurve)
      : Math.abs(curveSegmentDistance(property, deltaPrimary, deltaSecondary));
    const averageSpeed = span > 0 ? segmentDistance / span : 0;
    const startPageAt = propertyKeyframePageTime(layer, property, left.at);
    const endPageAt = propertyKeyframePageTime(layer, property, right.at);
    let startSpeed = 0;
    let endSpeed = 0;
    const points: PropertyCurvePoint[] = [];
    for (let step = 0; step <= steps; step += 1) {
      const progress = step / steps;
      const eased = evaluateEasing(easing, progress, bezier ?? undefined);
      const derivative = Math.abs(evaluateEasingDerivative(easing, progress, bezier ?? undefined));
      const spatialPoint = spatialCurve
        ? sampleSpatialSegment(left as TranslationKeyframe, right as TranslationKeyframe, eased)
        : null;
      const rawPrimary = spatialPoint
        ? layer.x + spatialPoint.x
        : from.primary + deltaPrimary * eased;
      let speed = averageSpeed * derivative;
      if (property === 'opacity' && (rawPrimary < 0 || rawPrimary > 100)) speed = 0;
      if (step === 0) startSpeed = speed;
      if (step === steps) endSpeed = speed;
      const point: PropertyCurvePoint = {
        pageAt: roundMilliseconds(startPageAt + (endPageAt - startPageAt) * progress),
        value: mode === 'speed' ? speed : clampCurveChannel(property, rawPrimary),
      };
      if (mode === 'value' && deltaSecondary !== null) {
        point.secondaryValue = clampCurveChannel(
          property,
          spatialPoint ? layer.y + spatialPoint.y : (from.secondary ?? 0) + deltaSecondary * eased,
        );
      }
      points.push(point);
    }
    segments.push({
      index,
      startPageAt,
      endPageAt,
      easing,
      bezier: bezier === null ? null : ([...bezier] as CubicBezier),
      averageSpeed,
      startSpeed,
      endSpeed,
      points,
    });
  }

  let minY = 0;
  let maxY = 100;
  if (mode === 'speed') {
    let peak = 0;
    for (const segment of segments) {
      peak = Math.max(peak, segment.startSpeed, segment.endSpeed);
      for (const point of segment.points) peak = Math.max(peak, point.value);
    }
    // Always keep a 100 unit floor so a fully static row still has a readable axis.
    maxY = Math.max(100, peak * 1.15);
  } else {
    let dataMin = Number.POSITIVE_INFINITY;
    let dataMax = Number.NEGATIVE_INFINITY;
    const consider = (value: number) => {
      if (!Number.isFinite(value)) return;
      dataMin = Math.min(dataMin, value);
      dataMax = Math.max(dataMax, value);
    };
    for (const node of nodes) {
      consider(node.value);
      if (node.secondaryValue !== undefined) consider(node.secondaryValue);
    }
    for (const segment of segments) {
      for (const point of segment.points) {
        consider(point.value);
        if (point.secondaryValue !== undefined) consider(point.secondaryValue);
      }
    }
    const overshoot =
      property === 'opacity' &&
      segments.some(
        (segment) =>
          segment.bezier !== null &&
          (segment.bezier[1] < 0 ||
            segment.bezier[1] > 1 ||
            segment.bezier[3] < 0 ||
            segment.bezier[3] > 1),
      );
    if (property === 'opacity' && !overshoot) {
      // Percent opacity keeps the familiar 0..100 ruler unless a handle overshoots.
      minY = 0;
      maxY = 100;
    } else {
      if (!Number.isFinite(dataMin) || !Number.isFinite(dataMax)) {
        dataMin = 0;
        dataMax = 0;
      }
      if (property === 'opacity') {
        dataMin = Math.min(0, dataMin);
        dataMax = Math.max(100, dataMax);
      }
      if (dataMax - dataMin <= 1e-9) {
        // A flat row expands around its value instead of collapsing to a line.
        const span =
          property === 'position'
            ? 100
            : property === 'scale'
              ? 25
              : property === 'rotation'
                ? 45
                : 0;
        if (span > 0) {
          minY = dataMin - span;
          maxY = dataMax + span;
        }
      } else {
        const padding = (dataMax - dataMin) * 0.12;
        minY = dataMin - padding;
        maxY = dataMax + padding;
      }
    }
  }

  return { property, mode, unit: curveUnit(property, mode), minY, maxY, nodes, segments };
}

/**
 * Instantaneous readout at the playhead, sharing the curve's clamping so the
 * left column, the graph and the panel inputs never disagree.
 */
export function samplePropertyReadoutAt(
  layer: Layer,
  property: AnimatableProperty,
  pageTime: number,
  mode: CurveGraphMode,
): PropertyReadout {
  const unit = curveUnit(property, mode);
  const pageAt = clampPropertyPageTime(layer, property, pageTime);
  const keys = propertyKeyframes(layer, property);
  if (!propertyEnabled(layer, property) || keys.length === 0) {
    return staticPropertyReadout(layer, property, sampleLayerEffects(layer, pageAt), mode, unit);
  }
  const localAt = propertyLocalTime(layer, property, pageAt);
  const first = keys[0];
  const last = keys[keys.length - 1];
  // Outside the track the value is held, so both modes read the edge frame.
  if (localAt < first.at) return curveNodeReadout(layer, property, first, mode, unit);
  if (localAt >= last.at) return curveNodeReadout(layer, property, last, mode, unit);
  for (let index = 0; index + 1 < keys.length; index += 1) {
    const left = keys[index];
    const right = keys[index + 1];
    if (localAt < right.at) {
      return curveSegmentReadout(layer, property, left, right, localAt, mode, unit);
    }
  }
  return curveNodeReadout(layer, property, last, mode, unit);
}
