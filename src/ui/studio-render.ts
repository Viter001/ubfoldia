import type {
  StudioAdjustments,
  StudioBlendMode,
  StudioDocument,
  StudioImageLayer,
  StudioLayer,
  StudioShapeLayer,
  StudioTextLayer,
} from '../core/studio-model';
import { drawSharedText } from '../core/text-style';
import type { Point, Rect } from '../core/studio-pixel';
import type { ResizeHandleId, SnapGuide, SnapTargets } from '../core/canvas-geometry';

/**
 * 素材处理画布的共享渲染器与几何。
 *
 * 预览与导出都调用 drawStudioDocument（只是传入的变换不同），保证所见即
 * 所得；几何函数复用 canvas-geometry 的视口/吸附数学，但图层变换是
 * 静态模型（中心旋转 + 翻转），不涉及时间轴。
 */

export type StudioMatrix = { a: number; b: number; c: number; d: number; e: number; f: number };

export type StudioAssetImage = {
  image: CanvasImageSource;
  width: number;
  height: number;
  /** 素材 contentVersion，用于缓存与热刷新。 */
  version: number;
};

export type StudioPixelImage = {
  canvas: CanvasImageSource;
  width: number;
  height: number;
  /** 每次像素修改递增，渲染缓存据此失效。 */
  revision: number;
};

export type StudioRenderSource = {
  asset(assetId: string): StudioAssetImage | null;
  mask(layerId: string): StudioPixelImage | null;
  paint(layerId: string): StudioPixelImage | null;
};

export type StudioRenderOptions = {
  /** 原图对比：该图片层忽略蒙版与调色。 */
  compareLayerId?: string | null;
  /** false 时跳过画布底色，用于导出单个透明图层。 */
  background?: boolean;
};

type LayerFrame = Pick<
  StudioLayer,
  'x' | 'y' | 'width' | 'height' | 'rotation' | 'flipX' | 'flipY'
>;

const DEG = Math.PI / 180;
const MIN_SIZE = 4;
const DEFAULT_SURFACE_LIMIT = 8192;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function round2(value: number): number {
  const dot = Math.round(value * 100) / 100;
  return dot === 0 ? 0 : dot;
}

/** Layer-local (0..w, 0..h) to document pixels. */
export function studioLayerMatrix(layer: LayerFrame): StudioMatrix {
  const angle = finite(layer.rotation) * DEG;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const flipX = layer.flipX ? -1 : 1;
  const flipY = layer.flipY ? -1 : 1;
  const a = cos * flipX;
  const b = sin * flipX;
  const c = -sin * flipY;
  const d = cos * flipY;
  const cx = layer.x + layer.width / 2;
  const cy = layer.y + layer.height / 2;
  return {
    a,
    b,
    c,
    d,
    e: cx - (a * layer.width) / 2 - (c * layer.height) / 2,
    f: cy - (b * layer.width) / 2 - (d * layer.height) / 2,
  };
}

export function studioLayerLocalToDoc(layer: LayerFrame, point: Point): Point {
  const m = studioLayerMatrix(layer);
  return { x: m.a * point.x + m.c * point.y + m.e, y: m.b * point.x + m.d * point.y + m.f };
}

/** Document pixels to layer-local, undoing rotation and flips. */
export function studioLayerDocToLocal(layer: LayerFrame, point: Point): Point {
  const angle = finite(layer.rotation) * DEG;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const flipX = layer.flipX ? -1 : 1;
  const flipY = layer.flipY ? -1 : 1;
  const cx = layer.x + layer.width / 2;
  const cy = layer.y + layer.height / 2;
  const dx = finite(point.x) - cx;
  const dy = finite(point.y) - cy;
  const rotatedX = dx * cos + dy * sin;
  const rotatedY = -dx * sin + dy * cos;
  return { x: rotatedX * flipX + layer.width / 2, y: rotatedY * flipY + layer.height / 2 };
}

export function studioLayerCorners(layer: LayerFrame): {
  nw: Point;
  ne: Point;
  se: Point;
  sw: Point;
} {
  const m = studioLayerMatrix(layer);
  const at = (x: number, y: number) => ({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f });
  return {
    nw: at(0, 0),
    ne: at(layer.width, 0),
    se: at(layer.width, layer.height),
    sw: at(0, layer.height),
  };
}

export function studioLayerHandles(layer: LayerFrame): Record<ResizeHandleId, Point> {
  const m = studioLayerMatrix(layer);
  const at = (x: number, y: number) => ({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f });
  return {
    nw: at(0, 0),
    n: at(layer.width / 2, 0),
    ne: at(layer.width, 0),
    e: at(layer.width, layer.height / 2),
    se: at(layer.width, layer.height),
    s: at(layer.width / 2, layer.height),
    sw: at(0, layer.height),
    w: at(0, layer.height / 2),
  };
}

export function studioLayerAabb(layer: LayerFrame): Rect {
  const corners = studioLayerCorners(layer);
  const xs = [corners.nw.x, corners.ne.x, corners.se.x, corners.sw.x];
  const ys = [corners.nw.y, corners.ne.y, corners.se.y, corners.sw.y];
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** Rotation handle above the top edge, offset in document pixels. */
export function studioRotationHandle(layer: LayerFrame, offsetPage: number): Point {
  const m = studioLayerMatrix(layer);
  const at = (x: number, y: number) => ({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f });
  const top = at(layer.width / 2, 0);
  const angle = finite(layer.rotation) * DEG;
  const sign = layer.flipY ? -1 : 1;
  return {
    x: top.x + Math.sin(angle) * offsetPage * sign,
    y: top.y - Math.cos(angle) * offsetPage * sign,
  };
}

export function studioCropIsIdentity(crop: StudioImageLayer['crop']): boolean {
  return (
    !crop ||
    (crop.left <= 0.0001 && crop.top <= 0.0001 && crop.right >= 0.9999 && crop.bottom >= 0.9999)
  );
}

/** Cropped source rectangle in source-image pixels. */
export function studioSourceRect(
  layer: StudioImageLayer,
  asset: { width: number; height: number },
): Rect {
  const crop = layer.crop ?? { left: 0, top: 0, right: 1, bottom: 1 };
  const left = clamp(finite(crop.left), 0, 1);
  const top = clamp(finite(crop.top), 0, 1);
  const right = clamp(finite(crop.right), 0, 1);
  const bottom = clamp(finite(crop.bottom), 0, 1);
  const x = left * asset.width;
  const y = top * asset.height;
  const width = Math.max(1, (right - left) * asset.width);
  const height = Math.max(1, (bottom - top) * asset.height);
  return { x, y, width, height };
}

/**
 * Map a document point into the image's original pixel coordinates. Masks are
 * stored at source resolution (design §5.2), so brush strokes convert here.
 */
export function studioDocToSourcePoint(
  layer: StudioImageLayer,
  asset: { width: number; height: number },
  point: Point,
): Point {
  const local = studioLayerDocToLocal(layer, point);
  const rect = studioSourceRect(layer, asset);
  const u = layer.width === 0 ? 0 : local.x / layer.width;
  const v = layer.height === 0 ? 0 : local.y / layer.height;
  return { x: rect.x + u * rect.width, y: rect.y + v * rect.height };
}

/** Source pixels per document pixel for brush sizing. */
export function studioSourceScale(
  layer: StudioImageLayer,
  asset: { width: number; height: number },
): number {
  const rect = studioSourceRect(layer, asset);
  const sx = rect.width / Math.max(1e-6, layer.width);
  const sy = rect.height / Math.max(1e-6, layer.height);
  return Math.max(0.0001, (sx + sy) / 2);
}

function invertMatrix(m: StudioMatrix): StudioMatrix {
  const det = m.a * m.d - m.b * m.c;
  const guarded = Math.abs(det) < 1e-12 ? (det < 0 ? -1e-12 : 1e-12) : det;
  return {
    a: m.d / guarded,
    b: -m.b / guarded,
    c: -m.c / guarded,
    d: m.a / guarded,
    e: (m.c * m.f - m.d * m.e) / guarded,
    f: (m.b * m.e - m.a * m.f) / guarded,
  };
}

function composeMatrix(outer: StudioMatrix, inner: StudioMatrix): StudioMatrix {
  return {
    a: outer.a * inner.a + outer.c * inner.b,
    b: outer.b * inner.a + outer.d * inner.b,
    c: outer.a * inner.c + outer.c * inner.d,
    d: outer.b * inner.c + outer.d * inner.d,
    e: outer.a * inner.e + outer.c * inner.f + outer.e,
    f: outer.b * inner.e + outer.d * inner.f + outer.f,
  };
}

/** Affine mapping document pixels to the image's original pixels (mask space). */
export function studioDocToSourceTransform(
  layer: StudioImageLayer,
  asset: { width: number; height: number },
): StudioMatrix {
  const rect = studioSourceRect(layer, asset);
  const inverse = invertMatrix(studioLayerMatrix(layer));
  const scaleX = rect.width / Math.max(1e-6, layer.width);
  const scaleY = rect.height / Math.max(1e-6, layer.height);
  return composeMatrix({ a: scaleX, b: 0, c: 0, d: scaleY, e: rect.x, f: rect.y }, inverse);
}

/** Affine mapping the mask's source pixels to document pixels (selection erase). */
export function studioSourceToDocTransform(
  layer: StudioImageLayer,
  asset: { width: number; height: number },
): StudioMatrix {
  const rect = studioSourceRect(layer, asset);
  const scaleX = layer.width / Math.max(1e-6, rect.width);
  const scaleY = layer.height / Math.max(1e-6, rect.height);
  return composeMatrix(studioLayerMatrix(layer), {
    a: scaleX,
    b: 0,
    c: 0,
    d: scaleY,
    e: -rect.x * scaleX,
    f: -rect.y * scaleY,
  });
}

export function blendOperation(mode: StudioBlendMode): GlobalCompositeOperation {
  return mode === 'normal' ? 'source-over' : (mode as GlobalCompositeOperation);
}

/** CSS filter approximating the four non-destructive adjustments. */
export function adjustmentsFilter(adjustments: StudioAdjustments | undefined): string {
  if (!adjustments) return 'none';
  const parts: string[] = [];
  const brightness = clamp(finite(adjustments.brightness), -100, 100);
  const contrast = clamp(finite(adjustments.contrast), -100, 100);
  const saturation = clamp(finite(adjustments.saturation), -100, 100);
  const temperature = clamp(finite(adjustments.temperature), -100, 100);
  if (brightness !== 0) parts.push('brightness(' + (1 + (brightness / 100) * 0.75) + ')');
  if (contrast !== 0) parts.push('contrast(' + (1 + (contrast / 100) * 0.75) + ')');
  if (saturation !== 0) parts.push('saturate(' + (1 + saturation / 100) + ')');
  if (temperature > 0) {
    parts.push('sepia(' + (temperature / 100) * 0.5 + ')');
    parts.push('saturate(' + (1 + (temperature / 100) * 0.35) + ')');
  } else if (temperature < 0) {
    const amount = -temperature / 100;
    // Apply the complementary tint while preserving the original hues near zero.
    parts.push('invert(1) sepia(' + amount * 0.5 + ') invert(1)');
    parts.push('saturate(' + (1 - amount * 0.15) + ')');
  }
  return parts.length ? parts.join(' ') : 'none';
}

/** Canvas-edges and sibling-layer edges used while dragging. */
export function collectStudioSnapTargets(
  doc: StudioDocument,
  excludeLayerId: string | null,
): SnapTargets {
  const width = doc.width;
  const height = doc.height;
  const vertical: SnapTargets['vertical'] = [
    { at: 0, from: 0, to: height },
    { at: width / 2, from: 0, to: height },
    { at: width, from: 0, to: height },
  ];
  const horizontal: SnapTargets['horizontal'] = [
    { at: 0, from: 0, to: width },
    { at: height / 2, from: 0, to: width },
    { at: height, from: 0, to: width },
  ];
  for (const layer of doc.layers) {
    if (layer.id === excludeLayerId || !layer.visible) continue;
    const box = studioLayerAabb(layer);
    const right = box.x + box.width;
    const bottom = box.y + box.height;
    vertical.push(
      { at: box.x, from: box.y, to: bottom },
      { at: box.x + box.width / 2, from: box.y, to: bottom },
      { at: right, from: box.y, to: bottom },
    );
    horizontal.push(
      { at: box.y, from: box.x, to: right },
      { at: box.y + box.height / 2, from: box.x, to: right },
      { at: bottom, from: box.x, to: right },
    );
  }
  return { vertical, horizontal };
}

const HANDLE_ANCHOR: Record<ResizeHandleId, Point> = {
  nw: { x: 1, y: 1 },
  n: { x: 0.5, y: 1 },
  ne: { x: 0, y: 1 },
  e: { x: 0, y: 0.5 },
  se: { x: 0, y: 0 },
  s: { x: 0.5, y: 0 },
  sw: { x: 1, y: 0 },
  w: { x: 1, y: 0.5 },
};

export type StudioResizeOptions = {
  keepAspect: boolean;
  minSize?: number;
  snapTargets?: SnapTargets;
  snapThresholdPage?: number;
};

/**
 * 8-way resize keeping the opposite anchor fixed. Sizes are solved in layer
 * local space, so rotated layers resize along their own axes.
 */
export function solveStudioResize(
  layer: LayerFrame,
  handle: ResizeHandleId,
  pointerPage: Point,
  options: StudioResizeOptions,
): { patch: Partial<StudioLayer>; guides: SnapGuide[] } {
  const width = Math.max(1, finite(layer.width, 1));
  const height = Math.max(1, finite(layer.height, 1));
  const minSize = Math.max(1, finite(options.minSize ?? MIN_SIZE, MIN_SIZE));
  const local = studioLayerDocToLocal(layer, pointerPage);
  const anchor = HANDLE_ANCHOR[handle];
  const anchorLocal = { x: anchor.x * width, y: anchor.y * height };
  const movesLeft = handle.includes('w');
  const movesRight = handle.includes('e');
  const movesTop = handle.includes('n');
  const movesBottom = handle.includes('s');
  const horizontal = movesLeft || movesRight;
  const vertical = movesTop || movesBottom;
  const signX = movesRight ? 1 : -1;
  const signY = movesBottom ? 1 : -1;

  let nextW = horizontal ? Math.abs(local.x - anchorLocal.x) : width;
  let nextH = vertical ? Math.abs(local.y - anchorLocal.y) : height;
  nextW = Math.max(minSize, finite(nextW, width));
  nextH = Math.max(minSize, finite(nextH, height));

  const keepAspect = options.keepAspect && horizontal && vertical;
  if (keepAspect) {
    const factorX = nextW / width;
    const factorY = nextH / height;
    if (Math.abs(factorX - 1) >= Math.abs(factorY - 1)) {
      nextH = Math.max(minSize, nextW * (height / width));
    } else {
      nextW = Math.max(minSize, nextH * (width / height));
    }
  }

  const angle = finite(layer.rotation) * DEG;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const flipX = layer.flipX ? -1 : 1;
  const flipY = layer.flipY ? -1 : 1;
  const anchorPage = studioLayerLocalToDoc(layer, anchorLocal);
  const offsetX = (0.5 - anchor.x) * nextW * flipX;
  const offsetY = (0.5 - anchor.y) * nextH * flipY;
  const centerX = anchorPage.x + offsetX * cos - offsetY * sin;
  const centerY = anchorPage.y + offsetX * sin + offsetY * cos;

  const patch: Partial<StudioLayer> = {
    x: round2(centerX - nextW / 2),
    y: round2(centerY - nextH / 2),
    width: round2(nextW),
    height: round2(nextH),
  };

  const guides: SnapGuide[] = [];
  const targets = options.snapTargets;
  const threshold = finite(options.snapThresholdPage ?? 0);
  // Axis-aligned edges can snap directly; rotated boxes keep their own axes.
  if (targets && threshold > 0 && Math.abs(angle) < 1e-6) {
    const rightEdge = signX * flipX > 0;
    const bottomEdge = signY * flipY > 0;
    const nearest = (value: number, lines: SnapTargets['vertical']) => {
      let best: { at: number; line: (typeof lines)[number] } | null = null;
      for (const line of lines) {
        const distance = Math.abs(line.at - value);
        if (distance <= threshold && (!best || distance < Math.abs(best.at - value))) {
          best = { at: line.at, line };
        }
      }
      return best;
    };
    if (horizontal) {
      const edgeX = rightEdge ? patch.x! + patch.width! : patch.x!;
      const snap = nearest(edgeX, targets.vertical);
      if (snap) {
        if (rightEdge) patch.width = round2(Math.max(minSize, snap.at - patch.x!));
        else {
          const right = patch.x! + patch.width!;
          patch.x = round2(snap.at);
          patch.width = round2(Math.max(minSize, right - snap.at));
        }
        guides.push({
          orientation: 'vertical',
          at: snap.at,
          from: Math.min(patch.y!, snap.line.from),
          to: Math.max(patch.y! + patch.height!, snap.line.to),
        });
      }
    }
    if (vertical) {
      const edgeY = bottomEdge ? patch.y! + patch.height! : patch.y!;
      const snap = nearest(edgeY, targets.horizontal);
      if (snap) {
        if (bottomEdge) patch.height = round2(Math.max(minSize, snap.at - patch.y!));
        else {
          const bottom = patch.y! + patch.height!;
          patch.y = round2(snap.at);
          patch.height = round2(Math.max(minSize, bottom - snap.at));
        }
        guides.push({
          orientation: 'horizontal',
          at: snap.at,
          from: Math.min(patch.x!, snap.line.from),
          to: Math.max(patch.x! + patch.width!, snap.line.to),
        });
      }
    }
  }

  return { patch, guides };
}

export function solveStudioRotation(
  layer: LayerFrame,
  startAngle: number,
  startPage: Point,
  currentPage: Point,
  snap15: boolean,
): { angle: number; patch: Partial<StudioLayer> } {
  const center = { x: layer.x + layer.width / 2, y: layer.y + layer.height / 2 };
  const startRad = Math.atan2(startPage.y - center.y, startPage.x - center.x);
  const currentRad = Math.atan2(currentPage.y - center.y, currentPage.x - center.x);
  const delta = ((currentRad - startRad) * 180) / Math.PI;
  let angle = finite(startAngle) + delta;
  if (snap15) angle = Math.round(angle / 15) * 15;
  angle = round2(clamp(angle, -3600, 3600));
  return { angle, patch: { rotation: angle } };
}

/** Topmost hit layer in document coordinates; skips hidden/locked layers. */
export function hitStudioLayer(
  doc: StudioDocument,
  point: Point,
  options: { skipLocked?: boolean; skipHidden?: boolean } = {},
): StudioLayer | null {
  for (let index = doc.layers.length - 1; index >= 0; index -= 1) {
    const layer = doc.layers[index];
    if (options.skipHidden !== false && !layer.visible) continue;
    if (options.skipLocked !== false && layer.locked) continue;
    const local = studioLayerDocToLocal(layer, point);
    if (local.x >= 0 && local.y >= 0 && local.x <= layer.width && local.y <= layer.height) {
      return layer;
    }
  }
  return null;
}

type SurfaceFactory = (width: number, height: number) => HTMLCanvasElement;

type CachedSurface = { key: string; canvas: HTMLCanvasElement };

function defaultSurfaceFactory(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('CANVAS_UNAVAILABLE');
  return ctx;
}

function drawMissingPlaceholder(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): void {
  ctx.save();
  ctx.fillStyle = 'rgba(120, 120, 120, 0.18)';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = 'rgba(220, 90, 90, 0.9)';
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 6]);
  ctx.strokeRect(1, 1, Math.max(0, width - 2), Math.max(0, height - 2));
  ctx.moveTo(0, 0);
  ctx.lineTo(width, height);
  ctx.moveTo(width, 0);
  ctx.lineTo(0, height);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(220, 90, 90, 0.95)';
  ctx.font = '600 14px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('源图缺失', width / 2, height / 2);
  ctx.restore();
}

function drawShapeLayer(ctx: CanvasRenderingContext2D, layer: StudioShapeLayer): void {
  const width = layer.width;
  const height = layer.height;
  ctx.save();
  ctx.beginPath();
  if (layer.shape === 'ellipse') {
    ctx.ellipse(
      width / 2,
      height / 2,
      Math.abs(width / 2),
      Math.abs(height / 2),
      0,
      0,
      Math.PI * 2,
    );
  } else if (layer.shape === 'line' || layer.shape === 'arrow') {
    ctx.moveTo(0, 0);
    ctx.lineTo(width, height);
  } else {
    const radius =
      layer.shape === 'rounded-rect'
        ? clamp(finite(layer.cornerRadius), 0, Math.min(width, height) / 2)
        : 0;
    if (radius > 0 && typeof ctx.roundRect === 'function')
      ctx.roundRect(0, 0, width, height, radius);
    else ctx.rect(0, 0, width, height);
  }
  if (layer.fill && layer.shape !== 'line' && layer.shape !== 'arrow') {
    ctx.fillStyle = layer.fill;
    ctx.fill();
  }
  if (layer.stroke && layer.strokeWidth > 0) {
    ctx.strokeStyle = layer.stroke;
    ctx.lineWidth = Math.max(0.5, layer.strokeWidth);
    ctx.lineCap = 'round';
    ctx.stroke();
  }
  if (layer.shape === 'arrow') {
    const angle = Math.atan2(height, width);
    const head = Math.max(8, Math.min(48, Math.hypot(width, height) * 0.18));
    ctx.beginPath();
    ctx.moveTo(width, height);
    ctx.lineTo(
      width - head * Math.cos(angle - Math.PI / 7),
      height - head * Math.sin(angle - Math.PI / 7),
    );
    ctx.moveTo(width, height);
    ctx.lineTo(
      width - head * Math.cos(angle + Math.PI / 7),
      height - head * Math.sin(angle + Math.PI / 7),
    );
    ctx.strokeStyle = layer.stroke ?? layer.fill ?? '#222222';
    ctx.lineWidth = Math.max(0.5, layer.strokeWidth || 2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawTextLayer(ctx: CanvasRenderingContext2D, layer: StudioTextLayer): void {
  drawSharedText(ctx, layer.style, {
    x: 0,
    y: 0,
    width: layer.width,
    height: layer.height,
  });
}

export class StudioRenderer {
  private surfaces = new Map<string, CachedSurface>();

  constructor(private readonly factory: SurfaceFactory = defaultSurfaceFactory) {}

  invalidate(layerId?: string): void {
    if (layerId) this.surfaces.delete(layerId);
    else this.surfaces.clear();
  }

  /** Draw the whole document in document coordinates (caller sets the transform). */
  draw(
    ctx: CanvasRenderingContext2D,
    doc: StudioDocument,
    source: StudioRenderSource,
    options: StudioRenderOptions = {},
  ): void {
    if (options.background !== false && doc.background !== 'transparent') {
      ctx.save();
      ctx.fillStyle = doc.background;
      ctx.fillRect(0, 0, doc.width, doc.height);
      ctx.restore();
    }
    for (const layer of doc.layers) {
      if (!layer.visible) continue;
      if (layer.opacity <= 0) continue;
      this.drawLayer(ctx, layer, source, options);
    }
  }

  drawLayer(
    ctx: CanvasRenderingContext2D,
    layer: StudioLayer,
    source: StudioRenderSource,
    options: StudioRenderOptions = {},
  ): void {
    const matrix = studioLayerMatrix(layer);
    const compare = options.compareLayerId === layer.id;
    ctx.save();
    ctx.globalAlpha = clamp(finite(layer.opacity, 1), 0, 1);
    ctx.globalCompositeOperation = blendOperation(layer.blendMode);
    ctx.filter = compare ? 'none' : adjustmentsFilter(layer.adjustments);
    ctx.transform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f);
    switch (layer.type) {
      case 'image': {
        const asset = source.asset(layer.assetId);
        if (!asset) {
          drawMissingPlaceholder(ctx, layer.width, layer.height);
          break;
        }
        const crop = studioSourceRect(layer, asset);
        const mask = compare ? null : source.mask(layer.id);
        if (!mask) {
          ctx.drawImage(
            asset.image,
            crop.x,
            crop.y,
            crop.width,
            crop.height,
            0,
            0,
            layer.width,
            layer.height,
          );
        } else {
          const surface = this.maskedSurface(layer, asset, crop, mask);
          ctx.drawImage(surface, 0, 0, layer.width, layer.height);
        }
        break;
      }
      case 'paint': {
        const paint = source.paint(layer.id);
        if (paint) ctx.drawImage(paint.canvas, 0, 0, layer.width, layer.height);
        break;
      }
      case 'shape':
        drawShapeLayer(ctx, layer);
        break;
      case 'text':
        drawTextLayer(ctx, layer);
        break;
    }
    ctx.restore();
  }

  private maskedSurface(
    layer: StudioImageLayer,
    asset: StudioAssetImage,
    crop: Rect,
    mask: StudioPixelImage,
  ): HTMLCanvasElement {
    const width = clamp(Math.round(crop.width), 1, DEFAULT_SURFACE_LIMIT);
    const height = clamp(Math.round(crop.height), 1, DEFAULT_SURFACE_LIMIT);
    const key = JSON.stringify([
      layer.assetId,
      asset.version,
      crop.x,
      crop.y,
      crop.width,
      crop.height,
      mask.revision,
    ]);
    const cached = this.surfaces.get(layer.id);
    if (cached && cached.key === key) return cached.canvas;
    // Reuse the same offscreen canvas while painting so a live stroke does not
    // allocate a full-resolution surface on every pointer move.
    const canvas =
      cached && cached.canvas.width === width && cached.canvas.height === height
        ? cached.canvas
        : this.factory(width, height);
    const ctx = context2d(canvas);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.filter = 'none';
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(asset.image, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
    ctx.globalCompositeOperation = 'destination-in';
    const scaleX = mask.width / asset.width;
    const scaleY = mask.height / asset.height;
    ctx.drawImage(
      mask.canvas,
      crop.x * scaleX,
      crop.y * scaleY,
      crop.width * scaleX,
      crop.height * scaleY,
      0,
      0,
      width,
      height,
    );
    this.surfaces.set(layer.id, { key, canvas });
    return canvas;
  }
}

/**
 * Render the document into a fresh canvas at document resolution. The same
 * code path feeds the on-screen preview (scaled by the caller's transform).
 */
export function renderStudioDocument(
  doc: StudioDocument,
  source: StudioRenderSource,
  options: StudioRenderOptions = {},
  renderer?: StudioRenderer,
): HTMLCanvasElement {
  const canvas = defaultSurfaceFactory(doc.width, doc.height);
  const ctx = context2d(canvas);
  ctx.clearRect(0, 0, doc.width, doc.height);
  (renderer ?? new StudioRenderer()).draw(ctx, doc, source, options);
  return canvas;
}

/** Crop a canvas to a document-space rectangle (clamped to its bounds). */
export function cropCanvas(canvas: HTMLCanvasElement, rect: Rect): HTMLCanvasElement {
  const x = clamp(Math.floor(rect.x), 0, canvas.width);
  const y = clamp(Math.floor(rect.y), 0, canvas.height);
  const width = clamp(Math.ceil(rect.width), 1, canvas.width - x);
  const height = clamp(Math.ceil(rect.height), 1, canvas.height - y);
  const next = defaultSurfaceFactory(width, height);
  const ctx = context2d(next);
  ctx.drawImage(canvas, x, y, width, height, 0, 0, width, height);
  return next;
}

/** Apply a document-space coverage plane as the canvas alpha (selection export). */
export function clipCanvasToCoverage(
  canvas: HTMLCanvasElement,
  coverage: { width: number; height: number; data: Uint8Array },
): void {
  const ctx = context2d(canvas);
  const mask = document.createElement('canvas');
  mask.width = coverage.width;
  mask.height = coverage.height;
  const maskCtx = mask.getContext('2d');
  if (!maskCtx) return;
  const image = maskCtx.createImageData(coverage.width, coverage.height);
  for (let index = 0; index < coverage.data.length; index += 1) {
    image.data[index * 4] = 255;
    image.data[index * 4 + 1] = 255;
    image.data[index * 4 + 2] = 255;
    image.data[index * 4 + 3] = coverage.data[index];
  }
  maskCtx.putImageData(image, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask, 0, 0, canvas.width, canvas.height);
  ctx.restore();
}
