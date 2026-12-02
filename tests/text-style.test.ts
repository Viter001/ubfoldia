import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTextStyle,
  defaultTextStyle,
  drawSharedText,
  measureSharedText,
  sharedTextStyleSchema,
  textFont,
  wrapTextLines,
  type SharedTextStyle,
} from '../src/core/text-style.ts';

test('shared text style defaults are valid and clone independent objects', () => {
  const a = defaultTextStyle();
  const b = defaultTextStyle();
  assert.notEqual(a, b);
  assert.doesNotThrow(() => sharedTextStyleSchema.parse(a));
  const created = createTextStyle({ fontSize: 30, text: '标题' });
  assert.equal(created.fontSize, 30);
  assert.equal(created.text, '标题');
  assert.equal(created.color, defaultTextStyle().color);
  assert.equal(textFont(created), '400 30px ' + created.fontFamily);
  assert.equal(textFont({ ...created, fontWeight: 'bold' }), '700 30px ' + created.fontFamily);
});

test('shared text style rejects values outside the editor bounds', () => {
  assert.throws(() => createTextStyle({ fontSize: 0 }), /too small|>=1/i);
  assert.throws(() => createTextStyle({ color: 'red' }));
  assert.throws(() =>
    createTextStyle({
      box: { fill: '#fff', stroke: null, strokeWidth: 0, radius: 0, paddingX: 0, paddingY: 0 },
    }),
  );
});

test('wrapTextLines keeps explicit lines and wraps CJK by character', () => {
  const measure = (value: string) => value.length * 10;
  const lines = wrapTextLines('第一行\n第二行很长', 30, measure);
  assert.deepEqual(
    lines.map((line) => line.text),
    ['第一行', '第二行', '很长'],
  );
  assert.deepEqual(
    lines.map((line) => line.width),
    [30, 30, 20],
  );
});

test('wrapTextLines prefers word boundaries for latin text', () => {
  const measure = (value: string) => value.length * 10;
  const lines = wrapTextLines('hello brave world', 70, measure);
  assert.deepEqual(
    lines.map((line) => line.text),
    ['hello', 'brave', 'world'],
  );
  const longWord = wrapTextLines('abcdefghij', 30, measure);
  assert.deepEqual(
    longWord.map((line) => line.text),
    ['abc', 'def', 'ghi', 'j'],
  );
});

type DrawCall = { text: string; x: number; y: number };
function fakeContext() {
  const draws: DrawCall[] = [];
  const stamps: string[] = [];
  const ctx = {
    font: '',
    textBaseline: 'alphabetic',
    textAlign: 'left',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    lineJoin: 'miter',
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    letterSpacing: '0px',
    measureText: (value: string) => ({ width: value.length * 10 }),
    save: () => stamps.push('save'),
    restore: () => stamps.push('restore'),
    beginPath: () => stamps.push('beginPath'),
    rect: () => stamps.push('rect'),
    roundRect: () => stamps.push('roundRect'),
    fill: () => stamps.push('fill'),
    stroke: () => stamps.push('stroke'),
    fillText: (text: string, x: number, y: number) => draws.push({ text, x, y }),
    strokeText: (text: string, x: number, y: number) => draws.push({ text, x, y }),
  };
  return { ctx, draws, stamps };
}

test('measureSharedText and drawSharedText share wrapping, alignment and box drawing', () => {
  const style: SharedTextStyle = createTextStyle({
    text: '第一行\n第二行',
    fontSize: 20,
    lineHeight: 1.5,
    box: {
      fill: '#ffffff',
      stroke: '#000000',
      strokeWidth: 2,
      radius: 6,
      paddingX: 8,
      paddingY: 4,
    },
  });
  const { ctx, draws, stamps } = fakeContext();
  const measured = measureSharedText(ctx as unknown as CanvasRenderingContext2D, style, {
    width: 100,
    height: 80,
  });
  assert.equal(measured.lines.length, 2);
  assert.equal(measured.padding.x, 8);
  assert.equal(measured.height, 2 * 30 + 8);
  drawSharedText(ctx as unknown as CanvasRenderingContext2D, style, {
    x: 10,
    y: 20,
    width: 100,
    height: 80,
  });
  assert.ok(stamps.includes('roundRect'));
  assert.equal(draws.length, 2);
  assert.equal(draws[0].x, 18);
  assert.equal(draws[0].y, 24);
  assert.equal(draws[1].y, 54);
  assert.equal(ctx.letterSpacing, '0px');
});
