import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CommandService,
  createProject,
  type LayerPresetAnimation,
  type Page,
} from '../src/core/project.ts';
import { getLayerAnimationWindows } from '../src/core/layer-animation.ts';
import {
  PageTimeline,
  layerAnimationDurationFromDrag,
  layerAnimationPatch,
  layerAnimationSegments,
  layerWithAnimationDuration,
} from '../src/ui/PageTimeline.tsx';

function noop() {}

type FixtureOptions = {
  duration?: number | null;
  effect?: { type: 'none' | 'fade'; duration: number };
  enter?: LayerPresetAnimation | null;
  exit?: LayerPresetAnimation | null;
  locked?: boolean;
};

/** One text clip on the first object track; every animation is written by command. */
function fixture(options: FixtureOptions = {}) {
  const service = new CommandService(createProject('时间线标段', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  const layerId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 0,
    duration: options.duration ?? 9,
  }).id!;
  const patch: Record<string, unknown> = {};
  if (options.duration === null) patch.duration = null;
  if (options.effect) patch.effect = options.effect;
  if (options.enter !== undefined) patch.enterAnimation = options.enter;
  if (options.exit !== undefined) patch.exitAnimation = options.exit;
  if (Object.keys(patch).length) service.execute({ type: 'layer.patch', pageId, layerId, patch });
  if (options.locked)
    service.execute({ type: 'layer.patch', pageId, layerId, patch: { locked: true } });
  return { service, pageId, layerId, page: service.project.pages[0] };
}

function layerOf(page: Page, layerId: string) {
  const layer = page.layers.find((item) => item.id === layerId);
  assert.ok(layer);
  return layer;
}

function render(service: CommandService, page: Page) {
  return renderToStaticMarkup(
    React.createElement(PageTimeline, {
      project: service.project,
      page,
      selectedLayerId: '',
      selectedTrackId: '',
      time: 0,
      onTime: noop,
      onSelectTrack: noop,
      onSelectLayer: noop,
      onCommand: noop,
      missing: [],
    }),
  );
}

const PPS = 100;

test('a fixed clip draws its enter at the head and its exit at the tail', () => {
  const { page, layerId } = fixture({
    duration: 9,
    enter: { preset: 'fade', duration: 2 },
    exit: { preset: 'zoom', duration: 1.5, scaleFrom: 0.7 },
  });
  const layer = layerOf(page, layerId);
  const { enter, exit } = layerAnimationSegments({
    layer,
    pageDuration: 12,
    clipStart: 0,
    clipWidth: 9 * PPS,
    pxPerSecond: PPS,
  });
  assert.ok(enter && exit);
  assert.deepEqual(enter.window, { start: 0, end: 2, duration: 2 });
  assert.deepEqual(exit.window, { start: 7.5, end: 9, duration: 1.5 });
  assert.equal(enter.left, 0);
  assert.equal(enter.width, 200);
  assert.equal(enter.handleLeft, 200);
  assert.equal(exit.left, 750);
  assert.equal(exit.width, 150);
  assert.equal(exit.handleLeft, 750);
});

test('an open tail locates the exit on the real playback page end, not the drawn extent', () => {
  const { page, layerId } = fixture({
    duration: null,
    exit: { preset: 'wipe', duration: 2, direction: 'right' },
  });
  const layer = layerOf(page, layerId);
  // The authoring extent draws this 12s wide, but the page plays for 8s.
  const { exit } = layerAnimationSegments({
    layer,
    pageDuration: 8,
    clipStart: 0,
    clipWidth: 12 * PPS,
    pxPerSecond: PPS,
  });
  assert.ok(exit);
  assert.deepEqual(exit.window, { start: 6, end: 8, duration: 2 });
  assert.equal(exit.left, 600);
  assert.equal(exit.width, 200);
  assert.equal(exit.handleLeft, 600);
});

test('null, none and disabled animations hide their segment and handle', () => {
  const none = fixture({
    enter: { preset: 'none', duration: 2 },
    exit: { preset: 'fade', duration: 2, enabled: false },
  });
  const noMarks = layerAnimationSegments({
    layer: layerOf(none.page, none.layerId),
    pageDuration: 9,
    clipStart: 0,
    clipWidth: 9 * PPS,
    pxPerSecond: PPS,
  });
  assert.equal(noMarks.enter, null);
  assert.equal(noMarks.exit, null);

  const explicitNull = fixture({ enter: null, exit: null });
  const cleared = layerAnimationSegments({
    layer: layerOf(explicitNull.page, explicitNull.layerId),
    pageDuration: 9,
    clipStart: 0,
    clipWidth: 9 * PPS,
    pxPerSecond: PPS,
  });
  assert.equal(cleared.enter, null);
  assert.equal(cleared.exit, null);
});

test('a legacy fade maps to the enter segment only while the new field is absent', () => {
  const legacy = fixture({ effect: { type: 'fade', duration: 2 } });
  const marks = layerAnimationSegments({
    layer: layerOf(legacy.page, legacy.layerId),
    pageDuration: 9,
    clipStart: 0,
    clipWidth: 9 * PPS,
    pxPerSecond: PPS,
  });
  assert.deepEqual(marks.enter?.window, { start: 0, end: 2, duration: 2 });
  assert.equal(marks.exit, null);

  const migrated = fixture({
    effect: { type: 'none', duration: 0.4 },
    enter: { preset: 'fade', duration: 2 },
  });
  const after = layerAnimationSegments({
    layer: layerOf(migrated.page, migrated.layerId),
    pageDuration: 9,
    clipStart: 0,
    clipWidth: 9 * PPS,
    pxPerSecond: PPS,
  });
  assert.deepEqual(after.enter?.window, { start: 0, end: 2, duration: 2 });
});

test('compressed windows split proportionally and never overlap', () => {
  const { page, layerId } = fixture({
    duration: 2,
    enter: { preset: 'fade', duration: 4 },
    exit: { preset: 'fade', duration: 4 },
  });
  const layer = layerOf(page, layerId);
  const { enter, exit } = layerAnimationSegments({
    layer,
    pageDuration: 2,
    clipStart: 0,
    clipWidth: 2 * PPS,
    pxPerSecond: PPS,
  });
  assert.ok(enter && exit);
  assert.deepEqual(enter.window, { start: 0, end: 1, duration: 1 });
  assert.deepEqual(exit.window, { start: 1, end: 2, duration: 1 });
  assert.equal(enter.left + enter.width, exit.left);
});

test('edge-aligned handles stay grabbable and never leave the clipped clip box', () => {
  // A single long side compresses to fill the clip, so its inner edge is a border.
  const enterOnly = fixture({ duration: 9, enter: { preset: 'fade', duration: 30 } });
  const entering = layerAnimationSegments({
    layer: layerOf(enterOnly.page, enterOnly.layerId),
    pageDuration: 9,
    clipStart: 0,
    clipWidth: 9 * PPS,
    pxPerSecond: PPS,
  });
  assert.ok(entering.enter);
  assert.equal(entering.enter.handleLeft, 9 * PPS - 4.5);

  const exitOnly = fixture({ duration: 9, exit: { preset: 'fade', duration: 30 } });
  const exiting = layerAnimationSegments({
    layer: layerOf(exitOnly.page, exitOnly.layerId),
    pageDuration: 9,
    clipStart: 0,
    clipWidth: 9 * PPS,
    pxPerSecond: PPS,
  });
  assert.ok(exiting.exit);
  assert.equal(exiting.exit.handleLeft, 4.5);
});

test('dragging a duration follows the pointer in seconds and rounds to one millisecond', () => {
  const { page, layerId } = fixture({
    duration: 9,
    enter: { preset: 'fade', duration: 2 },
    exit: { preset: 'zoom', duration: 2, scaleFrom: 0.7 },
  });
  const layer = layerOf(page, layerId);
  assert.equal(layerAnimationDurationFromDrag(layer, 12, 'enter', 1.25), 3.25);
  assert.equal(layerAnimationDurationFromDrag(layer, 12, 'enter', 0.1234), 2.123);
  // The helper takes a duration delta: a rightward pointer drag on the exit
  // segment yields a negative delta because its inner edge moves later.
  assert.equal(layerAnimationDurationFromDrag(layer, 12, 'exit', -0.84), 1.16);
  assert.equal(layerAnimationDurationFromDrag(layer, 12, 'exit', 0.1234), 2.123);
});

test('durations clamp to 0.05..30 seconds and never invent an unchanged command', () => {
  const { page, layerId } = fixture({
    duration: 9,
    enter: { preset: 'fade', duration: 2 },
  });
  const layer = layerOf(page, layerId);
  assert.equal(layerAnimationDurationFromDrag(layer, 12, 'enter', -100), 0.05);
  assert.equal(layerAnimationDurationFromDrag(layer, 12, 'enter', 0), null);
  assert.equal(layerAnimationDurationFromDrag(layer, 12, 'enter', 0.0001), null);
  assert.equal(layerAnimationDurationFromDrag(layer, 12, 'enter', Number.NaN), null);
  assert.equal(layerAnimationDurationFromDrag(layer, 12, 'exit', 1), null);

  const long = fixture({ duration: 100, enter: { preset: 'fade', duration: 2 } });
  assert.equal(
    layerAnimationDurationFromDrag(layerOf(long.page, long.layerId), 100, 'enter', 100),
    30,
  );
});

test('a proportionally compressed segment stays adjustable without losing the other side', () => {
  const { page, layerId } = fixture({
    duration: 2,
    enter: { preset: 'fade', duration: 4 },
    exit: { preset: 'fade', duration: 4 },
  });
  const layer = layerOf(page, layerId);
  const grow = layerAnimationDurationFromDrag(layer, 2, 'enter', 0.5);
  assert.equal(grow, 12);
  const grown = getLayerAnimationWindows(layerWithAnimationDuration(layer, 'enter', grow!), 2);
  assert.ok(Math.abs(grown.enter!.duration - 1.5) < 1e-6);
  assert.equal(grown.exit!.duration, 0.5);

  const shrink = layerAnimationDurationFromDrag(layer, 2, 'enter', -0.5);
  assert.equal(shrink, 1.333);
  const shrunk = getLayerAnimationWindows(layerWithAnimationDuration(layer, 'enter', shrink!), 2);
  assert.ok(Math.abs(shrunk.enter!.duration - 0.5) < 1e-6);
  assert.equal(shrunk.exit!.duration, 1.5);

  // A 0.1s clip is already at the 0.05s floor: an inward drag is a no-op.
  const tiny = new CommandService(createProject('极短片段', 1280, 720));
  const tinyPage = tiny.execute({ type: 'page.add', name: '第一页' }).id!;
  const tinyId = tiny.execute({
    type: 'layer.add',
    pageId: tinyPage,
    kind: 'text',
    at: 0,
    duration: 0.1,
  }).id!;
  tiny.execute({
    type: 'layer.patch',
    pageId: tinyPage,
    layerId: tinyId,
    patch: {
      enterAnimation: { preset: 'fade', duration: 4 },
      exitAnimation: { preset: 'fade', duration: 4 },
    },
  });
  const tinyLayer = layerOf(tiny.project.pages[0], tinyId);
  assert.equal(layerAnimationDurationFromDrag(tinyLayer, 0.1, 'enter', -0.02), null);
  // Outward growth is still possible and keeps the dragged edge under the pointer.
  const tinyGrow = layerAnimationDurationFromDrag(tinyLayer, 0.1, 'enter', 0.02);
  assert.equal(tinyGrow, 9.333);
  const tinyGrown = getLayerAnimationWindows(tinyLayer, 0.1);
  assert.ok(Math.abs(tinyGrown.enter!.duration - 0.05) < 1e-9);
  const tinyNext = getLayerAnimationWindows(
    layerWithAnimationDuration(tinyLayer, 'enter', tinyGrow!),
    0.1,
  );
  assert.ok(Math.abs(tinyNext.enter!.duration - 0.07) < 1e-6);
});

test('returning a compressed handle to its origin cannot create an edit', () => {
  const { page, layerId } = fixture({
    duration: 1.001,
    enter: { preset: 'fade', duration: 2 },
    exit: { preset: 'fade', duration: 1.3 },
  });
  const layer = layerOf(page, layerId);
  assert.equal(layerAnimationDurationFromDrag(layer, 3, 'enter', 0), null);
  assert.equal(layerAnimationDurationFromDrag(layer, 3, 'exit', -0.0001), null);
});

test('a legacy enter drag migrates in one patch and undo restores the old effect', () => {
  const { service, pageId, layerId, page } = fixture({
    duration: 9,
    effect: { type: 'fade', duration: 2 },
  });
  const layer = layerOf(page, layerId);
  const next = layerAnimationDurationFromDrag(layer, 12, 'enter', -0.5);
  assert.equal(next, 1.5);
  const patch = layerAnimationPatch(layer, 'enter', next!);
  assert.ok(patch);
  assert.deepEqual(Object.keys(patch), ['enterAnimation']);
  assert.deepEqual(patch.enterAnimation, { preset: 'fade', duration: 1.5 });
  const before = service.project.pages[0].layers.find((item) => item.id === layerId)!;
  assert.equal(before.enterAnimation, undefined);

  service.execute({ type: 'layer.patch', pageId, layerId, patch });
  const migrated = layerOf(service.project.pages[0], layerId);
  assert.deepEqual(migrated.enterAnimation, { preset: 'fade', duration: 1.5 });
  assert.deepEqual(migrated.effect, { type: 'none', duration: 0.4 });

  service.undo();
  assert.deepEqual(layerOf(service.project.pages[0], layerId), JSON.parse(JSON.stringify(before)));
});

test('the commit patch only carries the dragged side and leaves the clip body alone', () => {
  const { page, layerId } = fixture({
    duration: 9,
    enter: { preset: 'fade', duration: 2 },
    exit: { preset: 'zoom', duration: 1.5, scaleFrom: 0.7 },
  });
  const layer = layerOf(page, layerId);
  const exitPatch = layerAnimationPatch(layer, 'exit', 0.8);
  assert.ok(exitPatch);
  assert.deepEqual(Object.keys(exitPatch), ['exitAnimation']);
  assert.deepEqual(exitPatch.exitAnimation, {
    preset: 'zoom',
    duration: 0.8,
    scaleFrom: 0.7,
  });
  assert.equal('enterAnimation' in exitPatch, false);
  assert.equal('appearAt' in exitPatch, false);
  assert.equal('duration' in exitPatch, false);
  // A non-finite/zero request is clamped to the documented floor instead of
  // silently dropping the user's edit.
  assert.equal(layerAnimationPatch(layer, 'exit', 0)?.exitAnimation?.duration, 0.05);
  const noExit = fixture({ duration: 9 });
  assert.equal(layerAnimationPatch(layerOf(noExit.page, noExit.layerId), 'exit', 1), null);
});

test('the timeline renders the enter and exit bars with accessible inner handles', () => {
  const { service, page, layerId } = fixture({
    duration: 9,
    enter: { preset: 'fade', duration: 2 },
    exit: { preset: 'zoom', duration: 1.5, scaleFrom: 0.7 },
  });
  const html = render(service, page);
  assert.equal((html.match(/data-testid="timeline-object-clip"/g) ?? []).length, 1);
  assert.match(
    html,
    new RegExp('data-testid="timeline-object-clip" data-layer-id="' + layerId + '"'),
  );
  assert.match(
    html,
    /data-testid="timeline-object-animation-enter" data-phase="enter" data-duration="2.000" data-start="0.000" data-end="2.000"/,
  );
  assert.match(
    html,
    /data-testid="timeline-object-animation-exit" data-phase="exit" data-duration="1.500" data-start="7.500" data-end="9.000"/,
  );
  assert.match(
    html,
    /data-testid="timeline-object-animation-enter-handle"[^>]*role="slider"[^>]*aria-label="进场动画时长 2.00 秒"/,
  );
  assert.match(
    html,
    /data-testid="timeline-object-animation-exit-handle"[^>]*role="slider"[^>]*aria-label="出场动画时长 1.50 秒"/,
  );
  assert.match(html, /aria-valuemin="0.05"/);
  assert.match(html, /aria-valuemax="9"/);
  assert.doesNotMatch(html, /timeline-object-animation-enter[^"]*disabled/);
});

test('static clips keep the old markup and locked clips refuse the handles', () => {
  const staticClip = fixture({});
  const staticHtml = render(staticClip.service, staticClip.page);
  assert.doesNotMatch(staticHtml, /timeline-object-animation/);

  const locked = fixture({
    duration: 9,
    enter: { preset: 'fade', duration: 2 },
    locked: true,
  });
  const lockedHtml = render(locked.service, locked.page);
  assert.match(lockedHtml, /data-testid="timeline-object-animation-enter"/);
  assert.match(
    lockedHtml,
    /data-testid="timeline-object-animation-enter-handle"[^>]*aria-disabled="true"/,
  );
});

test('open-ended clips lengthen cleanly on drag without stalling or exploding to 30s', () => {
  const single = fixture({
    duration: null,
    enter: { preset: 'fade', duration: 2 },
  });
  const singleLayer = layerOf(single.page, single.layerId);
  assert.equal(layerAnimationDurationFromDrag(singleLayer, 2, 'enter', 1.5), 3.5);

  const pair = fixture({
    duration: null,
    enter: { preset: 'fade', duration: 1 },
    exit: { preset: 'fly', duration: 1 },
  });
  const pairLayer = layerOf(pair.page, pair.layerId);
  assert.equal(layerAnimationDurationFromDrag(pairLayer, 2, 'enter', 0.5), 1.5);
  assert.equal(layerAnimationDurationFromDrag(pairLayer, 2, 'enter', 0.99), 1.99);
});
