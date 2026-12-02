import test from 'node:test';
import assert from 'node:assert/strict';
import {
  alphaBounds,
  applyCoverageToMask,
  applyCoverageToPaint,
  brushStamp,
  combineCoverage,
  coverageAt,
  coverageBounds,
  createCoverage,
  createMaskPlane,
  featherCoverage,
  hexToRgb,
  invertCoverage,
  magicWandCoverage,
  maskPlaneFromImageData,
  maskPlaneToImageData,
  padRect,
  polygonCoverage,
  rectCoverage,
  resampleCoverage,
  rgbToHex,
  samplePixel,
  stampMask,
  stampPaint,
  strokeMask,
  subtractSelectionFromMask,
  type Coverage,
  type PixelPlane,
} from '../src/core/studio-pixel.ts';

function plate(width: number, height: number, color: [number, number, number, number]): PixelPlane {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    data[index * 4] = color[0];
    data[index * 4 + 1] = color[1];
    data[index * 4 + 2] = color[2];
    data[index * 4 + 3] = color[3];
  }
  return { data, width, height };
}

function paintRect(
  image: PixelPlane,
  x: number,
  y: number,
  width: number,
  height: number,
  color: [number, number, number, number],
): void {
  for (let row = y; row < y + height; row += 1) {
    for (let column = x; column < x + width; column += 1) {
      const index = (row * image.width + column) * 4;
      image.data[index] = color[0];
      image.data[index + 1] = color[1];
      image.data[index + 2] = color[2];
      image.data[index + 3] = color[3];
    }
  }
}

test('rect coverage fills only the clipped rectangle', () => {
  const coverage = rectCoverage({ x: -2, y: 1, width: 4, height: 3 }, 6, 4);
  assert.equal(coverageAt(coverage, 0, 1), 255);
  assert.equal(coverageAt(coverage, 1, 2), 255);
  assert.equal(coverageAt(coverage, 1, 3), 255);
  assert.equal(coverageAt(coverage, 3, 1), 0);
  const bounds = coverageBounds(coverage);
  assert.deepEqual(bounds, { x: 0, y: 1, width: 2, height: 3 });
});

test('lasso polygon rasterises its interior and rejects the outside', () => {
  const coverage = polygonCoverage(
    [
      { x: 1, y: 1 },
      { x: 9, y: 1 },
      { x: 5, y: 9 },
    ],
    10,
    10,
  );
  assert.equal(coverageAt(coverage, 5, 4), 255);
  assert.equal(coverageAt(coverage, 1, 8), 0);
  const bounds = coverageBounds(coverage);
  assert.ok(bounds);
  assert.equal(bounds.width, 8);
});

test('coverage combine, invert and feather keep soft edges', () => {
  const left = rectCoverage({ x: 0, y: 0, width: 4, height: 4 }, 8, 8);
  const right = rectCoverage({ x: 4, y: 0, width: 4, height: 4 }, 8, 8);
  const added = combineCoverage(left, right, 'add');
  assert.equal(
    added.data.reduce((sum, value) => sum + value, 0),
    8 * 4 * 255,
  );
  const subtracted = combineCoverage(added, right, 'subtract');
  assert.equal(coverageAt(subtracted, 5, 2), 0);
  assert.equal(coverageAt(subtracted, 1, 2), 255);
  const inverted = invertCoverage(left);
  assert.equal(coverageAt(inverted, 0, 0), 0);
  assert.equal(coverageAt(inverted, 6, 0), 255);
  const feathered = featherCoverage(left, 2);
  const edge = coverageAt(feathered, 4, 2);
  assert.ok(edge > 0 && edge < 255, 'soft edge is partial: ' + edge);
  assert.equal(feathered.width, 8);
});

test('magic wand respects tolerance, contiguity and feather', () => {
  const image = plate(8, 8, [255, 255, 255, 255]);
  paintRect(image, 0, 0, 4, 8, [0, 0, 0, 255]);
  paintRect(image, 6, 6, 2, 2, [0, 0, 0, 255]);
  const exact = magicWandCoverage(
    image,
    { x: 1, y: 1 },
    { tolerance: 0, contiguous: true, feather: 0 },
  );
  assert.equal(coverageAt(exact, 1, 1), 255);
  assert.equal(coverageAt(exact, 1, 7), 255);
  assert.equal(coverageAt(exact, 6, 6), 0, 'disconnected patch stays out');
  const global = magicWandCoverage(
    image,
    { x: 1, y: 1 },
    { tolerance: 0, contiguous: false, feather: 0 },
  );
  assert.equal(coverageAt(global, 6, 6), 255, 'global wand includes every matching pixel');
  const tolerant = magicWandCoverage(
    image,
    { x: 1, y: 1 },
    { tolerance: 40, contiguous: true, feather: 0 },
  );
  assert.equal(coverageAt(tolerant, 0, 0), 255);
  const feathered = magicWandCoverage(
    image,
    { x: 1, y: 1 },
    { tolerance: 0, contiguous: true, feather: 2 },
  );
  const edge = coverageAt(feathered, 4, 4);
  assert.ok(edge > 0 && edge < 255, 'feather bleeds over the edge');
  const outside = magicWandCoverage(
    image,
    { x: -1, y: 0 },
    { tolerance: 0, contiguous: true, feather: 0 },
  );
  assert.equal(coverageBounds(outside), null);
});

test('magic wand finishes a 2048 x 2048 plate under 150ms', () => {
  const width = 2048;
  const height = 2048;
  const image = plate(width, height, [255, 255, 255, 255]);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x > width / 2) paintRect(image, x, y, 1, 1, [12, 34, 56, 255]);
    }
  }
  const start = performance.now();
  const coverage = magicWandCoverage(
    image,
    { x: 8, y: 8 },
    { tolerance: 8, contiguous: true, feather: 0 },
  );
  const elapsed = performance.now() - start;
  assert.equal(coverageAt(coverage, 0, 0), 255);
  assert.equal(coverageAt(coverage, width - 1, 0), 0);
  assert.ok(elapsed < 150, 'wand took ' + elapsed.toFixed(1) + 'ms');
});

test('mask plumbing round-trips through PNG-shaped ImageData', () => {
  const plane = createMaskPlane(3, 2);
  plane[1] = 0;
  plane[4] = 128;
  const image = maskPlaneToImageData(plane, 3, 2);
  assert.equal(image.data[3], 255);
  assert.equal(image.data[(1 * 3 + 1) * 4 + 3], 128);
  const decoded = maskPlaneFromImageData(image);
  assert.deepEqual([...decoded], [...plane]);
  const grey = maskPlaneToImageData(plane, 3, 2);
  for (let index = 0; index < plane.length; index += 1) {
    grey.data[index * 4] = plane[index];
    grey.data[index * 4 + 3] = 255;
  }
  const luminance = maskPlaneFromImageData(grey);
  assert.equal(luminance[1], 0, 'opaque greyscale masks fall back to red channel');
  assert.equal(luminance[4], 128);
});

test('brush stamp is opaque in the core and fades at a soft edge', () => {
  const hard = brushStamp({ size: 20, hardness: 1, opacity: 1 });
  const center = Math.floor(hard.size / 2);
  assert.equal(hard.data[center * hard.size + center], 255);
  assert.equal(hard.data[0], 0);
  const soft = brushStamp({ size: 20, hardness: 0, opacity: 1 });
  const core = soft.data[center * soft.size + center];
  const ring = soft.data[center * soft.size + center + 8];
  assert.ok(core >= 200 && core <= 255, 'soft core stays nearly opaque: ' + core);
  assert.ok(ring > 0 && ring < 255, 'soft ring is partial: ' + ring);
  const faint = brushStamp({ size: 20, hardness: 1, opacity: 0.5 });
  assert.equal(faint.data[center * faint.size + center], 128);
});

test('mask strokes erase and restore, and selection erase subtracts source pixels', () => {
  const plane = createMaskPlane(16, 16);
  const stamp = brushStamp({ size: 8, hardness: 1, opacity: 1 });
  stampMask(plane, 16, 16, stamp, { x: 8, y: 8 }, 'erase');
  assert.equal(plane[8 * 16 + 8], 0);
  strokeMask(
    plane,
    16,
    16,
    stamp,
    [
      { x: 8, y: 8 },
      { x: 10, y: 8 },
    ],
    'restore',
  );
  assert.equal(plane[8 * 16 + 10], 255);
  const cover = rectCoverage({ x: 0, y: 0, width: 8, height: 16 }, 16, 16);
  applyCoverageToMask(plane, cover, 16, 16, 'erase');
  assert.equal(plane[2 * 16 + 2], 0);
  const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const restored = createMaskPlane(16, 16);
  subtractSelectionFromMask(restored, 16, 16, cover, identity, 'erase');
  assert.equal(restored[2 * 16 + 2], 0);
  assert.equal(restored[12 * 16 + 12], 255);
});

test('paint dabs composite colour and selection erase clears alpha', () => {
  const paint: PixelPlane = {
    data: new Uint8ClampedArray(8 * 8 * 4),
    width: 8,
    height: 8,
  };
  const stamp = brushStamp({ size: 6, hardness: 1, opacity: 1 });
  stampPaint(paint, stamp, { x: 4, y: 4 }, { r: 200, g: 40, b: 10, a: 255 });
  const index = (4 * 8 + 4) * 4;
  assert.equal(paint.data[index], 200);
  assert.equal(paint.data[index + 3], 255);
  const cover = rectCoverage({ x: 0, y: 0, width: 4, height: 8 }, 8, 8);
  applyCoverageToPaint(paint, cover);
  assert.equal(paint.data[index + 3], 255, 'outside the selection stays');
  stampPaint(paint, stamp, { x: 2, y: 2 }, { r: 10, g: 20, b: 30, a: 255 });
  applyCoverageToPaint(paint, cover);
  assert.equal(paint.data[(2 * 8 + 2) * 4 + 3], 0);
});

test('alpha bounds, padding and colour helpers', () => {
  const image = plate(10, 10, [0, 0, 0, 0]);
  paintRect(image, 2, 3, 4, 2, [30, 60, 90, 255]);
  const bounds = alphaBounds(image);
  assert.deepEqual(bounds, { x: 2, y: 3, width: 4, height: 2 });
  assert.deepEqual(padRect(bounds!, 2, 10, 10), { x: 0, y: 1, width: 8, height: 6 });
  assert.equal(alphaBounds(plate(4, 4, [0, 0, 0, 0])), null);
  const pixel = samplePixel(image, 3, 4);
  assert.deepEqual(pixel, { r: 30, g: 60, b: 90, a: 255 });
  assert.equal(rgbToHex(pixel), '#1e3c5a');
  assert.deepEqual(hexToRgb('#1e3c5a'), { r: 30, g: 60, b: 90, a: 255 });
});

test('resample coverage maps through an inverse transform', () => {
  const source = createCoverage(4, 4);
  source.data[5] = 255;
  const output = resampleCoverage(source, 2, 2, (x, y) => ({ x: x * 2, y: y * 2 }));
  assert.equal(output.data[0], 255);
  assert.equal(output.data[3], 0);
});

test('stamping outside the plane is clipped safely', () => {
  const plane = createMaskPlane(8, 8);
  const stamp = brushStamp({ size: 20, hardness: 1, opacity: 1 });
  stampMask(plane, 8, 8, stamp, { x: -10, y: -10 }, 'erase');
  assert.equal(plane[0], 255);
  stampMask(plane, 8, 8, stamp, { x: 4, y: 4 }, 'erase');
  assert.equal(plane[4 * 8 + 4], 0);
});

test('empty coverage helpers are deterministic', () => {
  const empty: Coverage = createCoverage(4, 4);
  assert.equal(coverageBounds(empty), null);
  assert.equal(coverageAt(empty, 10, 10), 0);
  const inverted = invertCoverage(empty);
  assert.equal(coverageBounds(inverted)?.width, 4);
});
