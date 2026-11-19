import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CommandService,
  createProject,
  PAGE_TIME_LIMIT,
  validateProject,
  type Command,
} from '../src/core/project.ts';
import { pageExtent } from '../src/core/timeline-model.ts';
import { pagePlaybackDuration } from '../src/core/timeline.ts';

function pageService() {
  const service = new CommandService(createProject('页面最短时长', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  return { service, pageId };
}

test('a page minimum duration becomes the timeline extent and preview completion', () => {
  const { service, pageId } = pageService();
  const layerId = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 0,
    duration: 5,
  }).id!;
  const page = () => service.project.pages[0];
  assert.equal(pageExtent(page()), 5);
  assert.equal(pagePlaybackDuration(service.project, page()), 5);

  service.execute({ type: 'page.patch', pageId, patch: { minimumDuration: 20 } });
  assert.equal(page().minimumDuration, 20);
  assert.equal(pageExtent(page()), 20);
  assert.equal(pagePlaybackDuration(service.project, page()), 20);

  // The floor never trims real content; a later clip still extends the page.
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId,
    patch: { appearAt: 18, duration: 10 },
  });
  assert.equal(pageExtent(page()), 28);
  assert.equal(pagePlaybackDuration(service.project, page()), 28);
});

test('page minimum duration survives save/reopen and undo/redo', () => {
  const { service, pageId } = pageService();
  service.execute({ type: 'layer.add', pageId, kind: 'text', at: 0, duration: 5 });
  service.execute({ type: 'page.patch', pageId, patch: { minimumDuration: 20.3754 } });
  // Page-local seconds are stored on the millisecond authoring grid.
  assert.equal(service.project.pages[0].minimumDuration, 20.375);

  const saved = service.snapshot();
  const reopened = validateProject(JSON.parse(JSON.stringify(saved)));
  assert.equal(reopened.pages[0].minimumDuration, 20.375);
  assert.equal(pageExtent(reopened.pages[0]), 20.375);
  assert.equal(pagePlaybackDuration(reopened, reopened.pages[0]), 20.375);

  service.undo();
  assert.equal(service.project.pages[0].minimumDuration, undefined);
  assert.equal(pageExtent(service.project.pages[0]), 5);
  assert.equal(pagePlaybackDuration(service.project, service.project.pages[0]), 5);

  service.redo();
  assert.equal(service.project.pages[0].minimumDuration, 20.375);
  assert.equal(pageExtent(service.project.pages[0]), 20.375);
  assert.equal(pagePlaybackDuration(service.project, service.project.pages[0]), 20.375);
});

test('pages without a minimum duration keep the legacy extent and completion', () => {
  const { service, pageId } = pageService();
  service.execute({ type: 'layer.add', pageId, kind: 'text', at: 0, duration: 5 });
  const reopened = validateProject(JSON.parse(JSON.stringify(service.project)));
  const page = reopened.pages[0];
  assert.equal(Object.hasOwn(page, 'minimumDuration'), false);
  assert.equal(pageExtent(page), 5);
  assert.equal(pageExtent(page, 6), 6);
  assert.equal(pagePlaybackDuration(reopened, page), 5);
});

test('page.patch rejects invalid minimum durations without changing history', () => {
  const { service, pageId } = pageService();
  const before = service.snapshot();
  const revision = service.project.revision;
  for (const minimumDuration of [0, -1, PAGE_TIME_LIMIT + 1, Number.NaN, Infinity, '20']) {
    assert.throws(
      () =>
        service.execute({
          type: 'page.patch',
          pageId,
          patch: { minimumDuration },
        } as unknown as Command),
      /INVALID_COMMAND/,
    );
  }
  assert.deepEqual(service.snapshot(), before);
  assert.equal(service.project.revision, revision);
  assert.equal(service.canUndo, true, 'only page.add is in history');
  service.undo();
  assert.equal(service.project.pages.length, 0);
});
