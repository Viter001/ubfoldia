import test, { after, afterEach } from 'node:test';
import assert from 'node:assert/strict';

type ShortcutModule = typeof import('../src/ui/shortcuts.ts');

type FakeStorage = {
  data: Map<string, string>;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

type GlobalWithStorage = typeof globalThis & { localStorage?: Storage };

const globals = globalThis as GlobalWithStorage;
const originalStorage = globals.localStorage;

function restoreLocalStorage() {
  if (originalStorage === undefined) delete (globals as { localStorage?: Storage }).localStorage;
  else globals.localStorage = originalStorage;
}

after(restoreLocalStorage);
// Other test files import the canonical shortcuts module while these cases run
// in the same process. Never let the fake storage be visible across an await:
// restore it after every case and keep the dynamic import itself clean.
afterEach(restoreLocalStorage);

function memoryStorage(initial: Record<string, string> = {}): FakeStorage {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

let caseId = 0;

async function loadShortcutModule(storage: FakeStorage | null): Promise<ShortcutModule> {
  // Import with the real environment, then install the requested storage only
  // for this case's synchronous assertions.
  restoreLocalStorage();
  // A distinct query string gives every scenario a fresh module instance, so
  // startup loading and reloads can be exercised in the same process.
  const url = new URL('../src/ui/shortcuts.ts?case=' + caseId++, import.meta.url).href;
  const mod = (await import(url)) as ShortcutModule;
  if (storage === null) delete (globals as { localStorage?: Storage }).localStorage;
  else globals.localStorage = storage as unknown as Storage;
  return mod;
}

const STORAGE_KEY = 'ubfoldia.shortcuts';
const VERSION_KEY = 'ubfoldia.shortcuts.version';
const V2 = '2';
const V1 = '1';

function stored(storage: FakeStorage): Record<string, unknown> {
  return JSON.parse(storage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>;
}

const inputTarget = {
  nodeType: 1,
  tagName: 'INPUT',
  isContentEditable: false,
  parentElement: null,
} as unknown as EventTarget;

const bodyTarget = {
  nodeType: 1,
  tagName: 'BODY',
  isContentEditable: false,
  parentElement: null,
} as unknown as EventTarget;

const buttonTarget = {
  nodeType: 1,
  tagName: 'BUTTON',
  isContentEditable: false,
  parentElement: null,
} as unknown as EventTarget;

const ACTION_IDS = [
  'global.new',
  'global.open',
  'global.save',
  'global.undo',
  'global.redo',
  'flow.move',
  'canvas.fit',
  'canvas.actual',
  'canvas.zoomIn',
  'canvas.zoomOut',
  'page.tool.select',
  'page.tool.track-select',
  'page.tool.track-select-current',
  'page.tool.razor',
  'page.tool.slip',
  'page.tool.crop',
  'canvas.pivot',
  'canvas.hand',
  'page.tool.zoom',
  'page.tool.text',
  'page.tool.pen',
  'page.tool.path-shape',
  'canvas.home',
  'canvas.end',
  'canvas.move',
  'canvas.cancel',
  'canvas.cropConfirm',
  'page.play',
  'page.stop',
  'timeline.copy',
  'timeline.cut',
  'timeline.paste',
  'timeline.marker',
  'timeline.splitAudio',
  'timeline.delete',
  'timeline.home',
  'timeline.end',
  'timeline.step',
  'timeline.nudge',
  'effects.delete',
  'effects.move',
  'effects.cancel',
  'preview.exit',
];

test('registry exposes all designed actions with Chinese metadata and readonly families', async () => {
  const mod = await loadShortcutModule(memoryStorage());
  const byId = new Map<string, (typeof mod.shortcuts)[number]>(
    mod.shortcuts.map((action) => [action.id, action]),
  );
  assert.deepEqual(
    mod.shortcuts.map((action) => action.id),
    ACTION_IDS,
  );

  for (const action of mod.shortcuts) {
    assert.ok(action.group.length > 0, action.id + ' has a group');
    assert.ok(action.label.length > 0, action.id + ' has a label');
    assert.ok(action.condition.length > 0, action.id + ' has a condition');
    assert.ok(action.defaults.length > 0, action.id + ' has defaults');
    assert.equal(typeof action.allowInInput, 'boolean');
    assert.match(action.scope, /^(global|mode:|panel:)/);
  }

  assert.equal(byId.get('global.save')?.allowInInput, true);
  assert.equal(byId.get('global.undo')?.allowInInput, false);
  assert.equal(byId.get('global.new')?.allowInInput, false);
  assert.equal(byId.get('global.open')?.allowInInput, false);
  assert.equal(byId.get('global.save')?.editable, true);
  assert.equal(byId.get('global.redo')?.editable, true);
  assert.deepEqual(byId.get('global.redo')?.defaults, ['Ctrl+Shift+Z', 'Ctrl+Y']);
  assert.deepEqual(byId.get('timeline.delete')?.defaults, ['Delete', 'Backspace']);
  assert.deepEqual(byId.get('effects.delete')?.defaults, ['Delete', 'Backspace']);

  for (const id of [
    'flow.move',
    'canvas.move',
    'canvas.cancel',
    'canvas.cropConfirm',
    'page.stop',
    'timeline.step',
    'timeline.nudge',
    'effects.move',
    'effects.cancel',
    'preview.exit',
  ]) {
    assert.equal(byId.get(id)?.editable, false, id + ' is read only');
  }

  assert.equal(byId.get('flow.move')?.scope, 'panel:flow-canvas');
  assert.equal(byId.get('page.play')?.scope, 'mode:page');
  assert.equal(byId.get('preview.exit')?.scope, 'mode:preview');
  assert.equal(byId.get('timeline.marker')?.group, '页内时间线与播放');
  assert.equal(byId.get('effects.move')?.group, '效果控件');

  // Hand and pivot are page tools with canvas focus priority for shared keys.
  assert.deepEqual(byId.get('canvas.hand')?.defaults, ['H']);
  assert.deepEqual(byId.get('canvas.pivot')?.defaults, ['G']);
  assert.equal(byId.get('canvas.hand')?.scope, 'mode:page');
  assert.equal(byId.get('canvas.pivot')?.scope, 'mode:page');
  assert.equal(byId.get('canvas.hand')?.focusScope, 'panel:page-canvas');
  assert.equal(byId.get('canvas.pivot')?.focusScope, 'panel:page-canvas');
  assert.equal(byId.get('canvas.hand')?.group, '页面工具');
  assert.equal(byId.get('canvas.pivot')?.group, '页面工具');

  // M1.2B: every page tool action is a mode-level, editable page shortcut.
  const pageTools: [string, string][] = [
    ['page.tool.select', 'V'],
    ['page.tool.track-select', 'A'],
    ['page.tool.track-select-current', 'Shift+A'],
    ['page.tool.razor', 'C'],
    ['page.tool.slip', 'Y'],
    ['page.tool.crop', 'K'],
    ['page.tool.zoom', 'Z'],
    ['page.tool.text', 'T'],
  ];
  for (const [id, key] of pageTools) {
    assert.equal(byId.get(id)?.scope, 'mode:page', id + ' is page scoped');
    assert.equal(byId.get(id)?.editable, true, id + ' is editable');
    assert.deepEqual(byId.get(id)?.defaults, [key], id + ' default binding');
    assert.equal(byId.get(id)?.group, '页面工具', id + ' group');
  }

  const canvasMove = mod.getBindings('canvas.move');
  for (const key of [
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    'Shift+ArrowLeft',
    'Shift+ArrowRight',
    'Shift+ArrowUp',
    'Shift+ArrowDown',
  ]) {
    assert.ok(canvasMove.includes(key), 'canvas.move expands ' + key);
  }
  assert.ok(mod.getBindings('timeline.step').includes('Shift+ArrowRight'));
  assert.ok(mod.getBindings('timeline.nudge').includes('Alt+Shift+ArrowRight'));
  assert.ok(mod.getBindings('effects.move').includes('Shift+ArrowLeft'));
  assert.deepEqual(mod.getBindings('missing.action'), []);
});

test('P/U motion path tools keep their defaults and yield to older explicit remaps', async () => {
  const fresh = await loadShortcutModule(memoryStorage());
  assert.deepEqual(fresh.getBindings('page.tool.pen'), ['P']);
  assert.deepEqual(fresh.getBindings('page.tool.path-shape'), ['U']);
  for (const id of ['page.tool.pen', 'page.tool.path-shape']) {
    const action = fresh.shortcuts.find((item) => item.id === id);
    assert.equal(action?.scope, 'mode:page', id + ' is page scoped');
    assert.equal(action?.editable, true, id + ' stays editable');
    assert.equal(action?.group, '页面工具', id + ' group');
  }
  assert.equal(fresh.matchesShortcut('page.tool.pen', { key: 'p', code: 'KeyP' }), true);
  assert.equal(fresh.matchesShortcut('page.tool.path-shape', { key: 'u', code: 'KeyU' }), true);
  assert.equal(
    fresh.matchesShortcut('page.tool.pen', { key: 'p', code: 'KeyP', target: inputTarget }),
    false,
  );

  const v1Storage = memoryStorage({
    [STORAGE_KEY]: JSON.stringify({ 'canvas.fit': ['P'], 'timeline.marker': ['U'] }),
    [VERSION_KEY]: V1,
  });
  const v1 = await loadShortcutModule(v1Storage);
  assert.deepEqual(v1.getBindings('canvas.fit'), ['P']);
  assert.deepEqual(v1.getBindings('timeline.marker'), ['U']);
  assert.deepEqual(v1.getBindings('page.tool.pen'), [null]);
  assert.deepEqual(v1.getBindings('page.tool.path-shape'), [null]);
  assert.deepEqual(v1.getBindings('page.tool.select'), ['V']);
  assert.deepEqual(stored(v1Storage)['page.tool.pen'], [null]);
  assert.deepEqual(stored(v1Storage)['canvas.fit'], ['P']);

  const payload = { 'canvas.fit': ['P'], 'timeline.marker': ['U'] };
  const v2Storage = memoryStorage({
    [STORAGE_KEY]: JSON.stringify(payload),
    [VERSION_KEY]: V2,
  });
  const v2 = await loadShortcutModule(v2Storage);
  assert.deepEqual(v2.getBindings('canvas.fit'), ['P'], 'the older v2 remap survives');
  assert.deepEqual(v2.getBindings('timeline.marker'), ['U'], 'the older v2 remap survives');
  assert.deepEqual(v2.getBindings('page.tool.pen'), [null], 'P is not stolen');
  assert.deepEqual(v2.getBindings('page.tool.path-shape'), [null], 'U is not stolen');
  assert.deepEqual(stored(v2Storage), payload, 'a v2 payload is not rewritten');

  // Without an older P/U remap the new defaults still work.
  const plain = await loadShortcutModule(
    memoryStorage({
      [STORAGE_KEY]: JSON.stringify({ 'canvas.fit': ['Ctrl+9'] }),
      [VERSION_KEY]: V2,
    }),
  );
  assert.deepEqual(plain.getBindings('page.tool.pen'), ['P']);
  assert.deepEqual(plain.getBindings('page.tool.path-shape'), ['U']);
});

test('normalizeKey canonicalizes modifiers, letters, digits and space', async () => {
  const mod = await loadShortcutModule(memoryStorage());

  assert.equal(mod.normalizeKey({ key: 'z', ctrlKey: true }), 'Ctrl+Z');
  assert.equal(
    mod.normalizeKey({ key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true }),
    'Ctrl+Shift+Z',
  );
  assert.equal(mod.normalizeKey({ key: 'y', metaKey: true }), 'Ctrl+Y');
  assert.equal(mod.normalizeKey({ key: 's', ctrlKey: true, metaKey: true }), 'Ctrl+S');
  assert.equal(mod.normalizeKey({ key: 'h', code: 'KeyH' }), 'H');
  assert.equal(mod.normalizeKey({ key: 'H', code: 'KeyH', shiftKey: true }), 'Shift+H');
  assert.equal(mod.normalizeKey({ key: '1', code: 'Digit1', ctrlKey: true }), 'Ctrl+1');
  assert.equal(mod.normalizeKey({ key: ' ', code: 'Space' }), 'Space');
  assert.equal(mod.normalizeKey({ key: 'ArrowRight', code: 'ArrowRight' }), 'ArrowRight');
  assert.equal(mod.normalizeKey({ key: 'Escape' }), 'Escape');
  assert.equal(
    mod.normalizeKey({ key: 'r', code: 'KeyR', altKey: true, shiftKey: true }),
    'Alt+Shift+R',
  );
  assert.equal(
    mod.normalizeKey({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true }),
    'Ctrl+=',
  );
  assert.equal(mod.normalizeKey({ key: '=', code: 'Equal', ctrlKey: true }), 'Ctrl+=');

  assert.equal(mod.normalizeKey({ key: 'Shift', shiftKey: true }), null);
  assert.equal(mod.normalizeKey({ key: 'Control', ctrlKey: true }), null);
  assert.equal(
    mod.normalizeKey({ key: 'z', code: 'KeyZ', ctrlKey: true, isComposing: true }),
    null,
  );
  assert.equal(mod.normalizeKey({ key: 'z', code: 'KeyZ', ctrlKey: true, keyCode: 229 }), null);
  assert.equal(mod.normalizeKey({ key: 'Process', code: 'KeyH' }), null);
  assert.equal(mod.normalizeKey({ key: 'Dead', code: 'KeyH' }), null);
  assert.equal(mod.normalizeKey({ key: 'Unidentified', code: 'KeyH' }), 'H');
  assert.equal(mod.normalizeKey({ key: '+', code: 'Equal', shiftKey: true }), 'Shift+=');
  assert.equal(mod.normalizeKey({ key: '中' }), null);
  assert.equal(mod.normalizeKey(null), null);
});

test('isBindable rejects escape, system keys and modifier-only chords', async () => {
  const mod = await loadShortcutModule(memoryStorage());
  for (const binding of [
    'Ctrl+Shift+Z',
    'Space',
    'ArrowRight',
    'Ctrl+=',
    'Alt+ArrowLeft',
    'H',
    'G',
    'Shift+A',
    'Delete',
  ]) {
    assert.equal(mod.isBindable(binding), true, binding);
  }
  for (const binding of [
    'Escape',
    'Esc',
    'Tab',
    'Shift+Escape',
    'Ctrl+Tab',
    'Alt+F4',
    'Alt+Shift+F4',
    'Shift',
    'Ctrl+',
    'Ctrl+Unknown',
    'Ctrl+Space',
    'Meta+Shift',
  ]) {
    assert.equal(mod.isBindable(binding), false, binding);
  }
});

test('displayKey renders readable shortcut labels', async () => {
  const mod = await loadShortcutModule(memoryStorage());
  assert.equal(mod.displayKey('Ctrl+Shift+Z'), 'Ctrl+Shift+Z');
  assert.equal(mod.displayKey('Space'), 'Space');
  assert.equal(mod.displayKey('ArrowRight'), '→');
  assert.equal(mod.displayKey('Ctrl+='), 'Ctrl+=');
  assert.equal(mod.displayKey('Escape'), 'Esc');
  assert.equal(mod.displayKey('Alt+Shift+ArrowRight'), 'Alt+Shift+→');
  assert.equal(mod.displayKey('Ctrl+ArrowUp'), 'Ctrl+↑');
  assert.equal(mod.displayKey('Delete'), 'Delete');
});

test('isShortcutInput detects editing hosts and descendants across windows', async () => {
  const mod = await loadShortcutModule(memoryStorage());
  assert.equal(mod.isShortcutInput(inputTarget), true);
  assert.equal(mod.isShortcutInput({ nodeType: 1, tagName: 'TEXTAREA' }), true);
  assert.equal(mod.isShortcutInput({ nodeType: 1, tagName: 'SELECT' }), true);
  assert.equal(mod.isShortcutInput(bodyTarget), false);
  assert.equal(mod.isShortcutInput(null), false);

  const host = {
    nodeType: 1,
    tagName: 'DIV',
    isContentEditable: true,
    parentElement: null,
  };
  const child = {
    nodeType: 1,
    tagName: 'SPAN',
    isContentEditable: true,
    parentElement: host,
  };
  assert.equal(mod.isShortcutInput(host), true);
  assert.equal(mod.isShortcutInput(child), true);

  const attributeHost = {
    nodeType: 1,
    tagName: 'SECTION',
    isContentEditable: false,
    parentElement: null,
    getAttribute: (name: string) => (name === 'contenteditable' ? 'true' : null),
  };
  const attributeChild = {
    nodeType: 1,
    tagName: 'EM',
    isContentEditable: false,
    parentElement: attributeHost,
  };
  assert.equal(mod.isShortcutInput(attributeHost), true);
  assert.equal(mod.isShortcutInput(attributeChild), true);

  const textChild = { nodeType: 3, parentElement: inputTarget as unknown as { nodeType: number } };
  assert.equal(mod.isShortcutInput(textChild), true);
});

test('matchesShortcut honours modifiers, Meta, IME, inputs and defaultPrevented', async () => {
  const mod = await loadShortcutModule(memoryStorage());

  assert.equal(
    mod.matchesShortcut('global.redo', { key: 'z', ctrlKey: true, shiftKey: true }),
    true,
  );
  assert.equal(mod.matchesShortcut('global.redo', { key: 'y', ctrlKey: true }), true);
  assert.equal(
    mod.matchesShortcut('global.redo', { key: 'Z', metaKey: true, shiftKey: true }),
    true,
  );
  assert.equal(mod.matchesShortcut('global.undo', { key: 'z', ctrlKey: true }), true);
  assert.equal(mod.matchesShortcut('global.redo', { key: 'z', ctrlKey: true }), false);
  assert.equal(mod.matchesShortcut('page.play', { key: ' ', code: 'Space' }), true);
  assert.equal(mod.matchesShortcut('page.tool.select', { key: 'v', code: 'KeyV' }), true);
  assert.equal(mod.matchesShortcut('page.tool.track-select', { key: 'a', code: 'KeyA' }), true);
  assert.equal(
    mod.matchesShortcut('page.tool.track-select-current', {
      key: 'A',
      code: 'KeyA',
      shiftKey: true,
    }),
    true,
  );
  assert.equal(
    mod.matchesShortcut('page.tool.track-select', { key: 'A', code: 'KeyA', shiftKey: true }),
    false,
  );
  const nestedButtonTarget = { closest: () => buttonTarget } as unknown as EventTarget;
  assert.equal(mod.matchesShortcut('page.play', { key: ' ', target: nestedButtonTarget }), false);
  assert.equal(mod.applyBindings('canvas.hand', ['Space'], true), true);
  assert.equal(mod.matchesShortcut('canvas.hand', { key: ' ', target: nestedButtonTarget }), false);
  assert.equal(mod.matchesShortcut('canvas.hand', { key: ' ', target: inputTarget }), false);
  mod.resetAllShortcuts();
  assert.equal(
    mod.matchesShortcut('canvas.zoomIn', {
      key: '+',
      code: 'Equal',
      ctrlKey: true,
      shiftKey: true,
    }),
    true,
  );
  assert.equal(mod.matchesShortcut('effects.delete', { key: 'Backspace' }), true);

  assert.equal(
    mod.matchesShortcut('global.save', { key: 's', ctrlKey: true, target: inputTarget }),
    true,
  );
  assert.equal(
    mod.matchesShortcut('global.undo', { key: 'z', ctrlKey: true, target: inputTarget }),
    false,
  );
  assert.equal(mod.matchesShortcut('timeline.marker', { key: 'm', target: inputTarget }), false);
  assert.equal(mod.matchesShortcut('timeline.marker', { key: 'm', target: buttonTarget }), true);
  assert.equal(mod.matchesShortcut('page.tool.razor', { key: 'c', target: inputTarget }), false);

  assert.equal(
    mod.matchesShortcut('global.undo', {
      key: 'z',
      ctrlKey: true,
      target: bodyTarget,
      nativeEvent: { key: 'z', code: 'KeyZ', ctrlKey: true, isComposing: true },
    }),
    false,
  );
  assert.equal(
    mod.matchesShortcut('global.undo', {
      key: 'z',
      ctrlKey: true,
      target: bodyTarget,
      nativeEvent: { key: 'z', code: 'KeyZ', ctrlKey: true },
    }),
    true,
  );
  assert.equal(
    mod.matchesShortcut('global.save', { key: 's', ctrlKey: true, defaultPrevented: true }),
    false,
  );
  assert.equal(
    mod.matchesShortcut('global.save', {
      key: 's',
      ctrlKey: true,
      nativeEvent: { key: 's', code: 'KeyS', ctrlKey: true, defaultPrevented: true },
    }),
    false,
  );
});

test('conflictsFor follows hierarchy but allows sibling focus scopes', async () => {
  const mod = await loadShortcutModule(memoryStorage());

  assert.deepEqual(mod.conflictsFor('canvas.hand', ['Space']), ['page.play']);
  // D-102: canvas hand M and timeline marker M stay legal because focus decides.
  assert.deepEqual(mod.conflictsFor('canvas.hand', ['M']), []);
  assert.deepEqual(mod.conflictsFor('timeline.marker', ['H']), []);
  assert.deepEqual(mod.conflictsFor('global.save', ['M']), ['timeline.marker']);
  assert.deepEqual(mod.conflictsFor('canvas.hand', ['Ctrl+S']), ['global.save']);
  assert.deepEqual(mod.conflictsFor('canvas.home', ['ArrowRight']), ['canvas.move']);
  assert.deepEqual(mod.conflictsFor('page.play', ['ArrowRight']), [
    'canvas.move',
    'timeline.step',
    'effects.move',
  ]);
  assert.deepEqual(mod.conflictsFor('canvas.hand', ['Ctrl+Shift+Z']), ['global.redo']);
  assert.deepEqual(mod.conflictsFor('canvas.hand', ['Ctrl+Y']), ['global.redo']);
  assert.deepEqual(mod.conflictsFor('page.tool.razor', ['M']), ['timeline.marker']);
  assert.deepEqual(mod.conflictsFor('page.tool.select', ['H']), ['canvas.hand']);
  assert.deepEqual(mod.conflictsFor('nope', ['M']), []);
});

test('applyBindings rejects readonly actions and readonly conflicts without side effects', async () => {
  const mod = await loadShortcutModule(memoryStorage());
  const before = mod.getShortcutSnapshot();

  assert.equal(mod.applyBindings('flow.move', ['Q']), false);
  assert.equal(mod.applyBindings('flow.move', ['Q'], true), false);
  assert.equal(mod.applyBindings('canvas.move', ['Q'], true), false);
  assert.deepEqual(
    mod.getBindings('flow.move'),
    mod.shortcuts.find((item) => item.id === 'flow.move')?.defaults,
  );

  assert.equal(mod.applyBindings('canvas.home', ['ArrowLeft']), false);
  assert.equal(mod.applyBindings('canvas.home', ['ArrowLeft'], true), false);
  assert.deepEqual(mod.getBindings('canvas.home'), ['Home']);
  assert.deepEqual(
    mod.getBindings('canvas.move'),
    mod.shortcuts.find((item) => item.id === 'canvas.move')?.defaults,
  );
  assert.equal(mod.getShortcutSnapshot(), before);
  assert.equal(mod.applyBindings('global.save', ['Escape']), false);
  assert.equal(mod.applyBindings('global.save', ['Ctrl+S', 'Ctrl+S']), false);

  // A mixed conflict must not clear editable owners when a readonly owner
  // blocks the replacement.
  assert.equal(mod.applyBindings('canvas.hand', ['Q']), true);
  const mixedOwners = mod.conflictsFor('global.redo', ['ArrowLeft', 'Q']);
  assert.ok(mixedOwners.includes('canvas.hand'));
  assert.ok(mixedOwners.includes('canvas.move'));
  assert.ok(mixedOwners.includes('flow.move'));
  assert.equal(mod.applyBindings('global.redo', ['ArrowLeft', 'Q'], true), false);
  assert.deepEqual(mod.getBindings('global.redo'), ['Ctrl+Shift+Z', 'Ctrl+Y']);
  assert.deepEqual(mod.getBindings('canvas.hand'), ['Q']);
});

test('applyBindings validates every slot atomically and replace clears only occupied slots', async () => {
  const mod = await loadShortcutModule(memoryStorage());

  assert.equal(mod.applyBindings('timeline.delete', ['Q', 'W']), true);
  assert.deepEqual(mod.getBindings('timeline.delete'), ['Q', 'W']);
  assert.equal(mod.applyBindings('timeline.marker', ['Backspace']), true);

  const before = mod.getBindings('timeline.delete');
  assert.equal(mod.applyBindings('timeline.delete', ['Delete', 'Backspace']), false);
  assert.deepEqual(mod.getBindings('timeline.delete'), before);
  assert.deepEqual(mod.getBindings('timeline.marker'), ['Backspace']);

  assert.equal(mod.applyBindings('timeline.delete', ['Delete', 'Backspace'], true), true);
  assert.deepEqual(mod.getBindings('timeline.delete'), ['Delete', 'Backspace']);
  assert.deepEqual(mod.getBindings('timeline.marker'), [null]);

  assert.equal(mod.applyBindings('timeline.delete', ['Q', 'W']), true);
  assert.equal(mod.applyBindings('timeline.marker', ['Q'], true), true);
  assert.deepEqual(mod.getBindings('timeline.delete'), [null, 'W']);
  assert.deepEqual(mod.getBindings('timeline.marker'), ['Q']);
});

test('custom bindings persist as v2 differences, reload, survive conflict swap and restore defaults', async () => {
  const storage = memoryStorage();
  const mod = await loadShortcutModule(storage);

  assert.equal(mod.applyBindings('canvas.hand', ['G'], true), true);
  assert.deepEqual(mod.getBindings('canvas.hand'), ['G']);
  assert.deepEqual(mod.getBindings('canvas.pivot'), [null]);
  assert.equal(mod.applyBindings('canvas.pivot', ['H']), true);
  assert.equal(mod.applyBindings('canvas.fit', ['Ctrl+9']), true);
  assert.deepEqual(mod.getBindings('canvas.pivot'), ['H']);
  assert.deepEqual(mod.getBindings('canvas.fit'), ['Ctrl+9']);

  const payload = stored(storage);
  assert.deepEqual(Object.keys(payload).sort(), ['canvas.fit', 'canvas.hand', 'canvas.pivot']);
  assert.deepEqual(payload['canvas.hand'], ['G']);
  assert.deepEqual(payload['canvas.pivot'], ['H']);
  assert.equal(storage.getItem(VERSION_KEY), mod.SHORTCUT_STORAGE_VERSION);
  assert.equal(mod.SHORTCUT_STORAGE_VERSION, V2);
  assert.equal('global.save' in payload, false);

  const reloaded = await loadShortcutModule(storage);
  assert.deepEqual(reloaded.getBindings('canvas.hand'), ['G']);
  assert.deepEqual(reloaded.getBindings('canvas.pivot'), ['H']);
  assert.deepEqual(reloaded.getBindings('canvas.fit'), ['Ctrl+9']);

  reloaded.resetAllShortcuts();
  assert.deepEqual(reloaded.getBindings('canvas.hand'), ['H']);
  assert.deepEqual(reloaded.getBindings('canvas.pivot'), ['G']);
  assert.deepEqual(reloaded.getBindings('canvas.fit'), ['Ctrl+0']);
  assert.deepEqual(stored(storage), {});
  assert.equal(storage.getItem(VERSION_KEY), V2);
});

test('v1 custom canvas.pivot matching the new v2 default G is not written as a redundant override', async () => {
  const storage = memoryStorage({
    [STORAGE_KEY]: JSON.stringify({ 'canvas.pivot': ['G'] }),
    [VERSION_KEY]: V1,
  });
  const mod = await loadShortcutModule(storage);
  assert.deepEqual(mod.getBindings('canvas.pivot'), ['G']);
  assert.equal(storage.getItem(VERSION_KEY), V2);
  assert.deepEqual(stored(storage), {});
});

test('corrupt, stale or conflicting v2 storage falls back safely and keeps valid entries', async () => {
  const brokenJson = await loadShortcutModule(
    memoryStorage({ [STORAGE_KEY]: '{not json', [VERSION_KEY]: V2 }),
  );
  assert.deepEqual(brokenJson.getBindings('canvas.hand'), ['H']);
  assert.deepEqual(brokenJson.getBindings('canvas.pivot'), ['G']);

  const wrongVersion = await loadShortcutModule(
    memoryStorage({
      [STORAGE_KEY]: JSON.stringify({ 'canvas.hand': ['M'] }),
      [VERSION_KEY]: '99',
    }),
  );
  assert.deepEqual(wrongVersion.getBindings('canvas.hand'), ['H']);
  assert.deepEqual(wrongVersion.getBindings('canvas.pivot'), ['G']);

  const arrayRoot = await loadShortcutModule(
    memoryStorage({ [STORAGE_KEY]: '["canvas.hand"]', [VERSION_KEY]: V2 }),
  );
  assert.deepEqual(arrayRoot.getBindings('canvas.hand'), ['H']);

  const mixed = await loadShortcutModule(
    memoryStorage({
      [STORAGE_KEY]: JSON.stringify({
        'flow.move': ['Q'],
        'canvas.hand': ['M'],
        'timeline.marker': ['H'],
        'timeline.delete': ['Delete'],
        'canvas.home': ['ArrowRight'],
        'effects.delete': ['Escape', 'Backspace'],
        'unknown.action': ['U'],
      }),
      [VERSION_KEY]: V2,
    }),
  );
  assert.deepEqual(
    mixed.getBindings('flow.move'),
    mixed.shortcuts.find((item) => item.id === 'flow.move')?.defaults,
  );
  assert.deepEqual(mixed.getBindings('canvas.hand'), ['M']);
  assert.deepEqual(mixed.getBindings('timeline.marker'), ['H']);
  assert.deepEqual(mixed.getBindings('timeline.delete'), ['Delete', 'Backspace']);
  assert.deepEqual(mixed.getBindings('canvas.home'), ['Home']);
  assert.deepEqual(mixed.getBindings('effects.delete'), ['Delete', 'Backspace']);

  const conflictingPair = await loadShortcutModule(
    memoryStorage({
      [STORAGE_KEY]: JSON.stringify({ 'canvas.hand': ['A'], 'canvas.pivot': ['Q'] }),
      [VERSION_KEY]: V2,
    }),
  );
  // The forged hand/A collides with the new track-select default, so the
  // sanitizer drops that override instead of silently sharing the key.
  assert.deepEqual(conflictingPair.getBindings('canvas.hand'), ['H']);
  assert.deepEqual(conflictingPair.getBindings('canvas.pivot'), ['Q']);

  const throwing = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
  };
  const blocked = await loadShortcutModule(throwing as unknown as FakeStorage);
  assert.deepEqual(blocked.getBindings('canvas.hand'), ['H']);

  const absent = await loadShortcutModule(null);
  assert.deepEqual(absent.getBindings('canvas.hand'), ['H']);
  assert.deepEqual(absent.getBindings('canvas.pivot'), ['G']);
});

test('v1 storage migrates once to v2 and preserves explicit remaps and unbindings', async () => {
  const storage = memoryStorage({
    [STORAGE_KEY]: JSON.stringify({
      'canvas.hand': ['M'],
      'canvas.pivot': ['Q'],
      'global.save': ['Ctrl+Shift+S'],
      'global.undo': ['Ctrl+Alt+Z'],
      'timeline.marker': [null],
    }),
    [VERSION_KEY]: V1,
  });
  const mod = await loadShortcutModule(storage);

  assert.deepEqual(mod.getBindings('canvas.hand'), ['M']);
  assert.deepEqual(mod.getBindings('canvas.pivot'), ['Q']);
  assert.deepEqual(mod.getBindings('global.save'), ['Ctrl+Shift+S']);
  assert.deepEqual(mod.getBindings('global.undo'), ['Ctrl+Alt+Z']);
  assert.deepEqual(mod.getBindings('timeline.marker'), [null]);
  // Unconfigured tools keep their new defaults without a stored diff.
  assert.deepEqual(mod.getBindings('page.tool.razor'), ['C']);
  assert.deepEqual(mod.getBindings('page.tool.track-select'), ['A']);
  assert.equal(storage.getItem(VERSION_KEY), V2);

  const payload = stored(storage);
  assert.deepEqual(payload['canvas.hand'], ['M']);
  assert.deepEqual(payload['canvas.pivot'], ['Q']);
  assert.deepEqual(payload['global.save'], ['Ctrl+Shift+S']);
  assert.deepEqual(payload['timeline.marker'], [null]);
  assert.equal('page.tool.razor' in payload, false, 'untouched tool keeps inheriting its default');

  // A second boot reads v2 and must not lose the migrated values, including
  // the explicit unbinding.
  const reloaded = await loadShortcutModule(storage);
  assert.deepEqual(reloaded.getBindings('canvas.hand'), ['M']);
  assert.deepEqual(reloaded.getBindings('canvas.pivot'), ['Q']);
  assert.deepEqual(reloaded.getBindings('timeline.marker'), [null]);
  assert.equal(storage.getItem(VERSION_KEY), V2);
});

test('v1 pivot default A and untouched pivot map to the new G default', async () => {
  const missing = await loadShortcutModule(
    memoryStorage({ [STORAGE_KEY]: JSON.stringify({ 'canvas.hand': ['M'] }), [VERSION_KEY]: V1 }),
  );
  assert.deepEqual(missing.getBindings('canvas.pivot'), ['G']);
  assert.deepEqual(missing.getBindings('canvas.hand'), ['M']);

  const legacyDefault = await loadShortcutModule(
    memoryStorage({
      [STORAGE_KEY]: JSON.stringify({ 'canvas.pivot': ['A'], 'canvas.hand': ['H'] }),
      [VERSION_KEY]: V1,
    }),
  );
  assert.deepEqual(legacyDefault.getBindings('canvas.pivot'), ['G']);
  assert.deepEqual(legacyDefault.getBindings('canvas.hand'), ['H']);

  const explicitOff = await loadShortcutModule(
    memoryStorage({
      [STORAGE_KEY]: JSON.stringify({ 'canvas.pivot': [null] }),
      [VERSION_KEY]: V1,
    }),
  );
  assert.deepEqual(explicitOff.getBindings('canvas.pivot'), [null]);
});

test('v1 explicit Space hand and cleared page.play survive migration together', async () => {
  const storage = memoryStorage({
    [STORAGE_KEY]: JSON.stringify({ 'canvas.hand': ['Space'], 'page.play': [null] }),
    [VERSION_KEY]: V1,
  });
  const mod = await loadShortcutModule(storage);
  assert.deepEqual(mod.getBindings('canvas.hand'), ['Space']);
  assert.deepEqual(mod.getBindings('page.play'), [null]);
  assert.equal(mod.matchesShortcut('page.play', { key: ' ', code: 'Space' }), false);
  assert.equal(mod.matchesShortcut('canvas.hand', { key: ' ', code: 'Space' }), true);
  const button = { closest: () => buttonTarget } as unknown as EventTarget;
  assert.equal(mod.matchesShortcut('canvas.hand', { key: ' ', target: button }), false);
  assert.deepEqual(stored(storage)['page.play'], [null]);
});

test('page tools use page scope while migrated canvas and timeline defaults can share G by focus', async () => {
  const storage = memoryStorage({
    [STORAGE_KEY]: JSON.stringify({ 'timeline.marker': ['G'] }),
    [VERSION_KEY]: V1,
  });
  const mod = await loadShortcutModule(storage);
  assert.deepEqual(mod.getBindings('timeline.marker'), ['G']);
  assert.deepEqual(mod.getBindings('canvas.pivot'), ['G']);
  assert.deepEqual(mod.conflictsFor('canvas.pivot', ['G']), []);
  const tools = mod.shortcuts.filter((action) => action.group === '页面工具');
  assert.equal(tools.length, 12);
  assert.ok(tools.every((action) => action.scope === 'mode:page'));
  assert.equal('canvas.pivot' in stored(storage), false);
});

test('v1 remaps that occupy a new tool default keep the old binding and unbind that tool', async () => {
  const storage = memoryStorage({
    [STORAGE_KEY]: JSON.stringify({
      'global.save': ['C'],
      'canvas.home': ['K'],
      'canvas.fit': ['G'],
    }),
    [VERSION_KEY]: V1,
  });
  const mod = await loadShortcutModule(storage);

  assert.deepEqual(mod.getBindings('global.save'), ['C']);
  assert.deepEqual(mod.getBindings('canvas.home'), ['K']);
  assert.deepEqual(mod.getBindings('canvas.fit'), ['G']);
  // Old explicit overrides win over the new tool defaults; the tools show
  // their real, unbound state instead of a fake assignment.
  assert.deepEqual(mod.getBindings('page.tool.razor'), [null]);
  assert.deepEqual(mod.getBindings('page.tool.crop'), [null]);
  // canvas.pivot's new G default is occupied by canvas.fit, so it is unbound.
  assert.deepEqual(mod.getBindings('canvas.pivot'), [null]);
  // Tools whose keys stay free still inherit their defaults.
  assert.deepEqual(mod.getBindings('page.tool.select'), ['V']);
  assert.deepEqual(mod.getBindings('page.tool.slip'), ['Y']);

  const payload = stored(storage);
  assert.deepEqual(payload['page.tool.razor'], [null]);
  assert.deepEqual(payload['page.tool.crop'], [null]);
  assert.deepEqual(payload['canvas.pivot'], [null]);
  assert.deepEqual(payload['global.save'], ['C']);

  const reloaded = await loadShortcutModule(storage);
  assert.deepEqual(reloaded.getBindings('global.save'), ['C']);
  assert.deepEqual(reloaded.getBindings('page.tool.razor'), [null]);
  assert.deepEqual(reloaded.getBindings('page.tool.crop'), [null]);
  assert.deepEqual(reloaded.getBindings('canvas.pivot'), [null]);
});

test('v2 payloads load losslessly without a migration rewrite', async () => {
  const payload = {
    'page.tool.razor': ['R'],
    'page.tool.slip': ['Y'],
    'canvas.pivot': [null],
    'canvas.hand': ['M'],
    'global.save': ['Ctrl+Shift+S'],
  };
  const storage = memoryStorage({
    [STORAGE_KEY]: JSON.stringify(payload),
    [VERSION_KEY]: V2,
  });
  const mod = await loadShortcutModule(storage);
  assert.deepEqual(mod.getBindings('page.tool.razor'), ['R']);
  assert.deepEqual(mod.getBindings('page.tool.slip'), ['Y']);
  assert.deepEqual(mod.getBindings('canvas.pivot'), [null]);
  assert.deepEqual(mod.getBindings('canvas.hand'), ['M']);
  assert.deepEqual(mod.getBindings('global.save'), ['Ctrl+Shift+S']);
  assert.deepEqual(stored(storage), payload);
  assert.equal(storage.getItem(VERSION_KEY), V2);
});

test('a failing storage write does not break in-session binding changes', async () => {
  const storage = memoryStorage();
  storage.setItem = () => {
    throw new Error('quota');
  };
  const mod = await loadShortcutModule(storage);
  assert.equal(mod.applyBindings('canvas.hand', ['M']), true);
  assert.deepEqual(mod.getBindings('canvas.hand'), ['M']);
});

test('snapshot identity and subscriptions change only on effective changes', async () => {
  const mod = await loadShortcutModule(memoryStorage());
  let calls = 0;
  const unsubscribe = mod.subscribeShortcuts(() => {
    calls += 1;
  });

  const initial = mod.getShortcutSnapshot();
  assert.equal(typeof initial, 'object');
  assert.equal(mod.getShortcutSnapshot(), initial);

  assert.equal(mod.applyBindings('canvas.hand', ['H']), true);
  assert.equal(mod.getShortcutSnapshot(), initial);
  assert.equal(calls, 0);

  assert.equal(mod.conflictsFor('canvas.hand', ['Space']).length, 1);
  assert.equal(mod.getShortcutSnapshot(), initial);

  assert.equal(mod.applyBindings('canvas.hand', ['Space']), false);
  assert.equal(mod.getShortcutSnapshot(), initial);
  assert.equal(calls, 0);

  assert.equal(mod.applyBindings('canvas.hand', ['M']), true);
  const changed = mod.getShortcutSnapshot();
  assert.notEqual(changed, initial);
  assert.equal(calls, 1);

  assert.equal(mod.applyBindings('canvas.hand', ['M']), true);
  assert.equal(mod.getShortcutSnapshot(), changed);
  assert.equal(calls, 1);

  mod.resetAllShortcuts();
  assert.notEqual(mod.getShortcutSnapshot(), changed);
  assert.equal(calls, 2);
  const reset = mod.getShortcutSnapshot();
  mod.resetAllShortcuts();
  assert.equal(mod.getShortcutSnapshot(), reset);
  assert.equal(calls, 2);

  unsubscribe();
  assert.equal(mod.applyBindings('canvas.hand', ['M']), true);
  assert.equal(calls, 2);
});

test('allowInInput shortcuts only pierce inputs when bound to Ctrl, Alt or function keys', async () => {
  const mod = await loadShortcutModule(memoryStorage());
  const input = { tagName: 'INPUT' } as unknown as EventTarget;
  const div = { tagName: 'DIV' } as unknown as EventTarget;

  // Default Ctrl+S works inside an input.
  assert.equal(
    mod.matchesShortcut('global.save', { key: 's', ctrlKey: true, target: input }),
    true,
  );

  // Rebound to a bare letter: works outside inputs, never hijacks typing inside inputs.
  assert.equal(mod.applyBindings('global.save', ['S']), true);
  assert.equal(mod.matchesShortcut('global.save', { key: 's', target: div }), true);
  assert.equal(mod.matchesShortcut('global.save', { key: 's', target: input }), false);

  // Rebound to Shift+letter: still suppressed inside inputs.
  assert.equal(mod.applyBindings('global.save', ['Shift+S']), true);
  assert.equal(
    mod.matchesShortcut('global.save', { key: 'S', shiftKey: true, target: input }),
    false,
  );

  // Rebound to Alt+S or F2: allowed inside inputs.
  assert.equal(mod.applyBindings('global.save', ['Alt+S']), true);
  assert.equal(mod.matchesShortcut('global.save', { key: 's', altKey: true, target: input }), true);

  assert.equal(mod.applyBindings('global.save', ['F2']), true);
  assert.equal(mod.matchesShortcut('global.save', { key: 'F2', target: input }), true);
});
