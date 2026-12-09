import type { SpatialHandle } from './project';

/**
 * Spatial bezier geometry for `motion.translate` paths (text-and-motion §4.1).
 *
 * The module is pure project-pixel math: no React, no easing and no store
 * access. `effects.ts` feeds it the already eased time progress and the
 * preview/canvas tools can reuse the very same curves for hit testing. Handles
 * live on the keyframe they belong to, so a curve only ever depends on the two
 * neighbouring keys.
 */
export type SpatialPoint = { x: number; y: number };
/** Cubic curve `[P0, P1, P2, P3]`; `P0`/`P3` are the two keys. */
export type SpatialCubic = [SpatialPoint, SpatialPoint, SpatialPoint, SpatialPoint];
/**
 * Structural keyframe shape used by the geometry helpers. `TranslationKeyframe`
 * satisfies it; UI tools may pass plain snapshots of the same fields.
 */
export type SpatialKeyPoint = {
  x: number;
  y: number;
  inHandle?: SpatialHandle | null;
  outHandle?: SpatialHandle | null;
};

/** Arc-length table size limits and target chord length per node. */
const MIN_ARC_STEPS = 48;
const MAX_ARC_STEPS = 512;
const ARC_STEP_PIXELS = 2;
/** Below this length everything is treated as a single point. */
const MIN_LENGTH = 1e-9;
/** Parameter samples used before the local closest-point refinement. */
const COARSE_STEPS = 64;
/** Golden-section halvings for {@link nearestSpatialParameter}. */
const REFINE_STEPS = 40;
/** Curve geometries kept in the arc-length cache. */
const CACHE_LIMIT = 128;

type ArcTable = {
  /** Parameter of every table node, ascending, starting at 0. */
  params: number[];
  /** Cumulative chord length at each parameter. */
  lengths: number[];
  total: number;
};

const arcCache = new Map<string, ArcTable>();

function finiteNumber(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function distanceBetween(a: SpatialPoint, b: SpatialPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function handleOffset(handle: SpatialHandle | null | undefined): SpatialPoint {
  if (!handle) return { x: 0, y: 0 };
  return { x: finiteNumber(handle.dx), y: finiteNumber(handle.dy) };
}

/** True when the key carries a usable (non-zero) spatial handle on either side. */
export function hasSpatialHandle<K extends SpatialKeyPoint>(key: K): boolean {
  const out = handleOffset(key.outHandle);
  const toward = handleOffset(key.inHandle);
  return out.x !== 0 || out.y !== 0 || toward.x !== 0 || toward.y !== 0;
}

/**
 * Builds the spatial curve of the segment `left -> right`:
 * `P1 = left + outHandle`, `P2 = right + inHandle`. Returns `null` when both
 * handles are absent/null/zero, in which case the segment stays a straight line.
 */
export function spatialCurveFor<L extends SpatialKeyPoint, R extends SpatialKeyPoint>(
  left: L,
  right: R,
): SpatialCubic | null {
  const p0 = { x: finiteNumber(left.x), y: finiteNumber(left.y) };
  const p3 = { x: finiteNumber(right.x), y: finiteNumber(right.y) };
  const out = handleOffset(left.outHandle);
  const toward = handleOffset(right.inHandle);
  if (out.x === 0 && out.y === 0 && toward.x === 0 && toward.y === 0) return null;
  return [p0, { x: p0.x + out.x, y: p0.y + out.y }, { x: p3.x + toward.x, y: p3.y + toward.y }, p3];
}

/** Raw parameter evaluation `B(t)`; `t` is clamped to `[0, 1]`. */
export function sampleSpatialCubic(curve: SpatialCubic, t: number): SpatialPoint {
  const u = clampUnit(finiteNumber(t));
  const [p0, p1, p2, p3] = curve;
  if (u <= 0) return { x: p0.x, y: p0.y };
  if (u >= 1) return { x: p3.x, y: p3.y };
  const inverse = 1 - u;
  const a = inverse * inverse * inverse;
  const b = 3 * inverse * inverse * u;
  const c = 3 * inverse * u * u;
  const d = u * u * u;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  };
}

/** Exact de Casteljau split at `t`; both halves keep the original shape. */
export function splitSpatialCurve(
  curve: SpatialCubic,
  t: number,
): { left: SpatialCubic; right: SpatialCubic } {
  const [p0, p1, p2, p3] = curve;
  const u = clampUnit(finiteNumber(t));
  const lerp = (a: SpatialPoint, b: SpatialPoint): SpatialPoint => ({
    x: a.x + (b.x - a.x) * u,
    y: a.y + (b.y - a.y) * u,
  });
  const p01 = lerp(p0, p1);
  const p12 = lerp(p1, p2);
  const p23 = lerp(p2, p3);
  const p012 = lerp(p01, p12);
  const p123 = lerp(p12, p23);
  const p0123 = lerp(p012, p123);
  return {
    left: [p0, p01, p012, p0123],
    right: [p0123, p123, p23, p3],
  };
}

function controlPolygonLength(curve: SpatialCubic): number {
  return (
    distanceBetween(curve[0], curve[1]) +
    distanceBetween(curve[1], curve[2]) +
    distanceBetween(curve[2], curve[3])
  );
}

/**
 * Uniform-parameter arc-length table. The node count follows the control
 * polygon length (about {@link ARC_STEP_PIXELS} per chord), which keeps the
 * table accurate for high-curvature loops *and* for collinear back-tracking or
 * unevenly parameterized straight curves where a purely geometric flatness test
 * would wrongly collapse the piece to one chord. Results are cached by geometry,
 * so consecutive frames reuse one table and an edited/added keyframe (new
 * control points) gets a fresh one.
 */
function arcTable(curve: SpatialCubic): ArcTable {
  const key = `${curve[0].x},${curve[0].y};${curve[1].x},${curve[1].y};${curve[2].x},${curve[2].y};${curve[3].x},${curve[3].y}`;
  const cached = arcCache.get(key);
  if (cached) {
    // Refresh insertion order so the LRU cap keeps the curves in use.
    arcCache.delete(key);
    arcCache.set(key, cached);
    return cached;
  }
  const steps = Math.max(
    MIN_ARC_STEPS,
    Math.min(MAX_ARC_STEPS, Math.ceil(controlPolygonLength(curve) / ARC_STEP_PIXELS)),
  );
  const params: number[] = [0];
  const lengths: number[] = [0];
  let total = 0;
  let lastPoint = curve[0];
  for (let step = 1; step <= steps; step += 1) {
    const t = step / steps;
    const point = sampleSpatialCubic(curve, t);
    total += distanceBetween(lastPoint, point);
    lastPoint = point;
    params.push(t);
    lengths.push(total);
  }
  const table = { params, lengths, total };
  arcCache.set(key, table);
  if (arcCache.size > CACHE_LIMIT) {
    const oldest = arcCache.keys().next();
    if (!oldest.done) arcCache.delete(oldest.value);
  }
  return table;
}

/** Approximate arc length of the curve, in page logical pixels. */
export function spatialCurveLength(curve: SpatialCubic): number {
  return arcTable(curve).total;
}

/**
 * Approximate arc-length fraction `[0, 1]` reached at raw parameter
 * `t ∈ [0, 1]`. A zero-length curve answers with the clamped parameter (the
 * natural identity), never NaN.
 */
export function spatialFractionAtParameter(curve: SpatialCubic, t: number): number {
  const u = clampUnit(finiteNumber(t));
  const table = arcTable(curve);
  if (table.total <= MIN_LENGTH) return u;
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const { params, lengths, total } = table;
  let low = 0;
  let high = params.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (params[middle] <= u) low = middle;
    else high = middle;
  }
  const width = params[high] - params[low];
  if (width <= 0) return clampUnit(lengths[low] / total);
  const local = (u - params[low]) / width;
  const length = lengths[low] + (lengths[high] - lengths[low]) * local;
  return clampUnit(length / total);
}

/**
 * Inverse of {@link spatialFractionAtParameter}: the raw parameter
 * `t ∈ [0, 1]` whose arc length is `fraction ∈ [0, 1]` of the whole curve.
 * This is what keeps handle-stretched segments at a constant on-screen speed.
 */
export function spatialParameterAtFraction(curve: SpatialCubic, fraction: number): number {
  const f = clampUnit(finiteNumber(fraction));
  const table = arcTable(curve);
  if (table.total <= MIN_LENGTH) return f;
  if (f <= 0) return 0;
  if (f >= 1) return 1;
  const { params, lengths, total } = table;
  const target = f * total;
  let low = 1;
  let high = lengths.length - 1;
  while (high > low) {
    const middle = (low + high) >> 1;
    if (lengths[middle] < target) low = middle + 1;
    else high = middle;
  }
  const span = lengths[low] - lengths[low - 1];
  const local = span > 0 ? (target - lengths[low - 1]) / span : 0;
  return clampUnit(params[low - 1] + (params[low] - params[low - 1]) * local);
}

function goldenSectionMinimum(
  curve: SpatialCubic,
  point: SpatialPoint,
  low: number,
  high: number,
): number {
  const ratio = (Math.sqrt(5) - 1) / 2;
  let a = low;
  let b = high;
  let c = b - (b - a) * ratio;
  let d = a + (b - a) * ratio;
  let fdc = distanceBetween(sampleSpatialCubic(curve, c), point);
  let fdd = distanceBetween(sampleSpatialCubic(curve, d), point);
  for (let step = 0; step < REFINE_STEPS; step += 1) {
    if (fdc < fdd) {
      b = d;
      d = c;
      fdd = fdc;
      c = b - (b - a) * ratio;
      fdc = distanceBetween(sampleSpatialCubic(curve, c), point);
    } else {
      a = c;
      c = d;
      fdc = fdd;
      d = a + (b - a) * ratio;
      fdd = distanceBetween(sampleSpatialCubic(curve, d), point);
    }
  }
  return clampUnit((a + b) / 2);
}

/**
 * Raw parameter of the point on the curve closest to `point`. Coarse samples
 * cover multi-bend/looping curves and the endpoints; a golden-section pass then
 * refines the best bracket. Always returns a finite `t ∈ [0, 1]`.
 */
export function nearestSpatialParameter(curve: SpatialCubic, point: SpatialPoint): number {
  const target = { x: finiteNumber(point.x), y: finiteNumber(point.y) };
  const table = arcTable(curve);
  const candidates = new Set<number>([0, 1]);
  for (let step = 0; step <= COARSE_STEPS; step += 1) candidates.add(step / COARSE_STEPS);
  for (const parameter of table.params) candidates.add(parameter);
  const ordered = [...candidates].sort((a, b) => a - b);
  let bestIndex = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  ordered.forEach((parameter, index) => {
    const gap = distanceBetween(sampleSpatialCubic(curve, parameter), target);
    if (gap < bestDistance) {
      bestDistance = gap;
      bestIndex = index;
    }
  });
  const low = ordered[Math.max(0, bestIndex - 1)];
  const high = ordered[Math.min(ordered.length - 1, bestIndex + 1)];
  if (high - low <= MIN_LENGTH) return clampUnit(ordered[bestIndex]);
  const refined = goldenSectionMinimum(curve, target, low, high);
  return distanceBetween(sampleSpatialCubic(curve, refined), target) <= bestDistance
    ? refined
    : clampUnit(ordered[bestIndex]);
}

/**
 * Samples one handled segment: the caller has already evaluated the keyframe
 * easing (time progress -> eased fraction of travel), so that fraction is
 * mapped through the arc-length table. Returns `null` for a straight segment,
 * which keeps the legacy `mixPoint` path bit-identical.
 */
export function sampleSpatialSegment<L extends SpatialKeyPoint, R extends SpatialKeyPoint>(
  left: L,
  right: R,
  timeFraction: number,
): SpatialPoint | null {
  const curve = spatialCurveFor(left, right);
  if (!curve) return null;
  const eased = clampUnit(finiteNumber(timeFraction));
  return sampleSpatialCubic(curve, spatialParameterAtFraction(curve, eased));
}
