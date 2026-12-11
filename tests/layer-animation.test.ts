import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CommandService,
  createProject,
  validateProject,
  type Asset,
  type Layer,
  type LayerAnimationPresetId,
  type LayerPresetAnimation,
  type Page,
  type Project,
} from '../src/core/project.ts';
import {
  defaultFlyDistance,
  getLayerAnimation,
  getLayerAnimationWindows,
  isTextAnimationPreset,
  LAYER_ANIMATION_PRESET_IDS,
  layerAnimationDuration,
} from '../src/core/layer-animation.ts';
import { autoFlyDistance } from '../src/ui/LayerAnimationControls.tsx';
import { sampleLayerAnimation, sampleLayerEffects } from '../src/core/effects.ts';
import { layerEffectEnd } from '../src/core/timeline-model.ts';
import { pagePlaybackDuration } from '../src/core/timeline.ts';
import { buildExportWork } from '../src/core/export-work.ts';

const imageAsset: Asset = {
  id: 'image-1',
  name: '画面',
  kind: 'image',
  path: 'assets/image-1.png',
  mime: 'image/png',
  width: 1000,
  height: 800,
};

function makeLayer(patch: Partial<Layer> = {}): Layer {
  return {
    id: 'layer-1',
    name: '图层',
    type: 'image',
    x: 100,
    y: 200,
    width: 400,
    height: 300,
    visible: true,
    enabled: true,
    groupId: null,
    appearAt: 0,
    duration: 5,
    trackId: '',
    crop: null,
    pivot: { x: 0.5, y: 0.5 },
    motion: null,
    opacity: null,
    assetId: 'image-1',
    fontSize: 40,
    color: '#283b35',
    align: 'left',
    effect: { type: 'none', duration: 0.5 },
    ...patch,
  } as Layer;
}

function textLayer(patch: Partial<Layer> = {}): Layer {
  return makeLayer({ type: 'text', text: '一页故事', crop: null, assetId: undefined, ...patch });
}

function animation(
  preset: LayerAnimationPresetId,
  patch: Omit<Partial<LayerPresetAnimation>, 'preset'> = {},
): LayerPresetAnimation {
  return { preset, duration: 1, ...patch };
}

function makeMotion(
  patch: Partial<NonNullable<Layer['motion']>> = {},
): NonNullable<Layer['motion']> {
  return { delay: 0, duration: 2, rotation: [], translate: [], scale: [], ...patch };
}

function projectWith(layers: Layer[], minimumDuration?: number): Project {
  return validateProject({
    schemaVersion: 1,
    id: 'project-1',
    name: '动画测试',
    revision: 0,
    width: 1280,
    height: 720,
    startPageId: 'page-1',
    pages: [
      {
        id: 'page-1',
        name: '第一页',
        position: { x: 0, y: 0 },
        minimumDuration,
        layers,
        exits: [],
        music: null,
        voice: null,
        transition: { type: 'none', duration: 0.5 },
        background: '#faf8f2',
      },
    ],
    assets: [imageAsset],
  });
}

function pageWith(layers: Layer[], minimumDuration?: number): Page {
  return projectWith(layers, minimumDuration).pages[0];
}

function serviceWithLayer(kind: 'text' | 'image' = 'text') {
  const service = new CommandService(createProject('动画命令', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  let layerId: string;
  if (kind === 'image') {
    service.execute({ type: 'asset.add', asset: imageAsset });
    layerId = service.execute({ type: 'layer.add', pageId, kind, assetId: 'image-1' }).id!;
  } else {
    layerId = service.execute({ type: 'layer.add', pageId, kind }).id!;
  }
  const layer = () => service.project.pages[0].layers.find((item) => item.id === layerId)!;
  return { service, pageId, layerId, layer };
}

const PRESET_IDS: LayerAnimationPresetId[] = [
  'none',
  'fade',
  'float',
  'fly',
  'zoom',
  'pop',
  'wipe',
  'typewriter',
  'text-fade-char',
  'text-line',
];

test('preset ids are exactly the ten documented values with three text modes', () => {
  assert.deepEqual([...LAYER_ANIMATION_PRESET_IDS], PRESET_IDS);
  for (const preset of PRESET_IDS) {
    const textOnly =
      preset === 'typewriter' || preset === 'text-fade-char' || preset === 'text-line';
    assert.equal(isTextAnimationPreset(preset), textOnly, preset);
  }
  assert.equal(layerAnimationDuration(undefined), 0);
  assert.equal(layerAnimationDuration(null), 0);
  assert.equal(layerAnimationDuration(animation('none')), 0);
  assert.equal(layerAnimationDuration(animation('fade', { duration: 0.001 })), 0.05);
  assert.equal(layerAnimationDuration(animation('fade', { duration: 99 })), 30);
  assert.equal(layerAnimationDuration(animation('fade', { enabled: false })), 0);
});

test('legacy layer.effect keeps reading as a linear fade unless shadowed or disabled', () => {
  const legacy = makeLayer({ effect: { type: 'fade', duration: 1.5 } });
  assert.deepEqual(getLayerAnimation(legacy, 'enter'), { preset: 'fade', duration: 1.5 });
  const off = makeLayer({ effect: { type: 'fade', duration: 1.5, enabled: false } });
  assert.equal(getLayerAnimation(off, 'enter')!.enabled, false);
  assert.equal(getLayerAnimation(legacy, 'exit'), null);
  assert.equal(getLayerAnimation(makeLayer({ enterAnimation: null }), 'enter'), null);
  assert.equal(
    getLayerAnimation(makeLayer({ effect: { type: 'none', duration: 0.5 } }), 'enter'),
    null,
  );
  const explicit = animation('zoom', { duration: 2 });
  assert.deepEqual(getLayerAnimation(makeLayer({ enterAnimation: explicit }), 'enter'), explicit);
  assert.deepEqual(
    getLayerAnimation(makeLayer({ exitAnimation: animation('fly') }), 'exit'),
    animation('fly'),
  );
});

test('windows place enter at the head and exit at the tail of a fixed clip', () => {
  const layer = makeLayer({
    appearAt: 2,
    duration: 10,
    enterAnimation: animation('fade', { duration: 1 }),
    exitAnimation: animation('fly', { duration: 2 }),
  });
  assert.deepEqual(getLayerAnimationWindows(layer), {
    enter: { start: 2, end: 3, duration: 1 },
    exit: { start: 10, end: 12, duration: 2 },
    clipEnd: 12,
  });
});

test('short fixed clips compress both ends proportionally without overlap or extension', () => {
  const layer = makeLayer({
    appearAt: 1,
    duration: 4,
    enterAnimation: animation('fade', { duration: 3 }),
    exitAnimation: animation('fly', { duration: 3 }),
  });
  const windows = getLayerAnimationWindows(layer);
  assert.equal(windows.clipEnd, 5);
  assert.ok(windows.enter && windows.exit);
  assert.equal(windows.enter.duration, 2);
  assert.equal(windows.exit.duration, 2);
  assert.equal(windows.enter.start, 1);
  assert.equal(windows.enter.end, 3);
  assert.equal(windows.exit.start, 3);
  assert.equal(windows.exit.end, 5);
  assert.ok(windows.enter.end <= windows.exit.start);
  assert.ok(windows.exit.end <= windows.clipEnd);
});

test('open-ended clips use the real playback page duration for the exit window', () => {
  const layer = makeLayer({
    appearAt: 2,
    duration: null,
    enterAnimation: animation('fade', { duration: 1.5 }),
    exitAnimation: animation('fly', { duration: 1 }),
  });
  assert.deepEqual(getLayerAnimationWindows(layer, 12), {
    enter: { start: 2, end: 3.5, duration: 1.5 },
    exit: { start: 11, end: 12, duration: 1 },
    clipEnd: 12,
  });
  // Without a page duration the minimum playback length (enter + exit) is used.
  assert.deepEqual(getLayerAnimationWindows(layer), {
    enter: { start: 2, end: 3.5, duration: 1.5 },
    exit: { start: 3.5, end: 4.5, duration: 1 },
    clipEnd: 4.5,
  });
});

test('no segment is produced for null, none, disabled or empty presets', () => {
  const base = makeLayer({ duration: 4 });
  assert.deepEqual(getLayerAnimationWindows(base), { enter: null, exit: null, clipEnd: 4 });
  assert.deepEqual(
    getLayerAnimationWindows({ ...base, enterAnimation: null, exitAnimation: null }),
    { enter: null, exit: null, clipEnd: 4 },
  );
  const noneAndDisabled = makeLayer({
    duration: 4,
    enterAnimation: animation('none'),
    exitAnimation: animation('fly', { enabled: false }),
  });
  assert.deepEqual(getLayerAnimationWindows(noneAndDisabled), {
    enter: null,
    exit: null,
    clipEnd: 4,
  });
  const disabledLegacy = makeLayer({
    duration: 4,
    effect: { type: 'fade', duration: 1, enabled: false },
  });
  assert.equal(getLayerAnimationWindows(disabledLegacy).enter, null);
});

test('fade samples deterministically and composes one opacity multiply', () => {
  const layer = makeLayer({
    appearAt: 1,
    duration: 10,
    opacity: { value: 0.5 },
    enterAnimation: animation('fade', { duration: 2, easing: 'linear' }),
  });
  const start = sampleLayerEffects(layer, 1);
  assert.equal(start.enterExit.alpha, 0);
  assert.equal(start.effectiveOpacity, 0);
  assert.equal(start.fadeAlpha, 1, 'explicit enter animation must not revive the legacy fade');
  const half = sampleLayerEffects(layer, 2);
  assert.equal(half.enterExit.alpha, 0.5);
  assert.equal(half.effectiveOpacity, 0.25);
  assert.ok(Math.abs(sampleLayerEffects(layer, 2.999).enterExit.alpha - 0.9995) < 1e-9);
  assert.equal(sampleLayerEffects(layer, 3).enterExit.alpha, 1);
  assert.equal(sampleLayerEffects(layer, 5).effectiveOpacity, 0.5);
});

test('base pose stays untouched while enter offsets add and scales multiply', () => {
  const layer = makeLayer({
    appearAt: 1,
    duration: 4,
    opacity: { value: 0.8 },
    motion: makeMotion({
      duration: 4,
      staticScale: 2,
      staticAngle: 30,
      translate: [{ at: 0, x: 100, y: 40 }],
    }),
    enterAnimation: animation('fly', {
      duration: 1,
      direction: 'right',
      distance: 300,
      easing: 'linear',
      angleFrom: 20,
    }),
  });
  const sampled = sampleLayerEffects(layer, 1.5);
  assert.equal(sampled.x, 100);
  assert.equal(sampled.y, 40);
  assert.equal(sampled.scaleX, 2);
  assert.equal(sampled.angle, 30);
  assert.equal(sampled.enterExit.dx, -150);
  assert.equal(sampled.enterExit.dy, 0);
  assert.equal(sampled.enterExit.scale, 1);
  assert.equal(sampled.enterExit.angle, 10);
  assert.equal(sampled.x + sampled.enterExit.dx, -50);
  assert.equal(sampled.scaleX * sampled.enterExit.scale, 2);
  assert.equal(sampled.angle + sampled.enterExit.angle, 40);
  assert.equal(sampled.effectiveOpacity, 0.8);
});

test('zoom multiplies the sampled scale and pop overshoots before settling', () => {
  const zoom = makeLayer({
    appearAt: 0,
    duration: 2,
    enterAnimation: animation('zoom', {
      duration: 1,
      scaleFrom: 0.5,
      easing: 'linear',
    }),
  });
  assert.equal(sampleLayerEffects(zoom, 0).enterExit.scale, 0.5);
  assert.equal(sampleLayerEffects(zoom, 0.5).enterExit.scale, 0.75);
  assert.equal(sampleLayerEffects(zoom, 1).enterExit.scale, 1);

  const pop = makeLayer({
    appearAt: 0,
    duration: 2,
    enterAnimation: animation('pop', {
      duration: 1,
      scaleFrom: 0.4,
      easing: 'linear',
      damping: 0,
    }),
  });
  assert.equal(sampleLayerEffects(pop, 0).enterExit.scale, 0.4);
  assert.equal(sampleLayerEffects(pop, 1).enterExit.scale, 1);
  let peak = 0;
  for (let step = 0; step <= 20; step += 1) {
    peak = Math.max(peak, sampleLayerEffects(pop, step / 20).enterExit.scale);
  }
  assert.ok(peak > 1, 'pop should overshoot past its resting scale');
  const damped = makeLayer({
    appearAt: 0,
    duration: 2,
    enterAnimation: animation('pop', {
      duration: 1,
      scaleFrom: 0.4,
      easing: 'linear',
      damping: 1,
    }),
  });
  let dampedPeak = 0;
  for (let step = 0; step <= 20; step += 1) {
    dampedPeak = Math.max(dampedPeak, sampleLayerEffects(damped, step / 20).enterExit.scale);
  }
  assert.ok(dampedPeak <= 1 + 1e-9, 'full damping removes the overshoot');
});

test('default fly leaves the stage edge even without an authored distance', () => {
  const layer = makeLayer({ appearAt: 0, duration: 3, enterAnimation: animation('fly') });
  const staged = sampleLayerEffects(layer, 0, undefined, { width: 1280, height: 720 });
  assert.ok(Math.max(Math.abs(staged.enterExit.dx), Math.abs(staged.enterExit.dy)) > 720);
  const fallback = sampleLayerEffects(layer, 0);
  assert.ok(Math.max(Math.abs(fallback.enterExit.dx), Math.abs(fallback.enterExit.dy)) >= 1000);
  assert.equal(sampleLayerEffects(layer, 1).enterExit.dx, 0);
  assert.equal(sampleLayerEffects(layer, 1).enterExit.dy, 0);
});

test('exit reverses time so offsets travel away and alpha decreases', () => {
  const layer = makeLayer({
    appearAt: 0,
    duration: 4,
    exitAnimation: animation('fly', {
      duration: 1,
      direction: 'right',
      distance: 300,
      easing: 'linear',
    }),
  });
  const windows = getLayerAnimationWindows(layer);
  assert.deepEqual(windows.exit, { start: 3, end: 4, duration: 1 });
  assert.equal(sampleLayerEffects(layer, 3).enterExit.dx, 0);
  assert.equal(sampleLayerEffects(layer, 3.5).enterExit.dx, 150);
  assert.equal(sampleLayerEffects(layer, 4).enterExit.dx, 300);

  const fadeOut = makeLayer({
    appearAt: 0,
    duration: 4,
    exitAnimation: animation('fade', { duration: 1, easing: 'linear' }),
  });
  assert.equal(sampleLayerEffects(fadeOut, 3).enterExit.alpha, 1);
  assert.equal(sampleLayerEffects(fadeOut, 3.5).enterExit.alpha, 0.5);
  assert.equal(sampleLayerEffects(fadeOut, 4).enterExit.alpha, 0);
});

test('wipe reports top/right/bottom/left percent insets and clamps them', () => {
  const layer = textLayer({
    appearAt: 0,
    duration: 2,
    enterAnimation: animation('wipe', { duration: 1, direction: 'right', easing: 'linear' }),
  });
  // Enter 'right' reveals left-to-right by shrinking the right inset from 100% -> 0%.
  assert.deepEqual(sampleLayerEffects(layer, 0).enterExit.clipInset, [0, 100, 0, 0]);
  assert.deepEqual(sampleLayerEffects(layer, 0.5).enterExit.clipInset, [0, 50, 0, 0]);
  assert.deepEqual(sampleLayerEffects(layer, 1).enterExit.clipInset, [0, 0, 0, 0]);
  const down = textLayer({
    appearAt: 0,
    duration: 2,
    exitAnimation: animation('wipe', { duration: 1, direction: 'down', easing: 'linear' }),
  });
  assert.deepEqual(sampleLayerEffects(down, 1).enterExit.clipInset, [0, 0, 0, 0]);
  assert.deepEqual(sampleLayerEffects(down, 1.5).enterExit.clipInset, [50, 0, 0, 0]);
  assert.deepEqual(sampleLayerEffects(down, 2).enterExit.clipInset, [100, 0, 0, 0]);
  assert.equal(sampleLayerEffects(makeLayer(), 1).enterExit.clipInset, null);
});

test('text presets expose precise enter and exit progress, fully visible at the seam', () => {
  const layer = textLayer({
    appearAt: 0,
    duration: 1,
    enterAnimation: animation('typewriter', { duration: 1, easing: 'linear' }),
    exitAnimation: animation('typewriter', { duration: 1, easing: 'linear' }),
  });
  const windows = getLayerAnimationWindows(layer);
  assert.deepEqual(windows.enter, { start: 0, end: 0.5, duration: 0.5 });
  assert.deepEqual(windows.exit, { start: 0.5, end: 1, duration: 0.5 });
  const progress = (at: number) => sampleLayerEffects(layer, at).enterExit.textProgress;
  assert.deepEqual(progress(0), { mode: 'typewriter', progress: 0, softness: 0, phase: 'enter' });
  assert.equal(progress(0.25)!.progress, 0.5);
  assert.equal(progress(0.5)!.progress, 1);
  assert.equal(progress(0.5)!.phase, 'exit');
  assert.equal(progress(0.75)!.progress, 0.5);
  assert.equal(progress(1)!.progress, 0);
  const tail = [1, 0.9, 0.75, 0.5].map((at) => progress(at)!.progress);
  assert.deepEqual(tail, [0, 0.2, 0.5, 1]);

  const charFade = textLayer({
    appearAt: 0,
    duration: 2,
    enterAnimation: animation('text-fade-char', { duration: 1, textSoftness: 0.6 }),
  });
  assert.deepEqual(sampleLayerEffects(charFade, 0).enterExit.textProgress, {
    mode: 'text-fade-char',
    progress: 0,
    softness: 0.6,
    phase: 'enter',
  });
  const lines = textLayer({
    appearAt: 0,
    duration: 2,
    enterAnimation: animation('text-line', { duration: 1 }),
  });
  assert.equal(sampleLayerEffects(lines, 0).enterExit.textProgress!.mode, 'text-line');
  assert.equal(sampleLayerEffects(makeLayer(), 1).enterExit.textProgress, null);
});

test('all ten presets produce distinguishable samples', () => {
  const signatures = new Set<string>();
  for (const preset of PRESET_IDS) {
    const layer = textLayer({
      appearAt: 0,
      duration: 1,
      enterAnimation: animation(preset, { duration: 1, easing: 'linear' }),
    });
    signatures.add(JSON.stringify(sampleLayerEffects(layer, 0.5).enterExit));
  }
  assert.equal(signatures.size, PRESET_IDS.length);
});

test('disabled or none presets are a strict identity', () => {
  const identity = {
    dx: 0,
    dy: 0,
    scale: 1,
    angle: 0,
    alpha: 1,
    clipInset: null,
    textProgress: null,
  };
  for (const enterAnimation of [animation('none'), animation('fly', { enabled: false })]) {
    const layer = makeLayer({
      enterAnimation,
      exitAnimation: animation('wipe', { enabled: false }),
    });
    assert.deepEqual(sampleLayerEffects(layer, 0).enterExit, identity);
  }
});

test('custom bezier easing drives the enter progress exactly once', () => {
  const bezier: [number, number, number, number] = [0.2, 2, 0.8, 2];
  const layer = makeLayer({
    appearAt: 0,
    duration: 3,
    enterAnimation: animation('fade', { duration: 1, easing: 'bezier', bezier }),
  });
  const sampled = sampleLayerEffects(layer, 0.5);
  assert.ok(sampled.enterExit.alpha > 0.9, 'overshooting handle lifts the mid alpha');
  assert.equal(sampled.enterExit.alpha, Math.min(1, sampled.enterExit.alpha));
});

test('legacy fade renders exactly once, even after the new preset is written', () => {
  const legacy = makeLayer({
    appearAt: 1,
    duration: 10,
    opacity: { value: 0.8 },
    effect: { type: 'fade', duration: 2 },
  });
  const half = sampleLayerEffects(legacy, 2);
  assert.equal(half.fadeEnabled, true);
  assert.equal(half.fadeAlpha, 0.5);
  assert.equal(half.enterExit.alpha, 0.5);
  assert.equal(half.effectiveOpacity, 0.4);

  const migrated = {
    ...legacy,
    effect: { type: 'none' as const, duration: 0.4 },
    enterAnimation: animation('fade', { duration: 2, easing: 'linear' }),
  };
  const after = sampleLayerEffects(migrated, 2);
  assert.equal(after.fadeEnabled, false);
  assert.equal(after.fadeAlpha, 1);
  assert.equal(after.enterExit.alpha, 0.5);
  assert.equal(after.effectiveOpacity, 0.4);

  const disabledLegacy = { ...legacy, effect: { ...legacy.effect, enabled: false } };
  assert.equal(sampleLayerEffects(disabledLegacy, 2).enterExit.alpha, 1);
  const explicitNull = { ...legacy, enterAnimation: null };
  assert.equal(sampleLayerEffects(explicitNull, 2).fadeEnabled, false);
  assert.equal(sampleLayerEffects(explicitNull, 2).enterExit.alpha, 1);
  assert.equal(sampleLayerEffects(explicitNull, 2).effectiveOpacity, 0.8);
});

test('adding an exit shares the marker window with a legacy fade on a short clip', () => {
  const legacy = makeLayer({
    appearAt: 0,
    duration: 1,
    effect: { type: 'fade', duration: 3 },
  });
  assert.equal(sampleLayerEffects(legacy, 0.6).effectiveOpacity, 0.6 / 3);
  const paired = { ...legacy, exitAnimation: animation('fade', { duration: 1 }) };
  const windows = getLayerAnimationWindows(paired);
  assert.deepEqual(windows.enter, { start: 0, end: 0.75, duration: 0.75 });
  assert.deepEqual(windows.exit, { start: 0.75, end: 1, duration: 0.25 });
  assert.equal(sampleLayerEffects(paired, 0.75).effectiveOpacity, 1);
});

test('sampling stays finite for non-finite input and outside the clip', () => {
  const layer = makeLayer({
    appearAt: 2,
    duration: 3,
    enterAnimation: animation('fly'),
    exitAnimation: animation('pop'),
  });
  for (const at of [Number.NaN, Number.POSITIVE_INFINITY, -10, 0, 0.001, 1e6]) {
    const sampled = sampleLayerEffects(layer, at);
    assert.ok(Number.isFinite(sampled.x) && Number.isFinite(sampled.y));
    const { dx, dy, scale, angle, alpha } = sampled.enterExit;
    for (const value of [dx, dy, scale, angle, alpha]) assert.ok(Number.isFinite(value));
    assert.ok(alpha >= 0 && alpha <= 1);
    for (const edge of sampled.enterExit.clipInset ?? []) assert.ok(edge >= 0 && edge <= 100);
  }
});

test('schema accepts every documented field and keeps absent fields absent', () => {
  const full = animation('pop', {
    enabled: false,
    direction: 'left',
    distance: 320.5,
    scaleFrom: 0.55,
    easing: 'bezier',
    bezier: [0.2, 0.6, 0.33, 1],
    angleFrom: -120,
    damping: 0.4,
    textSoftness: 0.25,
    duration: 2.5,
  });
  const page = pageWith([makeLayer({ enterAnimation: full, exitAnimation: null })]);
  assert.deepEqual(page.layers[0].enterAnimation, full);
  assert.equal(page.layers[0].exitAnimation, null);
  const untouched = pageWith([makeLayer()]).layers[0];
  assert.equal(Object.hasOwn(untouched, 'enterAnimation'), false);
  assert.equal(Object.hasOwn(untouched, 'exitAnimation'), false);
  const reopened = validateProject(
    JSON.parse(JSON.stringify(projectWith([makeLayer({ enterAnimation: full })]))),
  );
  assert.deepEqual(reopened.pages[0].layers[0].enterAnimation, full);
});

test('schema rejects out-of-range presets, durations and deep parameters', () => {
  const invalid: Array<Record<string, unknown>> = [
    { preset: 'spin' },
    { duration: 0.04 },
    { duration: 30.5 },
    { duration: Number.NaN },
    { direction: 'diagonal' },
    { distance: -1 },
    { distance: 10001 },
    { scaleFrom: 0 },
    { scaleFrom: 11 },
    { angleFrom: 361 },
    { angleFrom: -361 },
    { damping: -0.01 },
    { damping: 1.01 },
    { textSoftness: 2 },
    { easing: 'bounce' },
    { bezier: [0, 0, 1] },
    { extra: true },
  ];
  for (const patch of invalid) {
    assert.throws(
      () => pageWith([textLayer({ enterAnimation: { ...animation('fade'), ...patch } as never })]),
      (error: unknown) => error instanceof Error,
    );
  }
});

test('text presets are rejected on image layers by the model but old projects still open', () => {
  assert.throws(
    () => pageWith([makeLayer({ enterAnimation: animation('typewriter') })]),
    /TEXT_ANIMATION_REQUIRES_TEXT/,
  );
  assert.throws(
    () => pageWith([makeLayer({ exitAnimation: animation('text-line') })]),
    /TEXT_ANIMATION_REQUIRES_TEXT/,
  );
  const old = pageWith([
    makeLayer({ effect: { type: 'fade', duration: 1.5 }, opacity: { value: 0.4 } }),
  ]);
  const reopened = validateProject(
    JSON.parse(
      JSON.stringify(
        projectWith([
          makeLayer({ effect: { type: 'fade', duration: 1.5 }, opacity: { value: 0.4 } }),
        ]),
      ),
    ),
  );
  assert.equal(reopened.pages[0].layers[0].effect.type, 'fade');
  assert.equal(Object.hasOwn(reopened.pages[0].layers[0], 'enterAnimation'), false);
});

test('layer.patch migrates the legacy fade in the same transaction; exit alone does not', () => {
  const { service, pageId, layerId, layer } = serviceWithLayer();
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: { effect: { type: 'fade', duration: 2 } },
  });
  assert.deepEqual(layer().effect, { type: 'fade', duration: 2 });

  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: { enterAnimation: animation('fade', { duration: 2 }) },
  });
  assert.deepEqual(layer().effect, { type: 'none', duration: 0.4 });
  assert.equal(layer().enterAnimation!.preset, 'fade');

  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: {
      effect: { type: 'fade', duration: 0.5 },
      enterAnimation: animation('zoom', { duration: 1.5 }),
    },
  });
  assert.deepEqual(layer().effect, { type: 'none', duration: 0.4 });
  assert.equal(layer().enterAnimation!.preset, 'zoom');

  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: { exitAnimation: animation('fly') },
  });
  assert.deepEqual(layer().enterAnimation, animation('zoom', { duration: 1.5 }));
  assert.deepEqual(layer().effect, { type: 'none', duration: 0.4 });
});

test('null, none and disabled writes also clear the legacy fade', () => {
  for (const enterAnimation of [null, animation('none'), animation('fly', { enabled: false })]) {
    const { service, pageId, layerId, layer } = serviceWithLayer();
    service.execute({
      type: 'layer.patch',
      pageId,
      layerId,
      patch: { effect: { type: 'fade', duration: 1 } },
    });
    service.execute({ type: 'layer.patch', pageId, layerId, patch: { enterAnimation } });
    assert.deepEqual(layer().effect, { type: 'none', duration: 0.4 });
    assert.deepEqual(layer().enterAnimation, enterAnimation);
  }
});

test('batch patch migrates every member in one undo step', () => {
  const { service, pageId, layer } = serviceWithLayer();
  const first = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  const second = service.execute({ type: 'layer.add', pageId, kind: 'text', at: 6 }).id!;
  for (const layerId of [first, second]) {
    service.execute({
      type: 'layer.patch',
      pageId,
      layerId,
      patch: { effect: { type: 'fade', duration: 1.5 } },
    });
  }
  service.execute({
    type: 'layers.batchPatch',
    pageId,
    updates: [
      { layerId: first, patch: { enterAnimation: animation('fade', { duration: 1 }) } },
      { layerId: second, patch: { enterAnimation: animation('pop', { duration: 1 }) } },
    ],
  });
  const layers = () =>
    service.project.pages[0].layers.filter((item) => item.id === first || item.id === second);
  assert.deepEqual(
    layers().map((item) => item.effect),
    [
      { type: 'none', duration: 0.4 },
      { type: 'none', duration: 0.4 },
    ],
  );
  service.undo();
  assert.deepEqual(
    layers().map((item) => item.effect),
    [
      { type: 'fade', duration: 1.5 },
      { type: 'fade', duration: 1.5 },
    ],
  );
  assert.ok(layers().every((item) => item.enterAnimation === undefined));
  service.redo();
  assert.equal(layers()[0].enterAnimation!.preset, 'fade');
  assert.equal(layer().enterAnimation, undefined);
});

test('undo and redo restore the exact legacy fade and remove the new field', () => {
  const { service, pageId, layerId, layer } = serviceWithLayer();
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: { effect: { type: 'fade', duration: 2 } },
  });
  const legacySnapshot = JSON.stringify(layer());
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: { enterAnimation: animation('fade', { duration: 2 }) },
  });
  assert.equal(layer().effect.type, 'none');
  service.undo();
  assert.equal(JSON.stringify(layer()), legacySnapshot);
  assert.equal(Object.hasOwn(layer(), 'enterAnimation'), false);
  service.redo();
  assert.deepEqual(layer().effect, { type: 'none', duration: 0.4 });
  assert.equal(layer().enterAnimation!.preset, 'fade');
});

test('locked layers refuse animation writes until explicitly unlocked', () => {
  const { service, pageId, layerId, layer } = serviceWithLayer();
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { locked: true } });
  assert.throws(
    () =>
      service.execute({
        type: 'layer.patch',
        pageId,
        layerId,
        patch: { enterAnimation: animation('fade') },
      }),
    /LOCKED_LAYER/,
  );
  assert.equal(layer().enterAnimation, undefined);
  service.execute({ type: 'layer.patch', pageId, layerId, patch: { locked: false } });
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: { enterAnimation: animation('fade') },
  });
  assert.equal(layer().enterAnimation!.preset, 'fade');
});

test('commands reject text presets on image layers without touching history', () => {
  const { service, pageId, layerId, layer } = serviceWithLayer('image');
  const before = service.snapshot();
  assert.throws(
    () =>
      service.execute({
        type: 'layer.patch',
        pageId,
        layerId,
        patch: { enterAnimation: animation('typewriter') },
      }),
    /TEXT_ANIMATION_REQUIRES_TEXT/,
  );
  assert.throws(
    () =>
      service.execute({
        type: 'layer.patch',
        pageId,
        layerId,
        patch: { enterAnimation: animation('fade', { duration: 0.01 }) },
      }),
    /INVALID_COMMAND/,
  );
  assert.deepEqual(service.snapshot(), before);
  assert.equal(layer().enterAnimation, undefined);
});

test('open-ended layerEffectEnd covers enter plus exit while fixed clips never stretch', () => {
  const open = makeLayer({
    appearAt: 2,
    duration: null,
    enterAnimation: animation('fade', { duration: 1.5 }),
    exitAnimation: animation('fly', { duration: 2 }),
  });
  assert.equal(layerEffectEnd(open), 5.5);
  const fixed = makeLayer({
    appearAt: 2,
    duration: 4,
    enterAnimation: animation('fly', { duration: 3 }),
    exitAnimation: animation('fly', { duration: 3 }),
  });
  assert.equal(layerEffectEnd(fixed), 6);
  const legacy = makeLayer({
    appearAt: 1,
    duration: null,
    effect: { type: 'fade', duration: 0.75 },
  });
  assert.equal(layerEffectEnd(legacy), 1.75);
  const explicitNull = { ...legacy, enterAnimation: null };
  assert.equal(layerEffectEnd(explicitNull), 1);
  const disabled = {
    ...open,
    enterAnimation: animation('fade', { duration: 1.5, enabled: false }),
    exitAnimation: animation('fly', { duration: 2, enabled: false }),
  };
  assert.equal(layerEffectEnd(disabled), 2);
});

test('pagePlaybackDuration expands open tails to the whole enter/exit run', () => {
  const project = projectWith([
    makeLayer({
      appearAt: 1,
      duration: null,
      enterAnimation: animation('fade', { duration: 2 }),
      exitAnimation: animation('fly', { duration: 1.5 }),
      visible: true,
      enabled: true,
    }),
  ]);
  assert.equal(pagePlaybackDuration(project, project.pages[0]), 4.5);

  const fixed = projectWith([
    makeLayer({ appearAt: 0, duration: 2, exitAnimation: animation('fly', { duration: 5 }) }),
  ]);
  assert.equal(pagePlaybackDuration(fixed, fixed.pages[0]), 2);
  assert.equal(pagePlaybackDuration(fixed, fixed.pages[0]), 2);
});

test('export payload carries authored animations and preserves absent versus null', () => {
  const project = projectWith([
    textLayer({
      id: 'layer-a',
      enterAnimation: animation('fade', { duration: 1.2 }),
      exitAnimation: animation('fly', { duration: 2, direction: 'left' }),
    }),
    textLayer({ id: 'layer-b', enterAnimation: null }),
    textLayer({ id: 'layer-c' }),
  ]);
  const result = buildExportWork(project, '0.3.0', '2026-12-08T00:00:00.000Z');
  assert.ok(result.book);
  const layers = result.book!.pages[0].layers;
  assert.equal(layers.length, 3);
  assert.deepEqual(layers[0].enterAnimation, { preset: 'fade', duration: 1.2 });
  assert.deepEqual(layers[0].exitAnimation, {
    preset: 'fly',
    duration: 2,
    direction: 'left',
  });
  assert.equal(layers[1].enterAnimation, null);
  assert.equal(Object.hasOwn(layers[2], 'enterAnimation'), false);
  assert.equal(Object.hasOwn(layers[2], 'exitAnimation'), false);
});

test('sampleLayerAnimation mirrors the phase window and returns identity outside it', () => {
  const layer = makeLayer({
    appearAt: 1,
    duration: 5,
    enterAnimation: animation('fade', { duration: 1, easing: 'linear' }),
    exitAnimation: animation('fade', { duration: 1, easing: 'linear' }),
  });
  assert.equal(sampleLayerAnimation(layer, 'enter', 1.5).alpha, 0.5);
  assert.equal(sampleLayerAnimation(layer, 'exit', 5.5).alpha, 0.5);
  assert.equal(sampleLayerAnimation(layer, 'enter', 10).alpha, 1);
  assert.equal(sampleLayerAnimation(layer, 'exit', 10).alpha, 0);
  assert.equal(sampleLayerAnimation(makeLayer(), 'enter', 2).alpha, 1);
});

test('fly default distance clears the stage for rotated and scaled layers', () => {
  const rotated = makeLayer({
    appearAt: 0,
    duration: 3,
    width: 1000,
    height: 100,
    motion: {
      enabled: true,
      delay: 0,
      duration: 3,
      translate: [],
      scale: [{ at: 0, value: 2 }],
      rotation: [{ at: 0, angle: 90 }],
    },
    enterAnimation: animation('fly', { direction: 'up', easing: 'linear' }),
  });
  const start = sampleLayerEffects(rotated, 0, undefined, { width: 1280, height: 720 });
  // 1000*2 rotated 90deg => vertical extent 2000 + stage height 720 = 2720.
  assert.ok(start.enterExit.dy >= 2720, `expected dy >= 2720, got ${start.enterExit.dy}`);
});

test('pagePlaybackDuration excludes layers on hidden object tracks to match offline export', () => {
  const project = projectWith([
    makeLayer({
      id: 'layer-visible',
      appearAt: 0,
      duration: 2,
      trackId: 'track-visible',
    }),
    makeLayer({
      id: 'layer-hidden',
      appearAt: 0,
      duration: 15,
      trackId: 'track-hidden',
    }),
  ]);
  project.pages[0].objectTracks = [
    { id: 'track-visible', name: '对象 1', visible: true, locked: false },
    { id: 'track-hidden', name: '对象 2', visible: false, locked: false },
  ];
  project.pages[0].layers.find((item) => item.id === 'layer-visible')!.trackId = 'track-visible';
  project.pages[0].layers.find((item) => item.id === 'layer-hidden')!.trackId = 'track-hidden';
  assert.equal(pagePlaybackDuration(project, project.pages[0]), 2);
});

test('defaultFlyDistance includes staticScale/staticAngle and stays single-sourced with autoFlyDistance', () => {
  const rotatedScaled = makeLayer({
    x: 1000,
    y: 100,
    width: 200,
    height: 800,
    motion: {
      delay: 0,
      duration: 2,
      staticAngle: 90,
      staticScale: 1.5,
      rotation: [],
      translate: [],
      scale: [],
    },
  });
  const stage = { width: 1280, height: 720 };
  const dist = defaultFlyDistance(rotatedScaled, 'left', stage);
  // 90° rotation swaps width(200) and height(800), scaled by 1.5 => 1200px horizontal extent.
  assert.equal(dist, 1280 + 1200);
  assert.equal(autoFlyDistance(rotatedScaled, 'left', stage), Math.round(dist));
});
