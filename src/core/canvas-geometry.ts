import type { Layer, Page } from './project';
import { sampleLayerEffects, setPropertyValueAt, type SampledLayerEffects } from './effects';
import { layerVisibleOnTrack } from './timeline';
import { roundMilliseconds } from './timeline-model';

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

export type SnapLine = { at: number; from: number; to: number };
export type SnapTargets = { vertical: SnapLine[]; horizontal: SnapLine[] };
export type SnapGuide = {
  orientation: 'vertical' | 'horizontal';
  at: number;
  from: number;
  to: number;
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

function nearestSnapLine(
  at: number,
  lines: readonly SnapLine[],
  threshold: number,
): SnapLine | null {
  let best: SnapLine | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const line of lines) {
    const distance = Math.abs(line.at - at);
    if (distance <= threshold && distance < bestDistance) {
      best = line;
      bestDistance = distance;
    }
  }
  return best;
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

export function layerLocalToPage(
  layer: Layer,
  sampled: SampledLayerEffects,
  local: Point2D,
): Point2D {
  const px = layer.pivot.x * layer.width;
  const py = layer.pivot.y * layer.height;
  const ox = (local.x - px) * sampled.scaleX;
  const oy = (local.y - py) * sampled.scaleY;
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
  return {
    x: px + rotatedX / guardedScale(sampled.scaleX),
    y: py + rotatedY / guardedScale(sampled.scaleY),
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
  const rad = (frame.sampled.angle * Math.PI) / 180;
  const flip = frame.sampled.scaleY < 0 ? -1 : 1;
  return {
    x: frame.handles.n.x + Math.sin(rad) * distance * flip,
    y: frame.handles.n.y - Math.cos(rad) * distance * flip,
  };
}

export function collectSnapTargets(
  page: Page,
  projectWidth: number,
  projectHeight: number,
  excludeLayerId: string,
  pageTime: number,
): SnapTargets {
  const width = finiteNumber(projectWidth);
  const height = finiteNumber(projectHeight);
  const vertical: SnapLine[] = [
    { at: 0, from: 0, to: height },
    { at: width / 2, from: 0, to: height },
    { at: width, from: 0, to: height },
  ];
  const horizontal: SnapLine[] = [
    { at: 0, from: 0, to: width },
    { at: height / 2, from: 0, to: width },
    { at: height, from: 0, to: width },
  ];
  for (const item of page.layers) {
    if (item.id === excludeLayerId) continue;
    if (!layerVisibleOnTrack(page, item, pageTime)) continue;
    const { aabb } = computeLayerFrame(item, pageTime);
    const right = aabb.x + aabb.width;
    const bottom = aabb.y + aabb.height;
    vertical.push(
      { at: aabb.x, from: aabb.y, to: bottom },
      { at: aabb.x + aabb.width / 2, from: aabb.y, to: bottom },
      { at: right, from: aabb.y, to: bottom },
    );
    horizontal.push(
      { at: aabb.y, from: aabb.x, to: right },
      { at: aabb.y + aabb.height / 2, from: aabb.x, to: right },
      { at: bottom, from: aabb.x, to: right },
    );
  }
  return { vertical, horizontal };
}

export function solvePositionSnap(
  movingAabb: Rect2D,
  deltaPage: Point2D,
  targets: SnapTargets,
  thresholdPage: number,
): { dx: number; dy: number; guides: SnapGuide[] } {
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
      if (line) {
        const offset = line.at - edge;
        if (!bestX || Math.abs(offset) < Math.abs(bestX.offset)) bestX = { offset, line };
      }
    }
    const yEdges = [shifted.y, shifted.y + shifted.height / 2, shifted.y + shifted.height];
    for (const edge of yEdges) {
      const line = nearestSnapLine(edge, targets.horizontal, threshold);
      if (line) {
        const offset = line.at - edge;
        if (!bestY || Math.abs(offset) < Math.abs(bestY.offset)) bestY = { offset, line };
      }
    }
  }
  const guides: SnapGuide[] = [];
  if (bestX) {
    guides.push({
      orientation: 'vertical',
      at: bestX.line.at,
      from: Math.min(shifted.y, bestX.line.from),
      to: Math.max(shifted.y + shifted.height, bestX.line.to),
    });
  }
  if (bestY) {
    guides.push({
      orientation: 'horizontal',
      at: bestY.line.at,
      from: Math.min(shifted.x, bestY.line.from),
      to: Math.max(shifted.x + shifted.width, bestY.line.to),
    });
  }
  return {
    dx: deltaPage.x + (bestX ? bestX.offset : 0),
    dy: deltaPage.y + (bestY ? bestY.offset : 0),
    guides,
  };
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

function snapEdgeSize(
  anchorCoordinate: number,
  sign: 1 | -1,
  scale: number,
  size: number,
  minSize: number,
  lines: readonly SnapLine[],
  threshold: number,
): { size: number; line: SnapLine } | null {
  if (Math.abs(scale) < SCALE_GUARD) return null;
  const edge = anchorCoordinate + sign * size * scale;
  const line = nearestSnapLine(edge, lines, threshold);
  if (!line) return null;
  const next =
    sign > 0 ? (line.at - anchorCoordinate) / scale : (anchorCoordinate - line.at) / scale;
  if (!Number.isFinite(next) || next < minSize) return null;
  return { size: next, line };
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
  const horizontal = movesLeft || movesRight;
  const vertical = movesTop || movesBottom;
  const corner = horizontal && vertical;
  const signX: 1 | -1 = movesRight ? 1 : -1;
  const signY: 1 | -1 = movesBottom ? 1 : -1;

  let nextW = horizontal ? (movesLeft ? layer.width - local.x : local.x) : layer.width;
  let nextH = vertical ? (movesTop ? layer.height - local.y : local.y) : layer.height;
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
  let snappedX: SnapLine | null = null;
  let snappedY: SnapLine | null = null;
  const threshold = finiteNumber(options.snapThresholdPage ?? 0);
  const targets = options.snapTargets;
  if (targets && threshold > 0 && Math.abs(sampled.angle) < SCALE_GUARD) {
    if (keepAspect) {
      const trySnapX = (): boolean => {
        const snap = snapEdgeSize(
          anchorPage.x,
          signX,
          sampled.scaleX,
          nextW,
          minSize,
          targets.vertical,
          threshold,
        );
        if (!snap) return false;
        const candidateH = snap.size / ratio;
        if (candidateH < minSize) return false;
        nextW = snap.size;
        nextH = candidateH;
        snappedX = snap.line;
        return true;
      };
      const trySnapY = (): boolean => {
        const snap = snapEdgeSize(
          anchorPage.y,
          signY,
          sampled.scaleY,
          nextH,
          minSize,
          targets.horizontal,
          threshold,
        );
        if (!snap) return false;
        const candidateW = snap.size * ratio;
        if (candidateW < minSize) return false;
        nextH = snap.size;
        nextW = candidateW;
        snappedY = snap.line;
        return true;
      };
      const primary = dominantX ? trySnapX : trySnapY;
      const secondary = dominantX ? trySnapY : trySnapX;
      if (!primary()) secondary();
    } else {
      if (horizontal) {
        const snap = snapEdgeSize(
          anchorPage.x,
          signX,
          sampled.scaleX,
          nextW,
          minSize,
          targets.vertical,
          threshold,
        );
        if (snap) {
          nextW = snap.size;
          snappedX = snap.line;
        }
      }
      if (vertical) {
        const snap = snapEdgeSize(
          anchorPage.y,
          signY,
          sampled.scaleY,
          nextH,
          minSize,
          targets.horizontal,
          threshold,
        );
        if (snap) {
          nextH = snap.size;
          snappedY = snap.line;
        }
      }
    }
  }

  const boxLeft = horizontal
    ? movesLeft
      ? anchorPage.x - nextW * sampled.scaleX
      : anchorPage.x
    : anchorPage.x - (layer.width * sampled.scaleX) / 2;
  const boxRight = horizontal
    ? boxLeft + nextW * sampled.scaleX
    : boxLeft + layer.width * sampled.scaleX;
  const boxTop = vertical
    ? movesTop
      ? anchorPage.y - nextH * sampled.scaleY
      : anchorPage.y
    : anchorPage.y - (layer.height * sampled.scaleY) / 2;
  const boxBottom = vertical
    ? boxTop + nextH * sampled.scaleY
    : boxTop + layer.height * sampled.scaleY;
  if (
    snappedX &&
    horizontal &&
    Math.abs(anchorPage.x + signX * nextW * sampled.scaleX - snappedX.at) <= 1e-6
  ) {
    guides.push({
      orientation: 'vertical',
      at: snappedX.at,
      from: Math.min(snappedX.from, boxTop),
      to: Math.max(snappedX.to, boxBottom),
    });
  }
  if (
    snappedY &&
    vertical &&
    Math.abs(anchorPage.y + signY * nextH * sampled.scaleY - snappedY.at) <= 1e-6
  ) {
    guides.push({
      orientation: 'horizontal',
      at: snappedY.at,
      from: Math.min(snappedY.from, boxLeft),
      to: Math.max(snappedY.to, boxRight),
    });
  }

  const rad = (sampled.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const offsetX = (anchor.x - layer.pivot.x) * nextW * sampled.scaleX;
  const offsetY = (anchor.y - layer.pivot.y) * nextH * sampled.scaleY;
  const rotatedX = offsetX * cos - offsetY * sin;
  const rotatedY = offsetX * sin + offsetY * cos;
  const nextX = anchorPage.x - sampled.x - layer.pivot.x * nextW - rotatedX;
  const nextY = anchorPage.y - sampled.y - layer.pivot.y * nextH - rotatedY;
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
  const pivot = pivotPageOf(layer, sampled);
  const rad = (sampled.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const toLocalOffset = (point: Point2D): Point2D => {
    const dx = point.x - pivot.x;
    const dy = point.y - pivot.y;
    return {
      x: (dx * cos + dy * sin) / guardedScale(sampled.scaleX),
      y: (-dx * sin + dy * cos) / guardedScale(sampled.scaleY),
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
    nx = snapNormalized(nx, layer.width * sampled.scaleX, threshold);
    ny = snapNormalized(ny, layer.height * sampled.scaleY, threshold);
  }
  const dpx = (nx - layer.pivot.x) * layer.width;
  const dpy = (ny - layer.pivot.y) * layer.height;
  const rad = (sampled.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rotatedX = dpx * sampled.scaleX * cos - dpy * sampled.scaleY * sin;
  const rotatedY = dpx * sampled.scaleX * sin + dpy * sampled.scaleY * cos;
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
  const rad = (sampled.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const offsetX = -layer.pivot.x * nextW * sampled.scaleX;
  const offsetY = -layer.pivot.y * nextH * sampled.scaleY;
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
