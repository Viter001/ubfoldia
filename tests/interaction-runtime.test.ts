import assert from 'node:assert/strict';
import test from 'node:test';
import * as runtime from '../src/core/interaction-runtime.ts';
import type { Page, VariableDef } from '../src/core/project.ts';

const definitions: VariableDef[] = [
  { id: 'gold', name: '金币', type: 'number', initialValue: 0, max: 5 },
];
const condition = { match: 'all', rules: [{ variableId: 'gold', op: 'gte', value: 3 }] } as const;
const rule = { ...condition, rules: [...condition.rules] };
const exit = {
  id: 'door',
  label: '门',
  target: 'gate',
  effects: [{ variableId: 'gold', op: 'add' as const, value: 3, once: true }],
};
const start = { id: 'start', name: '起点', exits: [exit] } as Page;
const gate = { id: 'gate', name: '门厅', entryGuard: { condition: rule, onFail: 'block' } } as Page;

test('exit effects unlock entry and a replay uses the same once key', () => {
  const initial = runtime.createInteractionSession(definitions);
  const first = runtime.resolveNavigation([start, gate], definitions, initial, start.id, exit);
  assert.equal(first.pageId, 'gate');
  assert.equal(first.session.variables.gold, 3);
  assert.equal(
    runtime.resolveNavigation([start, gate], definitions, first.session, start.id, exit).session
      .variables.gold,
    3,
  );
  assert.equal(initial.variables.gold, 0);
});

test('blocked navigation rolls back effects and once markers', () => {
  const blocked = {
    ...gate,
    entryGuard: {
      condition: { ...rule, rules: [{ variableId: 'gold', op: 'eq' as const, value: 5 }] },
      onFail: 'block' as const,
    },
  };
  const initial = runtime.createInteractionSession(definitions);
  const result = runtime.resolveNavigation([start, blocked], definitions, initial, start.id, exit);
  assert.equal(result.pageId, null);
  assert.equal(result.session.variables.gold, 0);
  assert.equal(result.session.triggeredOnce.size, 0);
});

test('dynamic choices hide or disable independently and redirects terminate', () => {
  const initial = runtime.createInteractionSession(definitions);
  const exits = [
    exit,
    { ...exit, id: 'hidden', condition: rule },
    { ...exit, id: 'locked', condition: rule, whenLocked: 'disable' as const },
  ];
  assert.deepEqual(
    runtime.visibleChoices(exits, initial).map(({ exit: item, locked }) => [item.id, locked]),
    [
      ['door', false],
      ['locked', true],
    ],
  );
  const redirection = (page: Page, fallbackPageId: string): Page => ({
    ...page,
    entryGuard: { condition: rule, onFail: 'redirect', fallbackPageId },
  });
  assert.equal(
    runtime.resolveNavigation(
      [redirection(start, gate.id), redirection(gate, start.id)],
      definitions,
      initial,
      start.id,
      gate.id,
    ).pageId,
    null,
  );
});

test('first-entry block fallback allows opening guarded page and clears layerVisibility', () => {
  const dirty = {
    ...runtime.createInteractionSession(definitions),
    layerVisibility: { key: true },
  };
  const result = runtime.resolveNavigation([start, gate], definitions, dirty, null, gate.id);
  assert.equal(result.pageId, gate.id);
  assert.deepEqual(result.session.layerVisibility, {});
  assert.ok(result.session.trace.some((item) => item.summary.includes('首次进入')));
});

test('runInteractionEvent executes all 6 actions, diamond fan-in once, and respects skipped jump-beat once', () => {
  const defs: VariableDef[] = [
    { id: 'gold', name: '金币', type: 'number', initialValue: 0, max: 10 },
    { id: 'flag', name: '旗标', type: 'boolean', initialValue: false },
  ];
  const page = {
    id: 'room',
    name: '房间',
    layers: [{ id: 'layer-key', name: '钥匙' }],
    markers: [{ id: 'm1', at: 1, label: '出现' }],
    exits: [{ id: 'e1', label: '出门', target: 'hall' }],
    hotspots: [
      { id: 'hs-box', name: '木箱', kind: 'rect', rect: { x: 0, y: 0, width: 100, height: 100 } },
    ],
    dialogue: {
      enabled: true,
      beats: [
        {
          id: 'beat-secret',
          speaker: '旁白',
          text: '找到钥匙！',
          condition: { match: 'all', rules: [{ variableId: 'flag', op: 'eq', value: true }] },
        },
      ],
    },
    interactionGraph: {
      nodes: [
        {
          id: 'ev-click',
          kind: 'event',
          x: 0,
          y: 0,
          trigger: { kind: 'hotspot-click', hotspotId: 'hs-box' },
        },
        {
          id: 'act-add',
          kind: 'action',
          x: 100,
          y: 0,
          action: {
            kind: 'mutate-variable',
            mutation: { variableId: 'gold', op: 'add', value: 2 },
          },
        },
        {
          id: 'act-show',
          kind: 'action',
          x: 100,
          y: 80,
          action: { kind: 'set-layer-visible', layerId: 'layer-key', mode: 'show' },
        },
        {
          id: 'act-sfx',
          kind: 'action',
          x: 200,
          y: 0,
          action: { kind: 'play-sfx', assetId: 'sfx-1', volumeDb: -3 },
        },
        {
          id: 'act-bgm',
          kind: 'action',
          x: 200,
          y: 80,
          action: { kind: 'set-global-audio', channel: 'bgm', cueId: 'cue-1' },
        },
        {
          id: 'act-notice',
          kind: 'action',
          x: 300,
          y: 0,
          action: { kind: 'show-notice', message: '发现暗格' },
        },
        {
          id: 'act-beat',
          kind: 'action',
          x: 300,
          y: 80,
          once: true,
          action: { kind: 'jump-beat', beatId: 'beat-secret' },
        },
      ],
      edges: [
        { id: 'ed1', source: 'ev-click', sourceHandle: 'out', target: 'act-add' },
        { id: 'ed2', source: 'ev-click', sourceHandle: 'out', target: 'act-show' },
        { id: 'ed3', source: 'act-add', sourceHandle: 'out', target: 'act-sfx' },
        { id: 'ed4', source: 'act-show', sourceHandle: 'out', target: 'act-sfx' },
        { id: 'ed5', source: 'act-sfx', sourceHandle: 'out', target: 'act-bgm' },
        { id: 'ed6', source: 'act-bgm', sourceHandle: 'out', target: 'act-notice' },
        { id: 'ed7', source: 'act-notice', sourceHandle: 'out', target: 'act-beat' },
      ],
    },
  } as unknown as Page;

  let session = runtime.createInteractionSession(defs);
  const first = runtime.runInteractionEvent(
    [page],
    defs,
    page,
    session,
    { kind: 'hotspot-click', hotspotId: 'hs-box' },
    () => false,
  );
  assert.equal(first.session.variables.gold, 2);
  assert.equal(first.session.layerVisibility['layer-key'], true);
  // Diamond fan-in (act-add & act-show -> act-sfx) runs act-sfx only once.
  assert.equal(first.effects.filter((e) => e.kind === 'play-sfx').length, 1);
  assert.equal(first.effects.filter((e) => e.kind === 'set-global-audio').length, 1);
  assert.equal(first.effects.filter((e) => e.kind === 'show-notice').length, 1);
  // beat-secret condition is false, so jump-beat is skipped AND its once marker is NOT consumed.
  assert.equal(first.effects.filter((e) => e.kind === 'jump-beat').length, 0);

  session = runtime.changeVariable(first.session, defs[1], true);
  const second = runtime.runInteractionEvent(
    [page],
    defs,
    page,
    session,
    { kind: 'hotspot-click', hotspotId: 'hs-box' },
    () => false,
  );
  assert.equal(second.effects.filter((e) => e.kind === 'jump-beat').length, 1);
  // Third time: once marker IS now consumed, so jump-beat does not fire again.
  const third = runtime.runInteractionEvent(
    [page],
    defs,
    page,
    second.session,
    { kind: 'hotspot-click', hotspotId: 'hs-box' },
    () => false,
  );
  assert.equal(third.effects.filter((e) => e.kind === 'jump-beat').length, 0);
});

test('runInteractionEvent caps cycles at MAX_GRAPH_STEPS and short-circuits on navigate', () => {
  const cyclic = {
    id: 'p1',
    name: '循环页',
    layers: [],
    markers: [],
    exits: [],
    hotspots: [],
    interactionGraph: {
      nodes: [
        { id: 'ev', kind: 'event', x: 0, y: 0, trigger: { kind: 'page-enter' } },
        { id: 'a1', kind: 'action', x: 100, y: 0, action: { kind: 'show-notice', message: 'A' } },
        { id: 'a2', kind: 'action', x: 200, y: 0, action: { kind: 'show-notice', message: 'B' } },
      ],
      edges: [
        { id: 'e1', source: 'ev', sourceHandle: 'out', target: 'a1' },
        { id: 'e2', source: 'a1', sourceHandle: 'out', target: 'a2' },
        { id: 'e3', source: 'a2', sourceHandle: 'out', target: 'a1' },
      ],
    },
  } as unknown as Page;
  const res = runtime.runInteractionEvent(
    [cyclic],
    [],
    cyclic,
    runtime.createInteractionSession(),
    { kind: 'page-enter' },
    () => true,
  );
  assert.ok(res.effects.length <= runtime.MAX_GRAPH_STEPS);
  assert.ok(res.session.trace.some((t) => t.summary.includes('64 步上限')));
});

test('hasInteractiveProgress and pointInPolygon detect active exploration puzzles', () => {
  assert.equal(
    runtime.pointInPolygon({ x: 50, y: 50 }, [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ]),
    true,
  );
  assert.equal(
    runtime.pointInPolygon({ x: 150, y: 50 }, [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ]),
    false,
  );
  const puzzlePage = {
    id: 'puzzle',
    name: '解谜页',
    layers: [],
    markers: [],
    exits: [],
    hotspots: [
      { id: 'hs1', name: '开关', kind: 'rect', rect: { x: 0, y: 0, width: 50, height: 50 } },
    ],
    interactionGraph: {
      nodes: [
        {
          id: 'ev',
          kind: 'event',
          x: 0,
          y: 0,
          trigger: { kind: 'hotspot-click', hotspotId: 'hs1' },
        },
        { id: 'nav', kind: 'navigate', x: 100, y: 0, target: { kind: 'page', pageId: 'end' } },
      ],
      edges: [{ id: 'e1', source: 'ev', sourceHandle: 'out', target: 'nav' }],
    },
  } as unknown as Page;
  assert.equal(
    runtime.hasInteractiveProgress(puzzlePage, runtime.createInteractionSession()),
    true,
  );
  const session = runtime.createInteractionSession();
  assert.equal(
    runtime.hasInteractiveProgress(puzzlePage, session, undefined, { hotspotsBlocked: true }),
    false,
  );
});

test('a consumed marker or a disabled-only choice must not suppress restart', () => {
  const session = runtime.createInteractionSession(definitions);
  const page = {
    id: 'end',
    layers: [],
    exits: [],
    markers: [{ id: 'm', at: 0.1 }],
    interactionGraph: {
      nodes: [
        { id: 'ev', kind: 'event', trigger: { kind: 'timeline-marker', markerId: 'm' } },
        { id: 'act', kind: 'action', action: { kind: 'mutate-variable' } },
      ],
      edges: [{ source: 'ev', target: 'act' }],
    },
  } as unknown as Page;
  assert.equal(runtime.hasInteractiveProgress(page, session, undefined, { elapsed: 0 }), true);
  assert.equal(runtime.hasInteractiveProgress(page, session, undefined, { elapsed: 0.1 }), false);
  const locked = runtime.visibleChoices(
    [{ ...exit, condition: rule, whenLocked: 'disable' }],
    session,
  );
  assert.equal(locked.length, 1);
  assert.equal(runtime.hasUsableChoice(locked), false);
  assert.equal(runtime.hasUsableChoice(runtime.visibleChoices([exit], session)), true);
});
