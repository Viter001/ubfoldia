import type { Layer } from './project';
import { computeLayerFrame, type Rect2D } from './canvas-geometry';
import { sampleLayerEffects, setPropertyValueAt } from './effects';
import { layoutPageText } from './text-style';

/**
 * Pure static-arrangement maths shared by the 「图层」 panel toolbar and the
 * focused unit tests. Every function reads the *visual* pose (rotation, pivot,
 * animation-at-playhead, mirror) through `computeLayerFrame`, so alignment,
 * distribution and fit all agree with what the canvas actually shows.
 *
 * Nothing here dispatches commands: callers turn these updates into one
 * `layers.batchPatch` so a whole arrangement is a single undo step.
 */
export type ArrangementAlign =
  | 'left'
  | 'horizontal-center'
  | 'right'
  | 'top'
  | 'vertical-center'
  | 'bottom';
export type ArrangementAxis = 'horizontal' | 'vertical';
export type ArrangementFit = 'contain' | 'cover';
export type ArrangementTarget = 'canvas' | 'selection';

export type LayerArrangementUpdate = { layerId: string; patch: Partial<Layer> };
export type ArrangementBounds = Rect2D;

const MAX_SIZE = 20000;
const EPSILON = 0.005;

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

/** Visual AABB of one layer at the playhead. */
export function layerVisualAabb(layer: Layer, pageTime: number): Rect2D {
  return computeLayerFrame(layer, pageTime).aabb;
}

/** Union of the visual AABBs, or null for an empty group. */
export function unionVisualAabb(layers: readonly Layer[], pageTime: number): Rect2D | null {
  if (!layers.length) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const layer of layers) {
    const aabb = layerVisualAabb(layer, pageTime);
    minX = Math.min(minX, aabb.x);
    minY = Math.min(minY, aabb.y);
    maxX = Math.max(maxX, aabb.x + aabb.width);
    maxY = Math.max(maxY, aabb.y + aabb.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * Alignment baseline: a single layer always uses the artboard; a group uses
 * its union AABB unless the caller explicitly switches to the artboard.
 */
export function arrangementBounds(
  layers: readonly Layer[],
  target: ArrangementTarget,
  pageWidth: number,
  pageHeight: number,
  pageTime: number,
): ArrangementBounds {
  if (target === 'canvas' || layers.length <= 1) {
    return { x: 0, y: 0, width: pageWidth, height: pageHeight };
  }
  return unionVisualAabb(layers, pageTime) ?? { x: 0, y: 0, width: pageWidth, height: pageHeight };
}

function pushAxis(
  updates: LayerArrangementUpdate[],
  layer: Layer,
  axis: 'x' | 'y',
  next: number,
  pageTime: number,
): void {
  const rounded = round2(next);
  if (Math.abs(rounded - layer[axis]) <= EPSILON) return;
  const sampled = sampleLayerEffects(layer, pageTime);
  const point = { x: layer.x + sampled.x, y: layer.y + sampled.y };
  point[axis] = rounded + sampled[axis];
  updates.push({
    layerId: layer.id,
    patch: setPropertyValueAt(layer, 'position', point, pageTime),
  });
}

/** 6-way alignment; only the moving axis is written. */
export function alignLayerPatches(
  layers: readonly Layer[],
  align: ArrangementAlign,
  bounds: ArrangementBounds,
  pageTime: number,
): LayerArrangementUpdate[] {
  const updates: LayerArrangementUpdate[] = [];
  for (const layer of layers) {
    const aabb = layerVisualAabb(layer, pageTime);
    if (align === 'left') pushAxis(updates, layer, 'x', layer.x + (bounds.x - aabb.x), pageTime);
    else if (align === 'horizontal-center')
      pushAxis(
        updates,
        layer,
        'x',
        layer.x + (bounds.x + bounds.width / 2 - (aabb.x + aabb.width / 2)),
        pageTime,
      );
    else if (align === 'right')
      pushAxis(
        updates,
        layer,
        'x',
        layer.x + (bounds.x + bounds.width - (aabb.x + aabb.width)),
        pageTime,
      );
    else if (align === 'top')
      pushAxis(updates, layer, 'y', layer.y + (bounds.y - aabb.y), pageTime);
    else if (align === 'vertical-center')
      pushAxis(
        updates,
        layer,
        'y',
        layer.y + (bounds.y + bounds.height / 2 - (aabb.y + aabb.height / 2)),
        pageTime,
      );
    else
      pushAxis(
        updates,
        layer,
        'y',
        layer.y + (bounds.y + bounds.height - (aabb.y + aabb.height)),
        pageTime,
      );
  }
  return updates;
}

/**
 * Edge-to-edge distribution: the first and last layers stay put, the middle
 * layers are re-placed with one equal gap computed from their real visual
 * widths/heights (different sizes and locked members already filtered out by
 * the caller).
 */
export function distributeLayerPatches(
  layers: readonly Layer[],
  axis: ArrangementAxis,
  pageTime: number,
): LayerArrangementUpdate[] {
  if (layers.length < 3) return [];
  const key = axis === 'horizontal' ? 'x' : 'y';
  const sizeKey = axis === 'horizontal' ? 'width' : 'height';
  const items = layers
    .map((layer, index) => {
      const aabb = layerVisualAabb(layer, pageTime);
      return {
        layer,
        index,
        aabb,
        center: aabb[key] + aabb[sizeKey] / 2,
      };
    })
    .sort(
      (left, right) =>
        left.center - right.center || left.aabb[key] - right.aabb[key] || left.index - right.index,
    );
  const first = items[0];
  const last = items[items.length - 1];
  const span = last.aabb[key] + last.aabb[sizeKey] - first.aabb[key];
  const total = items.reduce((sum, item) => sum + item.aabb[sizeKey], 0);
  const updates: LayerArrangementUpdate[] = [];
  if (span >= total - EPSILON) {
    // Standard equal-gap distribution keeping first and last layers fixed.
    const gap = (span - total) / (items.length - 1);
    let cursor = first.aabb[key] + first.aabb[sizeKey];
    for (let index = 1; index < items.length - 1; index += 1) {
      const item = items[index];
      const target = cursor + gap;
      pushAxis(updates, item.layer, key, item.layer[key] + (target - item.aabb[key]), pageTime);
      cursor = target + item.aabb[sizeKey];
    }
    return updates;
  }
  // When overlapping layers exceed the outer span, distribute centers evenly
  // between first and last while clamping each item inside the union bounds.
  const minEdge = Math.min(...items.map((item) => item.aabb[key]));
  const maxEdge = Math.max(...items.map((item) => item.aabb[key] + item.aabb[sizeKey]));
  const step = (last.center - first.center) / (items.length - 1);
  for (let index = 1; index < items.length - 1; index += 1) {
    const item = items[index];
    const desiredStart = first.center + step * index - item.aabb[sizeKey] / 2;
    const clampedStart = Math.max(minEdge, Math.min(maxEdge - item.aabb[sizeKey], desiredStart));
    pushAxis(updates, item.layer, key, item.layer[key] + (clampedStart - item.aabb[key]), pageTime);
  }
  return updates;
}

/** Rebuild one layer's box around a requested visual centre. */
function resizedPatch(
  layer: Layer,
  width: number,
  height: number,
  centerX: number,
  centerY: number,
  pageTime: number,
): Partial<Layer> {
  const nextWidth = round2(width);
  const nextHeight = round2(height);
  const candidate = { ...layer, x: 0, y: 0, width: nextWidth, height: nextHeight };
  const frame = computeLayerFrame(candidate, pageTime);
  const x = round2(centerX - (frame.aabb.x + frame.aabb.width / 2) + frame.sampled.x);
  const y = round2(centerY - (frame.aabb.y + frame.aabb.height / 2) + frame.sampled.y);
  const moved =
    Math.abs(x - (layer.x + frame.sampled.x)) > EPSILON ||
    Math.abs(y - (layer.y + frame.sampled.y)) > EPSILON;
  const position = moved ? setPropertyValueAt(layer, 'position', { x, y }, pageTime) : {};
  const sizeSame =
    Math.abs(nextWidth - layer.width) <= EPSILON && Math.abs(nextHeight - layer.height) <= EPSILON;
  return sizeSame ? position : { width: nextWidth, height: nextHeight, ...position };
}

function containFactor(bounds: Rect2D, pageWidth: number, pageHeight: number): number {
  if (bounds.width <= 0 || bounds.height <= 0) return 1;
  return Math.min(pageWidth / bounds.width, pageHeight / bounds.height);
}

function coverFactor(bounds: Rect2D, pageWidth: number, pageHeight: number): number {
  if (bounds.width <= 0 || bounds.height <= 0) return 1;
  return Math.max(pageWidth / bounds.width, pageHeight / bounds.height);
}

/**
 * Project the artboard onto the centred layer's two local axes. Their covered
 * lengths are independent of pivot and mirror direction once centred.
 */
function coverSingleFactor(
  layer: Layer,
  pageWidth: number,
  pageHeight: number,
  pageTime: number,
): number {
  const sampled = sampleLayerEffects(layer, pageTime);
  const rad = (sampled.angle * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  return Math.max(
    (cos * pageWidth + sin * pageHeight) / (layer.width * Math.abs(sampled.scaleX)),
    (sin * pageWidth + cos * pageHeight) / (layer.height * Math.abs(sampled.scaleY)),
  );
}

/**
 * Contain / Cover. A single layer keeps its real visual posture; a group gets
 * one common factor about the union centre so relative geometry is preserved
 * instead of every member filling the artboard on its own.
 */
export function fitLayerPatches(
  layers: readonly Layer[],
  fit: ArrangementFit,
  pageWidth: number,
  pageHeight: number,
  pageTime: number,
): LayerArrangementUpdate[] {
  const union = unionVisualAabb(layers, pageTime);
  if (!union) return [];
  const centerX = pageWidth / 2;
  const centerY = pageHeight / 2;
  const requestedFactor =
    fit === 'contain'
      ? containFactor(union, pageWidth, pageHeight)
      : layers.length === 1
        ? coverSingleFactor(layers[0], pageWidth, pageHeight, pageTime)
        : coverFactor(union, pageWidth, pageHeight);
  const factor = layers.reduce(
    (maximum, layer) => Math.min(maximum, MAX_SIZE / Math.max(layer.width, layer.height)),
    requestedFactor,
  );
  if (!Number.isFinite(factor) || factor <= 0) return [];
  const unionCenterX = union.x + union.width / 2;
  const unionCenterY = union.y + union.height / 2;
  const updates: LayerArrangementUpdate[] = [];
  for (const layer of layers) {
    const aabb = layerVisualAabb(layer, pageTime);
    let width = round2(Math.min(MAX_SIZE, Math.max(1, layer.width * factor)));
    let height = round2(Math.min(MAX_SIZE, Math.max(1, layer.height * factor)));
    if (width <= 0 || height <= 0) return [];
    let fontPatch: Partial<Layer> = {};
    if (layer.type === 'text' && layer.textStyle?.frameMode === 'point') {
      // Point text renders at its natural measured height rather than stretching
      // to layer.height, so scale fontSize with the fit factor and re-measure
      // the natural box before centering.
      const nextFontSize = round2(Math.min(500, Math.max(1, layer.fontSize * factor)));
      const layout = layoutPageText({
        text: layer.text ?? '',
        fontSize: nextFontSize,
        align: layer.align,
        width,
        style: layer.textStyle,
      });
      height = round2(Math.min(MAX_SIZE, Math.max(1, layout.minHeight)));
      if (layer.textStyle.writingMode === 'vertical') {
        width = round2(Math.min(MAX_SIZE, Math.max(width, layout.contentWidth)));
      }
      if (Math.abs(nextFontSize - layer.fontSize) > EPSILON) {
        fontPatch = { fontSize: nextFontSize };
      }
    }
    const targetX = centerX + factor * (aabb.x + aabb.width / 2 - unionCenterX);
    const targetY = centerY + factor * (aabb.y + aabb.height / 2 - unionCenterY);
    const patch = {
      ...fontPatch,
      ...resizedPatch(layer, width, height, targetX, targetY, pageTime),
    };
    if (Object.keys(patch).length) updates.push({ layerId: layer.id, patch });
  }
  return updates;
}

/**
 * Mirror toggles. One explicit group semantic: if any member is not mirrored
 * the whole selection turns the mirror on, otherwise it turns it off.
 */
export function flipLayerPatches(
  layers: readonly Layer[],
  axis: ArrangementAxis,
): LayerArrangementUpdate[] {
  const key = axis === 'horizontal' ? 'flipX' : 'flipY';
  const allMirrored = layers.length > 0 && layers.every((layer) => Boolean(layer[key]));
  return layers.map((layer) => ({ layerId: layer.id, patch: { [key]: !allMirrored } }));
}
