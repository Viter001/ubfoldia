import type { Layer, Motion, SpatialHandle, TranslationKeyframe } from './project';
import { MILLISECOND, PAGE_TIME_LIMIT, roundMilliseconds } from './timeline-model';
import {
  sampleSpatialCubic,
  spatialCurveFor,
  spatialCurveLength,
  spatialFractionAtParameter,
  splitSpatialCurve,
  type SpatialPoint,
} from './spatial-motion';

/**
 * Pure editing helpers for the pen/shape motion paths (text-and-motion §4).
 *
 * Every function takes the current `Layer` plus project-logical page points and
 * returns a complete `Motion` draft (or `null` when nothing may change). The
 * caller writes the draft through the ordinary `layer.patch { motion }` command,
 * so locks, revisions and the undo stack stay in the command layer. The source
 * layer is never mutated; every untouched channel (rotation, scale, static
 * pose, delay, easing) is copied through.
 */
export type MotionPathHandle = SpatialHandle;
export type MotionPathHandleSide = 'in' | 'out';
/** Absolute page point or an already-relative handle offset. */
export type MotionPathHandleTarget = SpatialPoint | SpatialHandle;
export type MotionPathShapeKind = 'ellipse' | 'rectangle' | 'arc';
export type MotionPathBounds = { x: number; y: number; width: number; height: number };
/** Why {@link insertMotionPathPoint} refused a segment. */
export type MotionPathInsertBlocker = 'missing' | 'hold' | 'no-space';

const MAX_TRANSLATE_KEYFRAMES = 64;
const HANDLE_LIMIT = 10000;
const COORDINATE_LIMIT = 20000;
/** Used when the playhead does not follow the last frame. */
const DEFAULT_APPEND_GAP = 0.5;
/** Open-ended clips keep a meaningful existing length, otherwise 3 seconds. */
const DEFAULT_OPEN_TAIL = 3;
/** Standard cubic circle constant: 4 * (sqrt(2) - 1) / 3. */
const KAPPA = (4 * (Math.sqrt(2) - 1)) / 3;

function finite(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

/** Keeps JSON/diff output free of `-0` so equal handles compare equal. */
function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function clampCoordinate(value: number): number {
  return normalizeZero(clamp(finite(value), -COORDINATE_LIMIT, COORDINATE_LIMIT));
}

function clampHandleOffset(handle: SpatialHandle): SpatialHandle {
  return {
    dx: normalizeZero(clamp(finite(handle.dx), -HANDLE_LIMIT, HANDLE_LIMIT)),
    dy: normalizeZero(clamp(finite(handle.dy), -HANDLE_LIMIT, HANDLE_LIMIT)),
  };
}

/** Missing, `null` and zero all mean "no handle / sharp corner". */
function zeroToNull(handle: SpatialHandle | null | undefined): SpatialHandle | null {
  if (!handle) return null;
  const clamped = clampHandleOffset(handle);
  return clamped.dx === 0 && clamped.dy === 0 ? null : clamped;
}

function sameHandle(
  left: SpatialHandle | null | undefined,
  right: SpatialHandle | null | undefined,
): boolean {
  const first = zeroToNull(left) ?? { dx: 0, dy: 0 };
  const second = zeroToNull(right) ?? { dx: 0, dy: 0 };
  return first.dx === second.dx && first.dy === second.dy;
}

function normalizedVector(vector: SpatialPoint): SpatialPoint | null {
  const length = Math.hypot(vector.x, vector.y);
  if (!(length > 0)) return null;
  return { x: vector.x / length, y: vector.y / length };
}

function cloneKeys(keys: readonly TranslationKeyframe[]): TranslationKeyframe[] {
  return keys.map((key) => ({ ...key }));
}

function currentMotion(layer: Layer): Motion {
  return (
    layer.motion ?? {
      delay: 0,
      duration: 0.1,
      rotation: [],
      translate: [],
      scale: [],
    }
  );
}

/** Page origin of the layer's base frame (top-left + pivot offset). */
export function motionPathOrigin(
  layer: Pick<Layer, 'x' | 'y' | 'width' | 'height' | 'pivot'>,
): SpatialPoint {
  const pivot = layer.pivot ?? { x: 0.5, y: 0.5 };
  return {
    x: finite(layer.x) + finite(pivot.x) * finite(layer.width),
    y: finite(layer.y) + finite(pivot.y) * finite(layer.height),
  };
}

/** Absolute page point -> local `motion.translate` offset (schema range clamp). */
export function motionPathPointToLocal(
  layer: Pick<Layer, 'x' | 'y' | 'width' | 'height' | 'pivot'>,
  position: SpatialPoint,
): SpatialPoint {
  const origin = motionPathOrigin(layer);
  return {
    x: clampCoordinate(finite(position.x) - origin.x),
    y: clampCoordinate(finite(position.y) - origin.y),
  };
}

/** Local `motion.translate` offset -> absolute page point. */
export function motionPathPointToPage(
  layer: Pick<Layer, 'x' | 'y' | 'width' | 'height' | 'pivot'>,
  point: SpatialPoint,
): SpatialPoint {
  const origin = motionPathOrigin(layer);
  return { x: origin.x + finite(point.x), y: origin.y + finite(point.y) };
}

/** Largest legal local time for this layer's clip (open tails stop at the page limit). */
function maxLocalTime(layer: Layer): number {
  const delay = finite(layer.motion?.delay);
  const end =
    layer.duration === null || layer.duration === undefined
      ? PAGE_TIME_LIMIT
      : finite(layer.appearAt) + finite(layer.duration);
  return Math.max(0, roundMilliseconds(end - finite(layer.appearAt) - delay));
}

function withTranslate(
  layer: Layer,
  translate: TranslationKeyframe[],
  options: { enable?: boolean; duration?: number } = {},
): Motion {
  const base = currentMotion(layer);
  const lastAt = translate.at(-1)?.at ?? 0;
  const duration = clamp(
    Math.max(base.duration, lastAt, options.duration ?? 0),
    0.1,
    PAGE_TIME_LIMIT,
  );
  const motion: Motion = { ...base, duration, translate };
  if (options.enable) motion.enabled = true;
  return motion;
}

/**
 * Appends one pen point at the playhead's local time (or 0.5s after the last
 * frame). A finite clip clamps to the remaining milliseconds; an open tail
 * stops at `PAGE_TIME_LIMIT`. Returns `null` when the 64-frame cap or the clip
 * end leaves no room, so an existing point is never silently replaced.
 * A drag vector becomes symmetric in/out handles; a plain click stays sharp.
 */
export function appendMotionPathPoint(
  layer: Layer,
  pageTime: number,
  position: SpatialPoint,
  handle?: SpatialHandle,
): Motion | null {
  const keys = layer.motion?.translate ?? [];
  if (keys.length >= MAX_TRANSLATE_KEYFRAMES) return null;
  const delay = finite(layer.motion?.delay);
  const maximum = maxLocalTime(layer);
  const playhead = roundMilliseconds(finite(pageTime) - finite(layer.appearAt) - delay);
  const lastAt = keys.at(-1)?.at ?? null;
  let at: number;
  if (lastAt === null) {
    at = clamp(playhead, 0, maximum);
  } else {
    const nextAt = playhead > lastAt ? playhead : roundMilliseconds(lastAt + DEFAULT_APPEND_GAP);
    at = Math.min(nextAt, maximum);
    if (at <= lastAt) return null;
  }
  const local = motionPathPointToLocal(layer, position);
  const key: TranslationKeyframe = { at: roundMilliseconds(at), x: local.x, y: local.y };
  if (handle) {
    const outHandle = zeroToNull(handle);
    if (outHandle) {
      key.outHandle = outHandle;
      key.inHandle = clampHandleOffset({ dx: -outHandle.dx, dy: -outHandle.dy });
    }
  }
  return withTranslate(layer, [...cloneKeys(keys), key], { enable: true });
}

/** Moves one existing point; its time and relative handles stay untouched. */
export function moveMotionPathPoint(
  layer: Layer,
  index: number,
  position: SpatialPoint,
): Motion | null {
  const keys = layer.motion?.translate;
  if (!keys || !Number.isInteger(index) || index < 0 || index >= keys.length) return null;
  const local = motionPathPointToLocal(layer, position);
  const key = keys[index];
  if (key.x === local.x && key.y === local.y) return null;
  const next = cloneKeys(keys);
  next[index] = { ...next[index], x: local.x, y: local.y };
  return withTranslate(layer, next);
}

function handleVectorFor(
  layer: Layer,
  key: TranslationKeyframe,
  target: MotionPathHandleTarget,
): SpatialHandle {
  if ('dx' in target) {
    return { dx: finite(target.dx), dy: finite(target.dy) };
  }
  const origin = motionPathOrigin(layer);
  return {
    dx: finite(target.x) - (origin.x + key.x),
    dy: finite(target.y) - (origin.y + key.y),
  };
}

/**
 * Updates one tangent handle. By default the opposite side mirrors it (Smooth);
 * `broken` (Alt) keeps the other side exactly as it was. Absolute handle points
 * and relative vectors are both accepted; every component clamps to ±10000.
 */
export function moveMotionPathHandle(
  layer: Layer,
  index: number,
  side: MotionPathHandleSide,
  target: MotionPathHandleTarget,
  broken = false,
): Motion | null {
  const keys = layer.motion?.translate;
  if (!keys || !Number.isInteger(index) || index < 0 || index >= keys.length) return null;
  if (side !== 'in' && side !== 'out') return null;
  const key = keys[index];
  const vector = zeroToNull(handleVectorFor(layer, key, target));
  let nextIn: SpatialHandle | null = key.inHandle ?? null;
  let nextOut: SpatialHandle | null = key.outHandle ?? null;
  if (side === 'in') nextIn = vector;
  else nextOut = vector;
  if (!broken) {
    const mirrored = vector ? clampHandleOffset({ dx: -vector.dx, dy: -vector.dy }) : null;
    if (side === 'in') nextOut = mirrored;
    else nextIn = mirrored;
  }
  if (sameHandle(key.inHandle, nextIn) && sameHandle(key.outHandle, nextOut)) return null;
  const next = cloneKeys(keys);
  next[index] = { ...next[index], inHandle: nextIn, outHandle: nextOut };
  return withTranslate(layer, next);
}

/**
 * Sharp <-> smooth toggle. Smoothing derives one symmetric tangent pair from
 * the neighbouring trend (and falls back to a horizontal tangent for a lone
 * point), so collinear or degenerate paths still produce usable handles.
 */
export function toggleMotionPathPoint(layer: Layer, index: number): Motion | null {
  const keys = layer.motion?.translate;
  if (!keys || !Number.isInteger(index) || index < 0 || index >= keys.length) return null;
  const key = keys[index];
  const next = cloneKeys(keys);
  const smooth = zeroToNull(key.inHandle) !== null || zeroToNull(key.outHandle) !== null;
  if (smooth) {
    next[index] = { ...next[index], inHandle: null, outHandle: null };
    return withTranslate(layer, next);
  }
  const previous = keys[index - 1];
  const following = keys[index + 1];
  let direction =
    previous && following
      ? normalizedVector({ x: following.x - previous.x, y: following.y - previous.y })
      : null;
  if (!direction && following)
    direction = normalizedVector({ x: following.x - key.x, y: following.y - key.y });
  if (!direction && previous)
    direction = normalizedVector({ x: key.x - previous.x, y: key.y - previous.y });
  if (!direction) direction = { x: 1, y: 0 };
  const lengths: number[] = [];
  if (previous) lengths.push(Math.hypot(key.x - previous.x, key.y - previous.y));
  if (following) lengths.push(Math.hypot(following.x - key.x, following.y - key.y));
  const magnitude = lengths.length
    ? clamp(Math.min(...lengths) / 3, 1, HANDLE_LIMIT)
    : Math.min(50, HANDLE_LIMIT);
  const outHandle = clampHandleOffset({ dx: direction.x * magnitude, dy: direction.y * magnitude });
  const sharpOut = zeroToNull(outHandle) ?? { dx: magnitude, dy: 0 };
  next[index] = {
    ...next[index],
    inHandle: clampHandleOffset({ dx: -sharpOut.dx, dy: -sharpOut.dy }),
    outHandle: sharpOut,
  };
  return withTranslate(layer, next);
}

/** Whole-millisecond timestamps at least 1 ms inside both existing keys. */
function insertionWindow(left: TranslationKeyframe, right: TranslationKeyframe) {
  return {
    first: Math.ceil(left.at * 1000 - 1e-8) + 1,
    last: Math.floor(right.at * 1000 + 1e-8) - 1,
  };
}

/**
 * Reports why an insert would be refused without touching the layer:
 * `hold` marks the legacy dashed jump segment (not a traversable path),
 * `no-space` means the track is full or the interval cannot fit an interior frame.
 */
export function motionPathInsertBlocker(
  layer: Layer,
  segmentIndex: number,
): MotionPathInsertBlocker | null {
  const keys = layer.motion?.translate;
  if (
    !keys ||
    !Number.isInteger(segmentIndex) ||
    segmentIndex < 0 ||
    segmentIndex >= keys.length - 1
  )
    return 'missing';
  if (keys[segmentIndex].easing === 'hold') return 'hold';
  if (keys.length >= MAX_TRANSLATE_KEYFRAMES) return 'no-space';
  const { first, last } = insertionWindow(keys[segmentIndex], keys[segmentIndex + 1]);
  return first > last ? 'no-space' : null;
}

/**
 * Inserts a frame inside one segment at the given spatial parameter, using an
 * exact de Casteljau split so the drawn curve does not move. The new time is
 * allocated by the same arc-length ratio (identical to linear timing for
 * straight/linear segments); both neighbouring handles are updated and every
 * other segment stays untouched. A custom time easing stays on the left key and
 * is copied to the new key, so the split never rewrites the endpoints.
 */
export function insertMotionPathPoint(
  layer: Layer,
  segmentIndex: number,
  spatialParameter: number,
): Motion | null {
  if (motionPathInsertBlocker(layer, segmentIndex)) return null;
  const keys = layer.motion!.translate;
  const parameter = clamp(finite(spatialParameter), 0, 1);
  if (parameter <= 0 || parameter >= 1) return null;
  const left = keys[segmentIndex];
  const right = keys[segmentIndex + 1];
  const curve = spatialCurveFor(left, right);
  const next = cloneKeys(keys);
  let splitPoint: SpatialPoint;
  let arcFraction: number;
  let inserted: TranslationKeyframe;
  if (curve) {
    const halves = splitSpatialCurve(curve, parameter);
    splitPoint = halves.left[3];
    const leftOffset = {
      dx: halves.left[1].x - halves.left[0].x,
      dy: halves.left[1].y - halves.left[0].y,
    };
    const rightOffset = {
      dx: halves.right[2].x - halves.right[3].x,
      dy: halves.right[2].y - halves.right[3].y,
    };
    const incoming = {
      dx: halves.left[2].x - splitPoint.x,
      dy: halves.left[2].y - splitPoint.y,
    };
    const outgoing = {
      dx: halves.right[1].x - splitPoint.x,
      dy: halves.right[1].y - splitPoint.y,
    };
    if (
      Math.abs(splitPoint.x) > COORDINATE_LIMIT ||
      Math.abs(splitPoint.y) > COORDINATE_LIMIT ||
      [leftOffset, rightOffset, incoming, outgoing].some(
        ({ dx, dy }) => Math.abs(dx) > HANDLE_LIMIT || Math.abs(dy) > HANDLE_LIMIT,
      )
    )
      return null;
    const leftOut = zeroToNull(leftOffset);
    const rightIn = zeroToNull(rightOffset);
    const insertedIn = zeroToNull(incoming);
    const insertedOut = zeroToNull(outgoing);
    if (leftOut) next[segmentIndex] = { ...next[segmentIndex], outHandle: leftOut };
    else if (next[segmentIndex].outHandle !== undefined)
      next[segmentIndex] = { ...next[segmentIndex], outHandle: null };
    if (rightIn) next[segmentIndex + 1] = { ...next[segmentIndex + 1], inHandle: rightIn };
    else if (next[segmentIndex + 1].inHandle !== undefined)
      next[segmentIndex + 1] = { ...next[segmentIndex + 1], inHandle: null };
    inserted = {
      at: 0,
      x: normalizeZero(splitPoint.x),
      y: normalizeZero(splitPoint.y),
      ...(insertedIn ? { inHandle: insertedIn } : {}),
      ...(insertedOut ? { outHandle: insertedOut } : {}),
    };
    arcFraction = spatialFractionAtParameter(curve, parameter);
  } else {
    splitPoint = {
      x: left.x + (right.x - left.x) * parameter,
      y: left.y + (right.y - left.y) * parameter,
    };
    inserted = { at: 0, x: clampCoordinate(splitPoint.x), y: clampCoordinate(splitPoint.y) };
    arcFraction = parameter;
  }
  if (left.easing) inserted.easing = left.easing;
  if (left.bezier) inserted.bezier = { ...left.bezier };
  const { first, last } = insertionWindow(left, right);
  const at = left.at + (right.at - left.at) * arcFraction;
  inserted.at = clamp(Math.round(at * 1000), first, last) / 1000;
  const merged = [...next.slice(0, segmentIndex + 1), inserted, ...next.slice(segmentIndex + 1)];
  return withTranslate(layer, merged);
}

type ShapePoint = {
  point: SpatialPoint;
  inHandle?: SpatialHandle;
  outHandle?: SpatialHandle;
};

function ellipseShape(center: SpatialPoint, rx: number, ry: number): ShapePoint[] {
  const hx = rx * KAPPA;
  const hy = ry * KAPPA;
  return [
    {
      point: { x: center.x + rx, y: center.y },
      inHandle: { dx: 0, dy: -hy },
      outHandle: { dx: 0, dy: hy },
    },
    {
      point: { x: center.x, y: center.y + ry },
      inHandle: { dx: hx, dy: 0 },
      outHandle: { dx: -hx, dy: 0 },
    },
    {
      point: { x: center.x - rx, y: center.y },
      inHandle: { dx: 0, dy: hy },
      outHandle: { dx: 0, dy: -hy },
    },
    {
      point: { x: center.x, y: center.y - ry },
      inHandle: { dx: -hx, dy: 0 },
      outHandle: { dx: hx, dy: 0 },
    },
    {
      point: { x: center.x + rx, y: center.y },
      inHandle: { dx: 0, dy: -hy },
      outHandle: { dx: 0, dy: hy },
    },
  ];
}

function rectangleShape(x: number, y: number, width: number, height: number): ShapePoint[] {
  return [
    { point: { x, y } },
    { point: { x: x + width, y } },
    { point: { x: x + width, y: y + height } },
    { point: { x, y: y + height } },
    { point: { x, y } },
  ];
}

function arcShape(center: SpatialPoint, rx: number, ry: number): ShapePoint[] {
  const hx = rx * KAPPA;
  const hy = ry * KAPPA;
  return [
    {
      point: { x: center.x - rx, y: center.y },
      inHandle: { dx: 0, dy: hy },
      outHandle: { dx: 0, dy: -hy },
    },
    {
      point: { x: center.x, y: center.y - ry },
      inHandle: { dx: -hx, dy: 0 },
      outHandle: { dx: hx, dy: 0 },
    },
    {
      point: { x: center.x + rx, y: center.y },
      inHandle: { dx: 0, dy: -hy },
      outHandle: { dx: 0, dy: hy },
    },
  ];
}

function normalizedBounds(bounds: MotionPathBounds): MotionPathBounds | null {
  const x = finite(bounds?.x, Number.NaN);
  const y = finite(bounds?.y, Number.NaN);
  const width = finite(bounds?.width, Number.NaN);
  const height = finite(bounds?.height, Number.NaN);
  if (![x, y, width, height].every(Number.isFinite)) return null;
  const normalizedWidth = Math.abs(width);
  const normalizedHeight = Math.abs(height);
  if (normalizedWidth <= 0 || normalizedHeight <= 0) return null;
  return {
    x: Math.min(x, x + width),
    y: Math.min(y, y + height),
    width: normalizedWidth,
    height: normalizedHeight,
  };
}

function openTailSpan(layer: Layer): number | null {
  if (layer.duration !== null && layer.duration !== undefined)
    return Math.max(0, maxLocalTime(layer));
  const existing = roundMilliseconds(layer.motion?.duration ?? 0);
  const base = existing > 0.1 + 1e-9 ? existing : DEFAULT_OPEN_TAIL;
  return Math.min(base, maxLocalTime(layer));
}

/**
 * Builds one of the three canvas shape templates (ellipse, right-angled
 * rectangle patrol, upper-half arc) in the dragged absolute bounds.
 *
 * Ellipse and arc use the standard kappa handles; the rectangle keeps sharp
 * corners. The template fills a finite clip's available local window, keeps a
 * meaningful existing open-tail duration or defaults to 3s, distributes frames
 * by segment arc length and replaces only the position track. Shift/square
 * constraints and snapping are canvas gestures and stay out of this pure helper.
 */
export function createMotionShape(
  layer: Layer,
  kind: MotionPathShapeKind,
  bounds: MotionPathBounds,
): Motion | null {
  const box = normalizedBounds(bounds);
  if (!box) return null;
  const span = openTailSpan(layer);
  if (span === null || span < 2 * MILLISECOND) return null;
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  let shape: ShapePoint[];
  if (kind === 'rectangle') {
    shape = rectangleShape(box.x, box.y, box.width, box.height);
  } else if (kind === 'ellipse') {
    shape = ellipseShape(center, box.width / 2, box.height / 2);
  } else if (kind === 'arc') {
    shape = arcShape(center, box.width / 2, box.height / 2);
  } else {
    return null;
  }
  if (shape.length > MAX_TRANSLATE_KEYFRAMES) return null;
  if (span < (shape.length - 1) * MILLISECOND) return null;
  const origin = motionPathOrigin(layer);
  const keys: TranslationKeyframe[] = shape.map((entry) => {
    const key: TranslationKeyframe = {
      at: 0,
      x: clampCoordinate(entry.point.x - origin.x),
      y: clampCoordinate(entry.point.y - origin.y),
    };
    const inHandle = zeroToNull(entry.inHandle ?? null);
    const outHandle = zeroToNull(entry.outHandle ?? null);
    if (inHandle) key.inHandle = inHandle;
    if (outHandle) key.outHandle = outHandle;
    return key;
  });
  const lengths: number[] = [];
  for (let index = 0; index < keys.length - 1; index += 1) {
    const curve = spatialCurveFor(keys[index], keys[index + 1]);
    lengths.push(
      curve
        ? spatialCurveLength(curve)
        : Math.hypot(keys[index + 1].x - keys[index].x, keys[index + 1].y - keys[index].y),
    );
  }
  const total = lengths.reduce((sum, length) => sum + length, 0);
  const spans = keys.length - 1;
  let cumulative = 0;
  for (let index = 0; index < keys.length; index += 1) {
    if (index === 0) {
      keys[index].at = 0;
      continue;
    }
    if (index === spans) {
      keys[index].at = roundMilliseconds(span);
      continue;
    }
    cumulative += lengths[index - 1];
    const ratio = total > 0 ? cumulative / total : index / spans;
    keys[index].at = roundMilliseconds(
      clamp(
        ratio * span,
        keys[index - 1].at + MILLISECOND,
        roundMilliseconds(span) - (spans - index) * MILLISECOND,
      ),
    );
  }
  return withTranslate(layer, keys, { enable: true, duration: span });
}
