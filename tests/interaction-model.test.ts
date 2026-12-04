import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CommandService,
  createProject,
  issues,
  validateProject,
  type Asset,
  type Command,
  type ConditionExpr,
  type DialogueStyle,
  type Hotspot,
  type PageDialogue,
  type PageEntryGuard,
  type PageInteractionGraph,
  type Project,
  type VariableDef,
  type VariableValue,
} from '../src/core/project.ts';

const image = (id: string): Asset => ({
  id,
  name: '图 ' + id,
  kind: 'image',
  path: 'assets/' + id + '.png',
  mime: 'image/png',
  width: 100,
  height: 100,
});

const sound = (id: string): Asset => ({
  id,
  name: '声 ' + id,
  kind: 'audio',
  path: 'assets/' + id + '.mp3',
  mime: 'audio/mpeg',
  duration: 10,
});

function fresh() {
  const service = new CommandService(createProject('交互测试', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  return { service, pageId };
}

function addImage(service: CommandService, id: string) {
  service.execute({ type: 'asset.add', asset: image(id) });
  return id;
}

function addAudio(service: CommandService, id: string) {
  service.execute({ type: 'asset.add', asset: sound(id) });
  return id;
}

function addVariable(
  service: CommandService,
  variable: Partial<VariableDef> & { id: string },
): VariableDef {
  const full = { name: '变量', type: 'number', initialValue: 0, ...variable } as VariableDef;
  service.execute({ type: 'variable.add', variable: full });
  return full;
}

function condition(variableId: string, value: VariableValue = 0): ConditionExpr {
  return { match: 'all', rules: [{ variableId, op: 'eq', value }] };
}

function makeStyle(patch: Partial<DialogueStyle> = {}): DialogueStyle {
  return {
    id: 'style-1',
    name: '经典',
    boxRect: { x: 0.1, y: 0.6, width: 0.8, height: 0.3 },
    backgroundColor: '#101010',
    borderColor: '#ffffff',
    borderWidth: 2,
    borderRadius: 10,
    padding: { x: 24, y: 16 },
    textColor: '#ffffff',
    speakerColor: '#ffd166',
    fontSize: 24,
    lineHeight: 1.5,
    charsPerSecond: 32,
    choiceLayout: 'stack',
    choiceBgColor: '#101010',
    choiceTextColor: '#ffffff',
    choiceBorderColor: '#333333',
    ...patch,
  };
}

function makeHotspot(patch: Partial<Hotspot> = {}): Hotspot {
  return {
    id: 'hotspot-1',
    name: '木箱',
    kind: 'rect',
    rect: { x: 10, y: 20, width: 120, height: 80 },
    ...patch,
  } as Hotspot;
}

test('legacy project keeps schemaVersion 1 and gains empty interaction arrays', () => {
  const project = createProject('旧工程', 1280, 720);
  assert.equal(project.schemaVersion, 1);
  assert.deepEqual(project.variables, []);
  assert.deepEqual(project.dialogueStyles, []);
  assert.equal(project.pages[0], undefined);
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(project))), project);
});

test('variable.add enforces typed initial values, enum options and numeric bounds', () => {
  const { service } = fresh();
  const gold = addVariable(service, {
    id: 'var-gold',
    name: '金币',
    type: 'number',
    min: 0,
    max: 99,
  });
  addVariable(service, { id: 'var-flag', name: '拿到钥匙', type: 'boolean', initialValue: false });
  const mood = addVariable(service, {
    id: 'var-mood',
    name: '心情',
    type: 'enum',
    options: ['平静', '紧张'],
    initialValue: '平静',
  });
  assert.deepEqual(
    service.project.variables.map((item) => [item.id, item.initialValue]),
    [
      ['var-gold', 0],
      ['var-flag', false],
      ['var-mood', '平静'],
    ],
  );
  assert.equal(gold.type, 'number');
  assert.deepEqual(mood.options, ['平静', '紧张']);

  for (const invalid of [
    { id: 'bad-number', type: 'number', initialValue: '0' },
    { id: 'bad-bool', type: 'boolean', initialValue: 1 },
    { id: 'bad-enum', type: 'enum', initialValue: '未知', options: ['平静'] },
    { id: 'empty-options', type: 'enum', initialValue: '', options: [] },
    { id: 'bad-bounds', type: 'number', initialValue: 5, min: 10, max: 1 },
    { id: 'out-of-range', type: 'number', initialValue: 20, min: 0, max: 10 },
  ]) {
    assert.throws(
      () =>
        service.execute({
          type: 'variable.add',
          variable: { name: '坏变量', ...invalid } as unknown as VariableDef,
        }),
      'invalid variable definition rejected: ' + invalid.id,
    );
  }
  assert.equal(service.project.variables.length, 3);

  assert.throws(
    () =>
      service.execute({
        type: 'variable.add',
        variable: { id: 'var-gold', name: '重复', type: 'number', initialValue: 1 },
      }),
    /DUPLICATE_ID/,
  );
});

test('variable.patch updates definitions, clears optional bounds and blocks incompatible refs', () => {
  const { service, pageId } = fresh();
  const variable = addVariable(service, { id: 'var-gold', name: '金币', min: 0, max: 10 });
  service.execute({
    type: 'variable.patch',
    variableId: variable.id,
    patch: { name: '金币数', note: '作者备注', min: -5, max: 20 },
  });
  assert.equal(service.project.variables[0].name, '金币数');
  assert.equal(service.project.variables[0].max, 20);
  assert.equal(service.project.variables[0].note, '作者备注');
  service.execute({ type: 'variable.patch', variableId: variable.id, patch: { max: null } });
  assert.equal(service.project.variables[0].max, undefined);
  // The UI clears optional bounds by sending an explicit undefined key.
  service.execute({ type: 'variable.patch', variableId: variable.id, patch: { min: undefined } });
  assert.equal(service.project.variables[0].min, undefined);
  service.execute({
    type: 'variable.patch',
    variableId: variable.id,
    patch: { type: 'enum', options: ['甲', '乙'], initialValue: '甲', min: null },
  });
  assert.equal(service.project.variables[0].type, 'enum');
  assert.deepEqual(service.project.variables[0].options, ['甲', '乙']);

  const exitId = service.execute({ type: 'exit.add', pageId, label: '门', target: null }).id!;
  service.execute({
    type: 'exit.patch',
    pageId,
    exitId,
    condition: { match: 'all', rules: [{ variableId: variable.id, op: 'eq', value: '甲' }] },
  });
  const before = service.snapshot();
  const revision = service.project.revision;
  // Dropping the enum option used by the exit must fail, not silently disable it.
  assert.throws(
    () =>
      service.execute({
        type: 'variable.patch',
        variableId: variable.id,
        patch: { options: ['乙'], initialValue: '乙' },
      }),
    /VARIABLE_IN_USE/,
  );
  assert.throws(
    () =>
      service.execute({
        type: 'variable.patch',
        variableId: variable.id,
        patch: { type: 'number', initialValue: 0 },
      }),
    /VARIABLE_IN_USE/,
  );
  assert.deepEqual(service.snapshot(), before);
  assert.equal(service.project.revision, revision);
});

test('exit.patch, page.setEntryGuard and dialogue.patch round-trip and clear with null', () => {
  const { service, pageId } = fresh();
  addImage(service, 'img-box');
  addAudio(service, 'aud-voice');
  addVariable(service, { id: 'var-gold' });
  const otherPage = service.execute({ type: 'page.add', name: '第二页' }).id!;
  const exitId = service.execute({ type: 'exit.add', pageId, label: '门', target: otherPage }).id!;

  service.execute({
    type: 'exit.patch',
    pageId,
    exitId,
    condition: condition('var-gold'),
    whenLocked: 'disable',
    lockedHint: '需要金币',
    effects: [{ variableId: 'var-gold', op: 'add', value: 1 }],
  });
  let exit = service.project.pages[0].exits[0];
  assert.equal(exit.whenLocked, 'disable');
  assert.equal(exit.lockedHint, '需要金币');
  assert.deepEqual(exit.effects, [{ variableId: 'var-gold', op: 'add', value: 1 }]);

  service.execute({
    type: 'exit.patch',
    pageId,
    exitId,
    condition: null,
    whenLocked: null,
    lockedHint: null,
    effects: null,
  });
  exit = service.project.pages[0].exits[0];
  assert.equal(exit.condition, undefined);
  assert.equal(exit.whenLocked, undefined);
  assert.equal(exit.lockedHint, undefined);
  assert.equal(exit.effects, undefined);

  const guard: PageEntryGuard = {
    condition: condition('var-gold'),
    onFail: 'redirect',
    fallbackPageId: otherPage,
    blockedHint: '先去别处',
  };
  service.execute({ type: 'page.setEntryGuard', pageId, guard });
  assert.deepEqual(service.project.pages[0].entryGuard, guard);
  assert.throws(
    () =>
      service.execute({
        type: 'page.setEntryGuard',
        pageId,
        guard: { ...guard, fallbackPageId: pageId },
      }),
    /INVALID_ENTRY_GUARD/,
  );
  service.execute({ type: 'page.setEntryGuard', pageId, guard: null });
  assert.equal(service.project.pages[0].entryGuard, undefined);

  const dialogue: PageDialogue = {
    enabled: true,
    styleId: null,
    autoStart: false,
    beats: [
      {
        id: 'beat-1',
        speaker: '旁白',
        text: '很久以前。',
        voiceAssetId: 'aud-voice',
        condition: condition('var-gold'),
        effects: [{ variableId: 'var-gold', op: 'add', value: 2 }],
        afterBeat: 'choices',
      },
    ],
    clickStageToAdvance: false,
  };
  service.execute({ type: 'dialogue.patch', pageId, dialogue });
  assert.deepEqual(service.project.pages[0].dialogue, dialogue);
  service.execute({ type: 'dialogue.patch', pageId, dialogue: { enabled: true } });
  assert.deepEqual(service.project.pages[0].dialogue?.beats, []);
  service.execute({ type: 'dialogue.patch', pageId, dialogue: null });
  assert.equal(service.project.pages[0].dialogue, undefined);
});

test('dialogueStyle commands validate image assets and deleting a style clears page.styleId', () => {
  const { service, pageId } = fresh();
  addImage(service, 'img-box');
  addAudio(service, 'aud-wrong');
  addVariable(service, { id: 'var-gold' });
  service.execute({
    type: 'dialogueStyle.add',
    dialogueStyle: makeStyle({ boxAssetId: 'img-box' }),
  });
  service.execute({
    type: 'dialogueStyle.patch',
    styleId: 'style-1',
    patch: { name: '羊皮纸', fontSize: 28, textColor: '#f5e6c8' },
  });
  assert.equal(service.project.dialogueStyles[0].name, '羊皮纸');
  assert.equal(service.project.dialogueStyles[0].fontSize, 28);
  assert.equal(service.project.dialogueStyles[0].textColor, '#f5e6c8');

  assert.throws(
    () =>
      service.execute({
        type: 'dialogueStyle.add',
        dialogueStyle: makeStyle({ id: 'style-bad', boxAssetId: 'aud-wrong' }),
      }),
    /INVALID_DIALOGUE_STYLE/,
  );

  service.execute({
    type: 'dialogue.patch',
    pageId,
    dialogue: { enabled: true, styleId: 'style-1', beats: [] },
  });
  service.execute({ type: 'dialogueStyle.delete', styleId: 'style-1' });
  assert.deepEqual(service.project.dialogueStyles, []);
  assert.equal(service.project.pages[0].dialogue?.styleId, null);
});

test('dialogueStyle.add fills the documented presentation defaults', () => {
  const { service } = fresh();
  service.execute({
    type: 'dialogueStyle.add',
    dialogueStyle: {
      id: 'style-min',
      name: '简约',
      boxRect: { x: 0, y: 0.6, width: 1, height: 0.4 },
      backgroundColor: '#000000',
      borderColor: '#ffffff',
      borderWidth: 0,
      borderRadius: 0,
      padding: { x: 8, y: 8 },
      textColor: '#ffffff',
      speakerColor: '#ffd166',
      choiceBgColor: '#000000',
      choiceTextColor: '#ffffff',
      choiceBorderColor: '#000000',
    },
  });
  const style = service.project.dialogueStyles[0];
  assert.equal(style.fontSize, 24);
  assert.equal(style.lineHeight, 1.5);
  assert.equal(style.charsPerSecond, 32);
  assert.equal(style.choiceLayout, 'stack');
});

test('hotspot commands enforce page-local layer refs and deleting a hotspot prunes its graph', () => {
  const { service, pageId } = fresh();
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  service.execute({
    type: 'hotspot.add',
    pageId,
    hotspot: makeHotspot({ id: 'hs-rect', name: '木箱' }),
  });
  service.execute({
    type: 'hotspot.add',
    pageId,
    hotspot: {
      id: 'hs-layer',
      name: '钥匙层',
      kind: 'layer',
      targetLayerId: layerId,
    },
  });
  const graph: PageInteractionGraph = {
    nodes: [
      {
        id: 'ev',
        kind: 'event',
        x: 0,
        y: 0,
        trigger: { kind: 'hotspot-click', hotspotId: 'hs-layer' },
      },
      {
        id: 'act',
        kind: 'action',
        x: 200,
        y: 0,
        action: { kind: 'set-layer-visible', layerId, mode: 'show' },
      },
    ],
    edges: [{ id: 'edge-1', source: 'ev', sourceHandle: 'out', target: 'act' }],
  };
  service.execute({ type: 'interactionGraph.set', pageId, graph });
  assert.equal(service.project.pages[0].interactionGraph?.nodes.length, 2);

  service.execute({
    type: 'hotspot.patch',
    pageId,
    hotspotId: 'hs-rect',
    patch: {
      name: '箱子',
      enabled: false,
      tooltip: null,
      rect: { x: 1, y: 2, width: 30, height: 40 },
    },
  });
  const patched = service.project.pages[0].hotspots!.find((item) => item.id === 'hs-rect')!;
  assert.equal(patched.name, '箱子');
  assert.equal(patched.enabled, false);
  assert.equal(patched.tooltip, undefined);
  assert.deepEqual(patched.rect, { x: 1, y: 2, width: 30, height: 40 });

  service.execute({ type: 'hotspot.delete', pageId, hotspotId: 'hs-layer' });
  const page = service.project.pages[0];
  assert.equal(
    page.hotspots!.some((item) => item.id === 'hs-layer'),
    false,
  );
  assert.equal(
    page.interactionGraph!.nodes.some((node) => node.id === 'ev'),
    false,
  );
  assert.deepEqual(page.interactionGraph!.edges, []);
  assert.equal(
    page.interactionGraph!.nodes.some((node) => node.id === 'act'),
    true,
  );

  service.execute({ type: 'layer.delete', pageId, layerId });
  const afterLayer = service.project.pages[0];
  assert.equal(
    afterLayer.hotspots!.some((item) => item.targetLayerId === layerId),
    false,
  );
  assert.equal(
    afterLayer.interactionGraph!.nodes.some((node) => node.id === 'act'),
    false,
  );
  service.undo();
  assert.equal(
    service.project.pages[0].interactionGraph!.nodes.some((node) => node.id === 'act'),
    true,
  );
});

test('hotspot refs stay page-local so a copied page must remap them to its own layers', () => {
  const { service, pageId } = fresh();
  const sourceLayer = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  const copyPage = service.execute({ type: 'page.add', name: '复制页' }).id!;
  const copyLayer = service.execute({ type: 'layer.add', pageId: copyPage, kind: 'text' }).id!;
  service.execute({
    type: 'hotspot.add',
    pageId,
    hotspot: { id: 'hs-source', name: '源热区', kind: 'layer', targetLayerId: sourceLayer },
  });
  const copied = service.project.pages[0].hotspots![0];
  assert.throws(
    () =>
      service.execute({
        type: 'hotspot.add',
        pageId: copyPage,
        hotspot: { ...copied, id: 'hs-naive-copy' },
      }),
    /INVALID_HOTSPOT/,
  );
  service.execute({
    type: 'hotspot.add',
    pageId: copyPage,
    hotspot: { ...copied, id: 'hs-remapped', targetLayerId: copyLayer },
  });
  assert.equal(service.project.pages[1].hotspots![0].targetLayerId, copyLayer);
});

test('interactionGraph.set validates endpoints, handles and page references', () => {
  const { service, pageId } = fresh();
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  addVariable(service, { id: 'var-gold' });
  addAudio(service, 'aud-sfx');
  const cueId = service.execute({ type: 'audioCue.add', channel: 'bgm', assetId: 'aud-sfx' }).id!;
  const otherPage = service.execute({ type: 'page.add', name: '第二页' }).id!;
  const exitId = service.execute({
    type: 'exit.add',
    pageId,
    label: '继续',
    target: otherPage,
  }).id!;
  const graph: PageInteractionGraph = {
    nodes: [
      { id: 'ev', kind: 'event', x: 0, y: 0, trigger: { kind: 'page-enter' } },
      {
        id: 'cond',
        kind: 'condition',
        x: 100,
        y: 0,
        condition: condition('var-gold'),
      },
      {
        id: 'act',
        kind: 'action',
        x: 200,
        y: 0,
        action: {
          kind: 'mutate-variable',
          mutation: { variableId: 'var-gold', op: 'add', value: 1 },
        },
        once: true,
      },
      { id: 'sfx', kind: 'action', x: 300, y: 0, action: { kind: 'play-sfx', assetId: 'aud-sfx' } },
      {
        id: 'cue',
        kind: 'action',
        x: 400,
        y: 0,
        action: { kind: 'set-global-audio', channel: 'bgm', cueId },
      },
      {
        id: 'show',
        kind: 'action',
        x: 500,
        y: 0,
        action: { kind: 'set-layer-visible', layerId, mode: 'hide' },
      },
      { id: 'nav', kind: 'navigate', x: 600, y: 0, target: { kind: 'page', pageId: otherPage } },
      { id: 'door', kind: 'navigate', x: 700, y: 0, target: { kind: 'exit', exitId } },
    ],
    edges: [
      { id: 'e1', source: 'ev', sourceHandle: 'out', target: 'cond' },
      { id: 'e2', source: 'cond', sourceHandle: 'true', target: 'act' },
      { id: 'e3', source: 'cond', sourceHandle: 'false', target: 'sfx' },
      { id: 'e4', source: 'act', sourceHandle: 'out', target: 'cue' },
      { id: 'e5', source: 'cue', sourceHandle: 'out', target: 'show' },
      { id: 'e6', source: 'show', sourceHandle: 'out', target: 'nav' },
    ],
  };
  service.execute({ type: 'interactionGraph.set', pageId, graph });
  assert.deepEqual(service.project.pages[0].interactionGraph, graph);

  for (const bad of [
    // navigate may not be an edge source
    {
      ...graph,
      nodes: graph.nodes,
      edges: [{ id: 'bad', source: 'nav', sourceHandle: 'out' as const, target: 'door' }],
    },
    {
      ...graph,
      edges: [{ id: 'bad', source: 'ev', sourceHandle: 'true' as const, target: 'act' }],
    },
    {
      ...graph,
      edges: [{ id: 'bad', source: 'ev', sourceHandle: 'out' as const, target: 'missing' }],
    },
  ]) {
    assert.throws(
      () => service.execute({ type: 'interactionGraph.set', pageId, graph: bad }),
      /INVALID_GRAPH/,
    );
  }
  assert.throws(
    () =>
      service.execute({
        type: 'interactionGraph.set',
        pageId,
        graph: { ...graph, nodes: [graph.nodes[0], graph.nodes[0]] },
      }),
    /DUPLICATE_ID/,
  );
});

test('page, layer, exit, marker and cue deletions cascade interaction references atomically', () => {
  const { service, pageId } = fresh();
  const targetPage = service.execute({ type: 'page.add', name: '目标页' }).id!;
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  const exitId = service.execute({
    type: 'exit.add',
    pageId,
    label: '继续',
    target: targetPage,
  }).id!;
  const markerId = service.execute({ type: 'marker.add', pageId, at: 1 }).id!;
  addAudio(service, 'aud-sfx');
  const cueId = service.execute({ type: 'audioCue.add', channel: 'bgm', assetId: 'aud-sfx' }).id!;
  addVariable(service, { id: 'var-gold' });
  service.execute({
    type: 'hotspot.add',
    pageId,
    hotspot: { id: 'hs-layer', name: '层热区', kind: 'layer', targetLayerId: layerId },
  });
  service.execute({
    type: 'page.setEntryGuard',
    pageId,
    guard: { condition: condition('var-gold'), onFail: 'redirect', fallbackPageId: targetPage },
  });
  const graph: PageInteractionGraph = {
    nodes: [
      { id: 'enter', kind: 'event', x: 0, y: 0, trigger: { kind: 'page-enter' } },
      { id: 'mark', kind: 'event', x: 0, y: 50, trigger: { kind: 'timeline-marker', markerId } },
      {
        id: 'cue',
        kind: 'action',
        x: 100,
        y: 0,
        action: { kind: 'set-global-audio', channel: 'bgm', cueId },
      },
      {
        id: 'hide',
        kind: 'action',
        x: 200,
        y: 0,
        action: { kind: 'set-layer-visible', layerId, mode: 'hide' },
      },
      { id: 'navExit', kind: 'navigate', x: 300, y: 0, target: { kind: 'exit', exitId } },
      {
        id: 'navPage',
        kind: 'navigate',
        x: 400,
        y: 0,
        target: { kind: 'page', pageId: targetPage },
      },
      {
        id: 'hot',
        kind: 'event',
        x: 0,
        y: 100,
        trigger: { kind: 'hotspot-click', hotspotId: 'hs-layer' },
      },
    ],
    edges: [
      { id: 'e1', source: 'enter', sourceHandle: 'out', target: 'cue' },
      { id: 'e2', source: 'cue', sourceHandle: 'out', target: 'hide' },
      { id: 'e3', source: 'mark', sourceHandle: 'out', target: 'navExit' },
      { id: 'e4', source: 'hot', sourceHandle: 'out', target: 'navPage' },
    ],
  };
  service.execute({ type: 'interactionGraph.set', pageId, graph });

  service.execute({ type: 'exit.delete', pageId, exitId });
  assert.equal(
    service.project.pages[0].interactionGraph!.nodes.some((node) => node.id === 'navExit'),
    false,
  );

  service.execute({ type: 'marker.delete', pageId, markerId });
  assert.equal(
    service.project.pages[0].interactionGraph!.nodes.some((node) => node.id === 'mark'),
    false,
  );

  service.execute({ type: 'audioCue.delete', cueId });
  const cueNode = service.project.pages[0].interactionGraph!.nodes.find(
    (node) => node.id === 'cue',
  );
  assert.equal(
    cueNode?.kind === 'action' && cueNode.action.kind === 'set-global-audio'
      ? cueNode.action.cueId
      : 'x',
    null,
  );

  service.execute({ type: 'layer.delete', pageId, layerId });
  const page = service.project.pages[0];
  assert.equal(
    page.hotspots!.some((item) => item.id === 'hs-layer'),
    false,
  );
  assert.equal(
    page.interactionGraph!.nodes.some((node) => node.id === 'hide'),
    false,
  );
  assert.equal(
    page.interactionGraph!.nodes.some((node) => node.id === 'hot'),
    false,
  );
  const remainingNodeIds = new Set(page.interactionGraph!.nodes.map((node) => node.id));
  assert.ok(
    page.interactionGraph!.edges.every(
      (edge) => remainingNodeIds.has(edge.source) && remainingNodeIds.has(edge.target),
    ),
  );

  service.execute({ type: 'page.delete', pageId: targetPage });
  const source = service.project.pages[0];
  assert.equal(source.entryGuard?.onFail, 'block');
  assert.equal(source.entryGuard?.fallbackPageId, undefined);
  assert.equal(
    source.interactionGraph!.nodes.some((node) => node.id === 'navPage'),
    false,
  );
  assert.equal(
    service.project.pages.some((item) => item.id === targetPage),
    false,
  );
});

test('clips.delete of a layer shares the same hotspot and graph cleanup', () => {
  const { service, pageId } = fresh();
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  service.execute({
    type: 'hotspot.add',
    pageId,
    hotspot: { id: 'hs', name: '层', kind: 'layer', targetLayerId: layerId },
  });
  service.execute({
    type: 'interactionGraph.set',
    pageId,
    graph: {
      nodes: [
        {
          id: 'hide',
          kind: 'action',
          x: 0,
          y: 0,
          action: { kind: 'set-layer-visible', layerId, mode: 'hide' },
        },
        {
          id: 'ev',
          kind: 'event',
          x: 100,
          y: 0,
          trigger: { kind: 'hotspot-hover', hotspotId: 'hs' },
        },
      ],
      edges: [{ id: 'edge', source: 'ev', sourceHandle: 'out', target: 'hide' }],
    },
  });
  service.execute({ type: 'clips.delete', pageId, clips: [{ kind: 'layer', id: layerId }] });
  const page = service.project.pages[0];
  assert.deepEqual(page.hotspots, []);
  assert.deepEqual(page.interactionGraph!.nodes, []);
  assert.deepEqual(page.interactionGraph!.edges, []);
  service.undo();
  assert.equal(service.project.pages[0].interactionGraph!.nodes.length, 2);
});

test('validateProject rejects dangling interaction references', () => {
  const { service, pageId } = fresh();
  addImage(service, 'img-box');
  addAudio(service, 'aud-voice');
  addVariable(service, { id: 'var-gold' });
  addVariable(service, { id: 'var-flag', name: '开关', type: 'boolean', initialValue: true });
  addVariable(service, {
    id: 'var-mood',
    name: '心情',
    type: 'enum',
    options: ['平静'],
    initialValue: '平静',
  });
  const invalidProjects: Array<(project: Project) => void> = [
    (project) => {
      project.dialogueStyles.push(makeStyle({ boxAssetId: 'aud-voice' }));
    },
    (project) => {
      project.pages[0].dialogue = {
        enabled: true,
        beats: [{ id: 'beat', speaker: '', text: '嗨', voiceAssetId: 'img-box' }],
      };
    },
    (project) => {
      project.pages[0].hotspots = [
        { id: 'hs', name: '层', kind: 'layer', targetLayerId: 'missing-layer' },
      ];
    },
    (project) => {
      project.pages[0].interactionGraph = {
        nodes: [
          {
            id: 'ev',
            kind: 'event',
            x: 0,
            y: 0,
            trigger: { kind: 'hotspot-click', hotspotId: 'missing' },
          },
        ],
        edges: [],
      };
    },
    (project) => {
      project.pages[0].interactionGraph = {
        nodes: [
          { id: 'nav', kind: 'navigate', x: 0, y: 0, target: { kind: 'page', pageId: 'missing' } },
        ],
        edges: [],
      };
    },
    (project) => {
      // Boolean variables only support eq/neq.
      project.pages[0].hotspots = [
        {
          id: 'hs-cond',
          name: '开关',
          kind: 'rect',
          rect: { x: 0, y: 0, width: 10, height: 10 },
          visibleCondition: {
            match: 'all',
            rules: [{ variableId: 'var-flag', op: 'gt', value: true }],
          },
        },
      ];
    },
    (project) => {
      // Enum conditions must cite one of the declared options.
      project.pages[0].hotspots = [
        {
          id: 'hs-enum',
          name: '心情',
          kind: 'rect',
          rect: { x: 0, y: 0, width: 10, height: 10 },
          visibleCondition: {
            match: 'all',
            rules: [{ variableId: 'var-mood', op: 'eq', value: '未知' }],
          },
        },
      ];
    },
  ];
  for (const mutate of invalidProjects) {
    const project = validateProject(JSON.parse(JSON.stringify(service.snapshot())));
    mutate(project);
    assert.throws(() => validateProject(JSON.parse(JSON.stringify(project))));
  }
});

test('variable.delete is blocked with Chinese reference locations and keeps history untouched', () => {
  const { service, pageId } = fresh();
  addVariable(service, { id: 'var-gold' });
  addVariable(service, { id: 'var-unused' });
  const exitId = service.execute({ type: 'exit.add', pageId, label: '门', target: null }).id!;
  service.execute({
    type: 'exit.patch',
    pageId,
    exitId,
    condition: condition('var-gold'),
    effects: [{ variableId: 'var-gold', op: 'add', value: 1 }],
  });
  service.execute({
    type: 'page.setEntryGuard',
    pageId,
    guard: { condition: condition('var-gold'), onFail: 'block' },
  });
  service.execute({
    type: 'dialogue.patch',
    pageId,
    dialogue: {
      enabled: true,
      beats: [
        {
          id: 'beat',
          speaker: '',
          text: '嗨',
          condition: condition('var-gold'),
          effects: [{ variableId: 'var-gold', op: 'set', value: 2 }],
        },
      ],
    },
  });
  service.execute({
    type: 'hotspot.add',
    pageId,
    hotspot: makeHotspot({ visibleCondition: condition('var-gold') }),
  });
  service.execute({
    type: 'interactionGraph.set',
    pageId,
    graph: {
      nodes: [
        { id: 'cond', kind: 'condition', x: 0, y: 0, condition: condition('var-gold') },
        {
          id: 'act',
          kind: 'action',
          x: 100,
          y: 0,
          action: {
            kind: 'mutate-variable',
            mutation: { variableId: 'var-gold', op: 'add', value: 1 },
          },
        },
      ],
      edges: [{ id: 'edge', source: 'cond', sourceHandle: 'true', target: 'act' }],
    },
  });
  const before = service.snapshot();
  assert.throws(
    () => service.execute({ type: 'variable.delete', variableId: 'var-gold' }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      for (const part of ['VARIABLE_IN_USE', '出口', '门禁', '对白节拍', '热区', '逻辑图']) {
        assert.match(error.message, new RegExp(part));
      }
      return true;
    },
  );
  assert.deepEqual(service.snapshot(), before);
  service.execute({ type: 'variable.delete', variableId: 'var-unused' });
  assert.deepEqual(
    service.project.variables.map((item) => item.id),
    ['var-gold'],
  );
});

test('issues reports conditional dead ends, redirect loops and interaction-only reachability', () => {
  const { service, pageId } = fresh();
  addVariable(service, { id: 'var-gold' });
  const exitId = service.execute({ type: 'exit.add', pageId, label: '门', target: null }).id!;
  service.execute({ type: 'exit.patch', pageId, exitId, condition: condition('var-gold') });
  assert.ok(
    issues(service.project)
      .get(pageId)!
      .includes('本页全部出口均附带条件，若条件同时不满足读者可能无法继续'),
  );

  const held = service.execute({ type: 'page.add', name: '交互可达页' }).id!;
  service.execute({
    type: 'interactionGraph.set',
    pageId,
    graph: {
      nodes: [
        { id: 'ev', kind: 'event', x: 0, y: 0, trigger: { kind: 'page-enter' } },
        { id: 'nav', kind: 'navigate', x: 100, y: 0, target: { kind: 'page', pageId: held } },
      ],
      edges: [{ id: 'edge', source: 'ev', sourceHandle: 'out', target: 'nav' }],
    },
  });
  assert.equal(
    issues(service.project)
      .get(pageId)!
      .includes('本页全部出口均附带条件，若条件同时不满足读者可能无法继续'),
    false,
  );
  assert.equal(issues(service.project).get(held)!.includes('从起点不可达'), false);

  const first = service.execute({ type: 'page.add', name: '甲' }).id!;
  const second = service.execute({ type: 'page.add', name: '乙' }).id!;
  service.execute({
    type: 'page.setEntryGuard',
    pageId: first,
    guard: { condition: condition('var-gold'), onFail: 'redirect', fallbackPageId: second },
  });
  service.execute({
    type: 'page.setEntryGuard',
    pageId: second,
    guard: { condition: condition('var-gold'), onFail: 'redirect', fallbackPageId: first },
  });
  assert.ok(
    issues(service.project)
      .get(first)!
      .some((message) => message.includes('页面门禁重定向形成环路')),
  );
});

test('public interaction types are re-exported from project.ts', () => {
  const variable: VariableDef = { id: 'v', name: '变量', type: 'number', initialValue: 0 };
  const rule: ConditionExpr = condition(variable.id);
  const style: DialogueStyle = makeStyle();
  const guard: PageEntryGuard = { condition: rule, onFail: 'block' };
  const dialogue: PageDialogue = { enabled: true, beats: [] };
  const hotspot: Hotspot = makeHotspot();
  const graph: PageInteractionGraph = { nodes: [], edges: [] };
  assert.equal(style.name, '经典');
  assert.equal(guard.onFail, 'block');
  assert.equal(dialogue.enabled, true);
  assert.equal(hotspot.kind, 'rect');
  assert.deepEqual(graph, { nodes: [], edges: [] });
  const command: Command = { type: 'page.setEntryGuard', pageId: 'p', guard };
  assert.equal(command.type, 'page.setEntryGuard');
});

test('cascades stay valid across page.delete(exit nav), track.delete, dialogue.patch, audioCue.patch and style patch', () => {
  const service = new CommandService(createProject('级联修复校验', 1280, 720));
  const p1 = service.execute({ type: 'page.add', name: '第一页' }).id!;
  const p2 = service.execute({ type: 'page.add', name: '第二页' }).id!;
  service.execute({
    type: 'asset.add',
    asset: {
      id: 'aud-1',
      name: '音乐',
      kind: 'audio',
      path: 'assets/aud-1.mp3',
      mime: 'audio/mpeg',
    },
  });
  const cueId = service.execute({
    type: 'audioCue.add',
    channel: 'bgm',
    mode: 'play',
    assetId: 'aud-1',
    name: '主旋律',
  }).id!;
  const exitId = service.execute({
    type: 'exit.add',
    pageId: p1,
    label: '去第二页',
    target: p2,
  }).id!;
  const layerId = service.execute({ type: 'layer.add', pageId: p1, kind: 'text' }).id!;
  const trackId = service.project.pages.find((pg) => pg.id === p1)!.layers[0].trackId;
  service.execute({ type: 'track.add', pageId: p1, group: 'object' });
  service.execute({
    type: 'hotspot.add',
    pageId: p1,
    hotspot: { id: 'hs-layer', name: '文字热区', kind: 'layer', targetLayerId: layerId },
  });
  service.execute({
    type: 'dialogue.patch',
    pageId: p1,
    dialogue: { enabled: true, beats: [{ id: 'b1', speaker: '甲', text: '你好' }] },
  });
  service.execute({
    type: 'interactionGraph.set',
    pageId: p1,
    graph: {
      nodes: [
        { id: 'ev', kind: 'event', x: 0, y: 0, trigger: { kind: 'page-enter' } },
        { id: 'nav-ex', kind: 'navigate', x: 100, y: 0, target: { kind: 'exit', exitId } },
        {
          id: 'act-beat',
          kind: 'action',
          x: 100,
          y: 80,
          action: { kind: 'jump-beat', beatId: 'b1' },
        },
        {
          id: 'act-aud',
          kind: 'action',
          x: 100,
          y: 160,
          action: { kind: 'set-global-audio', channel: 'bgm', cueId },
        },
      ],
      edges: [],
    },
  });

  // 1. Deleting p2 removes exitId AND cascades nav-ex without INVALID_GRAPH.
  service.execute({ type: 'page.delete', pageId: p2 });
  assert.equal(
    service.project.pages
      .find((pg) => pg.id === p1)!
      .interactionGraph!.nodes.some((n) => n.id === 'nav-ex'),
    false,
  );

  // 2. Deleting object track cascades layer hotspots without INVALID_HOTSPOT.
  service.execute({ type: 'track.delete', pageId: p1, group: 'object', trackId });
  assert.equal(service.project.pages.find((pg) => pg.id === p1)!.hotspots?.length ?? 0, 0);

  // 3. Clearing dialogue cascades jump-beat nodes without INVALID_GRAPH.
  service.execute({ type: 'dialogue.patch', pageId: p1, dialogue: null });
  assert.equal(
    service.project.pages
      .find((pg) => pg.id === p1)!
      .interactionGraph!.nodes.some((n) => n.id === 'act-beat'),
    false,
  );

  // 4. Switching audioCue channel nulls out set-global-audio cueId without INVALID_GRAPH.
  service.execute({ type: 'audioCue.patch', cueId, patch: { channel: 'ambience' } });
  const audNode = service.project.pages
    .find((pg) => pg.id === p1)!
    .interactionGraph!.nodes.find((n) => n.id === 'act-aud');
  assert.ok(audNode && audNode.kind === 'action' && audNode.action.kind === 'set-global-audio');
  assert.equal(audNode.action.cueId, null);

  // 5. dialogueStyle.patch can clear boxSlice with null and refuses mutating id.
  const style = { ...makeStyle(), boxSlice: { top: 10, right: 10, bottom: 10, left: 10 } };
  service.execute({ type: 'dialogueStyle.add', dialogueStyle: style });
  service.execute({ type: 'dialogueStyle.patch', styleId: style.id, patch: { boxSlice: null } });
  assert.equal(service.project.dialogueStyles[0].boxSlice, undefined);
});
