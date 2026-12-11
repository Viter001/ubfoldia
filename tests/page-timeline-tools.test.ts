import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandService, createProject, type Asset } from '../src/core/project.ts';
import { PageTimeline } from '../src/ui/PageTimeline.tsx';
import { computeClipGesturePreview, type Gesture } from '../src/ui/timeline-gestures.ts';
import { PAGE_TOOL_IDS, isPageTool } from '../src/ui/page-tools.ts';
import {
  forwardSelection,
  groupShiftLimits,
  planRazorSplit,
  planSlipCommit,
  slipBounds,
  slipOffsetAt,
} from '../src/ui/page-timeline-tools.ts';

const audioAsset: Asset = {
  id: 'asset-forest',
  name: '森林.mp3',
  kind: 'audio',
  path: 'assets/asset-forest.mp3',
  mime: 'audio/mpeg',
  duration: 8,
};

function noop() {}

function setup() {
  const service = new CommandService(createProject('时间线工具', 1280, 720));
  const pageId = service.execute({ type: 'page.add', name: 'P1' }).id!;
  service.execute({ type: 'asset.add', asset: audioAsset });
  const page = service.project.pages[0];
  return {
    service,
    pageId,
    objectTracks: page.objectTracks.map((track) => track.id),
    audioTracks: page.audioTracks.map((track) => track.id),
  };
}

function addLayer(
  service: CommandService,
  pageId: string,
  at: number,
  duration: number,
  trackId: string,
) {
  return service.execute({ type: 'layer.add', pageId, kind: 'text', at, duration, trackId }).id!;
}

function addAudio(
  service: CommandService,
  pageId: string,
  at: number,
  duration: number,
  trackId: string,
  loop = false,
) {
  return service.execute({
    type: 'audio.add',
    pageId,
    assetId: audioAsset.id,
    at,
    duration,
    trackId,
    loop,
  }).id!;
}

function lockTrack(
  service: CommandService,
  pageId: string,
  group: 'object' | 'audio',
  trackId: string,
) {
  service.execute({ type: 'track.patch', pageId, group, trackId, patch: { locked: true } });
}

function keysOf(result: { refs: { kind: string; id: string }[] }) {
  return result.refs.map((ref) => ref.kind + ':' + ref.id).sort();
}

test('forward selection starts at the clicked second and leaves an exactly ending clip out', () => {
  const { service, pageId, objectTracks } = setup();
  const ending = addLayer(service, pageId, 0, 1, objectTracks[0]);
  const starting = addLayer(service, pageId, 1, 2, objectTracks[0]);
  const crossing = addLayer(service, pageId, 0, 3, objectTracks[1]);
  const later = addLayer(service, pageId, 3, 1, objectTracks[1]);
  const page = service.project.pages[0];

  const atOne = forwardSelection(page, { at: 1, duration: 10 });
  assert.deepEqual(
    keysOf(atOne),
    ['layer:' + starting, 'layer:' + crossing, 'layer:' + later].sort(),
  );
  assert.ok(!atOne.refs.some((ref) => ref.id === ending), 'a clip ending at the click is excluded');

  const atThree = forwardSelection(page, { at: 3, duration: 10 });
  assert.deepEqual(keysOf(atThree), ['layer:' + later], 'clips ending at 3 are excluded');
});

test('current-track selection only seeds from the pointer track, then expands whole groups', () => {
  const { service, pageId, objectTracks, audioTracks } = setup();
  const early = addLayer(service, pageId, 0, 1, objectTracks[1]);
  const clicked = addLayer(service, pageId, 2, 1, objectTracks[0]);
  const audioMember = addAudio(service, pageId, 1, 4, audioTracks[0]);
  service.execute({
    type: 'clips.group',
    pageId,
    clips: [
      { kind: 'layer', id: early },
      { kind: 'layer', id: clicked },
      { kind: 'audio', id: audioMember },
    ],
  });
  const after = addLayer(service, pageId, 5, 1, objectTracks[0]);
  const offTrack = addLayer(service, pageId, 5, 1, objectTracks[1]);
  const offAudio = addAudio(service, pageId, 5, 1, audioTracks[1]);
  const page = service.project.pages[0];

  const currentTrack = forwardSelection(page, {
    at: 1.5,
    duration: 10,
    track: { id: objectTracks[0], kind: 'layer' },
  });
  assert.deepEqual(
    keysOf(currentTrack),
    ['layer:' + early, 'layer:' + clicked, 'audio:' + audioMember, 'layer:' + after].sort(),
    'group members cross time and track; other tracks stay filtered out',
  );
  assert.ok(!currentTrack.refs.some((ref) => ref.id === offTrack));
  assert.ok(!currentTrack.refs.some((ref) => ref.id === offAudio));

  const allTracks = forwardSelection(page, { at: 1.5, duration: 10 });
  assert.deepEqual(
    keysOf(allTracks),
    [
      'layer:' + early,
      'layer:' + clicked,
      'audio:' + audioMember,
      'layer:' + after,
      'layer:' + offTrack,
      'audio:' + offAudio,
    ].sort(),
  );
});

test('current-track selection distinguishes audio and object tracks with the same id', () => {
  const { service, pageId, objectTracks, audioTracks } = setup();
  addLayer(service, pageId, 2, 1, objectTracks[0]);
  const sound = addAudio(service, pageId, 2, 1, audioTracks[0]);
  const page = structuredClone(service.project.pages[0]);
  page.audioTracks[0].id = objectTracks[0];
  page.audioClips[0].trackId = objectTracks[0];

  assert.deepEqual(
    keysOf(
      forwardSelection(page, {
        at: 2,
        duration: 10,
        track: { id: objectTracks[0], kind: 'audio' },
      }),
    ),
    ['audio:' + sound],
  );
});

test('a group with a locked member is dropped whole while unlocked clips survive', () => {
  const { service, pageId, objectTracks, audioTracks } = setup();
  const first = addLayer(service, pageId, 2, 1, objectTracks[0]);
  // The locked member ends before the click: the whole group must still stay out.
  const blocked = addLayer(service, pageId, 0, 1, objectTracks[1]);
  const groupId = service.execute({
    type: 'clips.group',
    pageId,
    clips: [
      { kind: 'layer', id: first },
      { kind: 'layer', id: blocked },
    ],
  }).id!;
  const survivor = addLayer(service, pageId, 2, 1, objectTracks[2]);
  const lockedAudio = addAudio(service, pageId, 2, 1, audioTracks[0]);
  lockTrack(service, pageId, 'object', objectTracks[1]);
  lockTrack(service, pageId, 'audio', audioTracks[0]);
  const page = service.project.pages[0];

  const result = forwardSelection(page, { at: 1, duration: 10 });
  assert.deepEqual(keysOf(result), ['layer:' + survivor]);
  assert.deepEqual(result.blockedGroups, [groupId]);
});

test('group shift limits clamp every moving clip against its stationary neighbours', () => {
  const { service, pageId, objectTracks } = setup();
  const movingA = addLayer(service, pageId, 2, 2, objectTracks[0]);
  const movingB = addLayer(service, pageId, 2, 1, objectTracks[1]);
  addLayer(service, pageId, 6, 1, objectTracks[0]);
  addLayer(service, pageId, 0, 1, objectTracks[1]);
  const page = service.project.pages[0];

  const limits = groupShiftLimits(
    page,
    [
      { kind: 'layer', id: movingA },
      { kind: 'layer', id: movingB },
    ],
    10,
  );
  assert.equal(limits.min, -1, 'track B is stopped by the clip ending at 1s');
  assert.equal(limits.max, 2, 'track A is stopped by the clip starting at 6s');
});

function gestureFor(trackId: string, id: string, overrides: Partial<Gesture> = {}): Gesture {
  return {
    refs: [{ kind: 'layer', id }],
    kind: 'layer',
    id,
    mode: 'move',
    startX: 0,
    startY: 0,
    pps: 100,
    originalStart: 2,
    originalEnd: 4,
    originalTrackId: trackId,
    offset: 0,
    loop: false,
    assetDuration: 0,
    openEnded: false,
    moved: true,
    preview: { kind: 'layer', id, trackId, start: 2, end: 4 },
    ...overrides,
  };
}

test('the forward-group preview shift lands as one legal clips.move undo step', () => {
  const { service, pageId, objectTracks, audioTracks } = setup();
  const first = addLayer(service, pageId, 2, 2, objectTracks[0]);
  const partner = addLayer(service, pageId, 4, 2, objectTracks[0]);
  const audioMember = addAudio(service, pageId, 2, 1, audioTracks[0]);
  service.execute({
    type: 'clips.group',
    pageId,
    clips: [
      { kind: 'layer', id: first },
      { kind: 'audio', id: audioMember },
    ],
  });
  addLayer(service, pageId, 8, 1, objectTracks[0]);
  addAudio(service, pageId, 0, 1, audioTracks[0]);
  let page = service.project.pages[0];
  const refs = [
    { kind: 'layer' as const, id: first },
    { kind: 'layer' as const, id: partner },
    { kind: 'audio' as const, id: audioMember },
  ];

  const preview = computeClipGesturePreview({
    page,
    duration: 10,
    time: 2,
    snapEnabled: false,
    cssPx: 100,
    gesture: gestureFor(objectTracks[0], first, { refs, movingRefs: refs, lockTrack: true }),
    clientX: 150,
    hoveredTrackId: null,
  });
  assert.ok(preview);
  assert.equal(preview!.preview.start, 3.5);

  const shift = preview!.preview.start - 2;
  const moves = refs.map((ref) => {
    const clip =
      ref.kind === 'layer'
        ? page.layers.find((item) => item.id === ref.id)!
        : page.audioClips.find((item) => item.id === ref.id)!;
    const start =
      ref.kind === 'layer'
        ? (clip as { appearAt: number }).appearAt
        : (clip as { startAt: number }).startAt;
    return { clip: ref, start: start + shift };
  });
  service.execute({ type: 'clips.move', pageId, moves });
  page = service.project.pages[0];
  assert.equal(page.layers.find((item) => item.id === first)!.appearAt, 3.5);
  assert.equal(page.layers.find((item) => item.id === partner)!.appearAt, 5.5);
  assert.equal(page.audioClips.find((item) => item.id === audioMember)!.startAt, 3.5);
  service.undo();
  page = service.project.pages[0];
  assert.equal(page.layers.find((item) => item.id === first)!.appearAt, 2);
  assert.equal(page.layers.find((item) => item.id === partner)!.appearAt, 4);
  assert.equal(page.audioClips.find((item) => item.id === audioMember)!.startAt, 2);
});

test('a forward multi-selection preview moves past its own members and stops at real neighbours', () => {
  const { service, pageId, objectTracks } = setup();
  const first = addLayer(service, pageId, 2, 2, objectTracks[0]);
  const second = addLayer(service, pageId, 4, 2, objectTracks[0]);
  addLayer(service, pageId, 7, 2, objectTracks[0]);
  const page = service.project.pages[0];
  const refs = [
    { kind: 'layer' as const, id: first },
    { kind: 'layer' as const, id: second },
  ];

  const grouped = computeClipGesturePreview({
    page,
    duration: 10,
    time: 2,
    snapEnabled: false,
    cssPx: 100,
    gesture: gestureFor(objectTracks[0], first, { refs, movingRefs: refs, lockTrack: true }),
    clientX: 1000,
    hoveredTrackId: null,
  });
  assert.ok(grouped);
  assert.equal(grouped!.preview.start, 3, 'the second selected clip no longer blocks its partner');
  assert.equal(grouped!.preview.end, 5);

  const plain = computeClipGesturePreview({
    page,
    duration: 10,
    time: 2,
    snapEnabled: false,
    cssPx: 100,
    gesture: gestureFor(objectTracks[0], first, { refs }),
    clientX: 1000,
    hoveredTrackId: null,
  });
  assert.ok(plain);
  assert.equal(plain!.preview.start, 2, 'the existing single-clip preview stays unchanged');
});

test('slip bounds clamp to the source, wrap loops and refuse unknown durations', () => {
  const standard = slipBounds({ duration: 4, offset: 1, loop: false }, 8);
  assert.deepEqual(standard, { min: 0, max: 4, known: true, sourceDuration: 8 });
  assert.equal(slipOffsetAt(standard, 1, 10), 4);
  assert.equal(slipOffsetAt(standard, 1, -5), 0);

  const looped = slipBounds({ duration: 6, offset: 1, loop: true }, 8);
  assert.equal(looped.max, 8, 'loop offsets stay inside one source cycle');
  assert.equal(slipOffsetAt(looped, 1, 10), 8);

  const unknown = slipBounds({ duration: 4, offset: 1, loop: false }, 0);
  assert.equal(unknown.known, false);
  assert.equal(slipOffsetAt(unknown, 1, 5), 1, 'an unknown source never moves the offset');

  const overlong = slipBounds({ duration: 9, offset: 2, loop: false }, 8);
  assert.equal(overlong.max, 2, 'a clip longer than its source can only slip backwards');
  const legacy = slipBounds({ duration: 4, offset: 5, loop: false }, 8);
  assert.equal(legacy.max, 5, 'a legacy oversized offset is kept instead of jumping');
});

test('slip commits exactly one offset-only audio.patch and drops empty gestures', () => {
  assert.equal(planSlipCommit('page', 'clip', 1, 1.0004), null);
  assert.equal(planSlipCommit('page', 'clip', 1, Number.NaN), null);
  assert.deepEqual(planSlipCommit('page', 'clip', 0.008, 0.009), {
    type: 'audio.patch',
    pageId: 'page',
    clipId: 'clip',
    patch: { offset: 0.009 },
  });

  const command = planSlipCommit('page', 'clip', 1, 1.375);
  if (!command || command.type !== 'audio.patch') assert.fail('expected one audio.patch');
  assert.deepEqual(Object.keys(command.patch), ['offset']);
  assert.deepEqual(command, {
    type: 'audio.patch',
    pageId: 'page',
    clipId: 'clip',
    patch: { offset: 1.375 },
  });
});

test('razor splits at the pointer second and refuses boundaries or locked tracks', () => {
  const { service, pageId, audioTracks } = setup();
  const clipId = addAudio(service, pageId, 1, 4, audioTracks[0]);
  let page = service.project.pages[0];

  const split = planRazorSplit(page, clipId, 2.345);
  if (!split.ok) assert.fail(split.message);
  assert.deepEqual(split.command, { type: 'audio.split', pageId, clipId, at: 2.345 });

  const nearestEdge = planRazorSplit(page, clipId, 1.05);
  assert.ok(nearestEdge.ok, '0.05s still leaves the minimum piece');

  const tooClose = planRazorSplit(page, clipId, 1.049);
  if (tooClose.ok) assert.fail('expected a boundary refusal');
  assert.equal(tooClose.reason, 'boundary');
  assert.match(tooClose.message, /0\.05/);
  assert.equal('command' in tooClose, false);

  const farEdge = planRazorSplit(page, clipId, 4.96);
  assert.equal(farEdge.ok, false);
  assert.equal(farEdge.reason, 'boundary');

  lockTrack(service, pageId, 'audio', audioTracks[0]);
  page = service.project.pages[0];
  const locked = planRazorSplit(page, clipId, 2.345);
  if (locked.ok) assert.fail('expected a locked refusal');
  assert.equal(locked.reason, 'locked');
  assert.match(locked.message, /音频 1 已锁定/);

  const missing = planRazorSplit(page, 'missing-clip', 2);
  if (missing.ok) assert.fail('expected a missing clip refusal');
  assert.equal(missing.reason, 'not-found');
});

test('the timeline exposes the active tool and keeps select as the default', () => {
  const { service } = setup();
  const page = service.project.pages[0];
  const props = {
    project: service.project,
    page,
    selectedLayerId: '',
    selectedTrackId: '',
    time: 1,
    onTime: noop,
    onSelectTrack: noop,
    onSelectLayer: noop,
    onCommand: noop,
    missing: [],
  };
  const fallback = renderToStaticMarkup(React.createElement(PageTimeline, props));
  assert.match(fallback, /data-active-tool="select"/);
  const razor = renderToStaticMarkup(
    React.createElement(PageTimeline, { ...props, activeTool: 'razor' }),
  );
  assert.match(razor, /data-active-tool="razor"/);
  assert.doesNotMatch(fallback, /timeline-razor-guide/);
});

test('the page tool union stays in sync with the shared list', () => {
  assert.deepEqual(PAGE_TOOL_IDS, [
    'select',
    'track-select',
    'track-select-current',
    'razor',
    'slip',
    'crop',
    'pivot',
    'hand',
    'zoom',
    'text',
    'pen',
    'pen-convert',
    'path-shape',
    'path-rectangle',
    'path-arc',
  ]);
  assert.equal(isPageTool('razor'), true);
  assert.equal(isPageTool('pen'), true);
  assert.equal(isPageTool('path-shape'), true);
  assert.equal(isPageTool('unregistered'), false);
});

test('forwardSelection skips ungrouped and grouped self-locked layers on unlocked tracks', () => {
  const { service, pageId, objectTracks } = setup();
  const unlocked = addLayer(service, pageId, 2, 2, objectTracks[0]);
  const lockedSelf = addLayer(service, pageId, 5, 2, objectTracks[0]);
  const groupedUnlocked = addLayer(service, pageId, 3, 2, objectTracks[1]);
  const groupedLocked = addLayer(service, pageId, 6, 2, objectTracks[2]);
  service.execute({
    type: 'clips.group',
    pageId,
    clips: [
      { kind: 'layer', id: groupedUnlocked },
      { kind: 'layer', id: groupedLocked },
    ],
  });
  service.execute({ type: 'layer.patch', pageId, layerId: lockedSelf, patch: { locked: true } });
  service.execute({ type: 'layer.patch', pageId, layerId: groupedLocked, patch: { locked: true } });

  const page = service.project.pages[0];
  const result = forwardSelection(page, { at: 1, duration: 10 });
  assert.deepEqual(result.refs, [{ kind: 'layer', id: unlocked }]);
  assert.equal(result.blockedGroups.length, 1);
});
