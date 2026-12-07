import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandService, createProject } from '../src/core/project.ts';
import type { CanvasGuidePreferences } from '../src/core/canvas-guides.ts';
import {
  CANVAS_RULER_SIZE,
  CanvasGuidesOverlay,
  guideScreenBox,
  parseGuidePosition,
  shouldDeleteGuideDrop,
  visibleCanvasGrid,
} from '../src/ui/CanvasGuidesOverlay.tsx';
import { PageCanvas } from '../src/ui/PageCanvas.tsx';

const view = {
  viewportWidth: 800,
  viewportHeight: 600,
  pageWidth: 1280,
  pageHeight: 720,
  effectiveScale: 0.5,
  originX: 80,
  originY: 120,
  panX: 0,
  panY: 0,
};

const preferences = (patch: Partial<CanvasGuidePreferences> = {}): CanvasGuidePreferences => ({
  rulerVisible: false,
  guidesVisible: true,
  guidesLocked: false,
  gridVisible: false,
  gridSize: 40,
  gridSnap: false,
  compositionMode: 'off',
  ...patch,
});

function overlayMarkup(
  prefs: CanvasGuidePreferences,
  guides: Array<{ id: string; axis: 'x' | 'y'; position: number }> = [],
) {
  return renderToStaticMarkup(
    React.createElement(CanvasGuidesOverlay, {
      pageKey: 'project:page',
      pageWidth: 1280,
      pageHeight: 720,
      view: view as never,
      preferences: prefs,
      guides,
      onCreateGuide: () => {},
      onChangeGuide: () => {},
      onDeleteGuide: () => {},
    }),
  );
}

test('visibleCanvasGrid only emits the on-screen range and majors every fourth line', () => {
  const segments = visibleCanvasGrid(view as never, 1280, 720, 40);
  const vertical = segments.filter((segment) => segment.key.startsWith('v-'));
  const horizontal = segments.filter((segment) => segment.key.startsWith('h-'));
  assert.equal(vertical.length, 33, '0..1280 step 40 includes both page edges');
  assert.equal(horizontal.length, 19, '0..720 step 40 includes both page edges');
  assert.equal(segments.filter((segment) => segment.major).length, 8 + 4);
  for (const segment of vertical) {
    assert.ok(segment.x1 >= 0 && segment.x1 <= 800, 'vertical lines stay inside the viewport');
    assert.ok(segment.y1 >= 0 && segment.y2 <= 600);
  }
  assert.ok(
    vertical.some((segment) => segment.key === 'v-160' && segment.major),
    'every fourth 40px line is a major line',
  );
  assert.ok(
    !vertical.some((segment) => segment.key === 'v-0' && segment.major),
    'page edge is minor',
  );
  assert.ok(!vertical.some((segment) => segment.key.startsWith('v--')), 'no pasteboard lines');
});

test('visibleCanvasGrid drops off-page columns and keeps major spacing', () => {
  const zoomed = { ...view, effectiveScale: 2, originX: 0, originY: 0 };
  const segments = visibleCanvasGrid(zoomed as never, 1280, 720, 40);
  const columns = segments.filter((segment) => segment.key.startsWith('v-'));
  assert.ok(columns.length > 0);
  assert.ok(
    columns.every((segment) => Number(segment.key.slice(2)) <= 400.01),
    'only the 0..400 page slice is visible',
  );
  assert.deepEqual(visibleCanvasGrid(view as never, 1280, 720, 0), []);
});

test('guideScreenBox maps logical positions onto screen space with a grabbable band', () => {
  const vertical = guideScreenBox(view as never, { axis: 'x', position: 640 });
  assert.equal(vertical.screenX, 400);
  assert.equal(vertical.left, 396);
  assert.equal(vertical.width, 8);
  assert.equal(vertical.top, 120);
  assert.equal(vertical.height, 360);

  const horizontal = guideScreenBox(view as never, { axis: 'y', position: 360 });
  assert.equal(horizontal.screenY, 300);
  assert.equal(horizontal.top, 296);
  assert.equal(horizontal.width, 640);
  assert.equal(horizontal.height, 8);

  const outside = guideScreenBox(view as never, { axis: 'y', position: -2000 });
  assert.equal(outside.height, 8);
  assert.equal(outside.top, -884, 'a far guide keeps its hit band for dragging back');
});

test('shouldDeleteGuideDrop deletes over a ruler band or outside the viewport only', () => {
  const rect = { left: 100, top: 100, width: 800, height: 600 };
  assert.equal(
    shouldDeleteGuideDrop({ clientX: 400, clientY: 400, rect, rulerVisible: true }),
    false,
  );
  assert.equal(
    shouldDeleteGuideDrop({ clientX: 400, clientY: 110, rect, rulerVisible: true }),
    true,
    'dropping on the horizontal ruler deletes the guide',
  );
  assert.equal(
    shouldDeleteGuideDrop({ clientX: 110, clientY: 400, rect, rulerVisible: true }),
    true,
    'dropping on the vertical ruler deletes the guide',
  );
  assert.equal(
    shouldDeleteGuideDrop({ clientX: 400, clientY: 110, rect, rulerVisible: false }),
    false,
    'with the ruler hidden the top band is ordinary canvas',
  );
  assert.equal(
    shouldDeleteGuideDrop({ clientX: 40, clientY: 400, rect, rulerVisible: false }),
    true,
  );
});

test('parseGuidePosition accepts bare numbers only and clamps to the shared range', () => {
  assert.equal(parseGuidePosition('402'), 402);
  assert.equal(parseGuidePosition(' 12.345 '), 12.35);
  assert.equal(parseGuidePosition('240px'), 240);
  assert.equal(parseGuidePosition('1e9'), 100000);
  assert.equal(parseGuidePosition('-1e9'), -100000);
  assert.equal(parseGuidePosition(''), null);
  assert.equal(parseGuidePosition('abc'), null);
});

test('overlay renders 20px rulers, guide data attributes, grid and composition lines', () => {
  const markup = overlayMarkup(
    preferences({ rulerVisible: true, gridVisible: true, compositionMode: 'thirds' }),
    [
      { id: 'center-x', axis: 'x', position: 640 },
      { id: 'center-y', axis: 'y', position: 360 },
    ],
  );
  assert.match(markup, /data-testid="canvas-ruler-horizontal"/);
  assert.match(markup, /data-testid="canvas-ruler-vertical"/);
  assert.match(markup, /data-testid="canvas-grid-overlay"/);
  assert.match(markup, /canvas-ruler-tick/);
  assert.equal(markup.split('data-testid="canvas-reference-guide"').length - 1, 2);
  assert.match(markup, /data-guide-id="center-x"/);
  assert.match(markup, /data-axis="x"/);
  assert.match(markup, /data-position="640"/);
  assert.match(markup, /data-axis="y"/);
  assert.match(markup, /data-position="360"/);
  assert.equal(markup.split('data-composition-line=').length - 1, 4);
  assert.equal(CANVAS_RULER_SIZE, 20);
});

test('overlay hides rulers, grid and guides when the preferences say so', () => {
  const hidden = overlayMarkup(
    preferences({ rulerVisible: false, guidesVisible: false, gridVisible: false }),
    [{ id: 'g-1', axis: 'x', position: 400 }],
  );
  assert.doesNotMatch(hidden, /canvas-ruler-horizontal/);
  assert.doesNotMatch(hidden, /canvas-grid-overlay/);
  assert.doesNotMatch(hidden, /data-testid="canvas-reference-guide"/);

  const guideOnly = overlayMarkup(preferences(), [{ id: 'g-1', axis: 'x', position: 400 }]);
  assert.doesNotMatch(guideOnly, /canvas-ruler-horizontal/);
  assert.match(guideOnly, /data-testid="canvas-reference-guide"/);
});

test('PageCanvas top bar keeps the old entries and adds ruler/menu controls', () => {
  const service = new CommandService(createProject('参考线页', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  service.execute({ type: 'layer.add', pageId, kind: 'text', at: 0 });
  const page = service.project.pages.find((item) => item.id === pageId)!;
  const markup = renderToStaticMarkup(
    React.createElement(PageCanvas, {
      project: service.project,
      page,
      selectedLayerId: '',
      selectedLayerIds: [],
      missing: [],
      playback: {
        time: 0,
        duration: 6,
        playing: false,
        rate: 1,
        seek: () => {},
        togglePlay: () => {},
        pause: () => {},
        step: () => {},
        setRate: () => {},
      } as never,
      detachedTimeline: false,
      onDockTimeline: () => {},
      onSelectLayer: () => {},
      onSelectLayers: () => {},
      onCommand: () => {},
    }),
  );
  for (const testId of [
    'canvas-toggle-snap',
    'canvas-toggle-path',
    'canvas-ruler-toggle',
    'canvas-guides-menu',
    'canvas-grid-menu',
  ]) {
    assert.match(markup, new RegExp('data-testid="' + testId + '"'));
  }
  assert.match(markup, /aria-label="标尺"/);
  assert.doesNotMatch(markup, /data-testid="canvas-ruler-horizontal"/, 'ruler starts hidden');
  assert.doesNotMatch(markup, /data-testid="canvas-grid-overlay"/, 'grid starts hidden');
});
