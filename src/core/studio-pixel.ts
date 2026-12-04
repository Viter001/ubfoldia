/**
 * Static pixel kernel for the「素材处理」workspace.
 *
 * Everything here is pure and Electron-free: coverage planes (8-bit alpha) in
 * *source image* pixel space for masks, document pixel space for selections,
 * layer-local pixel space for paint layers, plus the sampling helpers used by
 * the canvas. The canvas mirrors these operations into ImageData; tests cover
 * the maths without a DOM.
 */

export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; width: number; height: number };
/** RGBA bytes, matching ImageData (no canvas dependency). */
export type PixelPlane = { data: Uint8ClampedArray; width: number; height: number };
/** One byte of coverage per pixel: 255 selected, 0 clear. */
export type Coverage = { data: Uint8Array; width: number; height: number };
export type RGBA = { r: number; g: number; b: number; a: number };
export type Brush = { size: number; hardness: number; opacity: number };
export type BrushStamp = { radius: number; size: number; data: Uint8Array };
export type SelectionMode = 'replace' | 'add' | 'subtract';

const MAX_BRUSH = 512;
const MAX_FEATHER = 48;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function clampUnit(value: number): number {
  return clamp(finite(value), 0, 1);
}

export function createCoverage(width: number, height: number): Coverage {
  const w = Math.max(0, Math.round(finite(width)));
  const h = Math.max(0, Math.round(finite(height)));
  return { width: w, height: h, data: new Uint8Array(w * h) };
}

export function cloneCoverage(source: Coverage): Coverage {
  return { width: source.width, height: source.height, data: new Uint8Array(source.data) };
}

export function isEmptyCoverage(coverage: Coverage): boolean {
  for (let index = 0; index < coverage.data.length; index += 1) {
    if (coverage.data[index] !== 0) return false;
  }
  return true;
}

export function coverageAt(coverage: Coverage, x: number, y: number): number {
  const px = Math.floor(x);
  const py = Math.floor(y);
  if (!(px >= 0 && py >= 0 && px < coverage.width && py < coverage.height)) return 0;
  return coverage.data[py * coverage.width + px] ?? 0;
}

/** Nearest-neighbour coverage lookup in 0..1 space, used by render clipping. */
export function coverageAt01(coverage: Coverage, u: number, v: number): number {
  if (u < 0 || v < 0 || u > 1 || v > 1) return 0;
  const x = Math.min(coverage.width - 1, Math.floor(u * coverage.width));
  const y = Math.min(coverage.height - 1, Math.floor(v * coverage.height));
  return coverageAt(coverage, x, y);
}

export function coverageBounds(coverage: Coverage): Rect | null {
  let left = coverage.width;
  let top = coverage.height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < coverage.height; y += 1) {
    const row = y * coverage.width;
    for (let x = 0; x < coverage.width; x += 1) {
      if (coverage.data[row + x] === 0) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < left || bottom < top) return null;
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

export function invertCoverage(coverage: Coverage): Coverage {
  const next = createCoverage(coverage.width, coverage.height);
  for (let index = 0; index < coverage.data.length; index += 1) {
    next.data[index] = 255 - coverage.data[index];
  }
  return next;
}

/**
 * Combine a new selection with the previous one. "add" keeps the larger
 * coverage (Shift), "subtract" removes it (Alt); both keep soft edges.
 */
export function combineCoverage(
  base: Coverage | null,
  patch: Coverage,
  mode: SelectionMode,
): Coverage {
  const next = createCoverage(patch.width, patch.height);
  if (mode === 'replace' || !base) {
    if (mode !== 'subtract') next.data.set(patch.data.subarray(0, next.data.length));
    return next;
  }
  const sameSize = base.width === patch.width && base.height === patch.height;
  for (let index = 0; index < next.data.length; index += 1) {
    const before = sameSize
      ? (base.data[index] ?? 0)
      : coverageAt(base, index % patch.width, Math.floor(index / patch.width));
    const after = patch.data[index] ?? 0;
    next.data[index] = mode === 'add' ? Math.max(before, after) : Math.max(0, before - after);
  }
  return next;
}

/**
 * One-pass separable box blur on a coverage plane. Feather radii are small
 * (design: 0..12px), so the running-sum implementation stays O(n) per pass.
 */
export function featherCoverage(coverage: Coverage, radius: number): Coverage {
  const r = Math.round(clamp(finite(radius), 0, MAX_FEATHER));
  if (r <= 0 || coverage.width === 0 || coverage.height === 0) return cloneCoverage(coverage);
  const { width, height } = coverage;
  const horizontal = new Uint8Array(width * height);
  const span = r * 2 + 1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let sum = 0;
    for (let x = 0; x <= r && x < width; x += 1) sum += coverage.data[row + x];
    for (let x = 0; x < width; x += 1) {
      horizontal[row + x] = Math.round(sum / span);
      const remove = x - r;
      const add = x + r + 1;
      if (remove >= 0) sum -= coverage.data[row + remove];
      if (add < width) sum += coverage.data[row + add];
    }
  }
  const vertical = new Uint8Array(width * height);
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let y = 0; y <= r && y < height; y += 1) sum += horizontal[y * width + x];
    for (let y = 0; y < height; y += 1) {
      vertical[y * width + x] = Math.round(sum / span);
      const remove = y - r;
      const add = y + r + 1;
      if (remove >= 0) sum -= horizontal[remove * width + x];
      if (add < height) sum += horizontal[add * width + x];
    }
  }
  return { width, height, data: vertical };
}

export function rectCoverage(rect: Rect, width: number, height: number): Coverage {
  const coverage = createCoverage(width, height);
  const left = clamp(Math.round(Math.min(rect.x, rect.x + rect.width)), 0, width);
  const right = clamp(Math.round(Math.max(rect.x, rect.x + rect.width)), 0, width);
  const top = clamp(Math.round(Math.min(rect.y, rect.y + rect.height)), 0, height);
  const bottom = clamp(Math.round(Math.max(rect.y, rect.y + rect.height)), 0, height);
  for (let y = top; y < bottom; y += 1) {
    coverage.data.fill(255, y * width + left, y * width + right);
  }
  return coverage;
}

/** Even-odd scanline polygon rasterisation for the lasso tool. */
export function polygonCoverage(points: readonly Point[], width: number, height: number): Coverage {
  const coverage = createCoverage(width, height);
  if (points.length < 3 || width === 0 || height === 0) return coverage;
  const xs: number[] = [];
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  const firstRow = clamp(Math.floor(minY), 0, height - 1);
  const lastRow = clamp(Math.ceil(maxY), 0, height - 1);
  for (let y = firstRow; y <= lastRow; y += 1) {
    const scanY = y + 0.5;
    xs.length = 0;
    for (let index = 0; index < points.length; index += 1) {
      const a = points[index];
      const b = points[(index + 1) % points.length];
      if ((a.y <= scanY && b.y > scanY) || (b.y <= scanY && a.y > scanY)) {
        xs.push(a.x + ((scanY - a.y) / (b.y - a.y)) * (b.x - a.x));
      }
    }
    if (xs.length < 2) continue;
    xs.sort((left, right) => left - right);
    const row = y * width;
    for (let index = 0; index + 1 < xs.length; index += 2) {
      const left = clamp(Math.round(xs[index]), 0, width);
      const right = clamp(Math.round(xs[index + 1]), 0, width);
      if (right > left) coverage.data.fill(255, row + left, row + right);
    }
  }
  return coverage;
}

export type WandOptions = {
  /** Maximum per-channel difference (0..128), Photoshop-style. */
  tolerance: number;
  /** Grow only the connected region (default) or every matching pixel. */
  contiguous: boolean;
  /** Soft edge radius in source pixels. */
  feather: number;
};

/**
 * Magic-wand coverage in the source image's own pixel space. Fills a scanline
 * span stack: a 2048 x 2048 plate stays under the design's 150 ms budget.
 */
export function magicWandCoverage(image: PixelPlane, seed: Point, options: WandOptions): Coverage {
  const { width, height } = image;
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 0 ||
    height < 0 ||
    width * height > image.data.length / 4
  )
    return createCoverage(0, 0);
  const coverage = createCoverage(width, height);
  const sx = Math.floor(seed.x);
  const sy = Math.floor(seed.y);
  if (!(sx >= 0 && sy >= 0 && sx < width && sy < height)) return coverage;
  const bytes = image.data.byteOffset % 4 === 0 ? image.data : image.data.slice();
  const words = new Uint32Array(bytes.buffer, bytes.byteOffset, width * height);
  const tolerance = Math.round(clamp(finite(options.tolerance, 24), 0, 255));
  const seedWord = words[sy * width + sx];
  const sr = seedWord & 0xff;
  const sg = (seedWord >>> 8) & 0xff;
  const sb = (seedWord >>> 16) & 0xff;
  const sa = (seedWord >>> 24) & 0xff;
  const matches = (word: number): boolean => {
    const dr = (word & 0xff) - sr;
    const dg = ((word >>> 8) & 0xff) - sg;
    const db = ((word >>> 16) & 0xff) - sb;
    const da = ((word >>> 24) & 0xff) - sa;
    const diff = Math.max(
      dr < 0 ? -dr : dr,
      dg < 0 ? -dg : dg,
      db < 0 ? -db : db,
      da < 0 ? -da : da,
    );
    return diff <= tolerance;
  };

  if (!options.contiguous) {
    for (let index = 0; index < words.length; index += 1) {
      if (matches(words[index])) coverage.data[index] = 255;
    }
  } else {
    const visited = new Uint8Array(width * height);
    const stackX: number[] = [sx];
    const stackY: number[] = [sy];
    while (stackX.length > 0) {
      const x = stackX.pop() as number;
      const y = stackY.pop() as number;
      const row = y * width;
      if (visited[row + x] || !matches(words[row + x])) continue;
      let left = x;
      let right = x;
      while (left > 0 && !visited[row + left - 1] && matches(words[row + left - 1])) left -= 1;
      while (right < width - 1 && !visited[row + right + 1] && matches(words[row + right + 1]))
        right += 1;
      coverage.data.fill(255, row + left, row + right + 1);
      visited.fill(1, row + left, row + right + 1);
      for (const nextY of [y - 1, y + 1]) {
        if (nextY < 0 || nextY >= height) continue;
        const nextRow = nextY * width;
        let index = left;
        while (index <= right) {
          if (!visited[nextRow + index] && matches(words[nextRow + index])) {
            stackX.push(index);
            stackY.push(nextY);
            while (index <= right && !visited[nextRow + index] && matches(words[nextRow + index])) {
              index += 1;
            }
          } else {
            index += 1;
          }
        }
      }
    }
  }
  const feather = Math.round(clamp(finite(options.feather, 0), 0, MAX_FEATHER));
  return feather > 0 ? featherCoverage(coverage, feather) : coverage;
}

/** Blend a coverage plane onto a mask: erase multiplies, restore fills the hole. */
export function applyCoverageToMask(
  plane: Uint8Array,
  coverage: Coverage,
  width: number,
  height: number,
  mode: 'erase' | 'restore',
): void {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0)
    return;
  const count = Math.min(plane.length, width * height);
  for (let index = 0; index < count; index += 1) {
    const y = Math.floor(index / width);
    const x = index - y * width;
    const value = coverageAt(coverage, x, y);
    if (!value) continue;
    const before = plane[index];
    plane[index] =
      mode === 'erase'
        ? Math.round(before * (1 - value / 255))
        : Math.round(before + (255 - before) * (value / 255));
  }
}

/** Remove selected paint pixels (RGBA alpha), used by Delete on a paint layer. */
export function applyCoverageToPaint(paint: PixelPlane, coverage: Coverage): void {
  const { width, height, data } = paint;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const value = coverageAt(coverage, x, y);
      if (!value) continue;
      const alphaIndex = (row + x) * 4 + 3;
      data[alphaIndex] = Math.round(data[alphaIndex] * (1 - value / 255));
    }
  }
}

export type Affine = { a: number; b: number; c: number; d: number; e: number; f: number };

/**
 * Project a document-space selection onto a mask stored in source pixels.
 * The affine transform maps a source pixel to its document point; keeping it
 * numeric avoids a per-pixel object allocation on 2K masks.
 */
export function subtractSelectionFromMask(
  plane: Uint8Array,
  sourceWidth: number,
  sourceHeight: number,
  selection: Coverage,
  transform: Affine,
  mode: 'erase' | 'restore',
): void {
  const count = Math.min(plane.length, sourceWidth * sourceHeight);
  for (let index = 0; index < count; index += 1) {
    const y = Math.floor(index / sourceWidth);
    const x = index - y * sourceWidth;
    const docX = transform.a * (x + 0.5) + transform.c * (y + 0.5) + transform.e;
    const docY = transform.b * (x + 0.5) + transform.d * (y + 0.5) + transform.f;
    const value = coverageAt(selection, docX, docY);
    if (!value) continue;
    const before = plane[index];
    plane[index] =
      mode === 'erase'
        ? Math.round(before * (1 - value / 255))
        : Math.round(before + (255 - before) * (value / 255));
  }
}

export function createMaskPlane(width: number, height: number, value = 255): Uint8Array {
  const plane = new Uint8Array(Math.max(0, width) * Math.max(0, height));
  plane.fill(clamp(Math.round(value), 0, 255));
  return plane;
}

/** Encode a mask plane as straight-alpha white RGBA (alpha = coverage). */
export function maskPlaneToImageData(plane: Uint8Array, width: number, height: number): PixelPlane {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    data[index * 4] = 255;
    data[index * 4 + 1] = 255;
    data[index * 4 + 2] = 255;
    data[index * 4 + 3] = plane[index];
  }
  return { data, width, height };
}

/** Read coverage from a decoded mask PNG. Uses alpha, falling back to grey. */
export function maskPlaneFromImageData(image: PixelPlane): Uint8Array {
  const plane = new Uint8Array(image.width * image.height);
  let opaque = true;
  for (let index = 0; index < plane.length; index += 1) {
    if (image.data[index * 4 + 3] !== 255) {
      opaque = false;
      break;
    }
  }
  for (let index = 0; index < plane.length; index += 1) {
    plane[index] = opaque ? image.data[index * 4] : image.data[index * 4 + 3];
  }
  return plane;
}

export function brushStamp(brush: Brush): BrushStamp {
  const size = Math.round(clamp(finite(brush.size, 20), 1, MAX_BRUSH));
  const radius = size / 2;
  const hardness = clampUnit(brush.hardness);
  const opacity = clampUnit(brush.opacity);
  const inner = radius * hardness;
  const falloff = Math.max(1, radius - inner);
  const data = new Uint8Array(size * size);
  for (let y = 0; y < size; y += 1) {
    const dy = y + 0.5 - radius;
    for (let x = 0; x < size; x += 1) {
      const dx = x + 0.5 - radius;
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (distance > radius + 1) continue;
      const edge = distance <= inner ? 1 : Math.max(0, 1 - (distance - inner) / falloff);
      if (edge <= 0) continue;
      data[y * size + x] = Math.round(Math.min(1, edge) * opacity * 255);
    }
  }
  return { radius, size, data };
}

/** Stamp one brush dab onto a mask plane (erase or restore). */
export function stampMask(
  plane: Uint8Array,
  width: number,
  height: number,
  stamp: BrushStamp,
  point: Point,
  mode: 'erase' | 'restore',
): void {
  const originX = Math.round(point.x - stamp.radius);
  const originY = Math.round(point.y - stamp.radius);
  for (let y = 0; y < stamp.size; y += 1) {
    const py = originY + y;
    if (py < 0 || py >= height) continue;
    const stampRow = y * stamp.size;
    const planeRow = py * width;
    for (let x = 0; x < stamp.size; x += 1) {
      const value = stamp.data[stampRow + x];
      if (!value) continue;
      const px = originX + x;
      if (px < 0 || px >= width) continue;
      const before = plane[planeRow + px];
      plane[planeRow + px] =
        mode === 'erase'
          ? Math.round(before * (1 - value / 255))
          : Math.round(before + (255 - before) * (value / 255));
    }
  }
}

/** Source-over paint dab with the brush coverage as the dab's alpha. */
export function stampPaint(paint: PixelPlane, stamp: BrushStamp, point: Point, color: RGBA): void {
  const originX = Math.round(point.x - stamp.radius);
  const originY = Math.round(point.y - stamp.radius);
  const { width, height, data } = paint;
  for (let y = 0; y < stamp.size; y += 1) {
    const py = originY + y;
    if (py < 0 || py >= height) continue;
    const stampRow = y * stamp.size;
    for (let x = 0; x < stamp.size; x += 1) {
      const value = stamp.data[stampRow + x];
      if (!value) continue;
      const px = originX + x;
      if (px < 0 || px >= width) continue;
      const index = (py * width + px) * 4;
      const sourceAlpha = (value / 255) * (color.a / 255);
      if (sourceAlpha <= 0) continue;
      const targetAlpha = data[index + 3] / 255;
      const outAlpha = sourceAlpha + targetAlpha * (1 - sourceAlpha);
      data[index] = Math.round(
        (color.r * sourceAlpha + data[index] * targetAlpha * (1 - sourceAlpha)) / outAlpha,
      );
      data[index + 1] = Math.round(
        (color.g * sourceAlpha + data[index + 1] * targetAlpha * (1 - sourceAlpha)) / outAlpha,
      );
      data[index + 2] = Math.round(
        (color.b * sourceAlpha + data[index + 2] * targetAlpha * (1 - sourceAlpha)) / outAlpha,
      );
      data[index + 3] = Math.round(outAlpha * 255);
    }
  }
}

function interpolateStroke(points: readonly Point[], spacing: number): Point[] {
  const step = Math.max(0.75, spacing);
  const output: Point[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    if (index === 0) {
      output.push(point);
      continue;
    }
    const previous = points[index - 1];
    const distance = Math.hypot(point.x - previous.x, point.y - previous.y);
    const pieces = Math.max(1, Math.ceil(distance / step));
    for (let piece = 1; piece <= pieces; piece += 1) {
      output.push({
        x: previous.x + ((point.x - previous.x) * piece) / pieces,
        y: previous.y + ((point.y - previous.y) * piece) / pieces,
      });
    }
  }
  return output;
}

export function strokeMask(
  plane: Uint8Array,
  width: number,
  height: number,
  stamp: BrushStamp,
  points: readonly Point[],
  mode: 'erase' | 'restore',
): void {
  for (const point of interpolateStroke(points, stamp.radius * 0.35)) {
    stampMask(plane, width, height, stamp, point, mode);
  }
}

export function strokePaint(
  paint: PixelPlane,
  stamp: BrushStamp,
  points: readonly Point[],
  color: RGBA,
): void {
  for (const point of interpolateStroke(points, stamp.radius * 0.35)) {
    stampPaint(paint, stamp, point, color);
  }
}

/** Transparent-pixel bounding box of an RGBA plate, for trim and拆件. */
export function alphaBounds(image: PixelPlane, minimum = 1): Rect | null {
  const { width, height, data } = image;
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (data[(row + x) * 4 + 3] < minimum) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < left || bottom < top) return null;
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/** Expand a content box by padding while staying inside the plate. */
export function padRect(rect: Rect, padding: number, width: number, height: number): Rect {
  const pad = Math.max(0, Math.round(finite(padding)));
  const left = Math.max(0, Math.floor(rect.x) - pad);
  const top = Math.max(0, Math.floor(rect.y) - pad);
  const right = Math.min(width, Math.ceil(rect.x + rect.width) + pad);
  const bottom = Math.min(height, Math.ceil(rect.y + rect.height) + pad);
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

export function samplePixel(image: PixelPlane, x: number, y: number): RGBA {
  const px = clamp(Math.floor(x), 0, image.width - 1);
  const py = clamp(Math.floor(y), 0, image.height - 1);
  const index = (py * image.width + px) * 4;
  return {
    r: image.data[index],
    g: image.data[index + 1],
    b: image.data[index + 2],
    a: image.data[index + 3],
  };
}

export function rgbToHex(color: RGBA): string {
  const channel = (value: number) => clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0');
  return '#' + channel(color.r) + channel(color.g) + channel(color.b);
}

export function hexToRgb(hex: string): RGBA {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return { r: 0, g: 0, b: 0, a: 255 };
  const value = Number.parseInt(match[1], 16);
  return { r: (value >> 16) & 0xff, g: (value >> 8) & 0xff, b: value & 0xff, a: 255 };
}

/**
 * Resample a coverage plane through an inverse mapping: for every pixel of the
 * output, map returns the point to read in the input. Used to lift a wand
 * selection from source pixels into document space (and back).
 */
export function resampleCoverage(
  source: Coverage,
  width: number,
  height: number,
  map: (x: number, y: number) => Point,
): Coverage {
  const output = createCoverage(width, height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const point = map(x + 0.5, y + 0.5);
      const value = coverageAt(source, point.x, point.y);
      if (value) output.data[y * width + x] = value;
    }
  }
  return output;
}
