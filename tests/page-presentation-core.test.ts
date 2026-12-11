import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CommandService,
  PAGE_TRANSITION_TYPES,
  createProject,
  validateProject,
  type Command,
  type PageBackgroundStyle,
  type PageTransition,
} from '../src/core/project.ts';
import { ProjectSession } from '../src/electron/session.ts';
import { saveProject } from '../src/electron/storage.ts';
import { WorkOutputService } from '../src/electron/work-output.ts';

function imageAsset(id: string) {
  return {
    id,
    name: id + '.png',
    kind: 'image' as const,
    path: 'assets/' + id + '.png',
    mime: 'image/png',
    width: 1280,
    height: 720,
  };
}

function pageRecord(id: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name,
    position: { x: 0, y: 0 },
    layers: [],
    exits: [],
    music: null,
    voice: null,
    transition: { type: 'none', duration: 0.5 },
    background: '#faf8f2',
    ...extra,
  };
}

function projectWith(pages: unknown[], assets: unknown[] = [imageAsset('img-bg')]) {
  return {
    schemaVersion: 1,
    id: 'presentation',
    name: '页面表现',
    revision: 0,
    width: 1280,
    height: 720,
    startPageId: 'page-a',
    pages,
    assets,
  };
}

function layerRecord(extra: Record<string, unknown> = {}) {
  return {
    id: 'layer-1',
    name: '图层',
    type: 'text',
    x: 0,
    y: 0,
    width: 200,
    height: 100,
    visible: true,
    text: '字',
    fontSize: 40,
    color: '#283b35',
    align: 'left',
    effect: { type: 'none', duration: 0.5 },
    ...extra,
  };
}

test('legacy pages keep schemaVersion 1 and never gain M4.1 presentation fields', () => {
  const project = validateProject(
    projectWith([pageRecord('page-a', 'A', { transition: { type: 'fade', duration: 3 } })]),
  );
  assert.equal(project.schemaVersion, 1);
  const page = project.pages[0];
  assert.deepEqual(page.transition, { type: 'fade', duration: 3 });
  assert.equal('backgroundStyle' in page, false);
  assert.equal('endBehavior' in page, false);
  const roundTrip = JSON.parse(JSON.stringify(project));
  assert.equal('backgroundStyle' in roundTrip.pages[0], false);
  assert.equal('endBehavior' in roundTrip.pages[0], false);
});

test('page transitions accept all nine types with the 0.05–5s range and optional fields', () => {
  assert.deepEqual(
    [...PAGE_TRANSITION_TYPES],
    ['none', 'fade', 'fade-black', 'fade-white', 'push', 'cover', 'reveal', 'wipe', 'zoom'],
  );
  const samples: PageTransition[] = [
    { type: 'none', duration: 0.05 },
    { type: 'fade', duration: 0.6, easing: 'ease-in-out' },
    { type: 'fade-black', duration: 5 },
    { type: 'fade-white', duration: 0.2, enabled: true },
    { type: 'push', duration: 1, direction: 'left' },
    { type: 'cover', duration: 1, direction: 'right' },
    { type: 'reveal', duration: 1, direction: 'up' },
    { type: 'wipe', duration: 1, direction: 'down' },
    { type: 'zoom', duration: 2, easing: 'bezier' },
  ];
  assert.equal(samples.length, PAGE_TRANSITION_TYPES.length);
  for (const transition of samples) {
    const project = validateProject(projectWith([pageRecord('page-a', 'A', { transition })]));
    assert.deepEqual(project.pages[0].transition, transition);
  }
  for (const duration of [0.049, 5.01]) {
    assert.throws(() =>
      validateProject(
        projectWith([pageRecord('page-a', 'A', { transition: { type: 'fade', duration } })]),
      ),
    );
  }
  for (const transition of [
    { type: 'slide', duration: 1 },
    { type: 'push', duration: 1, direction: 'diagonal' },
    { type: 'fade', duration: 1, easing: 'bounce' },
    { type: 'fade', duration: 1, extra: true },
  ]) {
    assert.throws(() => validateProject(projectWith([pageRecord('page-a', 'A', { transition })])));
  }
});

test('page transition limits never widen the layer effect contract', () => {
  const project = validateProject(
    projectWith([
      pageRecord('page-a', 'A', {
        transition: { type: 'zoom', duration: 5 },
        layers: [layerRecord({ effect: { type: 'fade', duration: 3 } })],
      }),
    ]),
  );
  assert.deepEqual(project.pages[0].layers[0].effect, { type: 'fade', duration: 3 });
  for (const effect of [
    { type: 'push', duration: 1 },
    { type: 'none', duration: 0.05 },
    { type: 'none', duration: 3.01 },
    { type: 'black', duration: 1 },
  ]) {
    assert.throws(() =>
      validateProject(
        projectWith([pageRecord('page-a', 'A', { layers: [layerRecord({ effect })] })]),
      ),
    );
  }
  const service = new CommandService(createProject('图层效果', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: 'P' }).id!;
  const layerId = service.execute({ type: 'layer.add', pageId, kind: 'text' }).id!;
  assert.throws(
    () =>
      service.execute({
        type: 'layer.patch',
        pageId,
        layerId,
        patch: { effect: { type: 'push', duration: 1 } },
      } as unknown as Command),
    /INVALID_COMMAND/,
  );
});

test('advanced backgrounds validate reference and sync with the legacy colour', () => {
  const audio = {
    id: 'aud-1',
    name: 'aud-1.wav',
    kind: 'audio' as const,
    path: 'assets/aud-1.wav',
    mime: 'audio/wav',
    duration: 2,
  };
  assert.throws(
    () =>
      validateProject(
        projectWith([
          pageRecord('page-a', 'A', {
            backgroundStyle: { kind: 'image', assetId: 'missing', fit: 'cover' },
          }),
        ]),
      ),
    /INVALID_BACKGROUND_IMAGE/,
  );
  assert.throws(
    () =>
      validateProject(
        projectWith(
          [
            pageRecord('page-a', 'A', {
              backgroundStyle: { kind: 'image', assetId: 'aud-1', fit: 'cover' },
            }),
          ],
          [imageAsset('img-bg'), audio],
        ),
      ),
    /INVALID_BACKGROUND_IMAGE/,
  );
  const ok = validateProject(
    projectWith([
      pageRecord('page-a', 'A', {
        backgroundStyle: { kind: 'image', assetId: 'img-bg', fit: 'contain', opacity: 0.5 },
      }),
    ]),
  );
  assert.deepEqual(ok.pages[0].backgroundStyle, {
    kind: 'image',
    assetId: 'img-bg',
    fit: 'contain',
    opacity: 0.5,
  });

  const service = new CommandService(createProject('背景', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: 'P' }).id!;
  service.execute({ type: 'asset.add', asset: imageAsset('img-bg') });
  const gradient: PageBackgroundStyle = {
    kind: 'gradient',
    mode: 'linear',
    angle: 45,
    from: '#112233',
    to: '#445566',
  };
  service.execute({
    type: 'page.patch',
    pageId,
    patch: { background: '#101010', backgroundStyle: gradient },
  });
  assert.deepEqual(service.project.pages[0].backgroundStyle, gradient);
  assert.equal(service.project.pages[0].background, '#101010');
  // Solid mirrors the legacy colour so old entry points stay in sync.
  service.execute({
    type: 'page.patch',
    pageId,
    patch: { backgroundStyle: { kind: 'solid', color: '#abcdef' } },
  });
  assert.equal(service.project.pages[0].background, '#abcdef');
  // A patch touching other fields never clears the advanced background.
  service.execute({ type: 'page.patch', pageId, patch: { name: '改名' } });
  assert.deepEqual(service.project.pages[0].backgroundStyle, {
    kind: 'solid',
    color: '#abcdef',
  });
  // An external background write clears the advanced style again.
  service.execute({ type: 'page.patch', pageId, patch: { background: '#010203' } });
  assert.equal(service.project.pages[0].backgroundStyle, null);
  assert.equal(service.project.pages[0].background, '#010203');
  // An explicit null clears only the advanced style.
  service.execute({
    type: 'page.patch',
    pageId,
    patch: { backgroundStyle: { kind: 'solid', color: '#00ff00' } },
  });
  service.execute({ type: 'page.patch', pageId, patch: { backgroundStyle: null } });
  assert.equal(service.project.pages[0].backgroundStyle, null);
  const roundTrip = validateProject(JSON.parse(JSON.stringify(service.project)));
  assert.equal(roundTrip.pages[0].backgroundStyle, null);
  assert.equal(service.project.pages[0].background, '#00ff00');
  // One undo restores the cleared style without touching the legacy colour.
  service.undo();
  assert.deepEqual(service.project.pages[0].backgroundStyle, {
    kind: 'solid',
    color: '#00ff00',
  });
  assert.equal(service.project.pages[0].background, '#00ff00');

  // Invalid references fail atomically without a new history entry or revision.
  const before = service.snapshot();
  const past = service.historyVersions.length;
  assert.throws(
    () =>
      service.execute({
        type: 'page.patch',
        pageId,
        patch: {
          name: '不应生效',
          backgroundStyle: { kind: 'image', assetId: 'missing', fit: 'cover' },
        },
      }),
    /INVALID_BACKGROUND_IMAGE/,
  );
  assert.deepEqual(service.snapshot(), before);
  assert.equal(service.historyVersions.length, past);
});

test('page-end behaviour is optional, ranged 0–30s, and clears back to hold', () => {
  for (const endBehavior of [
    { mode: 'hold' },
    { mode: 'auto-next' },
    { mode: 'auto-next', delay: 0 },
    { mode: 'auto-next', delay: 30 },
  ]) {
    const project = validateProject(projectWith([pageRecord('page-a', 'A', { endBehavior })]));
    assert.deepEqual(project.pages[0].endBehavior, endBehavior);
  }
  for (const endBehavior of [
    { mode: 'auto-next', delay: -0.1 },
    { mode: 'auto-next', delay: 30.1 },
    { mode: 'auto' },
    { mode: 'auto-next', delay: '1' },
  ]) {
    assert.throws(() => validateProject(projectWith([pageRecord('page-a', 'A', { endBehavior })])));
  }
  const service = new CommandService(createProject('页尾', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: 'P' }).id!;
  service.execute({
    type: 'page.patch',
    pageId,
    patch: { endBehavior: { mode: 'auto-next', delay: 1.2 } },
  });
  assert.deepEqual(service.project.pages[0].endBehavior, {
    mode: 'auto-next',
    delay: 1.2,
  });
  service.execute({ type: 'page.patch', pageId, patch: { name: '其它字段' } });
  assert.deepEqual(service.project.pages[0].endBehavior, {
    mode: 'auto-next',
    delay: 1.2,
  });
  service.execute({ type: 'page.patch', pageId, patch: { endBehavior: null } });
  assert.equal('endBehavior' in service.project.pages[0], false);
});

test('pages.patch reuses presentation handling and commits the batch atomically', () => {
  const service = new CommandService(createProject('批量', 1280, 720));
  const a = service.execute({ type: 'page.add', name: 'A' }).id!;
  const b = service.execute({ type: 'page.add', name: 'B' }).id!;
  service.execute({ type: 'asset.add', asset: imageAsset('img-bg') });
  const transition: PageTransition = {
    type: 'fade-black',
    duration: 0.8,
    direction: 'left',
    easing: 'ease-out',
  };
  const before = service.snapshot();
  service.execute({
    type: 'pages.patch',
    pageIds: [a, b],
    patch: {
      transition,
      backgroundStyle: { kind: 'solid', color: '#123456' },
      endBehavior: { mode: 'auto-next', delay: 1 },
    },
  });
  for (const page of service.project.pages) {
    assert.deepEqual(page.transition, transition);
    assert.equal(page.background, '#123456');
    assert.deepEqual(page.backgroundStyle, { kind: 'solid', color: '#123456' });
    assert.deepEqual(page.endBehavior, { mode: 'auto-next', delay: 1 });
  }
  service.undo();
  assert.deepEqual(service.snapshot().pages, before.pages);
  service.redo();
  assert.deepEqual(service.project.pages[0].transition, transition);

  // A missing page id fails before any page is touched.
  const revision = service.project.revision;
  const pages = service.snapshot().pages;
  assert.throws(
    () =>
      service.execute({
        type: 'pages.patch',
        pageIds: [a, 'missing'],
        patch: { transition: { type: 'zoom', duration: 1 } },
      }),
    /页面不存在/,
  );
  assert.equal(service.project.revision, revision);
  assert.deepEqual(service.snapshot().pages, pages);

  // An invalid background asset also fails the whole batch.
  const history = service.historyVersions.length;
  assert.throws(
    () =>
      service.execute({
        type: 'pages.patch',
        pageIds: [a, b],
        patch: { backgroundStyle: { kind: 'image', assetId: 'missing', fit: 'cover' } },
      }),
    /INVALID_BACKGROUND_IMAGE/,
  );
  assert.deepEqual(service.snapshot().pages, pages);
  assert.equal(service.historyVersions.length, history);
});

test('no-op page.patch and pages.patch skip history writes and preserve redo stack', () => {
  const service = new CommandService(createProject('空变更判重', 1280, 720));
  const a = service.execute({ type: 'page.add', name: 'A' }).id!;
  const b = service.execute({ type: 'page.add', name: 'B' }).id!;
  service.execute({
    type: 'pages.patch',
    pageIds: [a, b],
    patch: {
      transition: { type: 'fade-black', duration: 0.8, direction: 'left', easing: 'ease-out' },
      backgroundStyle: { kind: 'solid', color: '#123456' },
    },
  });
  service.execute({ type: 'page.patch', pageId: a, patch: { name: 'A-新名' } });
  service.undo();
  assert.equal(service.canRedo, true);

  const rev = service.project.revision;
  const past = service.historyVersions.length;
  // Identical page.patch with different key order must be a pure no-op.
  service.execute({
    type: 'page.patch',
    pageId: a,
    patch: {
      transition: { easing: 'ease-out', direction: 'left', duration: 0.8, type: 'fade-black' },
      backgroundStyle: { color: '#123456', kind: 'solid' },
    },
  });
  assert.equal(service.project.revision, rev);
  assert.equal(service.historyVersions.length, past);
  assert.equal(service.canRedo, true);

  // Identical pages.patch across both pages must also be a pure no-op.
  service.execute({
    type: 'pages.patch',
    pageIds: [a, b],
    patch: {
      transition: { type: 'fade-black', duration: 0.8, direction: 'left', easing: 'ease-out' },
    },
  });
  assert.equal(service.project.revision, rev);
  assert.equal(service.historyVersions.length, past);
  assert.equal(service.canRedo, true);
});

test('a physically missing page background image blocks export and names page and asset', async () => {
  const base = await mkdtemp(join(tmpdir(), 'page-presentation-export-'));
  try {
    const projectRoot = join(base, 'project');
    const template = join(base, 'template');
    await mkdir(template, { recursive: true });
    await saveProject(
      projectRoot,
      validateProject(
        projectWith([
          pageRecord('page-a', '封面', {
            backgroundStyle: { kind: 'image', assetId: 'img-bg', fit: 'cover' },
          }),
        ]),
      ),
    );
    await mkdir(join(projectRoot, 'assets'), { recursive: true });
    const session = new ProjectSession();
    await session.open(projectRoot);
    const service = new WorkOutputService({
      session,
      appVersion: '9.9.9',
      playerDir: template,
      dialogs: {
        pickExportDirectory: async () => null,
        pickExportFile: async () => null,
      },
      reveal: () => {},
    });
    const report = await service.preview();
    const issue = report.issues.find((item) => item.severity === 'error');
    assert.ok(issue, JSON.stringify(report.issues));
    assert.equal(issue.pageId, 'page-a');
    assert.equal(issue.assetId, 'img-bg');
    assert.match(issue.message, /页面「封面」/);
    assert.match(issue.message, /img-bg\.png/);
    assert.match(issue.message, /缺失/);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
