import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandService, createProject } from '../src/core/project.ts';
import type { Layer, Page } from '../src/core/project.ts';
import { EffectControlsPanel } from '../src/ui/EffectControlsPanel.tsx';
import {
  QUICK_PRESETS,
  quickPresetPatch,
  updateAnimationPatch,
  presetSupportsDirection,
} from '../src/ui/LayerAnimationControls.tsx';

function fixture(kind: 'text' | 'image' = 'text') {
  const service = new CommandService(createProject('动画页', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  const assetId =
    kind === 'image'
      ? service.execute({
          type: 'asset.add',
          asset: {
            id: 'img-1',
            name: '插图',
            kind: 'image',
            path: 'assets/img-1.png',
            mime: 'image/png',
            width: 640,
            height: 360,
          },
        }).id!
      : undefined;
  const layerId = service.execute({
    type: 'layer.add',
    pageId,
    kind,
    at: 0,
    ...(assetId ? { assetId } : {}),
  } as never).id!;
  const page = (): Page => service.project.pages.find((item) => item.id === pageId)!;
  const layer = (): Layer => page().layers.find((item) => item.id === layerId)!;
  const patch = (fields: Record<string, unknown>) =>
    service.execute({ type: 'layer.patch', pageId, layerId, patch: fields });
  return { service, pageId, layerId, page, layer, patch };
}

function renderPanel(service: CommandService, page: Page, layer: Layer) {
  return renderToStaticMarkup(
    React.createElement(EffectControlsPanel, {
      project: service.project,
      page,
      layer,
      missing: [],
      time: 0,
      onTime: () => {},
      onCommand: () => {},
    }),
  );
}

function phaseMarkup(html: string, phase: 'enter' | 'exit') {
  const marker = 'data-effect-group="' + phase + '"';
  const start = html.indexOf(marker);
  assert.ok(start >= 0, phase + ' effect group missing');
  const next = phase === 'enter' ? html.indexOf('data-effect-group="exit"', start) : -1;
  return html.slice(start, next === -1 ? html.length : next);
}

test('quick preset catalog pins the PPT enter/exit card names', () => {
  assert.deepEqual(
    QUICK_PRESETS.enter.map((card) => card.label),
    ['无', '淡入', '浮入', '飞入', '缩放', '弹入', '擦除', '逐字浮现', '逐字淡入', '逐行浮现'],
  );
  assert.deepEqual(
    QUICK_PRESETS.exit.map((card) => card.label),
    ['无', '淡出', '浮出', '飞出', '缩放', '弹出', '擦除', '逐字浮现', '逐字淡入', '逐行浮现'],
  );
  assert.equal(QUICK_PRESETS.enter.filter((card) => card.textOnly).length, 3);
  for (const preset of ['float', 'fly', 'wipe'] as const) {
    assert.equal(presetSupportsDirection(preset), true);
  }
  for (const preset of ['fade', 'zoom', 'pop', 'typewriter'] as const) {
    assert.equal(presetSupportsDirection(preset), false);
  }
});

test('effect panel renders the enter/exit quick layers and retires the legacy fade group', () => {
  const { service, page, layer } = fixture('text');
  const html = renderPanel(service, page(), layer());
  assert.match(html, /data-testid="effect-animation-enter"/);
  assert.match(html, /data-testid="effect-animation-exit"/);
  assert.match(html, /data-effect-group="enter"/);
  assert.match(html, /data-effect-group="exit"/);
  assert.doesNotMatch(html, /data-effect-group="fade"/);
  assert.doesNotMatch(html, /aria-label="启用进场淡入"/);

  const enter = phaseMarkup(html, 'enter');
  assert.match(enter, /进场动画/);
  for (const label of ['逐字浮现', '逐字淡入', '逐行浮现', '弹入', '淡入', '无']) {
    assert.ok(enter.includes(label), 'enter cards miss ' + label);
  }
  const exit = phaseMarkup(html, 'exit');
  assert.match(exit, /出场动画/);
  assert.match(exit, /擦除/);
  // A layer without an animation shows no numeric quick/deep controls.
  assert.doesNotMatch(enter, /effect-animation-enter-duration/);
  assert.doesNotMatch(enter, /effect-animation-enter-angle/);
  assert.match(enter, /未套用/);
});

test('image layers filter the text-only cards out of both quick layers', () => {
  const { service, page, layer } = fixture('image');
  const html = renderPanel(service, page(), layer());
  const enter = phaseMarkup(html, 'enter');
  assert.match(enter, /弹入/);
  assert.doesNotMatch(enter, /逐字浮现/);
  const exit = phaseMarkup(html, 'exit');
  assert.match(exit, /擦除/);
  assert.doesNotMatch(exit, /逐行浮现/);
});

test('legacy fade maps into the enter quick layer with its duration, bypass and deep fields', () => {
  const { service, page, layer, patch } = fixture('text');
  patch({ effect: { type: 'fade', duration: 2, enabled: true } });
  let html = renderPanel(service, page(), layer());
  let enter = phaseMarkup(html, 'enter');
  assert.match(enter, /淡入/);
  assert.match(enter, /data-testid="effect-animation-enter-duration"[^>]*value="2"/);
  assert.match(enter, /data-testid="effect-animation-enter-angle"/);
  assert.match(enter, /aria-pressed="true"[^>]*data-testid="effect-animation-enter-card-fade"/);
  // The legacy effect itself is untouched in the project data.
  assert.equal(layer().enterAnimation, undefined);
  assert.equal(layer().effect.type, 'fade');

  patch({ effect: { type: 'fade', duration: 2, enabled: false } });
  html = renderPanel(service, page(), layer());
  enter = phaseMarkup(html, 'enter');
  assert.match(enter, /已旁路/);
  assert.match(enter, /data-testid="effect-animation-enter-bypass"/);
  assert.doesNotMatch(enter, /data-testid="effect-animation-enter-bypass"[^>]*checked/);
});

test('locked layers disable every animation control', () => {
  const { service, page, layer, patch } = fixture('text');
  patch({ effect: { type: 'fade', duration: 1 } });
  patch({ locked: true });
  const html = renderPanel(service, page(), layer());
  const enter = phaseMarkup(html, 'enter');
  assert.match(enter, /data-testid="effect-animation-enter-card-pop"[^>]*disabled/);
  assert.match(enter, /data-testid="effect-animation-enter-duration"[^>]*disabled/);
  assert.match(enter, /data-testid="effect-animation-enter-angle"[^>]*disabled/);
});

test('one card press patches only its own phase and keeps the other side and legacy fade', () => {
  const { service, pageId, layer, patch } = fixture('text');
  patch({ effect: { type: 'fade', duration: 2 } });
  const exitPatch = quickPresetPatch(layer(), 'exit', 'wipe');
  assert.ok(exitPatch);
  assert.deepEqual(Object.keys(exitPatch), ['exitAnimation']);
  const before = service.snapshot().revision;
  service.execute({ type: 'layer.patch', pageId, layerId: layer().id, patch: exitPatch });
  assert.equal(service.snapshot().revision, before + 1);
  assert.equal(layer().exitAnimation!.preset, 'wipe');
  assert.equal(layer().enterAnimation, undefined);
  assert.equal(layer().effect.type, 'fade');
  service.undo();
  assert.equal(layer().exitAnimation, undefined);

  const enterPatch = quickPresetPatch(layer(), 'enter', 'typewriter');
  assert.ok(enterPatch);
  assert.deepEqual(Object.keys(enterPatch), ['enterAnimation']);
  service.execute({ type: 'layer.patch', pageId, layerId: layer().id, patch: enterPatch });
  assert.equal(layer().enterAnimation!.preset, 'typewriter');
  assert.deepEqual(layer().effect, { type: 'none', duration: 0.4 });
  service.undo();
  assert.equal(layer().enterAnimation, undefined);
  assert.equal(layer().effect.type, 'fade');
});

test('active cards, empty cards and image text presets never emit a command', () => {
  const { service, layer, patch } = fixture('text');
  assert.equal(quickPresetPatch(layer(), 'enter', 'none'), null);
  patch({ enterAnimation: { preset: 'pop', duration: 1, easing: 'ease-out' } });
  assert.equal(quickPresetPatch(layer(), 'enter', 'pop'), null);
  assert.equal(quickPresetPatch(layer(), 'enter', 'none') !== null, true);

  const explicitNone = fixture('text');
  explicitNone.patch({ enterAnimation: { preset: 'none', duration: 1 } });
  assert.equal(quickPresetPatch(explicitNone.layer(), 'enter', 'none'), null);

  const image = fixture('image');
  assert.equal(quickPresetPatch(image.layer(), 'enter', 'typewriter'), null);
  const patched = quickPresetPatch(image.layer(), 'enter', 'pop');
  assert.ok(patched);
  assert.equal((patched as { enterAnimation: { preset: string } }).enterAnimation.preset, 'pop');
});

test('legacy fade migrates into the new field when the author edits it again', () => {
  const { service, pageId, layer, patch } = fixture('text');
  patch({ effect: { type: 'fade', duration: 2 } });
  const migrate = quickPresetPatch(layer(), 'enter', 'fade');
  assert.deepEqual(migrate, { enterAnimation: { preset: 'fade', duration: 2 } });

  const tune = updateAnimationPatch(layer(), 'enter', (animation) => ({
    ...animation,
    duration: 3,
  }));
  assert.deepEqual(tune, { enterAnimation: { preset: 'fade', duration: 3 } });
  service.execute({ type: 'layer.patch', pageId, layerId: layer().id, patch: tune! });
  assert.deepEqual(layer().enterAnimation, { preset: 'fade', duration: 3 });
  assert.deepEqual(layer().effect, { type: 'none', duration: 0.4 });
  service.undo();
  assert.equal(layer().enterAnimation, undefined);
  assert.deepEqual(layer().effect, { type: 'fade', duration: 2 });

  assert.equal(
    updateAnimationPatch(layer(), 'exit', (animation) => animation),
    null,
  );
});

test('exit-only animations render their own quick row and window without touching enter', () => {
  const { service, page, layer, patch } = fixture('image');
  patch({
    duration: null,
    exitAnimation: { preset: 'wipe', duration: 2, direction: 'right', easing: 'linear' },
  });
  const html = renderPanel(service, page(), layer());
  const exit = phaseMarkup(html, 'exit');
  assert.match(exit, /data-testid="effect-animation-exit-duration"[^>]*value="2"/);
  assert.match(exit, /data-testid="effect-animation-exit-direction"/);
  assert.match(exit, /data-testid="effect-animation-exit-window"/);
  assert.doesNotMatch(exit, /data-testid="effect-animation-exit-scale"/);
  const enter = phaseMarkup(html, 'enter');
  assert.match(enter, /未套用/);
  assert.doesNotMatch(enter, /effect-animation-enter-duration/);
  assert.equal(layer().enterAnimation, undefined);
});

test('an authored enter animation renders duration and angle anchors for SSR', () => {
  const { service, page, layer, patch } = fixture('text');
  patch({
    enterAnimation: { preset: 'text-line', duration: 4, easing: 'linear', textSoftness: 0 },
  });
  const html = renderPanel(service, page(), layer());
  const enter = phaseMarkup(html, 'enter');
  assert.match(enter, /data-testid="effect-animation-enter-duration"[^>]*value="4"/);
  assert.match(enter, /data-testid="effect-animation-enter-angle"[^>]*value="0"/);
  assert.match(enter, /data-testid="effect-animation-enter-text-mode"/);
  assert.match(enter, /data-testid="effect-animation-enter-softness"/);
  assert.match(
    enter,
    /aria-pressed="true"[^>]*data-testid="effect-animation-enter-card-text-line"/,
  );
  assert.doesNotMatch(enter, /data-testid="effect-animation-enter-scale"/);
  assert.doesNotMatch(enter, /data-testid="effect-animation-enter-damping"/);
});
