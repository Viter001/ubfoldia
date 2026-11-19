import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CommandService,
  createProject,
  validateProject,
  type Asset,
  type Command,
  type Project,
} from '../src/core/project.ts';

const audioAsset: Asset = {
  id: 'audio-1',
  name: '配音',
  kind: 'audio',
  path: 'assets/audio-1.mp3',
  mime: 'audio/mpeg',
  duration: 12,
};

function pageService() {
  const service = new CommandService(createProject('轨道换序', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  service.execute({ type: 'asset.add', asset: audioAsset });
  return { service, pageId };
}

function reopen(project: Project): Project {
  return validateProject(JSON.parse(JSON.stringify(project)));
}

function legacyProject() {
  return {
    schemaVersion: 1,
    id: 'legacy-project',
    name: '旧工程',
    revision: 0,
    width: 1280,
    height: 720,
    startPageId: 'page-1',
    pages: [
      {
        id: 'page-1',
        name: '第一页',
        position: { x: 0, y: 0 },
        layers: [],
        exits: [],
        music: { assetId: 'audio-1', volume: 0.6 },
        voice: { assetId: 'audio-1', volume: 0.3 },
        transition: { type: 'none', duration: 0.5 },
        background: '#faf8f2',
      },
    ],
    assets: [audioAsset],
  };
}

test('object track reorder updates draw order and preserves track and clip state', () => {
  const { service, pageId } = pageService();
  const ids = service.project.pages[0].objectTracks.map((track) => track.id);
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: ids[0],
    patch: { name: '前景' },
  });
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: ids[1],
    patch: { name: '人物', visible: false },
  });
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: ids[2],
    patch: { name: '背景' },
  });
  const layerA = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 0,
    duration: 2,
    trackId: ids[0],
  }).id!;
  const layerB = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 1,
    duration: 2,
    trackId: ids[1],
  }).id!;
  const layerC = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at: 2,
    duration: 2,
    trackId: ids[2],
  }).id!;
  const beforeLayers = new Map(
    service.project.pages[0].layers.map((layer) => [layer.id, structuredClone(layer)]),
  );
  // Lock the bottom track after placing its clip so the reorder crosses it.
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: ids[2],
    patch: { locked: true },
  });
  const beforeTracks = structuredClone(service.project.pages[0].objectTracks);
  // Bottom-to-top draw order: the back-most track's clips come first.
  assert.deepEqual(
    service.project.pages[0].layers.map((layer) => layer.id),
    [layerC, layerB, layerA],
  );

  // The moved track may pass the locked 背景 track; only the moved track must
  // be unlocked.
  service.execute({ type: 'track.reorder', pageId, group: 'object', trackId: ids[0], toIndex: 2 });
  let page = service.project.pages[0];
  assert.deepEqual(
    page.objectTracks.map((track) => track.id),
    [ids[1], ids[2], ids[0]],
  );
  assert.deepEqual(page.objectTracks, [beforeTracks[1], beforeTracks[2], beforeTracks[0]]);
  assert.deepEqual(
    page.layers.map((layer) => layer.id),
    [layerA, layerC, layerB],
  );
  for (const layer of page.layers) assert.deepEqual(layer, beforeLayers.get(layer.id));

  service.undo();
  page = service.project.pages[0];
  assert.deepEqual(
    page.objectTracks.map((track) => track.id),
    [ids[0], ids[1], ids[2]],
  );
  assert.deepEqual(
    page.layers.map((layer) => layer.id),
    [layerC, layerB, layerA],
  );
  service.redo();
  page = service.project.pages[0];
  assert.deepEqual(
    page.objectTracks.map((track) => track.id),
    [ids[1], ids[2], ids[0]],
  );
  assert.deepEqual(
    page.layers.map((layer) => layer.id),
    [layerA, layerC, layerB],
  );
  assert.deepEqual(reopen(service.project), service.project);
});

test('audio track reorder keeps clip assignment, volume, loop, mute and lock with the track', () => {
  const { service, pageId } = pageService();
  const ids = service.project.pages[0].audioTracks.map((track) => track.id);
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId: ids[0],
    patch: { name: '环境声', muted: true },
  });
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId: ids[1],
    patch: { name: '配音' },
  });
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId: ids[2],
    patch: { name: '音乐' },
  });
  const clipA = service.execute({
    type: 'audio.add',
    pageId,
    assetId: audioAsset.id,
    at: 0,
    duration: 2,
    volume: 0.2,
    loop: true,
    trackId: ids[0],
  }).id!;
  const clipB = service.execute({
    type: 'audio.add',
    pageId,
    assetId: audioAsset.id,
    at: 3,
    duration: 2,
    volume: 0.5,
    trackId: ids[1],
  }).id!;
  const clipC = service.execute({
    type: 'audio.add',
    pageId,
    assetId: audioAsset.id,
    at: 6,
    duration: 2,
    volume: 0.9,
    trackId: ids[2],
  }).id!;
  const beforeClips = new Map(
    service.project.pages[0].audioClips.map((clip) => [clip.id, structuredClone(clip)]),
  );
  // Lock the middle track after placing its clip so the reorder crosses it.
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'audio',
    trackId: ids[1],
    patch: { locked: true },
  });
  const beforeTracks = structuredClone(service.project.pages[0].audioTracks);

  // Move the bottom track to the top; crossing the locked middle track is
  // allowed because only the moved track itself must be unlocked.
  service.execute({ type: 'track.reorder', pageId, group: 'audio', trackId: ids[2], toIndex: 0 });
  let page = service.project.pages[0];
  assert.deepEqual(
    page.audioTracks.map((track) => track.id),
    [ids[2], ids[0], ids[1]],
  );
  assert.deepEqual(page.audioTracks, [beforeTracks[2], beforeTracks[0], beforeTracks[1]]);
  assert.deepEqual(
    page.audioClips.map((clip) => clip.id),
    [clipA, clipB, clipC],
  );
  for (const clip of page.audioClips) assert.deepEqual(clip, beforeClips.get(clip.id));

  service.undo();
  page = service.project.pages[0];
  assert.deepEqual(
    page.audioTracks.map((track) => track.id),
    [ids[0], ids[1], ids[2]],
  );
  for (const clip of page.audioClips) assert.deepEqual(clip, beforeClips.get(clip.id));
  service.redo();
  page = service.project.pages[0];
  assert.deepEqual(
    page.audioTracks.map((track) => track.id),
    [ids[2], ids[0], ids[1]],
  );
  assert.equal(page.audioTracks[0].name, '音乐');
  assert.equal(page.audioTracks[1].muted, true);
  assert.equal(page.audioTracks[2].name, '配音');
  assert.equal(page.audioTracks[2].locked, true);
  assert.deepEqual(reopen(service.project), service.project);
});

test('legacy music/voice cues keep their track role across an audio reorder and reopen', () => {
  const seed = validateProject(legacyProject());
  const pageId = seed.pages[0].id;
  const service = new CommandService(seed);
  const [musicTrack, voiceTrack] = service.project.pages[0].audioTracks;
  const cueOf = (kind: 'music' | 'voice') =>
    service.project.pages[0].audioClips.find((clip) => clip.legacyCue === kind)!;
  assert.equal(cueOf('music').trackId, musicTrack.id);
  assert.equal(cueOf('voice').trackId, voiceTrack.id);
  assert.equal(cueOf('music').volume, 0.6);
  assert.equal(cueOf('voice').volume, 0.3);

  service.execute({
    type: 'track.reorder',
    pageId,
    group: 'audio',
    trackId: voiceTrack.id,
    toIndex: 0,
  });
  assert.deepEqual(
    service.project.pages[0].audioTracks.slice(0, 2).map((track) => track.id),
    [voiceTrack.id, musicTrack.id],
  );
  assert.equal(cueOf('music').trackId, musicTrack.id);
  assert.equal(cueOf('voice').trackId, voiceTrack.id);
  assert.equal(cueOf('music').volume, 0.6);
  assert.equal(cueOf('voice').volume, 0.3);
  const reopened = reopen(service.project);
  assert.deepEqual(reopened, service.project);

  // Re-setting a legacy cue must land on the track that held it before the
  // reorder, not on whichever track now happens to occupy the old index.
  service.execute({
    type: 'page.patch',
    pageId,
    patch: { music: { assetId: audioAsset.id, volume: 0.4, startAt: 20 } },
  });
  const musicCues = service.project.pages[0].audioClips.filter(
    (clip) => clip.legacyCue === 'music',
  );
  assert.equal(musicCues.length, 1);
  assert.equal(musicCues[0].trackId, musicTrack.id);
  assert.equal(musicCues[0].startAt, 20);
  assert.equal(musicCues[0].volume, 0.4);
  assert.equal(cueOf('voice').trackId, voiceTrack.id);
});

test('reorder validation refuses locked sources and invalid indexes without changing history', () => {
  const { service, pageId } = pageService();
  const ids = service.project.pages[0].objectTracks.map((track) => track.id);
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: ids[0],
    patch: { locked: true },
  });
  const before = service.snapshot();
  const revision = service.project.revision;
  const canUndo = service.canUndo;
  for (const payload of [
    { type: 'track.reorder', pageId, group: 'object', trackId: ids[0], toIndex: 2 },
    { type: 'track.reorder', pageId, group: 'object', trackId: ids[1], toIndex: 3 },
    { type: 'track.reorder', pageId, group: 'object', trackId: ids[1], toIndex: -1 },
    { type: 'track.reorder', pageId, group: 'object', trackId: ids[1], toIndex: 1.5 },
    { type: 'track.reorder', pageId, group: 'object', trackId: ids[1], toIndex: '0' },
    { type: 'track.reorder', pageId, group: 'object', trackId: 'missing-track', toIndex: 0 },
    { type: 'track.reorder', pageId, group: 'audio', trackId: ids[0], toIndex: 0 },
    { type: 'track.reorder', pageId, group: 'object', trackId: ids[1], toIndex: 0, extra: true },
  ]) {
    assert.throws(
      () => service.execute(payload as unknown as Command),
      /LOCKED_TRACK|INVALID_TRACK_INDEX|INVALID_COMMAND|INVALID_TRACK/,
    );
    assert.deepEqual(service.snapshot(), before);
    assert.equal(service.project.revision, revision);
    assert.equal(service.canUndo, canUndo);
  }
});
