import type { Layer, Page, TranslationKeyframe } from './project';
import { gridLinePositions, type CanvasGuide } from './canvas-guides';
import {
  evaluateEasing,
  sampleLayerEffects,
  setPropertyValueAt,
  type SampledLayerEffects,
} from './effects';
import { layerVisibleOnTrack } from './timeline';
import { roundMilliseconds } from './timeline-model';
import { motionPathOrigin } from './motion-path-edit';
import {
  nearestSpatialParameter,
  sampleSpatialCubic,
  sampleSpatialSegment,
  spatialCurveFor,
  type SpatialCubic,
  type SpatialPoint,
} from './spatial-motion';

export type Point2D = { x: number; y: number };
export type Rect2D = { x: number; y: number; width: number; height: number };
export type ResizeHandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export type CropHandleId = ResizeHandleId | 'move';

export type CanvasViewportTransform = {
  viewportWidth: number;
  viewportHeight: number;
  pageWidth: number;
  pageHeight: number;
  effectiveScale: number;
  originX: number;
  originY: number;
  panX: number;
  panY: number;
};

export type LayerTransformFrame = {
  sampled: SampledLayerEffects;
  pivotPage: Point2D;
  corners: { nw: Point2D; ne: Point2D; se: Point2D; sw: Point2D };
  handles: Record<ResizeHandleId, Point2D>;
  aabb: Rect2D;
};

/** Where a snap line came from; drives editor highlighting. */
export type SnapSource = 'page' | 'layer' | 'guide' | 'grid';

/**
 * One snap candidate. `priority` mirrors `SNAP_PRIORITY` (lower wins) and is
 * optional so legacy callers can keep building plain `{ at, from, to }` lines.
 */
export type SnapLine = {
  at: number;
  from: number;
  to: number;
  priority?: number;
  source?: SnapSource;
  /** Set when `source === 'guide'` so the overlay can highlight one guide. */
  guideId?: string;
};

export type SnapTargets = { vertical: SnapLine[]; horizontal: SnapLine[] };

export type SnapGuide = {
  orientation: 'vertical' | 'horizontal';
  at: number;
  from: number;
  to: number;
  source?: SnapSource;
  guideId?: string;
};

/** Snap priority tiers: guides/page frame, then visible layers, then grid. */
export const SNAP_PRIORITY = {
  page: 0,
  guide: 0,
  layer: 1,
  grid: 2,
} as const;

/** Screen-space snap distance; convert to page pixels with `snapThresholdPage`. */
export const SNAP_THRESHOLD_SCREEN_PX = 6;

/** Options for the optional last argument of `collectSnapTargets`. */
export type CollectSnapTargetsOptions = {
  /** Extra layer ids to exclude (multi-selection group members). */
  excludeLayerIds?: readonly string[];
  /** Visible custom guide lines, passed only when guides are shown. */
  guides?: readonly CanvasGuide[];
  /** Grid snap config, passed only when the grid is visible AND snapping. */
  grid?: { size: number } | null;
};

export type MotionPathKeyframeNode = {
  pageAt: number;
  point: Point2D;
  active: boolean;
};

export type MotionPathSegment = {
  hold: boolean;
  points: Point2D[];
  ticks: Point2D[];
};

export type MotionPathSample = {
  keyframes: MotionPathKeyframeNode[];
  segments: MotionPathSegment[];
};

const DEGREES = Math.PI / 180;
const ZOOM_MIN = 0.1;
const ZOOM_MAX = 4;
const SCALE_GUARD = 1e-4;
const DEFAULT_MIN_SIZE = 20;
const MIN_CROP = 0.05;
const MIN_VISIBLE = 80;
const MOTION_STEPS = 16;
const MOTION_TICKS = 10;
const MOTION_TICK_BUDGET = 160;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function finiteNumber(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return rounded === 0 ? 0 : rounded;
}

function round2(value: number): number {
  return roundTo(value, 2);
}

function round6(value: number): number {
  return roundTo(value, 6);
}

function guardedScale(scale: number): number {
  if (scale >= SCALE_GUARD || scale <= -SCALE_GUARD) return scale;
  return scale < 0 ? -SCALE_GUARD : SCALE_GUARD;
}

function pivotPageOf(layer: Layer, sampled: SampledLayerEffects): Point2D {
  return {
    x: layer.x + layer.pivot.x * layer.width + sampled.x,
    y: layer.y + layer.pivot.y * layer.height + sampled.y,
  };
}

function snapLinePriority(line: SnapLine): number {
  const priority = line.priority;
  return typeof priority === 'number' && Number.isFinite(priority) ? priority : SNAP_PRIORITY.layer;
}

function beatsSnapLine(
  candidate: SnapLine,
  distance: number,
  best: SnapLine | null,
  bestDistance: number,
): boolean {
  if (!best) return true;
  const candidatePriority = snapLinePriority(candidate);
  const bestPriority = snapLinePriority(best);
  if (candidatePriority !== bestPriority) return candidatePriority < bestPriority;
  return distance < bestDistance;
}

/**
 * Nearest line within `threshold`, but a higher-priority line always wins
 * over a closer lower-priority one (guides/page → layers → grid).
 */
function nearestSnapLine(
  at: number,
  lines: readonly SnapLine[],
  threshold: number,
): SnapLine | null {
  let best: SnapLine | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const line of lines) {
    const distance = Math.abs(line.at - at);
    if (distance > threshold) continue;
    if (beatsSnapLine(line, distance, best, bestDistance)) {
      best = line;
      bestDistance = distance;
    }
  }
  return best;
}

/** Page-pixel snap threshold for a constant on-screen distance. */
export function snapThresholdPage(
  effectiveScale: number,
  screenPx: number = SNAP_THRESHOLD_SCREEN_PX,
): number {
  const scale =
    Number.isFinite(effectiveScale) && Math.abs(effectiveScale) > SCALE_GUARD
      ? effectiveScale
      : SCALE_GUARD;
  const pixels = Number.isFinite(screenPx) ? Math.max(0, screenPx) : 0;
  return pixels / Math.abs(scale);
}

export function computeFitScale(
  viewportWidth: number,
  viewportHeight: number,
  pageWidth: number,
  pageHeight: number,
  padding = 16,
): number {
  if (
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight) ||
    !Number.isFinite(pageWidth) ||
    !Number.isFinite(pageHeight)
  ) {
    return 0.05;
  }
  const pad = Number.isFinite(padding) ? Math.max(0, padding) : 0;
  const availableWidth = Math.max(0, viewportWidth - pad * 2);
  const availableHeight = Math.max(0, viewportHeight - pad * 2);
  return Math.max(
    0.05,
    Math.min(availableWidth / Math.max(1, pageWidth), availableHeight / Math.max(1, pageHeight)),
  );
}

export function clampPan(
  panX: number,
  panY: number,
  viewportWidth: number,
  viewportHeight: number,
  pageWidth: number,
  pageHeight: number,
  effectiveScale: number,
): Point2D {
  const scale = Number.isFinite(effectiveScale) && effectiveScale > 0 ? effectiveScale : 0;
  const width = Math.max(0, finiteNumber(viewportWidth));
  const height = Math.max(0, finiteNumber(viewportHeight));
  const pageDisplayWidth = Math.max(0, finiteNumber(pageWidth)) * scale;
  const pageDisplayHeight = Math.max(0, finiteNumber(pageHeight)) * scale;
  const minVisibleX = Math.min(MIN_VISIBLE, pageDisplayWidth / 2);
  const minVisibleY = Math.min(MIN_VISIBLE, pageDisplayHeight / 2);
  const rawMaxPanX = (width + pageDisplayWidth) / 2 - minVisibleX;
  const rawMaxPanY = (height + pageDisplayHeight) / 2 - minVisibleY;
  const maxPanX = rawMaxPanX > 0 ? rawMaxPanX : 0;
  const maxPanY = rawMaxPanY > 0 ? rawMaxPanY : 0;
  return {
    x: clamp(finiteNumber(panX), -maxPanX, maxPanX),
    y: clamp(finiteNumber(panY), -maxPanY, maxPanY),
  };
}

export function computeViewportTransform(input: {
  viewportWidth: number;
  viewportHeight: number;
  pageWidth: number;
  pageHeight: number;
  zoomMode: 'fit' | 'custom';
  zoom: number;
  panX: number;
  panY: number;
  padding?: number;
}): CanvasViewportTransform {
  const viewportWidth = Math.max(0, finiteNumber(input.viewportWidth));
  const viewportHeight = Math.max(0, finiteNumber(input.viewportHeight));
  const pageWidth = Math.max(0, finiteNumber(input.pageWidth));
  const pageHeight = Math.max(0, finiteNumber(input.pageHeight));
  const fit = input.zoomMode === 'fit';
  const effectiveScale = fit
    ? computeFitScale(viewportWidth, viewportHeight, pageWidth, pageHeight, input.padding)
    : clamp(finiteNumber(input.zoom, 1), ZOOM_MIN, ZOOM_MAX);
  const pan = fit
    ? { x: 0, y: 0 }
    : clampPan(
        input.panX,
        input.panY,
        viewportWidth,
        viewportHeight,
        pageWidth,
        pageHeight,
        effectiveScale,
      );
  return {
    viewportWidth,
    viewportHeight,
    pageWidth,
    pageHeight,
    effectiveScale,
    originX: (viewportWidth - pageWidth * effectiveScale) / 2 + pan.x,
    originY: (viewportHeight - pageHeight * effectiveScale) / 2 + pan.y,
    panX: pan.x,
    panY: pan.y,
  };
}

export function zoomAroundPoint(
  current: CanvasViewportTransform,
  nextZoom: number,
  screenAnchor: Point2D,
): { zoom: number; panX: number; panY: number } {
  const zoom = clamp(finiteNumber(nextZoom, current.effectiveScale), ZOOM_MIN, ZOOM_MAX);
  const pagePoint = screenToPage(current, screenAnchor);
  const desiredOriginX = screenAnchor.x - pagePoint.x * zoom;
  const desiredOriginY = screenAnchor.y - pagePoint.y * zoom;
  const rawPanX = desiredOriginX - (current.viewportWidth - current.pageWidth * zoom) / 2;
  const rawPanY = desiredOriginY - (current.viewportHeight - current.pageHeight * zoom) / 2;
  const pan = clampPan(
    rawPanX,
    rawPanY,
    current.viewportWidth,
    current.viewportHeight,
    current.pageWidth,
    current.pageHeight,
    zoom,
  );
  return { zoom, panX: pan.x, panY: pan.y };
}

export function pageToScreen(view: CanvasViewportTransform, point: Point2D): Point2D {
  return {
    x: view.originX + point.x * view.effectiveScale,
    y: view.originY + point.y * view.effectiveScale,
  };
}

export function screenToPage(view: CanvasViewportTransform, point: Point2D): Point2D {
  const scale =
    Number.isFinite(view.effectiveScale) && view.effectiveScale !== 0
      ? view.effectiveScale
      : SCALE_GUARD;
  return {
    x: (point.x - view.originX) / scale,
    y: (point.y - view.originY) / scale,
  };
}

/**
 * Mirror switches are applied as a *signed* scale, never by writing a negative
 * number into the animation scale keyframes. Every forward/inverse geometry
 * helper therefore reads this one pair, so canvases, handles, AABBs, crop and
 * snapping all agree with the CSS transform.
 */
export function signedLayerScale(
  layer: Layer,
  sampled: SampledLayerEffects,
): { x: number; y: number } {
  return {
    x: sampled.scaleX * (layer.flipX ? -1 : 1),
    y: sampled.scaleY * (layer.flipY ? -1 : 1),
  };
}

export function layerLocalToPage(
  layer: Layer,
  sampled: SampledLayerEffects,
  local: Point2D,
): Point2D {
  const px = layer.pivot.x * layer.width;
  const py = layer.pivot.y * layer.height;
  const signed = signedLayerScale(layer, sampled);
  const ox = (local.x - px) * signed.x;
  const oy = (local.y - py) * signed.y;
  const rad = (sampled.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: layer.x + px + sampled.x + (ox * cos - oy * sin),
    y: layer.y + py + sampled.y + (ox * sin + oy * cos),
  };
}

export function pageToLayerLocal(
  layer: Layer,
  sampled: SampledLayerEffects,
  pagePoint: Point2D,
): Point2D {
  const px = layer.pivot.x * layer.width;
  const py = layer.pivot.y * layer.height;
  const pivotPage = pivotPageOf(layer, sampled);
  const dx = pagePoint.x - pivotPage.x;
  const dy = pagePoint.y - pivotPage.y;
  const rad = (sampled.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rotatedX = dx * cos + dy * sin;
  const rotatedY = -dx * sin + dy * cos;
  const signed = signedLayerScale(layer, sampled);
  return {
    x: px + rotatedX / guardedScale(signed.x),
    y: py + rotatedY / guardedScale(signed.y),
  };
}

export function computeLayerFrame(layer: Layer, pageTime: number): LayerTransformFrame {
  const sampled = sampleLayerEffects(layer, pageTime);
  const at = (x: number, y: number) => layerLocalToPage(layer, sampled, { x, y });
  const width = layer.width;
  const height = layer.height;
  const corners = {
    nw: at(0, 0),
    ne: at(width, 0),
    se: at(width, height),
    sw: at(0, height),
  };
  const handles: Record<ResizeHandleId, Point2D> = {
    nw: corners.nw,
    n: at(width / 2, 0),
    ne: corners.ne,
    e: at(width, height / 2),
    se: corners.se,
    s: at(width / 2, height),
    sw: corners.sw,
    w: at(0, height / 2),
  };
  const xs = [corners.nw.x, corners.ne.x, corners.se.x, corners.sw.x];
  const ys = [corners.nw.y, corners.ne.y, corners.se.y, corners.sw.y];
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return {
    sampled,
    pivotPage: pivotPageOf(layer, sampled),
    corners,
    handles,
    aabb: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
  };
}

export function computeRotationHandlePage(
  frame: LayerTransformFrame,
  effectiveScale: number,
  offsetScreenPx = 24,
): Point2D {
  const scale = Math.max(0.05, finiteNumber(effectiveScale, 0.05));
  const distance = offsetScreenPx / scale;
  // Derive the outward normal directly from the actual rendered north/south
  // handles so vertical flips (flipY) always project outside the flipped box.
  const vx = frame.handles.n.x - frame.handles.s.x;
  const vy = frame.handles.n.y - frame.handles.s.y;
  const len = Math.hypot(vx, vy);
  if (len > 1e-6) {
    return {
      x: frame.handles.n.x + (vx / len) * distance,
      y: frame.handles.n.y + (vy / len) * distance,
    };
  }
  const rad = (frame.sampled.angle * Math.PI) / 180;
  const flip = frame.sampled.scaleY < 0 ? -1 : 1;
  return {
    x: frame.handles.n.x + Math.sin(rad) * distance * flip,
    y: frame.handles.n.y - Math.cos(rad) * distance * flip,
  };
}

/**
 * Build the snap target set for one canvas drag.
 *
 * Priority order (per axis, priority beats distance): visible custom guides
 * and the page frame (0) → other visible layers (1) → grid (2). `excludeLayerId`
 * and `options.excludeLayerIds` remove the moving layer and every selected
 * group member. `options.guides` must already be filtered to visible guides,
 * and `options.grid` must only be passed when the grid is visible AND grid
 * snapping is enabled, so the UI stays the single source of truth. Legacy
 * five-argument calls are unchanged.
 */
export function collectSnapTargets(
  page: Page,
  projectWidth: number,
  projectHeight: number,
  excludeLayerId: string,
  pageTime: number,
  options?: CollectSnapTargetsOptions,
): SnapTargets {
  const width = finiteNumber(projectWidth);
  const height = finiteNumber(projectHeight);
  const vertical: SnapLine[] = [];
  const horizontal: SnapLine[] = [];
  const seenVertical = new Set<string>();
  const seenHorizontal = new Set<string>();
  const pushLine = (list: SnapLine[], seen: Set<string>, line: SnapLine): void => {
    if (!Number.isFinite(line.at) || !Number.isFinite(line.from) || !Number.isFinite(line.to)) {
      return;
    }
    const key = `${snapLinePriority(line)}|${round6(line.at)}`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push(line);
  };

  for (const guide of options?.guides ?? []) {
    if (!guide || !Number.isFinite(guide.position)) continue;
    if (guide.axis === 'x') {
      pushLine(vertical, seenVertical, {
        at: guide.position,
        from: 0,
        to: height,
        priority: SNAP_PRIORITY.guide,
        source: 'guide',
        guideId: guide.id,
      });
    } else if (guide.axis === 'y') {
      pushLine(horizontal, seenHorizontal, {
        at: guide.position,
        from: 0,
        to: width,
        priority: SNAP_PRIORITY.guide,
        source: 'guide',
        guideId: guide.id,
      });
    }
  }

  const pageVertical: SnapLine[] = [
    { at: 0, from: 0, to: height, priority: SNAP_PRIORITY.page, source: 'page' },
    { at: width / 2, from: 0, to: height, priority: SNAP_PRIORITY.page, source: 'page' },
    { at: width, from: 0, to: height, priority: SNAP_PRIORITY.page, source: 'page' },
  ];
  const pageHorizontal: SnapLine[] = [
    { at: 0, from: 0, to: width, priority: SNAP_PRIORITY.page, source: 'page' },
    { at: height / 2, from: 0, to: width, priority: SNAP_PRIORITY.page, source: 'page' },
    { at: height, from: 0, to: width, priority: SNAP_PRIORITY.page, source: 'page' },
  ];
  for (const line of pageVertical) pushLine(vertical, seenVertical, line);
  for (const line of pageHorizontal) pushLine(horizontal, seenHorizontal, line);

  const excluded = new Set<string>([excludeLayerId, ...(options?.excludeLayerIds ?? [])]);
  for (const item of page.layers) {
    if (excluded.has(item.id)) continue;
    if (!layerVisibleOnTrack(page, item, pageTime)) continue;
    const { aabb } = computeLayerFrame(item, pageTime);
    const right = aabb.x + aabb.width;
    const bottom = aabb.y + aabb.height;
    pushLine(vertical, seenVertical, {
      at: aabb.x,
      from: aabb.y,
      to: bottom,
      priority: SNAP_PRIORITY.layer,
      source: 'layer',
    });
    pushLine(vertical, seenVertical, {
      at: aabb.x + aabb.width / 2,
      from: aabb.y,
      to: bottom,
      priority: SNAP_PRIORITY.layer,
      source: 'layer',
    });
    pushLine(vertical, seenVertical, {
      at: right,
      from: aabb.y,
      to: bottom,
      priority: SNAP_PRIORITY.layer,
      source: 'layer',
    });
    pushLine(horizontal, seenHorizontal, {
      at: aabb.y,
      from: aabb.x,
      to: right,
      priority: SNAP_PRIORITY.layer,
      source: 'layer',
    });
    pushLine(horizontal, seenHorizontal, {
      at: aabb.y + aabb.height / 2,
      from: aabb.x,
      to: right,
      priority: SNAP_PRIORITY.layer,
      source: 'layer',
    });
    pushLine(horizontal, seenHorizontal, {
      at: bottom,
      from: aabb.x,
      to: right,
      priority: SNAP_PRIORITY.layer,
      source: 'layer',
    });
  }

  const gridSize = options?.grid?.size;
  if (typeof gridSize === 'number' && Number.isFinite(gridSize)) {
    for (const at of gridLinePositions(width, gridSize)) {
      pushLine(vertical, seenVertical, {
        at,
        from: 0,
        to: height,
        priority: SNAP_PRIORITY.grid,
        source: 'grid',
      });
    }
    for (const at of gridLinePositions(height, gridSize)) {
      pushLine(horizontal, seenHorizontal, {
        at,
        from: 0,
        to: width,
        priority: SNAP_PRIORITY.grid,
        source: 'grid',
      });
    }
  }

  return { vertical, horizontal };
}

/**
 * Snap a moving box by its left/center/right and top/middle/bottom edges.
 *
 * Each axis independently picks the best candidate by priority first and
 * screen/page distance second, so a guide within threshold always beats a
 * closer layer edge, which always beats a closer grid line. The returned
 * `vertical`/`horizontal` lines expose the exact source (and `guideId`) for
 * editor highlighting.
 */
export function solvePositionSnap(
  movingAabb: Rect2D,
  deltaPage: Point2D,
  targets: SnapTargets,
  thresholdPage: number,
): {
  dx: number;
  dy: number;
  guides: SnapGuide[];
  vertical: SnapLine | null;
  horizontal: SnapLine | null;
} {
  const threshold = Number.isFinite(thresholdPage) ? Math.max(0, thresholdPage) : 0;
  const shifted: Rect2D = {
    x: movingAabb.x + deltaPage.x,
    y: movingAabb.y + deltaPage.y,
    width: movingAabb.width,
    height: movingAabb.height,
  };
  let bestX: { offset: number; line: SnapLine } | null = null;
  let bestY: { offset: number; line: SnapLine } | null = null;
  if (threshold > 0) {
    const xEdges = [shifted.x, shifted.x + shifted.width / 2, shifted.x + shifted.width];
    for (const edge of xEdges) {
      const line = nearestSnapLine(edge, targets.vertical, threshold);
      if (!line) continue;
      const offset = line.at - edge;
      if (
        beatsSnapLine(
          line,
          Math.abs(offset),
          bestX ? bestX.line : null,
          bestX ? Math.abs(bestX.offset) : Number.POSITIVE_INFINITY,
        )
      ) {
        bestX = { offset, line };
      }
    }
    const yEdges = [shifted.y, shifted.y + shifted.height / 2, shifted.y + shifted.height];
    for (const edge of yEdges) {
      const line = nearestSnapLine(edge, targets.horizontal, threshold);
      if (!line) continue;
      const offset = line.at - edge;
      if (
        beatsSnapLine(
          line,
          Math.abs(offset),
          bestY ? bestY.line : null,
          bestY ? Math.abs(bestY.offset) : Number.POSITIVE_INFINITY,
        )
      ) {
        bestY = { offset, line };
      }
    }
  }
  const guides: SnapGuide[] = [];
  if (bestX) {
    const guide: SnapGuide = {
      orientation: 'vertical',
      at: bestX.line.at,
      from: Math.min(shifted.y, bestX.line.from),
      to: Math.max(shifted.y + shifted.height, bestX.line.to),
    };
    if (bestX.line.source) guide.source = bestX.line.source;
    if (bestX.line.guideId) guide.guideId = bestX.line.guideId;
    guides.push(guide);
  }
  if (bestY) {
    const guide: SnapGuide = {
      orientation: 'horizontal',
      at: bestY.line.at,
      from: Math.min(shifted.x, bestY.line.from),
      to: Math.max(shifted.x + shifted.width, bestY.line.to),
    };
    if (bestY.line.source) guide.source = bestY.line.source;
    if (bestY.line.guideId) guide.guideId = bestY.line.guideId;
    guides.push(guide);
  }
  return {
    dx: deltaPage.x + (bestX ? bestX.offset : 0),
    dy: deltaPage.y + (bestY ? bestY.offset : 0),
    guides,
    vertical: bestX ? bestX.line : null,
    horizontal: bestY ? bestY.line : null,
  };
}

/**
 * Snap a single page point to the nearest vertical/horizontal line using the
 * same priority rules. Intended for motion path points, text insertion points
 * and resize pointers; returns the snapped point plus highlight lines.
 */
export function solvePointSnap(
  point: Point2D,
  targets: SnapTargets,
  thresholdPage: number,
): {
  point: Point2D;
  guides: SnapGuide[];
  vertical: SnapLine | null;
  horizontal: SnapLine | null;
} {
  const threshold = Number.isFinite(thresholdPage) ? Math.max(0, thresholdPage) : 0;
  const x = finiteNumber(point.x);
  const y = finiteNumber(point.y);
  const vertical = threshold > 0 ? nearestSnapLine(x, targets.vertical, threshold) : null;
  const horizontal = threshold > 0 ? nearestSnapLine(y, targets.horizontal, threshold) : null;
  const snap: Point2D = {
    x: vertical ? vertical.at : x,
    y: horizontal ? horizontal.at : y,
  };
  const guides: SnapGuide[] = [];
  if (vertical) {
    const guide: SnapGuide = {
      orientation: 'vertical',
      at: vertical.at,
      from: Math.min(y, vertical.from),
      to: Math.max(y, vertical.to),
    };
    if (vertical.source) guide.source = vertical.source;
    if (vertical.guideId) guide.guideId = vertical.guideId;
    guides.push(guide);
  }
  if (horizontal) {
    const guide: SnapGuide = {
      orientation: 'horizontal',
      at: horizontal.at,
      from: Math.min(x, horizontal.from),
      to: Math.max(x, horizontal.to),
    };
    if (horizontal.source) guide.source = horizontal.source;
    if (horizontal.guideId) guide.guideId = horizontal.guideId;
    guides.push(guide);
  }
  return { point: snap, guides, vertical, horizontal };
}

const HANDLE_ANCHORS: Record<ResizeHandleId, Point2D> = {
  nw: { x: 1, y: 1 },
  n: { x: 0.5, y: 1 },
  ne: { x: 0, y: 1 },
  e: { x: 0, y: 0.5 },
  se: { x: 0, y: 0 },
  s: { x: 0.5, y: 0 },
  sw: { x: 1, y: 0 },
  w: { x: 1, y: 0.5 },
};

/**
 * Re-solve a resized layer's `(x, y)` so the handle's opposite anchor stays
 * fixed in page space after an external dimension override (e.g. point-text
 * auto-height). Honors rotation, scale, `flipX`/`flipY`, and `pivot`.
 */
export function solvePinnedResizeOrigin(
  layer: Layer,
  pageTime: number,
  handle: ResizeHandleId,
  width: number,
  height: number,
): Point2D {
  const sampled = sampleLayerEffects(layer, pageTime);
  const anchor = HANDLE_ANCHORS[handle];
  const anchorPage = layerLocalToPage(layer, sampled, {
    x: anchor.x * layer.width,
    y: anchor.y * layer.height,
  });
  const scaleX = sampled.scaleX * (layer.flipX ? -1 : 1);
  const scaleY = sampled.scaleY * (layer.flipY ? -1 : 1);
  const rad = (sampled.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const offsetX = (anchor.x - layer.pivot.x) * width * scaleX;
  const offsetY = (anchor.y - layer.pivot.y) * height * scaleY;
  const rotatedX = offsetX * cos - offsetY * sin;
  const rotatedY = offsetX * sin + offsetY * cos;
  return {
    x: Math.round((anchorPage.x - sampled.x - layer.pivot.x * width - rotatedX) * 100) / 100,
    y: Math.round((anchorPage.y - sampled.y - layer.pivot.y * height - rotatedY) * 100) / 100,
  };
}

export function solveStaticResize(
  layer: Layer,
  pageTime: number,
  handle: ResizeHandleId,
  pointerPage: Point2D,
  options: {
    keepAspect: boolean;
    minSize?: number;
    snapTargets?: SnapTargets;
    snapThresholdPage?: number;
  },
): { patch: Partial<Layer>; guides: SnapGuide[] } {
  const sampled = sampleLayerEffects(layer, pageTime);
  const minSize = Math.max(1, finiteNumber(options.minSize ?? DEFAULT_MIN_SIZE, DEFAULT_MIN_SIZE));
  const local = pageToLayerLocal(layer, sampled, {
    x: finiteNumber(pointerPage.x),
    y: finiteNumber(pointerPage.y),
  });
  const anchor = HANDLE_ANCHORS[handle];
  const anchorPage = layerLocalToPage(layer, sampled, {
    x: anchor.x * layer.width,
    y: anchor.y * layer.height,
  });
  const movesLeft = handle.includes('w');
  const movesRight = handle.includes('e');
  const movesTop = handle.includes('n');
  const movesBottom = handle.includes('s');
  const movesX = movesLeft || movesRight;
  const movesY = movesTop || movesBottom;
  const corner = movesX && movesY;
  const signX: 1 | -1 = movesRight ? 1 : -1;
  const signY: 1 | -1 = movesBottom ? 1 : -1;
  // Mirrored layers drag through the same handle maths; only the signed scale
  // (and therefore the page-space edge direction) changes.
  const scaleX = sampled.scaleX * (layer.flipX ? -1 : 1);
  const scaleY = sampled.scaleY * (layer.flipY ? -1 : 1);

  let nextW = movesX ? (movesLeft ? layer.width - local.x : local.x) : layer.width;
  let nextH = movesY ? (movesTop ? layer.height - local.y : local.y) : layer.height;
  nextW = Math.max(minSize, finiteNumber(nextW, layer.width));
  nextH = Math.max(minSize, finiteNumber(nextH, layer.height));

  const ratio = layer.width / Math.max(1, layer.height);
  const keepAspect = options.keepAspect && corner;
  let dominantX = false;
  if (keepAspect) {
    const factorX = nextW / layer.width;
    const factorY = nextH / layer.height;
    dominantX = Math.abs(factorX - 1) >= Math.abs(factorY - 1);
    if (dominantX) {
      nextW = layer.width * factorX;
      nextH = nextW / ratio;
    } else {
      nextH = layer.height * factorY;
      nextW = nextH * ratio;
    }
    if (nextW < minSize) {
      nextW = minSize;
      nextH = nextW / ratio;
    }
    if (nextH < minSize) {
      nextH = minSize;
      nextW = nextH * ratio;
    }
  }

  const guides: SnapGuide[] = [];
  let snappedW: { line: SnapLine; axis: 'x' | 'y' } | null = null;
  let snappedH: { line: SnapLine; axis: 'x' | 'y' } | null = null;
  const threshold = finiteNumber(options.snapThresholdPage ?? 0);
  const targets = options.snapTargets;
  if (targets && threshold > 0) {
    // The dragged handle travels along the rotated/mirrored local axes. A
    // candidate size is projected onto an axis-aligned snap line on either page
    // axis; priority still beats distance and the dominant axis still breaks
    // aspect ties, so unrotated results stay bit-for-bit identical.
    const rad = (sampled.angle * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const deltaW = { x: signX * scaleX * cos, y: signX * scaleX * sin };
    const deltaH = { x: -signY * scaleY * sin, y: signY * scaleY * cos };
    const handleAt = (w: number, h: number): Point2D => ({
      x: anchorPage.x + (movesX ? deltaW.x * w : 0) + (movesY ? deltaH.x * h : 0),
      y: anchorPage.y + (movesX ? deltaW.y * w : 0) + (movesY ? deltaH.y * h : 0),
    });
    type SizeCandidate = {
      size: number;
      line: SnapLine;
      axis: 'x' | 'y';
      distance: number;
    };
    const widthCandidates: SizeCandidate[] = [];
    const heightCandidates: SizeCandidate[] = [];
    const current = handleAt(nextW, nextH);
    const feed = (
      list: SizeCandidate[],
      kind: 'w' | 'h',
      lines: readonly SnapLine[],
      axis: 'x' | 'y',
      delta: number,
      base: number,
      currentCoord: number,
    ) => {
      if (Math.abs(delta) < 1e-9) return;
      for (const line of lines) {
        const size = (line.at - base) / delta;
        if (!Number.isFinite(size) || size < minSize) continue;
        const distance = Math.abs(line.at - currentCoord);
        if (distance > threshold + 1e-9) continue;
        // Reject cross-axis projections whose small sin/cos denominator would
        // jump the dragged handle farther than the snap threshold in 2D.
        const nextHandle = kind === 'w' ? handleAt(size, nextH) : handleAt(nextW, size);
        if (Math.hypot(nextHandle.x - current.x, nextHandle.y - current.y) > threshold + 1e-9) {
          continue;
        }
        list.push({ size, line, axis, distance });
      }
    };
    if (movesX) {
      feed(
        widthCandidates,
        'w',
        targets.vertical,
        'x',
        deltaW.x,
        anchorPage.x + (movesY ? deltaH.x * nextH : 0),
        current.x,
      );
      feed(
        widthCandidates,
        'w',
        targets.horizontal,
        'y',
        deltaW.y,
        anchorPage.y + (movesY ? deltaH.y * nextH : 0),
        current.y,
      );
    }
    if (movesY) {
      feed(
        heightCandidates,
        'h',
        targets.horizontal,
        'y',
        deltaH.y,
        anchorPage.y + (movesX ? deltaW.y * nextW : 0),
        current.y,
      );
      feed(
        heightCandidates,
        'h',
        targets.vertical,
        'x',
        deltaH.x,
        anchorPage.x + (movesX ? deltaW.x * nextW : 0),
        current.x,
      );
    }
    const better = (candidate: SizeCandidate, best: SizeCandidate | null): boolean => {
      if (!best) return true;
      const candidatePriority = snapLinePriority(candidate.line);
      const bestPriority = snapLinePriority(best.line);
      if (candidatePriority !== bestPriority) return candidatePriority < bestPriority;
      return candidate.distance < best.distance;
    };
    if (keepAspect) {
      // Proportional drags move along one coupled ray (height = width / ratio).
      // Solve each vertical and horizontal line once, keep exact distance === 0
      // hits, and guard 2D handle travel against near-parallel denominators.
      type AspectCandidate = {
        width: number;
        height: number;
        line: SnapLine;
        axis: 'x' | 'y';
        distance: number;
      };
      const candidates: AspectCandidate[] = [];
      const currentPoint = handleAt(nextW, nextH);
      for (const [lineAxis, lines] of [
        ['x', targets.vertical],
        ['y', targets.horizontal],
      ] as const) {
        const denominator = deltaW[lineAxis] + deltaH[lineAxis] / ratio;
        if (Math.abs(denominator) < 1e-9) continue;
        for (const line of lines) {
          const width = (line.at - anchorPage[lineAxis]) / denominator;
          const height = width / ratio;
          if (!(width >= minSize) || !(height >= minSize)) continue;
          const distance = Math.abs(line.at - (lineAxis === 'x' ? currentPoint.x : currentPoint.y));
          if (distance > threshold + 1e-9) continue;
          const nextHandle = handleAt(width, height);
          if (
            Math.hypot(nextHandle.x - currentPoint.x, nextHandle.y - currentPoint.y) >
            threshold + 1e-9
          ) {
            continue;
          }
          candidates.push({ width, height, line, axis: lineAxis, distance });
        }
      }
      let chosen: AspectCandidate | null = null;
      const preferredAxis: 'x' | 'y' = dominantX ? 'x' : 'y';
      for (const candidate of candidates) {
        if (!chosen) {
          chosen = candidate;
          continue;
        }
        const candidatePriority = snapLinePriority(candidate.line);
        const chosenPriority = snapLinePriority(chosen.line);
        if (candidatePriority !== chosenPriority) {
          if (candidatePriority < chosenPriority) chosen = candidate;
          continue;
        }
        const candidatePrimary = candidate.axis === preferredAxis;
        const chosenPrimary = chosen.axis === preferredAxis;
        if (candidatePrimary !== chosenPrimary) {
          if (candidatePrimary) chosen = candidate;
          continue;
        }
        if (candidate.distance < chosen.distance) chosen = candidate;
      }
      if (chosen) {
        nextW = chosen.width;
        nextH = chosen.height;
        if (chosen.axis === 'x') snappedW = { line: chosen.line, axis: chosen.axis };
        else snappedH = { line: chosen.line, axis: chosen.axis };
      }
    } else if (corner) {
      // Both local dimensions are free. Invert their rotated basis together so
      // hitting one axis does not move the handle off the other snap line.
      const determinant = deltaW.x * deltaH.y - deltaW.y * deltaH.x;
      const matchX = nearestSnapLine(current.x, targets.vertical, threshold);
      const matchY = nearestSnapLine(current.y, targets.horizontal, threshold);
      const dimensionsAt = (dx: number, dy: number) => ({
        width: nextW + (dx * deltaH.y - dy * deltaH.x) / determinant,
        height: nextH + (dy * deltaW.x - dx * deltaW.y) / determinant,
      });
      const apply = (x: SnapLine | null, y: SnapLine | null) => {
        if ((!x && !y) || Math.abs(determinant) < 1e-9) return false;
        const change = dimensionsAt(x ? x.at - current.x : 0, y ? y.at - current.y : 0);
        if (change.width < minSize || change.height < minSize) return false;
        nextW = change.width;
        nextH = change.height;
        snappedW = x ? { line: x, axis: 'x' } : null;
        snappedH = y ? { line: y, axis: 'y' } : null;
        return true;
      };
      if (!apply(matchX, matchY) && matchX && matchY) {
        const prioritizeX =
          snapLinePriority(matchX) < snapLinePriority(matchY) ||
          (snapLinePriority(matchX) === snapLinePriority(matchY) &&
            Math.abs(matchX.at - current.x) <= Math.abs(matchY.at - current.y));
        if (prioritizeX) apply(matchX, null) || apply(null, matchY);
        else apply(null, matchY) || apply(matchX, null);
      }
    } else {
      let bestW: SizeCandidate | null = null;
      for (const candidate of widthCandidates) if (better(candidate, bestW)) bestW = candidate;
      let bestH: SizeCandidate | null = null;
      for (const candidate of heightCandidates) if (better(candidate, bestH)) bestH = candidate;
      if (bestW) {
        nextW = bestW.size;
        snappedW = { line: bestW.line, axis: bestW.axis };
      }
      if (bestH) {
        nextH = bestH.size;
        snappedH = { line: bestH.line, axis: bestH.axis };
      }
    }
  }

  const rad = (sampled.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const offsetX = (anchor.x - layer.pivot.x) * nextW * scaleX;
  const offsetY = (anchor.y - layer.pivot.y) * nextH * scaleY;
  const rotatedX = offsetX * cos - offsetY * sin;
  const rotatedY = offsetX * sin + offsetY * cos;
  const nextX = anchorPage.x - sampled.x - layer.pivot.x * nextW - rotatedX;
  const nextY = anchorPage.y - sampled.y - layer.pivot.y * nextH - rotatedY;

  // Compute the post-resize visual AABB so snap guide spans stay accurate under
  // both flipX/flipY negative scales and arbitrary rotations.
  const nextFrame = computeLayerFrame(
    { ...layer, x: nextX, y: nextY, width: nextW, height: nextH },
    pageTime,
  );
  const boxLeft = nextFrame.aabb.x;
  const boxRight = nextFrame.aabb.x + nextFrame.aabb.width;
  const boxTop = nextFrame.aabb.y;
  const boxBottom = nextFrame.aabb.y + nextFrame.aabb.height;
  const snappedPoint = {
    x:
      anchorPage.x +
      (movesX ? signX * scaleX * cos * nextW : 0) +
      (movesY ? -signY * scaleY * sin * nextH : 0),
    y:
      anchorPage.y +
      (movesX ? signX * scaleX * sin * nextW : 0) +
      (movesY ? signY * scaleY * cos * nextH : 0),
  };
  const pushGuide = (snapped: { line: SnapLine; axis: 'x' | 'y' }, point: Point2D): void => {
    const coordinate = snapped.axis === 'x' ? point.x : point.y;
    if (Math.abs(coordinate - snapped.line.at) > 1e-6) return;
    const guide: SnapGuide =
      snapped.axis === 'x'
        ? {
            orientation: 'vertical',
            at: snapped.line.at,
            from: Math.min(snapped.line.from, boxTop),
            to: Math.max(snapped.line.to, boxBottom),
          }
        : {
            orientation: 'horizontal',
            at: snapped.line.at,
            from: Math.min(snapped.line.from, boxLeft),
            to: Math.max(snapped.line.to, boxRight),
          };
    if (snapped.line.source) guide.source = snapped.line.source;
    if (snapped.line.guideId) guide.guideId = snapped.line.guideId;
    guides.push(guide);
  };
  if (snappedW) pushGuide(snappedW, snappedPoint);
  if (snappedH) pushGuide(snappedH, snappedPoint);

  return {
    patch: {
      x: round2(nextX),
      y: round2(nextY),
      width: round2(nextW),
      height: round2(nextH),
    },
    guides,
  };
}

export function solveAnimatedScale(
  layer: Layer,
  pageTime: number,
  handle: ResizeHandleId,
  startPointerPage: Point2D,
  currentPointerPage: Point2D,
): Partial<Layer> {
  const sampled = sampleLayerEffects(layer, pageTime);
  const signed = signedLayerScale(layer, sampled);
  const pivot = pivotPageOf(layer, sampled);
  const rad = (sampled.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const toLocalOffset = (point: Point2D): Point2D => {
    const dx = point.x - pivot.x;
    const dy = point.y - pivot.y;
    return {
      x: (dx * cos + dy * sin) / guardedScale(signed.x),
      y: (-dx * sin + dy * cos) / guardedScale(signed.y),
    };
  };
  const start = toLocalOffset(startPointerPage);
  const current = toLocalOffset(currentPointerPage);
  const fallbackX = Math.max(4, layer.width / 2);
  const fallbackY = Math.max(4, layer.height / 2);
  const denominatorX = Math.abs(start.x) < 4 ? (start.x < 0 ? -fallbackX : fallbackX) : start.x;
  const denominatorY = Math.abs(start.y) < 4 ? (start.y < 0 ? -fallbackY : fallbackY) : start.y;
  const factorX = finiteNumber(current.x / denominatorX, 1);
  const factorY = finiteNumber(current.y / denominatorY, 1);
  const nextScaleX = clamp(sampled.scaleX * factorX, 0.01, 100);
  const nextScaleY = clamp(sampled.scaleY * factorY, 0.01, 100);
  const movesLeft = handle.includes('w');
  const movesRight = handle.includes('e');
  const movesTop = handle.includes('n');
  const movesBottom = handle.includes('s');
  const horizontal = movesLeft || movesRight;
  const vertical = movesTop || movesBottom;
  const corner = horizontal && vertical;

  if (layer.motion?.uniformScale !== false) {
    let uniform: number;
    if (corner) {
      const ratioX = nextScaleX / sampled.scaleX;
      const ratioY = nextScaleY / sampled.scaleY;
      uniform = Math.abs(ratioX - 1) >= Math.abs(ratioY - 1) ? nextScaleX : nextScaleY;
    } else if (horizontal) {
      uniform = nextScaleX;
    } else {
      uniform = nextScaleY;
    }
    return setPropertyValueAt(layer, 'scale', { x: uniform }, pageTime);
  }

  const scaleX = horizontal ? nextScaleX : sampled.scaleX;
  const scaleY = vertical ? nextScaleY : sampled.scaleY;
  return setPropertyValueAt(layer, 'scale', { x: scaleX, y: scaleY }, pageTime);
}

export function solveRotationDrag(
  layer: Layer,
  pageTime: number,
  startAngle: number,
  startPointerPage: Point2D,
  currentPointerPage: Point2D,
  snap15: boolean,
): { patch: Partial<Layer>; angle: number } {
  const sampled = sampleLayerEffects(layer, pageTime);
  const pivot = pivotPageOf(layer, sampled);
  const startRad = Math.atan2(startPointerPage.y - pivot.y, startPointerPage.x - pivot.x);
  const currentRad = Math.atan2(currentPointerPage.y - pivot.y, currentPointerPage.x - pivot.x);
  const rawDelta = ((currentRad - startRad) * 180) / Math.PI;
  const delta = ((((rawDelta + 180) % 360) + 360) % 360) - 180;
  let angle = finiteNumber(startAngle) + delta;
  if (snap15) angle = Math.round(angle / 15) * 15;
  angle = round2(clamp(angle, -3600, 3600));
  return { patch: setPropertyValueAt(layer, 'rotation', angle, pageTime), angle };
}

function snapNormalized(value: number, pageSpan: number, threshold: number): number {
  let best = value;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of [0, 0.5, 1]) {
    const distance = Math.abs(value - candidate) * Math.abs(pageSpan);
    if (distance <= threshold && distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

export function solvePivotDrag(
  layer: Layer,
  pageTime: number,
  pointerPage: Point2D,
  options?: { snapThresholdPage?: number },
): { patch: Partial<Layer>; pivot: Point2D } {
  const sampled = sampleLayerEffects(layer, pageTime);
  const local = pageToLayerLocal(layer, sampled, {
    x: finiteNumber(pointerPage.x),
    y: finiteNumber(pointerPage.y),
  });
  let nx = clamp(local.x / Math.max(1, layer.width), 0, 1);
  let ny = clamp(local.y / Math.max(1, layer.height), 0, 1);
  const threshold = finiteNumber(options?.snapThresholdPage ?? 0);
  if (threshold > 0) {
    nx = snapNormalized(nx, layer.width * Math.abs(sampled.scaleX), threshold);
    ny = snapNormalized(ny, layer.height * Math.abs(sampled.scaleY), threshold);
  }
  const signed = signedLayerScale(layer, sampled);
  const dpx = (nx - layer.pivot.x) * layer.width;
  const dpy = (ny - layer.pivot.y) * layer.height;
  const rad = (sampled.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rotatedX = dpx * signed.x * cos - dpy * signed.y * sin;
  const rotatedY = dpx * signed.x * sin + dpy * signed.y * cos;
  const nextX = layer.x - dpx + rotatedX;
  const nextY = layer.y - dpy + rotatedY;
  const pivot = { x: nx, y: ny };
  return {
    patch: { pivot, x: round2(nextX), y: round2(nextY) },
    pivot,
  };
}

export function solveCropDrag(
  layer: Layer,
  pageTime: number,
  handle: CropHandleId,
  startPointerPage: Point2D,
  currentPointerPage: Point2D,
): { patch: Partial<Layer>; animatedMode: boolean } {
  const sampled = sampleLayerEffects(layer, pageTime);
  const activeCrop = layer.crop && layer.crop.enabled !== false ? layer.crop : null;
  const c0 = activeCrop
    ? { x: activeCrop.x, y: activeCrop.y, width: activeCrop.width, height: activeCrop.height }
    : { x: 0, y: 0, width: 1, height: 1 };
  const animatedMode =
    sampled.hasPositionAnimation || sampled.hasScaleAnimation || sampled.hasRotationAnimation;
  const fullW = layer.width / Math.max(1e-6, c0.width);
  const fullH = layer.height / Math.max(1e-6, c0.height);
  const startLocal = pageToLayerLocal(layer, sampled, {
    x: finiteNumber(startPointerPage.x),
    y: finiteNumber(startPointerPage.y),
  });
  const currentLocal = pageToLayerLocal(layer, sampled, {
    x: finiteNumber(currentPointerPage.x),
    y: finiteNumber(currentPointerPage.y),
  });
  const dlx = currentLocal.x - startLocal.x;
  const dly = currentLocal.y - startLocal.y;

  if (handle === 'move') {
    const nextX = clamp(c0.x - dlx / fullW, 0, Math.max(0, 1 - c0.width));
    const nextY = clamp(c0.y - dly / fullH, 0, Math.max(0, 1 - c0.height));
    return {
      patch: {
        crop: {
          enabled: true,
          x: round6(nextX),
          y: round6(nextY),
          width: round6(c0.width),
          height: round6(c0.height),
        },
      },
      animatedMode,
    };
  }

  const movesLeft = handle.includes('w');
  const movesRight = handle.includes('e');
  const movesTop = handle.includes('n');
  const movesBottom = handle.includes('s');
  let u0 = c0.x;
  let u1 = c0.x + c0.width;
  let v0 = c0.y;
  let v1 = c0.y + c0.height;
  const du = dlx / fullW;
  const dv = dly / fullH;
  if (movesLeft) u0 += du;
  if (movesRight) u1 += du;
  if (movesTop) v0 += dv;
  if (movesBottom) v1 += dv;
  const minCropW = animatedMode
    ? MIN_CROP
    : Math.min(1, Math.max(MIN_CROP, DEFAULT_MIN_SIZE / fullW));
  const minCropH = animatedMode
    ? MIN_CROP
    : Math.min(1, Math.max(MIN_CROP, DEFAULT_MIN_SIZE / fullH));
  if (movesLeft) {
    if (u1 - minCropW < 0) {
      u1 = Math.min(1, minCropW);
      u0 = 0;
    } else {
      u0 = clamp(u0, 0, u1 - minCropW);
    }
  }
  if (movesRight) {
    if (u0 + minCropW > 1) {
      u0 = Math.max(0, 1 - minCropW);
      u1 = 1;
    } else {
      u1 = clamp(u1, u0 + minCropW, 1);
    }
  }
  if (movesTop) {
    if (v1 - minCropH < 0) {
      v1 = Math.min(1, minCropH);
      v0 = 0;
    } else {
      v0 = clamp(v0, 0, v1 - minCropH);
    }
  }
  if (movesBottom) {
    if (v0 + minCropH > 1) {
      v0 = Math.max(0, 1 - minCropH);
      v1 = 1;
    } else {
      v1 = clamp(v1, v0 + minCropH, 1);
    }
  }

  const cropPatch = {
    enabled: true,
    x: round6(u0),
    y: round6(v0),
    width: round6(u1 - u0),
    height: round6(v1 - v0),
  };
  if (animatedMode) {
    return { patch: { crop: cropPatch }, animatedMode: true };
  }

  const dl = (u0 - c0.x) * fullW;
  const dt = (v0 - c0.y) * fullH;
  const nextW = (u1 - u0) * fullW;
  const nextH = (v1 - v0) * fullH;
  const oldPointPage = layerLocalToPage(layer, sampled, { x: dl, y: dt });
  const signed = signedLayerScale(layer, sampled);
  const rad = (sampled.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const offsetX = -layer.pivot.x * nextW * signed.x;
  const offsetY = -layer.pivot.y * nextH * signed.y;
  const rotatedX = offsetX * cos - offsetY * sin;
  const rotatedY = offsetX * sin + offsetY * cos;
  const nextX = oldPointPage.x - sampled.x - layer.pivot.x * nextW - rotatedX;
  const nextY = oldPointPage.y - sampled.y - layer.pivot.y * nextH - rotatedY;
  return {
    patch: {
      x: round2(nextX),
      y: round2(nextY),
      width: round2(nextW),
      height: round2(nextH),
      crop: cropPatch,
    },
    animatedMode: false,
  };
}

export function sampleMotionPath(layer: Layer, currentPageTime: number): MotionPathSample | null {
  const motion = layer.motion;
  if (!motion || motion.enabled === false || motion.translate.length < 2) return null;
  const delay = motion.delay ?? 0;
  const pointAt = (pageAt: number): Point2D => {
    const sampled = sampleLayerEffects(layer, pageAt);
    return {
      x: layer.x + layer.pivot.x * layer.width + sampled.x,
      y: layer.y + layer.pivot.y * layer.height + sampled.y,
    };
  };
  const keyframes: MotionPathKeyframeNode[] = motion.translate.map((key) => {
    const pageAt = roundMilliseconds(layer.appearAt + delay + key.at);
    return {
      pageAt,
      point: pointAt(pageAt),
      active: Math.round(pageAt * 1000) === Math.round(currentPageTime * 1000),
    };
  });
  let tickBudget = MOTION_TICK_BUDGET;
  const segments: MotionPathSegment[] = [];
  for (let index = 0; index < keyframes.length - 1; index += 1) {
    const left = keyframes[index];
    const right = keyframes[index + 1];
    const key = motion.translate[index];
    if (key.easing === 'hold') {
      segments.push({ hold: true, points: [left.point, right.point], ticks: [] });
      continue;
    }
    const points: Point2D[] = [];
    for (let step = 0; step <= MOTION_STEPS; step += 1) {
      if (step === 0) {
        points.push(left.point);
      } else if (step === MOTION_STEPS) {
        points.push(right.point);
      } else {
        const at = left.pageAt + ((right.pageAt - left.pageAt) * step) / MOTION_STEPS;
        points.push(pointAt(at));
      }
    }
    const ticks: Point2D[] = [];
    const tickCount = Math.min(MOTION_TICKS, tickBudget);
    for (let tick = 1; tick <= tickCount; tick += 1) {
      const at = left.pageAt + ((right.pageAt - left.pageAt) * tick) / (MOTION_TICKS + 1);
      ticks.push(pointAt(at));
    }
    tickBudget -= tickCount;
    segments.push({ hold: false, points, ticks });
  }
  return { keyframes, segments };
}
/* ------------------------------------------------------------------------- */
/* M3.3 pen / shape motion-path editing geometry (canvas overlay)            */
/* ------------------------------------------------------------------------- */

/**
 * One visible tangent handle of a keyframe. Handles are only returned when a
 * side is non-zero, so sharp corners stay uncluttered; a zero handle means the
 * same as "no handle" throughout M3.3.
 */
export type MotionPathHandleNode = {
  index: number;
  side: 'in' | 'out';
  /** Keyframe point the stem grows from (absolute page pixels). */
  anchor: Point2D;
  /** Handle tip (absolute page pixels): anchor + the stored relative offset. */
  point: Point2D;
};

/**
 * Exact page-space cubic of one segment, used for hit-testing the curve. The
 * polyline in MotionPathSegment stays the primary visual; this cubic keeps
 * insertion identical to the drawn shape (de Casteljau).
 */
export type MotionPathCurveSegment = {
  index: number;
  hold: boolean;
  start: Point2D;
  end: Point2D;
  cubic: [Point2D, Point2D, Point2D, Point2D] | null;
};

/**
 * Pen-mode sampling. Unlike the legacy sampleMotionPath it keeps a base marker
 * for a layer with zero or one translation frames, exposes the tangent handles
 * and the exact per-segment cubic. The curve is built from the track itself
 * (not sampleLayerEffects), so it stays editable even when the motion switch is
 * temporarily off; playback and the canvas still read the track.
 */
export type MotionPathEditingSample = {
  keyframes: MotionPathKeyframeNode[];
  segments: MotionPathSegment[];
  handles: MotionPathHandleNode[];
  curves: MotionPathCurveSegment[];
  /** No translation frames yet: the sample only carries the base pose marker. */
  empty: boolean;
};

/** A nearest-point hit on a traversable segment, in page pixels. */
export type MotionPathInsertion = {
  segmentIndex: number;
  /** Spatial parameter along the cubic (or line), resolved inside [0, 1]. */
  parameter: number;
  point: Point2D;
  distance: number;
};

/** A click/drag smaller than this logical size never creates a shape track. */
export const MOTION_SHAPE_MIN_EXTENT = 8;

function editingSegmentPoint(
  left: TranslationKeyframe,
  right: TranslationKeyframe,
  fraction: number,
  curve: SpatialCubic | null,
  origin: Point2D,
): Point2D {
  const eased = evaluateEasing(left.easing, fraction, left.bezier);
  const local: SpatialPoint = (curve ? sampleSpatialSegment(left, right, eased) : null) ?? {
    x: left.x + (right.x - left.x) * eased,
    y: left.y + (right.y - left.y) * eased,
  };
  return { x: origin.x + local.x, y: origin.y + local.y };
}

/**
 * Pen-editing sample for the selected layer. Every frame is placed at
 * appearAt + delay + at (the same page time as the rest of the editor), the
 * polyline/ticks follow the eased, arc-length-matched spatial curve, and hold
 * segments stay dashed straight jumps.
 */
export function sampleMotionPathForEditing(
  layer: Layer,
  currentPageTime: number,
): MotionPathEditingSample {
  const motion = layer.motion;
  const keys = motion?.translate ?? [];
  const delay = roundMilliseconds(motion?.delay ?? 0);
  const origin = motionPathOrigin(layer);
  const keyframes: MotionPathKeyframeNode[] = [];
  if (keys.length === 0) {
    keyframes.push({
      pageAt: roundMilliseconds(layer.appearAt + delay),
      point: { x: origin.x, y: origin.y },
      active: false,
    });
  } else {
    for (const key of keys) {
      const pageAt = roundMilliseconds(layer.appearAt + delay + key.at);
      keyframes.push({
        pageAt,
        point: { x: origin.x + key.x, y: origin.y + key.y },
        active: Math.round(pageAt * 1000) === Math.round(currentPageTime * 1000),
      });
    }
  }

  const handles: MotionPathHandleNode[] = [];
  keys.forEach((key, index) => {
    const anchor = keyframes[index].point;
    for (const side of ['in', 'out'] as const) {
      // Terminal handles have no adjacent curve segment; hiding them prevents
      // closed-loop seam handles (e.g. out-4) from covering active out-0.
      if (keys.length > 1) {
        if (side === 'in' && index === 0) continue;
        if (side === 'out' && index === keys.length - 1) continue;
      }
      const handle = side === 'in' ? key.inHandle : key.outHandle;
      if (!handle || (handle.dx === 0 && handle.dy === 0)) continue;
      handles.push({
        index,
        side,
        anchor,
        point: { x: anchor.x + handle.dx, y: anchor.y + handle.dy },
      });
    }
  });

  const segments: MotionPathSegment[] = [];
  const curves: MotionPathCurveSegment[] = [];
  let tickBudget = MOTION_TICK_BUDGET;
  for (let index = 0; index < keys.length - 1; index += 1) {
    const left = keys[index];
    const right = keys[index + 1];
    const start = keyframes[index].point;
    const end = keyframes[index + 1].point;
    const localCurve = spatialCurveFor(left, right);
    const pageCurve: [Point2D, Point2D, Point2D, Point2D] | null = localCurve
      ? [
          { x: origin.x + localCurve[0].x, y: origin.y + localCurve[0].y },
          { x: origin.x + localCurve[1].x, y: origin.y + localCurve[1].y },
          { x: origin.x + localCurve[2].x, y: origin.y + localCurve[2].y },
          { x: origin.x + localCurve[3].x, y: origin.y + localCurve[3].y },
        ]
      : null;
    curves.push({
      index,
      hold: left.easing === 'hold',
      start,
      end,
      cubic: pageCurve,
    });
    if (left.easing === 'hold') {
      segments.push({ hold: true, points: [start, end], ticks: [] });
      continue;
    }
    const points: Point2D[] = [];
    for (let step = 0; step <= MOTION_STEPS; step += 1) {
      if (step === 0) points.push(start);
      else if (step === MOTION_STEPS) points.push(end);
      else points.push(editingSegmentPoint(left, right, step / MOTION_STEPS, localCurve, origin));
    }
    const ticks: Point2D[] = [];
    const tickCount = Math.min(MOTION_TICKS, tickBudget);
    for (let tick = 1; tick <= tickCount; tick += 1) {
      ticks.push(editingSegmentPoint(left, right, tick / (MOTION_TICKS + 1), localCurve, origin));
    }
    tickBudget -= tickCount;
    segments.push({ hold: false, points, ticks });
  }
  return { keyframes, segments, handles, curves, empty: keys.length === 0 };
}

/**
 * Nearest insertable point on one traversable segment (or all of them). Clicks
 * convert the resolved spatial parameter straight into insertMotionPathPoint,
 * so the new frame sits exactly under the pointer and the de Casteljau split
 * keeps the drawn curve unchanged. Hold segments and distances beyond
 * maxDistance are skipped.
 */
export function nearestMotionPathInsertion(
  layer: Layer,
  pagePoint: Point2D,
  maxDistance = Number.POSITIVE_INFINITY,
  onlySegment?: number,
): MotionPathInsertion | null {
  const keys = layer.motion?.translate ?? [];
  if (keys.length < 2) return null;
  const origin = motionPathOrigin(layer);
  const target = {
    x: finiteNumber(pagePoint.x) - origin.x,
    y: finiteNumber(pagePoint.y) - origin.y,
  };
  const scoped = Number.isInteger(onlySegment) && Number(onlySegment) >= 0;
  const first = scoped ? Number(onlySegment) : 0;
  const last = scoped ? Number(onlySegment) : keys.length - 2;
  let best: MotionPathInsertion | null = null;
  for (let index = first; index <= last; index += 1) {
    if (index < 0 || index >= keys.length - 1) continue;
    const left = keys[index];
    const right = keys[index + 1];
    if (left.easing === 'hold') continue;
    const curve = spatialCurveFor(left, right);
    let parameter: number;
    let local: SpatialPoint;
    if (curve) {
      parameter = nearestSpatialParameter(curve, target);
      local = sampleSpatialCubic(curve, parameter);
    } else {
      const dx = right.x - left.x;
      const dy = right.y - left.y;
      const lengthSq = dx * dx + dy * dy;
      parameter =
        lengthSq > 0
          ? clamp(((target.x - left.x) * dx + (target.y - left.y) * dy) / lengthSq, 0, 1)
          : 0;
      local = { x: left.x + dx * parameter, y: left.y + dy * parameter };
    }
    if (!Number.isFinite(parameter) || !Number.isFinite(local.x) || !Number.isFinite(local.y))
      continue;
    const distance = Math.hypot(local.x - target.x, local.y - target.y);
    if (distance > maxDistance) continue;
    if (best && distance >= best.distance) continue;
    best = {
      segmentIndex: index,
      parameter,
      point: { x: origin.x + local.x, y: origin.y + local.y },
      distance,
    };
  }
  return best;
}

/**
 * Normalized drag box for the U shape tools. Works in any drag direction and
 * square (Shift) grows the shorter axis to the longer one on both sides of the
 * start point, so a reverse diagonal still yields a proper square.
 */
export function motionShapeBounds(
  start: Point2D,
  current: Point2D,
  options: { square?: boolean } = {},
): Rect2D {
  const startX = finiteNumber(start.x);
  const startY = finiteNumber(start.y);
  let endX = finiteNumber(current.x);
  let endY = finiteNumber(current.y);
  if (options.square) {
    const side = Math.max(Math.abs(endX - startX), Math.abs(endY - startY));
    endX = startX + (endX < startX ? -side : side);
    endY = startY + (endY < startY ? -side : side);
  }
  return {
    x: Math.min(startX, endX),
    y: Math.min(startY, endY),
    width: Math.abs(endX - startX),
    height: Math.abs(endY - startY),
  };
}

/** A plain click or an accidental 1-2 px drag never produces a tiny track. */
export function isMeaningfulMotionShape(
  bounds: Rect2D | null | undefined,
  minimum = MOTION_SHAPE_MIN_EXTENT,
): boolean {
  return Boolean(bounds && bounds.width >= minimum && bounds.height >= minimum);
}
