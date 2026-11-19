import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CommandService,
  createProject,
  validateProject,
  type Asset,
  type Command,
  type Page,
} from '../src/core/project.ts';
import {
  captureClipboard,
  planClipboardPaste,
  type TimelineClipboard,
} from '../src/core/timeline-clipboard.ts';
import { clipSelectionSpan, groupMembers, roundMilliseconds } from '../src/core/timeline-model.ts';

const imageAsset: Asset = {
  id: 'image-1',
  name: '人物',
  kind: 'image',
  path: 'assets/image-1.png',
  mime: 'image/png',
  width: 800,
  height: 600,
};

const audioAsset: Asset = {
  id: 'audio-1',
  name: '配音',
  kind: 'audio',
  path: 'assets/audio-1.mp3',
  mime: 'audio/mpeg',
  duration: 12,
};

function pageService() {
  const service = new CommandService(createProject('时间轴', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: '第一页' }).id!;
  service.execute({ type: 'asset.add', asset: imageAsset });
  service.execute({ type: 'asset.add', asset: audioAsset });
  return { service, pageId };
}

function pageOf(service: CommandService): Page {
  return service.project.pages[0];
}

function layerOf(service: CommandService, id: string) {
  return pageOf(service).layers.find((layer) => layer.id === id)!;
}

function audioOf(service: CommandService, id: string) {
  return pageOf(service).audioClips.find((clip) => clip.id === id)!;
}

function addLayer(
  service: CommandService,
  pageId: string,
  at: number,
  duration: number,
  trackId?: string,
): string {
  return service.execute({
    type: 'layer.add',
    pageId,
    kind: 'text',
    at,
    duration,
    trackId,
  }).id!;
}

function addAudio(
  service: CommandService,
  pageId: string,
  at: number,
  duration: number,
  trackId?: string,
): string {
  return service.execute({
    type: 'audio.add',
    pageId,
    assetId: audioAsset.id,
    at,
    duration,
    trackId,
  }).id!;
}

test('group copy pastes at the playhead, pushes target clips back and undoes in one step', () => {
  const { service, pageId } = pageService();
  const page = pageOf(service);
  const objectTrack = page.objectTracks[1].id;
  const audioTrack = page.audioTracks[1].id;
  const person = service.execute({
    type: 'layer.add',
    pageId,
    kind: 'image',
    assetId: imageAsset.id,
    at: 2,
    duration: 2,
    trackId: objectTrack,
  }).id!;
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: person,
    patch: {
      motion: {
        delay: 0.2,
        duration: 1.5,
        rotation: [{ at: 0, angle: 0 }],
        translate: [{ at: 0.5, x: 10, y: 20 }],
        scale: [],
      },
    },
  });
  const voice = addAudio(service, pageId, 2.4, 1, audioTrack);
  const groupId = service.execute({
    type: 'clips.group',
    pageId,
    clips: [
      { kind: 'layer', id: person },
      { kind: 'audio', id: voice },
    ],
  }).id!;
  assert.equal(layerOf(service, person).groupId, groupId);
  assert.equal(audioOf(service, voice).groupId, groupId);
  // A clip already sitting at the paste point has to make room.
  const pushed = addLayer(service, pageId, 8, 1, objectTrack);
  const clipboard = captureClipboard(pageOf(service), service.project.id, [
    { kind: 'layer', id: person },
    { kind: 'audio', id: voice },
  ])!;
  assert.equal(clipboard.span, 2);
  assert.deepEqual(
    clipboard.entries.map((entry) => [entry.kind, entry.offset, entry.groupKey === groupId]),
    [
      ['layer', 0, true],
      ['audio', 0.4, true],
    ],
  );
  const revision = service.project.revision;
  service.execute({ type: 'clips.paste', pageId, at: 8, clipboard });
  const pasted = pageOf(service);
  assert.equal(service.project.revision, revision + 1, 'one command, one revision');
  const pastedPerson = pasted.layers.find((layer) => layer.id !== person && layer.id !== pushed)!;
  assert.equal(pastedPerson.appearAt, 8);
  assert.equal(pastedPerson.duration, 2);
  const pastedVoice = pasted.audioClips.find((clip) => clip.id !== voice)!;
  assert.equal(pastedVoice.startAt, 8.4);
  assert.equal(pastedVoice.duration, 1);
  // The target clip moved by the 2 s footprint; originals stay where they were.
  assert.equal(layerOf(service, pushed).appearAt, 10);
  assert.equal(layerOf(service, person).appearAt, 2);
  assert.equal(audioOf(service, voice).startAt, 2.4);
  // The copy is an independent group that reuses the source asset.
  assert.ok(pastedPerson.groupId);
  assert.notEqual(pastedPerson.groupId, groupId);
  assert.equal(pastedVoice.groupId, pastedPerson.groupId);
  // Copies share the source asset but keep their own effect/keyframe data.
  assert.equal(pastedPerson.assetId, imageAsset.id);
  assert.deepEqual(pastedPerson.motion, layerOf(service, person).motion);
  assert.equal(audioOf(service, pastedVoice.id).assetId, audioAsset.id);
  assert.deepEqual(
    pastedPerson.motion && pastedPerson.motion.translate.map((key) => [key.at, key.x, key.y]),
    [[0.5, 10, 20]],
  );
  // Editing the copy never touches the original.
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: pastedPerson.id,
    patch: { appearAt: 20, motion: null },
  });
  assert.equal(layerOf(service, person).appearAt, 2);
  assert.ok(layerOf(service, person).motion);
  service.undo();
  assert.equal(layerOf(service, pastedPerson.id).appearAt, 8);
  service.undo();
  const restored = pageOf(service);
  assert.equal(restored.layers.length, 2);
  assert.equal(layerOf(service, pushed).appearAt, 8);
  assert.equal(restored.audioClips.length, 1);
  service.redo();
  assert.equal(layerOf(service, pushed).appearAt, 10);
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(service.project))), service.project);
});

test('pasting over the playhead keeps the cut clip whole and moves it to the paste end', () => {
  const { service, pageId } = pageService();
  const tracks = pageOf(service).objectTracks;
  const target = tracks[0].id;
  const source = addLayer(service, pageId, 0, 2, target);
  const covered = addLayer(service, pageId, 6, 3, target);
  const following = addLayer(service, pageId, 10, 1, target);
  const clipboard = captureClipboard(pageOf(service), service.project.id, [
    { kind: 'layer', id: source },
  ])!;
  service.execute({ type: 'clips.paste', pageId, at: 8, clipboard });
  // The paste footprint is 8-10; the covered clip keeps 3 s and starts at 10,
  // the following clip shifts by the same 4 s so the gap survives.
  assert.equal(layerOf(service, covered).appearAt, 10);
  assert.equal(layerOf(service, covered).duration, 3);
  assert.equal(layerOf(service, following).appearAt, 14);
  const pasted = pageOf(service).layers.find(
    (layer) => layer.id !== covered && layer.id !== following && layer.id !== source,
  )!;
  assert.equal(pasted.appearAt, 8);
  assert.equal(pasted.duration, 2);
});

test('a pushed group drags its members on other tracks and a locked member cancels everything', () => {
  const { service, pageId } = pageService();
  const [top, other] = pageOf(service).objectTracks.map((track) => track.id);
  const memberA = addLayer(service, pageId, 8, 1, top);
  const memberB = addLayer(service, pageId, 8, 1, other);
  service.execute({
    type: 'clips.group',
    pageId,
    clips: [
      { kind: 'layer', id: memberA },
      { kind: 'layer', id: memberB },
    ],
  });
  const source = addLayer(service, pageId, 0, 2, top);
  const clipboard = captureClipboard(pageOf(service), service.project.id, [
    { kind: 'layer', id: source },
  ])!;
  service.execute({ type: 'clips.paste', pageId, at: 8, clipboard });
  assert.equal(layerOf(service, memberA).appearAt, 10);
  assert.equal(layerOf(service, memberB).appearAt, 10, 'the off-track group member follows');

  // Locking that off-track member must cancel the whole paste before writing.
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: other,
    patch: { locked: true },
  });
  const before = JSON.stringify(service.project);
  const revision = service.project.revision;
  assert.throws(
    () => service.execute({ type: 'clips.paste', pageId, at: 9, clipboard }),
    /LOCKED_TRACK：/,
  );
  assert.equal(service.project.revision, revision);
  assert.equal(JSON.stringify(service.project), before);

  // A copy taken from a locked track can still be made and read...
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: other,
    patch: { locked: false },
  });
  const lockedClip = addLayer(service, pageId, 30, 2, other);
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: other,
    patch: { locked: true },
  });
  const lockedClipboard = captureClipboard(pageOf(service), service.project.id, [
    { kind: 'layer', id: lockedClip },
  ])!;
  assert.ok(lockedClipboard);
  // ...but pasting back into it is refused, so locked members stay intact.
  assert.throws(
    () => service.execute({ type: 'clips.paste', pageId, at: 40, clipboard: lockedClipboard }),
    /LOCKED_TRACK：/,
  );
  assert.equal(layerOf(service, lockedClip).appearAt, 30);
});

test('a group push that would overlap an untouched clip cancels the paste', () => {
  const { service, pageId } = pageService();
  const [top, other] = pageOf(service).objectTracks.map((track) => track.id);
  const memberA = addLayer(service, pageId, 8, 1, top);
  const memberB = addLayer(service, pageId, 8, 1, other);
  service.execute({
    type: 'clips.group',
    pageId,
    clips: [
      { kind: 'layer', id: memberA },
      { kind: 'layer', id: memberB },
    ],
  });
  const blocker = addLayer(service, pageId, 10.2, 1, other);
  const source = addLayer(service, pageId, 0, 2, top);
  const clipboard = captureClipboard(pageOf(service), service.project.id, [
    { kind: 'layer', id: source },
  ])!;
  const before = JSON.stringify(service.project);
  assert.throws(
    () => service.execute({ type: 'clips.paste', pageId, at: 8, clipboard }),
    /CLIP_OVERLAP：/,
  );
  assert.equal(JSON.stringify(service.project), before);
  assert.equal(layerOf(service, memberB).appearAt, 8);
  assert.equal(layerOf(service, blocker).appearAt, 10.2);
});

test('paste refuses a foreign project, a foreign page, a vanished track and an empty clipboard', () => {
  const { service, pageId } = pageService();
  const source = addLayer(service, pageId, 2, 2, pageOf(service).objectTracks[2].id);
  const clipboard = captureClipboard(pageOf(service), service.project.id, [
    { kind: 'layer', id: source },
  ])!;
  const foreignProject: TimelineClipboard = { ...clipboard, projectId: 'other-project' };
  assert.throws(
    () => service.execute({ type: 'clips.paste', pageId, at: 0, clipboard: foreignProject }),
    /PROJECT_MISMATCH/,
  );
  const foreignPage: TimelineClipboard = { ...clipboard, pageId: 'other-page' };
  assert.throws(
    () => service.execute({ type: 'clips.paste', pageId, at: 0, clipboard: foreignPage }),
    /PAGE_MISMATCH/,
  );
  // The copied track disappears before the paste.
  service.execute({
    type: 'track.delete',
    pageId,
    group: 'object',
    trackId: pageOf(service).objectTracks[2].id,
  });
  assert.throws(
    () => service.execute({ type: 'clips.paste', pageId, at: 0, clipboard }),
    /INVALID_TRACK/,
  );
  const empty: TimelineClipboard = { ...clipboard, span: 0, entries: [] };
  const plan = planClipboardPaste(pageOf(service), empty, 0);
  assert.deepEqual(plan, { ok: false, reason: 'CLIPBOARD_EMPTY' });
  assert.equal(captureClipboard(pageOf(service), service.project.id, []), null);
});

test('copy keeps the enabled switch and paste copies stay disabled without touching playback order', () => {
  const { service, pageId } = pageService();
  const source = addLayer(service, pageId, 2, 2);
  service.execute({
    type: 'clips.setEnabled',
    pageId,
    clips: [{ kind: 'layer', id: source }],
    enabled: false,
  });
  const clipboard = captureClipboard(pageOf(service), service.project.id, [
    { kind: 'layer', id: source },
  ])!;
  const entry = clipboard.entries[0];
  assert.equal(entry.kind, 'layer');
  assert.equal(entry.kind === 'layer' && entry.layer.enabled, false);
  service.execute({ type: 'clips.paste', pageId, at: 6, clipboard });
  const pasted = pageOf(service).layers.find((layer) => layer.id !== source)!;
  assert.equal(pasted.appearAt, 6);
  assert.equal(pasted.enabled, false);
  service.undo();
  assert.equal(pageOf(service).layers.length, 1);
});

test('group commands refuse half groups and ungroup clears the whole group', () => {
  const { service, pageId } = pageService();
  const a = addLayer(service, pageId, 0, 1);
  const b = addLayer(service, pageId, 1, 1);
  const c = addLayer(service, pageId, 2, 1);
  assert.throws(
    () =>
      service.execute({
        type: 'clips.group',
        pageId,
        clips: [{ kind: 'layer', id: a }],
      } as unknown as Command),
    /INVALID_COMMAND/,
  );
  const groupId = service.execute({
    type: 'clips.group',
    pageId,
    clips: [
      { kind: 'layer', id: a },
      { kind: 'layer', id: b },
      { kind: 'layer', id: c },
    ],
  }).id!;
  assert.deepEqual(
    groupMembers(pageOf(service), groupId).map((member) => member.id),
    [a, b, c],
  );
  assert.throws(
    () =>
      service.execute({
        type: 'clips.group',
        pageId,
        clips: [
          { kind: 'layer', id: a },
          { kind: 'layer', id: b },
        ],
      }),
    /ALREADY_GROUPED/,
  );
  assert.throws(
    () =>
      service.execute({
        type: 'clips.ungroup',
        pageId,
        clips: [
          { kind: 'layer', id: c },
          { kind: 'layer', id: c },
        ],
      }),
    /DUPLICATE_CLIP/,
  );
  // Ungrouping one member clears the whole group, including members not passed.
  service.execute({
    type: 'clips.ungroup',
    pageId,
    clips: [{ kind: 'layer', id: a }],
  });
  assert.deepEqual(
    pageOf(service).layers.map((layer) => layer.groupId),
    [null, null, null],
  );
  assert.throws(
    () =>
      service.execute({
        type: 'clips.ungroup',
        pageId,
        clips: [{ kind: 'layer', id: a }],
      }),
    /NOT_GROUPED/,
  );
  // Deleting members normalises a one-member group on reopen.
  const groupId2 = service.execute({
    type: 'clips.group',
    pageId,
    clips: [
      { kind: 'layer', id: a },
      { kind: 'layer', id: b },
    ],
  }).id!;
  service.execute({
    type: 'clips.delete',
    pageId,
    clips: [{ kind: 'layer', id: b }],
  });
  assert.equal(layerOf(service, a).groupId, null);
  assert.notEqual(groupId2, '');
  const reopened = validateProject(JSON.parse(JSON.stringify(service.project)));
  assert.equal(reopened.pages[0].layers.find((layer) => layer.id === a)!.groupId, null);
});

test('batch delete refuses a locked selection as a whole and undoes in one step', () => {
  const { service, pageId } = pageService();
  const tracks = pageOf(service).objectTracks;
  const first = addLayer(service, pageId, 0, 1, tracks[0].id);
  const second = addLayer(service, pageId, 0, 1, tracks[1].id);
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: tracks[0].id,
    patch: { locked: true },
  });
  assert.throws(
    () =>
      service.execute({
        type: 'clips.delete',
        pageId,
        clips: [
          { kind: 'layer', id: first },
          { kind: 'layer', id: second },
        ],
      }),
    /LOCKED_TRACK：/,
  );
  assert.equal(pageOf(service).layers.length, 2);
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: tracks[0].id,
    patch: { locked: false },
  });
  service.execute({
    type: 'clips.delete',
    pageId,
    clips: [
      { kind: 'layer', id: first },
      { kind: 'layer', id: second },
    ],
  });
  assert.equal(pageOf(service).layers.length, 0);
  service.undo();
  assert.equal(pageOf(service).layers.length, 2);
});

test('batch move keeps a group in sync, validates locks and overlaps and undoes once', () => {
  const { service, pageId } = pageService();
  const tracks = pageOf(service).objectTracks;
  const audioTrack = pageOf(service).audioTracks[0].id;
  const person = addLayer(service, pageId, 2, 2, tracks[0].id);
  const voice = addAudio(service, pageId, 2.4, 1, audioTrack);
  const groupId = service.execute({
    type: 'clips.group',
    pageId,
    clips: [
      { kind: 'layer', id: person },
      { kind: 'audio', id: voice },
    ],
  }).id!;
  // Partial group move and inconsistent deltas are refused.
  assert.throws(
    () =>
      service.execute({
        type: 'clips.move',
        pageId,
        moves: [{ clip: { kind: 'layer', id: person }, start: 5 }],
      }),
    /GROUP_MOVE/,
  );
  assert.throws(
    () =>
      service.execute({
        type: 'clips.move',
        pageId,
        moves: [
          { clip: { kind: 'layer', id: person }, start: 5 },
          { clip: { kind: 'audio', id: voice }, start: 5.5 },
        ],
      }),
    /GROUP_MOVE/,
  );
  // A locked member refuses the whole move with the track name.
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: tracks[0].id,
    patch: { locked: true },
  });
  assert.throws(
    () =>
      service.execute({
        type: 'clips.move',
        pageId,
        moves: [
          { clip: { kind: 'layer', id: person }, start: 5 },
          { clip: { kind: 'audio', id: voice }, start: 5.4 },
        ],
      }),
    /LOCKED_TRACK：/,
  );
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: tracks[0].id,
    patch: { locked: false },
  });
  // Overlap with an untouched clip refuses before anything changes.
  const blocker = addLayer(service, pageId, 9, 1, tracks[0].id);
  assert.throws(
    () =>
      service.execute({
        type: 'clips.move',
        pageId,
        moves: [
          { clip: { kind: 'layer', id: person }, start: 8 },
          { clip: { kind: 'audio', id: voice }, start: 8.4 },
        ],
      }),
    /CLIP_OVERLAP：/,
  );
  assert.equal(layerOf(service, person).appearAt, 2);
  // A valid group move is one undo step for both clips.
  service.execute({
    type: 'clips.move',
    pageId,
    moves: [
      { clip: { kind: 'layer', id: person }, start: 5 },
      { clip: { kind: 'audio', id: voice }, start: 5.4 },
    ],
  });
  assert.equal(layerOf(service, person).appearAt, 5);
  assert.equal(audioOf(service, voice).startAt, 5.4);
  assert.equal(layerOf(service, person).groupId, groupId);
  service.undo();
  assert.equal(layerOf(service, person).appearAt, 2);
  assert.equal(audioOf(service, voice).startAt, 2.4);
  assert.equal(layerOf(service, blocker).appearAt, 9);
});

test('batch move crosses tracks and keeps layer order aligned with the new track', () => {
  const { service, pageId } = pageService();
  const tracks = pageOf(service).objectTracks.map((track) => track.id);
  const clip = addLayer(service, pageId, 1, 1, tracks[0]);
  const below = addLayer(service, pageId, 1, 1, tracks[2]);
  assert.deepEqual(
    pageOf(service).layers.map((layer) => layer.id),
    [below, clip],
  );
  service.execute({
    type: 'clips.move',
    pageId,
    moves: [{ clip: { kind: 'layer', id: clip }, start: 6, trackId: tracks[2] }],
  });
  assert.equal(layerOf(service, clip).trackId, tracks[2]);
  assert.equal(layerOf(service, clip).appearAt, 6);
  // Both clips now sit on the same bottom track; stable order is kept.
  assert.deepEqual(
    pageOf(service).layers.map((layer) => layer.id),
    [below, clip],
  );
  service.undo();
  assert.equal(layerOf(service, clip).trackId, tracks[0]);
  assert.equal(layerOf(service, clip).appearAt, 1);
});

for (const kind of ['layer', 'audio'] as const) {
  test(`batch ${kind} moves validate destination occupancy atomically`, () => {
    const { service, pageId } = pageService();
    const page = pageOf(service);
    const [first, second, third] = kind === 'layer' ? page.objectTracks : page.audioTracks;
    const add = kind === 'layer' ? addLayer : addAudio;
    const left = { kind, id: add(service, pageId, 0, 2, first.id) };
    const right = { kind, id: add(service, pageId, 0, 2, second.id) };
    add(service, pageId, 6, 2, third.id);
    service.execute({ type: 'clips.group', pageId, clips: [left, right] });
    service.execute({ type: 'page.patch', pageId, patch: { name: 'redo marker' } });
    service.undo();
    const before = service.snapshot();
    function move(leftTrack: string, rightTrack: string, start: number) {
      return service.execute({
        type: 'clips.move',
        pageId,
        moves: [
          { clip: left, trackId: leftTrack, start },
          { clip: right, trackId: rightTrack, start },
        ],
      });
    }
    assert.throws(() => move(second.id, third.id, 6), /CLIP_OVERLAP/);
    assert.throws(() => move(third.id, third.id, 4), /CLIP_OVERLAP/);
    assert.deepEqual(service.snapshot(), before);
    assert.equal(service.canRedo, true);
    move(second.id, first.id, 0);
    move(second.id, third.id, 4);
    const reopened = validateProject(JSON.parse(JSON.stringify(service.project))).pages[0];
    const clips = kind === 'layer' ? reopened.layers : reopened.audioClips;
    assert.equal(clips.find((clip) => clip.id === right.id)?.trackId, third.id);
  });
}

test('clip selection span includes gaps and rounding helpers agree on milliseconds', () => {
  const { service, pageId } = pageService();
  const a = addLayer(service, pageId, 2, 1);
  const b = addLayer(service, pageId, 5, 2);
  assert.deepEqual(
    clipSelectionSpan(pageOf(service), [
      { kind: 'layer', id: a },
      { kind: 'layer', id: b },
    ]),
    { start: 2, end: 7, span: 5 },
  );
  assert.equal(clipSelectionSpan(pageOf(service), [{ kind: 'layer', id: 'missing' }]), null);
  assert.equal(roundMilliseconds(2.3754), 2.375);
  assert.equal(roundMilliseconds(2.3755), 2.376);
});
test('cut keeps the clipboard usable after the originals are removed', () => {
  const { service, pageId } = pageService();
  const track = pageOf(service).objectTracks[0].id;
  const original = addLayer(service, pageId, 2, 2, track);
  const clipboard = captureClipboard(pageOf(service), service.project.id, [
    { kind: 'layer', id: original },
  ])!;
  service.execute({ type: 'clips.delete', pageId, clips: [{ kind: 'layer', id: original }] });
  assert.equal(pageOf(service).layers.length, 0);
  // The cut removed the original but the clipboard payload still pastes.
  service.execute({ type: 'clips.paste', pageId, at: 6, clipboard });
  const pasted = pageOf(service).layers[0];
  assert.notEqual(pasted.id, original);
  assert.equal(pasted.appearAt, 6);
  assert.equal(pasted.duration, 2);
  service.undo();
  assert.equal(pageOf(service).layers.length, 0);
  service.undo();
  assert.equal(pageOf(service).layers[0].id, original);
});

test('a paste applies the largest required displacement to every target track', () => {
  const { service, pageId } = pageService();
  const [top, other] = pageOf(service).objectTracks.map((track) => track.id);
  const sourceTop = addLayer(service, pageId, 0, 2, top);
  const sourceOther = addLayer(service, pageId, 0, 2, other);
  // One target clip contains the playhead and needs 4 s; the other would only
  // need 2 s on its own, but both use the shared maximum so they stay in sync.
  const covered = addLayer(service, pageId, 6, 3, top);
  const following = addLayer(service, pageId, 8, 1, other);
  const clipboard = captureClipboard(pageOf(service), service.project.id, [
    { kind: 'layer', id: sourceTop },
    { kind: 'layer', id: sourceOther },
  ])!;
  service.execute({ type: 'clips.paste', pageId, at: 8, clipboard });
  assert.equal(layerOf(service, covered).appearAt, 10);
  assert.equal(layerOf(service, following).appearAt, 12);
  const pasted = pageOf(service).layers.filter(
    (layer) => ![sourceTop, sourceOther, covered, following].includes(layer.id),
  );
  assert.deepEqual(pasted.map((layer) => layer.appearAt).sort(), [8, 8]);
});

test('the playback switch still works on a locked track while structural edits are refused', () => {
  const { service, pageId } = pageService();
  const track = pageOf(service).objectTracks[0].id;
  const clip = addLayer(service, pageId, 0, 2, track);
  service.execute({
    type: 'track.patch',
    pageId,
    group: 'object',
    trackId: track,
    patch: { locked: true },
  });
  service.execute({
    type: 'layer.patch',
    pageId,
    layerId: clip,
    patch: { enabled: false },
  });
  assert.equal(layerOf(service, clip).enabled, false);
  service.execute({
    type: 'clips.setEnabled',
    pageId,
    clips: [{ kind: 'layer', id: clip }],
    enabled: true,
  });
  assert.equal(layerOf(service, clip).enabled, true);
  assert.throws(
    () =>
      service.execute({
        type: 'clips.move',
        pageId,
        moves: [{ clip: { kind: 'layer', id: clip }, start: 3 }],
      }),
    /LOCKED_TRACK：/,
  );
  assert.equal(layerOf(service, clip).appearAt, 0);
});
