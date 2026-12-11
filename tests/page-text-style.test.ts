import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PAGE_FONT_FAMILIES,
  PAGE_TEXT_PRESETS,
  DEFAULT_PAGE_TEXT_FONT_FAMILY,
  MAX_PAGE_TEXT_LENGTH,
  applyPageTextPreset,
  createPageTextStyle,
  defaultPageTextStyle,
  defaultTextStyle,
  layoutPageText,
  pageTextStyleSchema,
  resolvePageTextStyle,
  safeFontFamilyStack,
  sharedTextStyleSchema,
  wrapTextLines,
} from '../src/core/text-style.ts';
import {
  CommandService,
  createProject,
  validateProject,
  type Command,
  type Layer,
  type Project,
} from '../src/core/project.ts';
import { buildExportWork } from '../src/core/export-work.ts';
import { saveProject, loadProject } from '../src/electron/storage.ts';

function setup() {
  const service = new CommandService(createProject('活文字契约', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  return { service, pageId };
}

function pageOf(service: CommandService) {
  return service.project.pages[0];
}

function layerOf(service: CommandService, layerId: string): Layer {
  return pageOf(service).layers.find((layer) => layer.id === layerId)!;
}

function addTextLayer(
  service: CommandService,
  pageId: string,
  extra: Record<string, unknown> = {},
) {
  return service.execute({ type: 'layer.add', pageId, kind: 'text', ...extra } as Command).id!;
}

function reopen(project: Project) {
  return validateProject(JSON.parse(JSON.stringify(project)));
}

function legacyProject() {
  return {
    schemaVersion: 1,
    id: 'legacy-text-project',
    name: '零样式旧工程',
    revision: 0,
    width: 1280,
    height: 720,
    startPageId: 'page-1',
    pages: [
      {
        id: 'page-1',
        name: '第一页',
        position: { x: 0, y: 0 },
        layers: [
          {
            id: 'layer-1',
            name: '旧文字',
            type: 'text',
            x: 80,
            y: 80,
            width: 640,
            height: 120,
            visible: true,
            text: '旧故事',
            fontSize: 40,
            color: '#283b35',
            align: 'left',
            effect: { type: 'none', duration: 0.5 },
          },
        ],
        exits: [],
        music: null,
        voice: null,
        transition: { type: 'none', duration: 0.5 },
        background: '#faf8f2',
      },
    ],
    assets: [],
  };
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

test('legacy layers without textStyle stay undefaulted and survive save/load untouched', async () => {
  const project = validateProject(legacyProject());
  const layer = project.pages[0].layers[0];
  assert.equal(layer.textStyle, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(layer, 'textStyle'), false);
  const reopened = reopen(project);
  assert.equal(reopened.pages[0].layers[0].textStyle, undefined);
  assert.equal(
    Object.prototype.hasOwnProperty.call(reopened.pages[0].layers[0], 'textStyle'),
    false,
  );

  const dir = await mkdtemp(join(tmpdir(), 'page-text-'));
  try {
    await saveProject(dir, project);
    const loaded = await loadProject(dir);
    assert.deepEqual(loaded, project);
    const raw = JSON.parse(await readFile(join(dir, 'project.json'), 'utf8'));
    assert.equal('textStyle' in raw.pages[0].layers[0], false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('shared asset text style contract stays strict and untouched by page fields', () => {
  assert.doesNotThrow(() => sharedTextStyleSchema.parse(defaultTextStyle()));
  assert.throws(() => sharedTextStyleSchema.parse({ ...defaultTextStyle(), textStyle: {} }));
  assert.throws(() => sharedTextStyleSchema.parse({ ...defaultTextStyle(), fontStyle: 'italic' }));
  // Page text schema only carries incremental fields, never the four Layer ones.
  assert.doesNotThrow(() => pageTextStyleSchema.parse({}));
  for (const duplicated of [
    { text: 'hi' },
    { fontSize: 24 },
    { color: '#ffffff' },
    { align: 'center' },
    { writingMode: 'diagonal' },
    { frameMode: 'floating' },
    { unknownField: true },
  ]) {
    assert.throws(() => pageTextStyleSchema.parse(duplicated), JSON.stringify(duplicated));
  }
});

test('page text style is an order-insensitive strict increment that validates gradients', () => {
  const valid = pageTextStyleSchema.parse({
    fontFamily: 'Georgia, serif',
    fontWeight: 'bold',
    fontStyle: 'italic',
    lineHeight: 1.8,
    letterSpacing: 2,
    writingMode: 'vertical',
    frameMode: 'area',
    presetId: 'gilt-title',
    strokeColor: '#000000',
    strokeWidth: 4,
    shadow: { color: '#000000', blur: 8, offsetX: 1, offsetY: -1 },
    box: { fill: '#ffffff', stroke: null, strokeWidth: 0, radius: 12, paddingX: 8, paddingY: 6 },
    gradient: {
      angle: 90,
      stops: [
        { offset: 0, color: '#ffffff' },
        { offset: 1, color: '#000000' },
      ],
    },
  });
  assert.equal(valid.gradient?.stops.length, 2);

  assert.throws(() => pageTextStyleSchema.parse({ gradient: { angle: 0, stops: [] } }));
  assert.throws(() =>
    pageTextStyleSchema.parse({
      gradient: {
        angle: 0,
        stops: [
          { offset: 0, color: '#ffffff' },
          { offset: 1, color: '#000000' },
          { offset: 1.2, color: '#000000' },
        ],
      },
    }),
  );
  assert.throws(() =>
    pageTextStyleSchema.parse({
      gradient: {
        angle: Number.NaN,
        stops: [
          { offset: 0, color: '#ffffff' },
          { offset: 1, color: '#000000' },
        ],
      },
    }),
  );
  assert.throws(() =>
    pageTextStyleSchema.parse({
      gradient: {
        angle: Infinity,
        stops: [
          { offset: 0, color: '#ffffff' },
          { offset: 1, color: '#000000' },
        ],
      },
    }),
  );
  assert.throws(() =>
    pageTextStyleSchema.parse({
      gradient: {
        angle: 45,
        stops: [
          { offset: 0.6, color: '#ffffff' },
          { offset: 0.4, color: '#000000' },
        ],
      },
    }),
  );
  assert.throws(() =>
    pageTextStyleSchema.parse({
      gradient: {
        angle: 45,
        stops: [
          { offset: 0, color: 'white' },
          { offset: 1, color: '#000000' },
        ],
      },
    }),
  );
  assert.throws(() =>
    pageTextStyleSchema.parse({
      gradient: {
        angle: 45,
        stops: [
          { offset: -0.1, color: '#ffffff' },
          { offset: 1, color: '#000000' },
        ],
      },
    }),
  );
  // 17 stops is over the cap, 16 is the ceiling.
  const stops = Array.from({ length: 17 }, (_, index) => ({
    offset: index / 16,
    color: '#ffffff',
  }));
  assert.throws(() => pageTextStyleSchema.parse({ gradient: { angle: 0, stops } }));
  assert.doesNotThrow(() =>
    pageTextStyleSchema.parse({ gradient: { angle: 0, stops: stops.slice(0, 16) } }),
  );
});

test('font fallback parsing refuses CSS injection and keeps safe stacks', () => {
  const fallback = DEFAULT_PAGE_TEXT_FONT_FAMILY;
  assert.equal(safeFontFamilyStack(undefined), fallback);
  assert.equal(safeFontFamilyStack(''), fallback);
  assert.equal(
    safeFontFamilyStack('"Étoile", "游ゴシック", serif'),
    '"Étoile", "游ゴシック", serif',
  );
  assert.equal(
    safeFontFamilyStack('Georgia, "Times New Roman", serif'),
    'Georgia, "Times New Roman", serif',
  );
  for (const hostile of [
    'system-ui; color: red',
    'url(https://example.com/font.woff)',
    'Arial } body { display: none',
    '<script>alert(1)</script>',
    'Arial\\, serif',
  ]) {
    assert.equal(safeFontFamilyStack(hostile), fallback, hostile);
  }
  const ids = PAGE_FONT_FAMILIES.map((family) => family.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, 6);
  for (const family of PAGE_FONT_FAMILIES) {
    assert.equal(safeFontFamilyStack(family.stack), family.stack);
  }
});

test('the six art-text presets are valid, unique and data-conflict free', () => {
  assert.equal(PAGE_TEXT_PRESETS.length, 6);
  const ids = PAGE_TEXT_PRESETS.map((preset) => preset.id);
  const names = PAGE_TEXT_PRESETS.map((preset) => preset.name);
  assert.equal(new Set(ids).size, 6);
  assert.equal(new Set(names).size, 6);
  for (const preset of PAGE_TEXT_PRESETS) {
    assert.match(preset.color, /^#[0-9a-f]{6}$/i);
    assert.doesNotThrow(() => pageTextStyleSchema.parse(preset.textStyle));
    for (const duplicated of ['text', 'fontSize', 'color', 'align']) {
      assert.equal(duplicated in preset.textStyle, false, preset.id + ' / ' + duplicated);
    }
  }
  const applied = applyPageTextPreset('gilt-title', {
    writingMode: 'vertical',
    frameMode: 'area',
  });
  assert.ok(applied);
  assert.equal(applied.color, PAGE_TEXT_PRESETS[0].color);
  assert.equal(applied.textStyle.presetId, 'gilt-title');
  assert.equal(applied.textStyle.writingMode, 'vertical');
  assert.equal(applied.textStyle.frameMode, 'area');
  assert.doesNotThrow(() => pageTextStyleSchema.parse(applied.textStyle));
  assert.equal(applyPageTextPreset('missing-preset'), null);
  // A preset applied over legacy text keeps no duplicated content fields.
  assert.equal('text' in applied.textStyle, false);
  assert.equal('fontSize' in applied.textStyle, false);
  assert.equal('align' in applied.textStyle, false);
});

test('resolvePageTextStyle keeps legacy defaults when no increment is stored', () => {
  const base = { text: '旧文字', fontSize: 40, color: '#283b35', align: 'left' as const };
  const resolved = resolvePageTextStyle(undefined, base);
  assert.deepEqual(
    {
      text: resolved.text,
      fontSize: resolved.fontSize,
      color: resolved.color,
      align: resolved.align,
      fontFamily: resolved.fontFamily,
      lineHeight: resolved.lineHeight,
      letterSpacing: resolved.letterSpacing,
      fontWeight: resolved.fontWeight,
      strokeColor: resolved.strokeColor,
      strokeWidth: resolved.strokeWidth,
      shadow: resolved.shadow,
      box: resolved.box,
      fontStyle: resolved.fontStyle,
      writingMode: resolved.writingMode,
      gradient: resolved.gradient,
      presetId: resolved.presetId,
      frameMode: resolved.frameMode,
    },
    {
      text: '旧文字',
      fontSize: 40,
      color: '#283b35',
      align: 'left',
      fontFamily:
        '"Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif',
      lineHeight: 1.5,
      letterSpacing: 0,
      fontWeight: 'normal',
      strokeColor: null,
      strokeWidth: 0,
      shadow: null,
      box: null,
      fontStyle: 'normal',
      writingMode: 'horizontal',
      gradient: null,
      presetId: null,
      frameMode: null,
    },
  );
  const bold = resolvePageTextStyle(
    {
      fontWeight: 'bold',
      fontStyle: 'italic',
      lineHeight: 2,
      letterSpacing: 3,
      writingMode: 'vertical',
      frameMode: 'point',
      gradient: {
        angle: 90,
        stops: [
          { offset: 0, color: '#ffffff' },
          { offset: 1, color: '#000000' },
        ],
      },
    },
    base,
  );
  assert.equal(bold.fontWeight, 'bold');
  assert.equal(bold.fontStyle, 'italic');
  assert.equal(bold.lineHeight, 2);
  assert.equal(bold.letterSpacing, 3);
  assert.equal(bold.writingMode, 'vertical');
  assert.equal(bold.frameMode, 'point');
  assert.equal(bold.gradient?.stops.length, 2);
  assert.deepEqual(createPageTextStyle({ fontWeight: 'bold' }), { fontWeight: 'bold' });
  assert.deepEqual(defaultPageTextStyle(), {});
});

test('layoutPageText reuses wrapTextLines rules and preserves Chinese and latin wrapping', () => {
  const measure = (value: string) => Array.from(value).length * 10;
  const text = '第一行\n\n第二行很长\nhello brave world';
  const legacy = wrapTextLines(text, 100, measure);
  const layout = layoutPageText({ text, fontSize: 10, width: 100, measure });
  assert.equal(layout.writingMode, 'horizontal');
  assert.deepEqual(
    layout.lines.map((line) => line.text),
    legacy.map((line) => line.text),
  );
  assert.deepEqual(
    layout.lines.map((line) => line.text),
    ['第一行', '', '第二行很长', 'hello', 'brave', 'world'],
  );
  for (const [index, line] of layout.lines.entries()) {
    assert.equal(line.y, index * layout.lineHeight);
  }
  assert.equal(layout.minHeight, layout.lines.length * layout.lineHeight);
  // Letter spacing widens each line by one extra pixel per grapheme.
  const spaced = layoutPageText({
    text: 'ab',
    fontSize: 10,
    width: 100,
    measure: (value) => Array.from(value).length * 10,
    style: { letterSpacing: 5 },
  });
  // Two 10px glyphs with one 5px gap between them (no trailing spacing).
  assert.equal(spaced.lines[0].width, 25);
});

test('visible text alignment ignores trimmed spaces and CRLF and spacing counts composed glyphs once', () => {
  const result = layoutPageText({
    text: 'ab   \r\ne\u0301',
    fontSize: 20,
    width: 100,
    align: 'right',
    measure: () => 10,
    style: { letterSpacing: 7 },
  });
  assert.deepEqual(
    result.lines.map(({ text, x, width }) => ({ text, x, width })),
    [
      { text: 'ab', x: 73, width: 27 },
      { text: 'e\u0301', x: 90, width: 10 },
    ],
  );
});

test('vertical point text measures the full column when the initial height is one line', () => {
  const result = layoutPageText({
    text: '林间清风',
    fontSize: 20,
    width: 200,
    height: 30,
    style: { writingMode: 'vertical', frameMode: 'point' },
  });
  assert.equal(result.columns.length, 1);
  assert.equal(result.minHeight, 80);
});

test('layoutPageText never slices a UTF-16 surrogate pair or grapheme cluster', () => {
  const measure = (value: string) => Array.from(value).length * 10;
  const family = '👩‍👩‍👧‍👦';
  const layout = layoutPageText({ text: family + '家庭故事', fontSize: 10, width: 30, measure });
  assert.ok(layout.lines.length >= 2);
  for (const line of layout.lines) {
    assert.equal(LONE_SURROGATE.test(line.text), false);
  }
  assert.equal(layout.lines.map((line) => line.text).join(''), family + '家庭故事');
  const single = layoutPageText({ text: family, fontSize: 10, width: 5, measure });
  assert.deepEqual(
    single.lines.map((line) => line.text),
    [family],
  );
});

test('layoutPageText aligns horizontally and applies box padding like the shared renderer', () => {
  const measure = (value: string) => Array.from(value).length * 10;
  const style = {
    box: { fill: null, stroke: null, strokeWidth: 0, radius: 4, paddingX: 10, paddingY: 6 },
  };
  const left = layoutPageText({ text: '标题', fontSize: 20, width: 200, measure, style });
  assert.equal(left.padding.x, 10);
  assert.equal(left.padding.y, 6);
  assert.equal(left.lines[0].x, 10);
  assert.equal(left.lines[0].y, 6);
  const center = layoutPageText({
    text: '标题',
    fontSize: 20,
    width: 200,
    measure,
    style,
    align: 'center',
  });
  // 20px per CJK glyph at this measure, so the two-glyph line is 20px wide.
  assert.equal(center.lines[0].width, 20);
  assert.equal(center.lines[0].x, 10 + (180 - 20) / 2);
  const right = layoutPageText({
    text: '标题',
    fontSize: 20,
    width: 200,
    measure,
    style,
    align: 'right',
  });
  assert.equal(right.lines[0].x, 190 - 20);
  assert.equal(right.minHeight, 30 + 12);
  // The line height is the styled multiple of the font size.
  const tall = layoutPageText({
    text: 'a',
    fontSize: 10,
    width: 100,
    measure,
    style: { lineHeight: 2 },
  });
  assert.equal(tall.lineHeight, 20);
});

test('layoutPageText lays vertical text out in right-to-left columns', () => {
  const measure = (value: string) => Array.from(value).length * 20;
  const text = '春眠不觉晓处处闻啼鸟';
  const layout = layoutPageText({
    text,
    fontSize: 20,
    width: 200,
    height: 100,
    measure,
    style: { writingMode: 'vertical' },
  });
  assert.equal(layout.writingMode, 'vertical');
  assert.ok(layout.columns.length >= 2);
  assert.equal(layout.columns[0].x > layout.columns[1].x, true);
  assert.equal(
    layout.columns.map((column) => column.lines.map((line) => line.text).join('')).join(''),
    text,
  );
  for (const column of layout.columns) {
    assert.ok(column.y >= 0);
    assert.equal(
      column.lines.every((line) => !LONE_SURROGATE.test(line.text)),
      true,
    );
  }
  assert.ok(layout.minHeight <= 100 + 1e-9);
  assert.ok(layout.contentWidth > 0);
  // A single-character vertical column keeps every grapheme on its own row.
  const single = layoutPageText({
    text: '字',
    fontSize: 20,
    width: 200,
    height: 100,
    measure,
    style: { writingMode: 'vertical' },
  });
  assert.equal(single.columns.length, 1);
  assert.deepEqual(
    single.columns[0].lines.map((line) => line.text),
    ['字'],
  );
});

test('layoutPageText retains the entire valid legacy text range with bounded work', () => {
  const text = '夜色温柔。'.repeat(20000);
  const started = Date.now();
  const layout = layoutPageText({ text, fontSize: 20, width: 480 });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 3000, 'layout took ' + elapsed + 'ms');
  assert.equal(layout.truncated, false);
  assert.equal(layout.lines.map((line) => line.text).join('').length, MAX_PAGE_TEXT_LENGTH);
  assert.equal(layoutPageText({ text: text + '多', fontSize: 20, width: 480 }).truncated, true);
  assert.equal(Number.isFinite(layout.minHeight), true);
});

test('layer.add text boxes create point and area text in one atomic command', () => {
  const { service, pageId } = setup();
  const tracksBefore = pageOf(service).objectTracks.length;
  const revision = service.project.revision;
  const pointId = addTextLayer(service, pageId, {
    center: { x: 600, y: 300 },
    textBox: { writingMode: 'horizontal' },
  });
  assert.equal(service.project.revision, revision + 1);
  assert.equal(pageOf(service).objectTracks.length, tracksBefore);
  const point = layerOf(service, pointId);
  assert.equal(point.text, '');
  assert.equal(point.width, 480);
  assert.equal(point.height, 60);
  assert.equal(point.x, 360);
  assert.equal(point.y, 270);
  assert.deepEqual(point.textStyle, { writingMode: 'horizontal', frameMode: 'point' });

  const areaId = addTextLayer(service, pageId, {
    center: { x: 10, y: 10 },
    textBox: {
      writingMode: 'vertical',
      frame: { x: 100, y: 120, width: 320, height: 400 },
    },
  });
  const area = layerOf(service, areaId);
  assert.equal(area.text, '');
  assert.equal(area.x, 100);
  assert.equal(area.y, 120);
  assert.equal(area.width, 320);
  assert.equal(area.height, 400);
  assert.deepEqual(area.textStyle, { writingMode: 'vertical', frameMode: 'area' });

  service.undo();
  assert.equal(
    pageOf(service).layers.some((layer) => layer.id === areaId),
    false,
  );
  assert.equal(layerOf(service, pointId).textStyle?.frameMode, 'point');
  service.undo();
  assert.equal(pageOf(service).layers.length, 0);

  assert.throws(
    () =>
      service.execute({
        type: 'layer.add',
        pageId,
        kind: 'image',
        textBox: { writingMode: 'horizontal' },
      } as Command),
    /TEXT_BOX_REQUIRES_TEXT/,
  );
});

test('legacy layer.add keeps its prompt text, size, center maths and no textStyle', () => {
  const { service, pageId } = setup();
  const plainId = addTextLayer(service, pageId);
  const plain = layerOf(service, plainId);
  assert.equal(plain.text, '在这里写下你的故事');
  assert.equal(plain.x, 80);
  assert.equal(plain.y, 80);
  assert.equal(plain.width, 640);
  assert.equal(plain.height, 120);
  assert.equal('textStyle' in plain, false);

  const centeredId = addTextLayer(service, pageId, { center: { x: 600, y: 300 } });
  const centered = layerOf(service, centeredId);
  assert.equal(centered.x, 600 - centered.width / 2);
  assert.equal(centered.y, 300 - centered.height / 2);
  assert.equal(centered.width, 640);
  assert.equal(centered.height, 120);
});

test('layer.patch, undo, duplicate and clipboard keep textStyle round-tripping', async () => {
  const { service, pageId } = setup();
  const layerId = addTextLayer(service, pageId);
  const style = {
    fontFamily: 'Georgia, serif',
    fontWeight: 'bold' as const,
    fontStyle: 'italic' as const,
    gradient: {
      angle: 45,
      stops: [
        { offset: 0, color: '#ffffff' },
        { offset: 1, color: '#101010' },
      ],
    },
    box: { fill: '#ffffff', stroke: null, strokeWidth: 0, radius: 8, paddingX: 6, paddingY: 4 },
  };
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { textStyle: style } });
  const applied = layerOf(service, layerId).textStyle;
  assert.equal(applied?.fontWeight, 'bold');
  assert.equal(applied?.gradient?.stops.length, 2);
  assert.equal(reopen(service.project).pages[0].layers[0].textStyle?.fontFamily, 'Georgia, serif');

  service.execute({ type: 'layer.patch', pageId, layerId, patch: { textStyle: null } });
  assert.equal(layerOf(service, layerId).textStyle, null);
  service.undo();
  assert.equal(layerOf(service, layerId).textStyle?.fontWeight, 'bold');
  service.undo();
  assert.equal(Object.prototype.hasOwnProperty.call(layerOf(service, layerId), 'textStyle'), false);

  service.execute({ type: 'layer.patch', pageId, layerId, patch: { textStyle: style } });
  const duplicateId = service.execute({ type: 'layer.duplicate', pageId, layerId }).id!;
  assert.deepEqual(layerOf(service, duplicateId).textStyle, layerOf(service, layerId).textStyle);

  const { captureClipboard } = await import('../src/core/timeline-clipboard.ts');
  const clipboard = captureClipboard(pageOf(service), service.project.id, [
    { kind: 'layer', id: layerId },
  ]);
  assert.ok(clipboard);
  const at = Math.max(
    0,
    pageOf(service).layers.find((layer) => layer.id === layerId)!.appearAt + 30,
  );
  const pastedId = service.execute({
    type: 'clips.paste',
    pageId,
    at,
    clipboard,
  } as Command).id!;
  assert.deepEqual(layerOf(service, pastedId).textStyle?.gradient, style.gradient);

  const dir = await mkdtemp(join(tmpdir(), 'page-text-'));
  try {
    await saveProject(dir, service.project);
    const loaded = await loadProject(dir);
    assert.deepEqual(loaded, service.project);
    assert.equal(
      loaded.pages[0].layers.find((layer) => layer.id === layerId)!.textStyle?.fontStyle,
      'italic',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('locked layers and unknown textStyle payloads keep the existing lock contract', () => {
  const { service, pageId } = setup();
  const layerId = addTextLayer(service, pageId);
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { locked: true } });
  const before = service.snapshot();
  for (const patch of [{ textStyle: { fontWeight: 'bold' as const } }, { textStyle: null }]) {
    assert.throws(
      () => service.execute({ type: 'layer.patch', pageId, layerId, patch }),
      /LOCKED_LAYER/,
    );
    assert.deepEqual(service.snapshot(), before);
  }
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { locked: false } });
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: { textStyle: { fontWeight: 'bold' } },
  });
  assert.equal(layerOf(service, layerId).textStyle?.fontWeight, 'bold');
  assert.throws(
    () =>
      service.execute({
        type: 'layer.patch',
        pageId,
        layerId,
        patch: { textStyle: { text: 'duplicated' } as unknown as Layer['textStyle'] },
      }),
    /INVALID_COMMAND/,
  );
  assert.throws(
    () =>
      service.execute({
        type: 'layers.batchPatch',
        pageId,
        updates: [
          { layerId, patch: { textStyle: { fontWeight: 'normal' } } },
          { layerId, patch: { textStyle: { fontWeight: 'bold' } } },
        ],
      } as Command),
    /DUPLICATE_LAYER/,
  );
});

test('export keeps the text style whitelist and distinguishes absent from null', () => {
  const { service, pageId } = setup();
  service.execute({ type: 'start.set', pageId });
  const plainId = addTextLayer(service, pageId);
  const styledId = addTextLayer(service, pageId, {
    textBox: { writingMode: 'horizontal' },
  });
  const nullId = addTextLayer(service, pageId);
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: styledId,
    patch: {
      text: '鎏金',
      textStyle: {
        fontWeight: 'bold',
        gradient: {
          angle: 90,
          stops: [
            { offset: 0, color: '#fff3b0' },
            { offset: 1, color: '#a06a1f' },
          ],
        },
      },
    },
  });
  service.execute({ type: 'layer.patch', pageId, layerId: nullId, patch: { textStyle: null } });
  service.execute({ type: 'layer.patch', pageId, layerId: styledId, patch: { locked: true } });

  const result = buildExportWork(service.project, '0.3.0', '2026-12-07T00:00:00.000Z');
  assert.deepEqual(result.issues, []);
  assert.ok(result.book);
  const layers = result.book.pages[0].layers;
  const plain = layers.find((layer) => layer.id === plainId)!;
  const styled = layers.find((layer) => layer.id === styledId)!;
  const cleared = layers.find((layer) => layer.id === nullId)!;
  assert.equal('textStyle' in plain, false);
  assert.equal(styled.textStyle?.fontWeight, 'bold');
  assert.equal(styled.textStyle?.gradient?.stops.length, 2);
  assert.equal('locked' in styled, false);
  assert.equal(cleared.textStyle, null);
  assert.equal('textStyle' in cleared, true);
  const json = JSON.stringify(result.book);
  assert.equal(json.includes('"locked"'), false);
});

test('page text style and layout coexist with legacy styleVersion 1 validation', () => {
  const { service, pageId } = setup();
  const layerId = addTextLayer(service, pageId, {
    textBox: { writingMode: 'vertical', frame: { x: 20, y: 30, width: 300, height: 500 } },
  });
  // A preset patch is composed by applyPageTextPreset, which carries the
  // current writingMode / frameMode forward instead of dropping them.
  const applied = applyPageTextPreset('ink-paper-kai', layerOf(service, layerId).textStyle);
  assert.ok(applied);
  assert.equal(applied.textStyle.writingMode, 'vertical');
  assert.equal(applied.textStyle.frameMode, 'area');
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: {
      text: '竖排活文字',
      color: applied.color,
      textStyle: { ...applied.textStyle, fontStyle: 'italic' },
    },
  });
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: {
      textStyle: {
        ...layerOf(service, layerId).textStyle!,
        presetId: null,
      },
    },
  });
  const reopened = reopen(service.project);
  assert.equal(reopened.schemaVersion, 1);
  const layer = reopened.pages[0].layers[0];
  assert.equal(layer.text, '竖排活文字');
  assert.equal(layer.textStyle?.writingMode, 'vertical');
  assert.equal(layer.textStyle?.frameMode, 'area');
  assert.equal(layer.textStyle?.presetId, null);
  assert.equal(layer.textStyle?.fontStyle, 'italic');
});

test('mixed CJK + Latin wrapping breaks between CJK glyphs instead of kicking the whole sentence', () => {
  const layout = layoutPageText({
    text: 'Hello 世界这是一段很长的中文',
    fontSize: 20,
    width: 160,
    measure: (ch) => (ch.codePointAt(0)! > 0x2e80 ? 20 : ch === ' ' ? 6 : 10),
  });
  assert.ok(layout.lines.length >= 2);
  // Line 1 keeps "Hello " plus as many Chinese characters as fit, never just "Hello".
  assert.match(layout.lines[0].text, /^Hello 世界/);
  assert.equal(layout.lines.map((line) => line.text).join(''), 'Hello 世界这是一段很长的中文');
});

test('vertical alignment shifts column y and vertical point text never drops columns beyond width', () => {
  const measure = () => 20;
  const centered = layoutPageText({
    text: '清风',
    fontSize: 20,
    width: 120,
    height: 120,
    align: 'center',
    style: { writingMode: 'vertical', frameMode: 'area' },
    measure,
  });
  const bottom = layoutPageText({
    text: '清风',
    fontSize: 20,
    width: 120,
    height: 120,
    align: 'right',
    style: { writingMode: 'vertical', frameMode: 'area' },
    measure,
  });
  assert.equal(centered.columns[0].y, 40);
  assert.equal(bottom.columns[0].y, 80);

  // 12 explicit columns in vertical point mode must all survive without negative X.
  const manyCols = Array.from({ length: 12 }, (_, idx) => `第${idx}`).join('\n');
  const point = layoutPageText({
    text: manyCols,
    fontSize: 40,
    width: 480,
    style: { writingMode: 'vertical', frameMode: 'point' },
    measure,
  });
  assert.equal(point.columns.length, 12);
  assert.equal(point.truncated, false);
  for (const col of point.columns)
    assert.ok(col.x >= 0, `column x must stay non-negative: ${col.x}`);

  // Empty or newline-only vertical point text retains at least one lineHeight instead of collapsing to 0/1px.
  const emptyVertical = layoutPageText({
    text: '',
    fontSize: 40,
    width: 120,
    style: { writingMode: 'vertical', frameMode: 'point' },
    measure,
  });
  assert.ok(emptyVertical.minHeight >= 40 * 1.45 - 0.01);
});
