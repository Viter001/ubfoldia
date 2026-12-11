import { toRuntimeProject } from '../src/player/book';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildExportWork,
  collectRequiredCapabilities,
  summarizeExportBook,
  EXPORT_ENTRY_BOOK,
  EXPORT_ENTRY_HTML,
  EXPORT_FORMAT_VERSION,
  type ExportBook,
} from '../src/core/export-work.ts';
import { validateProject } from '../src/core/project.ts';

const EXPORTED_AT = '2026-12-01T08:00:00.000Z';

test('condition variables and guard redirects reach the runtime package without author notes', () => {
  const data = fixture();
  const pages = data.pages as Array<Record<string, unknown>>;
  const exits = pages[0].exits as Array<Record<string, unknown>>;
  const condition = { match: 'all', rules: [{ variableId: 'gold', op: 'gte', value: 2 }] };
  exits[0].condition = condition;
  pages[1].entryGuard = { condition, onFail: 'redirect', fallbackPageId: 'page-c' };
  data.variables = [
    { id: 'gold', name: '金币', type: 'number', initialValue: 0, note: '作者秘密' },
    { id: 'unused', name: '未使用', type: 'boolean', initialValue: false },
  ];
  const result = buildExportWork(data, '0.3.0', EXPORTED_AT);
  assert.ok(result.book, JSON.stringify(result.issues));
  assert.deepEqual(result.book.variables, [
    { id: 'gold', name: '金币', type: 'number', initialValue: 0 },
  ]);
  assert.deepEqual(
    result.book.pages.map(({ id }) => id),
    ['page-a', 'page-b', 'page-c'],
  );
  assert.deepEqual(result.book.pages[0].exits[0].condition, condition);
  assert.equal(
    validateProject(toRuntimeProject(result.book)).pages[1].entryGuard?.fallbackPageId,
    'page-c',
  );
  assert.ok(result.manifest?.requiredCapabilities.includes('variables'));
});

function asset(id: string, kind: 'image' | 'audio', extra: Record<string, unknown> = {}) {
  return {
    id,
    name: id + (kind === 'image' ? '.png' : '.wav'),
    kind,
    path: 'assets/' + id + (kind === 'image' ? '.png' : '.wav'),
    mime: kind === 'image' ? 'image/png' : 'audio/wav',
    ...(kind === 'image' ? { width: 1280, height: 720 } : { duration: 2 }),
    ...extra,
  };
}

function layerBase(id: string, type: 'text' | 'image', extra: Record<string, unknown> = {}) {
  return {
    id,
    name: '图层 ' + id,
    type,
    x: 0,
    y: 0,
    width: 1280,
    height: 720,
    visible: true,
    fontSize: 40,
    color: '#283b35',
    align: 'left',
    effect: { type: 'none', duration: 0.5 },
    ...(type === 'text' ? { text: '文字 ' + id } : { assetId: 'img-a' }),
    ...extra,
  };
}

/**
 * 旧工程夹具：A（起点，旧 music/voice 字段、markers、未连接出口）、
 * B（可达，含隐藏/禁用图层、静音轨、禁用片段、裁剪与关键帧）、
 * C（从起点不可达的孤立草稿，含未连接出口）。
 * 素材含未引用、只被禁用内容引用、只被孤立页引用的条目。
 */
function fixture(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: 'work-fixture',
    name: '林间测试',
    revision: 7,
    width: 1280,
    height: 720,
    startPageId: 'page-a',
    pages: [
      {
        id: 'page-a',
        name: '起点',
        position: { x: 10, y: 20 },
        minimumDuration: 1.5,
        layers: [
          layerBase('layer-a-img', 'image', { assetId: 'img-a' }),
          layerBase('layer-a-text', 'text', { groupId: 'g-a' }),
        ],
        exits: [
          { id: 'exit-a1', label: '去岔路', target: 'page-b' },
          { id: 'exit-a2', label: '断开的出口', target: null },
        ],
        music: { assetId: 'aud-music', volume: 0.25 },
        voice: { assetId: 'aud-voice', volume: 0.25 },
        transition: { type: 'fade', duration: 0.4 },
        background: '#faf8f2',
        markers: [{ id: 'marker-a', at: 0.5, label: '节拍', color: '#ffd166', note: '作者备注' }],
      },
      {
        id: 'page-b',
        name: '岔路',
        position: { x: 400, y: 20 },
        objectTracks: [
          { id: 'track-front', name: '前景', locked: true, visible: true },
          { id: 'track-hidden', name: '隐藏轨', locked: false, visible: false },
        ],
        audioTracks: [
          { id: 'at-main', name: '音乐', muted: false, locked: true },
          { id: 'at-muted', name: '静音轨', muted: true, locked: false },
        ],
        layers: [
          layerBase('layer-b-img', 'image', {
            assetId: 'img-b',
            trackId: 'track-front',
            groupId: 'g-b',
            crop: { enabled: true, x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
            motion: {
              delay: 0,
              duration: 2,
              rotation: [
                { at: 0, angle: 0 },
                { at: 2, angle: 90 },
              ],
              translate: [],
              scale: [],
            },
            opacity: {
              value: 1,
              keyframes: [
                { at: 0, value: 0 },
                { at: 2, value: 1 },
              ],
            },
          }),
          layerBase('layer-b-text', 'text', {
            trackId: 'track-front',
            groupId: 'g-b',
            text: '路在这里分开',
          }),
          layerBase('layer-b-hidden-track', 'text', { trackId: 'track-hidden' }),
          layerBase('layer-b-disabled', 'image', {
            assetId: 'img-disabled',
            trackId: 'track-front',
            enabled: false,
          }),
          layerBase('layer-b-invisible', 'text', { trackId: 'track-front', visible: false }),
        ],
        exits: [],
        music: null,
        voice: null,
        audioClips: [
          {
            id: 'clip-b1',
            trackId: 'at-main',
            assetId: 'aud-b',
            startAt: 0,
            duration: 1,
            volume: 0.6,
            groupId: 'g-c',
          },
          {
            id: 'clip-b2',
            trackId: 'at-main',
            assetId: 'aud-b',
            startAt: 1.5,
            duration: 1,
            groupId: 'g-c',
          },
          {
            id: 'clip-b-disabled',
            trackId: 'at-main',
            assetId: 'aud-disabled',
            startAt: 0,
            duration: 1,
            enabled: false,
          },
          {
            id: 'clip-b-muted',
            trackId: 'at-muted',
            assetId: 'aud-muted',
            startAt: 0,
            duration: 1,
          },
        ],
        transition: { type: 'fade', duration: 0.4 },
        background: '#faf8f2',
      },
      {
        id: 'page-c',
        name: '孤立草稿',
        position: { x: 900, y: 300 },
        layers: [layerBase('layer-c-img', 'image', { assetId: 'img-c' })],
        exits: [{ id: 'exit-c1', label: '未连接', target: null }],
        music: null,
        voice: null,
        transition: { type: 'none', duration: 0.5 },
        background: '#ffffff',
      },
    ],
    assets: [
      asset('img-a', 'image'),
      asset('img-b', 'image', { relativePath: '原稿/插画.png' }),
      asset('img-c', 'image'),
      asset('img-unused', 'image'),
      asset('img-disabled', 'image'),
      asset('aud-music', 'audio'),
      asset('aud-voice', 'audio'),
      asset('aud-b', 'audio'),
      asset('aud-disabled', 'audio'),
      asset('aud-muted', 'audio'),
    ],
  };
}

function bookOf(input: unknown = fixture(), exportedAt?: string): ExportBook {
  const result = buildExportWork(input, '0.3.0', exportedAt ?? EXPORTED_AT);
  assert.equal(result.issues.filter((issue) => issue.severity === 'error').length, 0);
  assert.ok(result.book);
  assert.ok(result.manifest);
  return result.book;
}

test('buildExportWork produces whitelisted, pruned book plus manifest', () => {
  const result = buildExportWork(fixture(), '0.3.0', EXPORTED_AT);
  const { book, manifest, issues } = result;
  assert.ok(book);
  assert.ok(manifest);

  // 顶层只保留约定字段，不带 schemaVersion，也不带编辑态字段。
  assert.deepEqual(Object.keys(book), [
    'id',
    'name',
    'revision',
    'width',
    'height',
    'startPageId',
    'pages',
    'assets',
  ]);
  assert.equal(book.id, 'work-fixture');
  assert.equal(book.name, '林间测试');
  assert.equal(book.revision, 7);
  assert.equal(book.width, 1280);
  assert.equal(book.height, 720);
  assert.equal(book.startPageId, 'page-a');

  // 不可达页面（C）被剔除，可达页面保持原顺序。
  assert.deepEqual(
    book.pages.map((page) => page.id),
    ['page-a', 'page-b'],
  );

  // 提示级问题：孤立页 + 起点页的未连接出口；孤立页自身的出口不再重复提示。
  assert.deepEqual(
    issues.map((issue) => ({ severity: issue.severity, pageId: issue.pageId })),
    [
      { severity: 'warning', pageId: 'page-c' },
      { severity: 'warning', pageId: 'page-a' },
    ],
  );
  assert.match(issues[0].message, /孤立草稿/);
  assert.match(issues[0].message, /不可达/);
  assert.match(issues[1].message, /断开的出口/);

  // 隐私/编辑态字段整体不出现：position、markers、groupId、locked、relativePath、legacyCue。
  const json = JSON.stringify(book);
  for (const forbidden of [
    '"position"',
    '"markers"',
    '"groupId"',
    '"locked"',
    '"relativePath"',
    '"legacyCue"',
    '"schemaVersion"',
    'book-asset://',
    '作者备注',
  ]) {
    assert.equal(json.includes(forbidden), false, 'book 不应包含 ' + forbidden);
  }

  // 归一化：旧版 music/voice 已迁移成音频片段，页面不再保留旧字段。
  const start = book.pages[0];
  assert.equal('music' in start, false);
  assert.equal('voice' in start, false);
  assert.equal(start.minimumDuration, 1.5);
  assert.deepEqual(Object.keys(start), [
    'id',
    'name',
    'minimumDuration',
    'layers',
    'exits',
    'objectTracks',
    'audioTracks',
    'audioClips',
    'transition',
    'background',
  ]);
  assert.equal(start.audioClips.length, 2);
  const musicClip = start.audioClips.find((clip) => clip.loop);
  assert.ok(musicClip);
  assert.equal(musicClip.untilPageExit, true);
  assert.equal(musicClip.volume, 0.25);
  assert.equal(musicClip.duration, 2);
  assert.equal(start.audioClips.filter((clip) => !clip.loop).length, 1);
  // 只有被片段引用的默认音轨才会导出。
  assert.equal(start.audioTracks.length, 2);
  assert.equal(start.exits.length, 2);

  // 裁剪：禁用、纯隐藏（自身/所在轨）、纯静音内容被剔除，相关素材不再导出。
  const branch = book.pages[1];
  assert.deepEqual(
    branch.layers.map((layer) => layer.id),
    ['layer-b-img', 'layer-b-text'],
  );
  assert.equal(
    branch.layers.every((layer) => layer.enabled && layer.visible),
    true,
  );
  assert.equal(branch.objectTracks.length, 1);
  assert.equal(branch.objectTracks[0].id, 'track-front');
  assert.equal(branch.objectTracks[0].visible, true);
  assert.equal(branch.audioTracks.length, 1);
  assert.equal(branch.audioTracks[0].id, 'at-main');
  assert.deepEqual(
    branch.audioClips.map((clip) => clip.id),
    ['clip-b1', 'clip-b2'],
  );
  // 运行时语义字段保留：裁剪、关键帧、音量与循环。
  const image = branch.layers[0];
  assert.deepEqual(image.crop, { enabled: true, x: 0.1, y: 0.1, width: 0.5, height: 0.5 });
  assert.equal(image.motion?.rotation.length, 2);
  assert.equal(image.opacity?.keyframes?.length, 2);
  assert.equal(branch.audioClips[0].volume, 0.6);
  // 普通片段不带旧版音乐专用的 untilPageExit 字段（白名单不补默认值）。
  assert.equal('untilPageExit' in branch.audioClips[0], false);

  // 素材只保留裁剪后仍被引用的条目，保持工程内 assets 相对路径。
  assert.deepEqual(
    book.assets.map((item) => item.id),
    ['img-a', 'img-b', 'aud-music', 'aud-voice', 'aud-b'],
  );
  assert.equal(
    book.assets.every((item) => item.path.startsWith('assets/')),
    true,
  );

  // manifest 契约：版本、身份、条目与静态能力清单。
  assert.deepEqual(Object.keys(manifest), [
    'formatVersion',
    'workId',
    'title',
    'contentRevision',
    'exportedAt',
    'exportedBy',
    'entry',
    'requiredCapabilities',
  ]);
  assert.equal(manifest.formatVersion, EXPORT_FORMAT_VERSION);
  assert.equal(manifest.workId, 'work-fixture');
  assert.equal(manifest.title, '林间测试');
  assert.equal(manifest.contentRevision, 7);
  assert.equal(manifest.exportedAt, EXPORTED_AT);
  assert.deepEqual(manifest.exportedBy, { app: 'Ubfoldia', version: '0.3.0' });
  assert.deepEqual(manifest.entry, { html: EXPORT_ENTRY_HTML, book: EXPORT_ENTRY_BOOK });
  assert.deepEqual(manifest.requiredCapabilities, [
    'scene-v1',
    'audio',
    'effects-keyframes',
    'crop',
    'transitions',
  ]);
});

test('buildExportWork defaults exportedAt to ISO 8601 now', () => {
  const result = buildExportWork(fixture(), '0.3.0');
  assert.ok(result.manifest);
  assert.match(result.manifest.exportedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('buildExportWork does not mutate the input project', () => {
  const input = fixture();
  const before = JSON.stringify(input);
  buildExportWork(input, '0.3.0', EXPORTED_AT);
  assert.equal(JSON.stringify(input), before);
});

test('blocking preflight issues return no book and no manifest', () => {
  const withoutStart = buildExportWork({ ...fixture(), startPageId: null }, '0.3.0');
  assert.equal(withoutStart.book, null);
  assert.equal(withoutStart.manifest, null);
  assert.equal(withoutStart.issues.length, 1);
  assert.equal(withoutStart.issues[0].severity, 'error');
  assert.match(withoutStart.issues[0].message, /起点页/);

  const danglingStart = buildExportWork({ ...fixture(), startPageId: 'missing-page' }, '0.3.0');
  assert.equal(danglingStart.book, null);
  assert.equal(danglingStart.manifest, null);
  assert.equal(danglingStart.issues[0].severity, 'error');
  assert.match(danglingStart.issues[0].message, /起点页指向不存在/);

  const malformed = buildExportWork({ schemaVersion: 2 }, '0.3.0');
  assert.equal(malformed.book, null);
  assert.equal(malformed.manifest, null);
  assert.equal(malformed.issues[0].severity, 'error');
  assert.match(malformed.issues[0].message, /无法通过校验/);
});

test('minimal single-page work exports with scene-v1 only', () => {
  const input = {
    schemaVersion: 1,
    id: 'work-min',
    name: '最小作品',
    revision: 0,
    width: 1280,
    height: 720,
    startPageId: 'page-only',
    pages: [
      {
        id: 'page-only',
        name: '唯一页',
        position: { x: 0, y: 0 },
        layers: [],
        exits: [],
        music: null,
        voice: null,
        transition: { type: 'none', duration: 0.5 },
        background: '#ffffff',
      },
    ],
    assets: [],
  };
  const result = buildExportWork(input, '9.9.9', EXPORTED_AT);
  assert.deepEqual(result.issues, []);
  assert.ok(result.book);
  assert.ok(result.manifest);
  assert.equal(result.book.pages.length, 1);
  assert.deepEqual(result.book.pages[0].layers, []);
  assert.deepEqual(result.book.assets, []);
  assert.deepEqual(result.manifest.requiredCapabilities, ['scene-v1']);
  assert.deepEqual(summarizeExportBook(result.book), {
    pages: 1,
    layers: 0,
    exits: 0,
    audioClips: 0,
    assets: 0,
    imageAssets: 0,
    audioAssets: 0,
  });
});

test('summarizeExportBook counts exported pages, layers, exits, clips and assets', () => {
  const stats = summarizeExportBook(bookOf());
  assert.deepEqual(stats, {
    pages: 2,
    layers: 4,
    exits: 2,
    audioClips: 4,
    assets: 5,
    imageAssets: 2,
    audioAssets: 3,
  });
});

test('toRuntimeProject restores a validateProject-compatible snapshot', () => {
  const book = bookOf();
  const runtime = toRuntimeProject(book);
  assert.equal(runtime.schemaVersion, 1);
  assert.equal(runtime.startPageId, 'page-a');
  assert.deepEqual(
    runtime.pages.map((page) => page.id),
    ['page-a', 'page-b'],
  );
  const start = runtime.pages[0];
  assert.deepEqual(start.position, { x: 0, y: 0 });
  assert.deepEqual(start.markers, []);
  assert.equal(start.music, null);
  assert.equal(start.voice, null);
  assert.equal(start.minimumDuration, 1.5);
  assert.equal(
    start.layers.every((layer) => layer.groupId === null),
    true,
  );
  assert.equal(
    start.audioClips.every((clip) => clip.groupId === null),
    true,
  );
  const branch = runtime.pages[1];
  assert.equal(branch.objectTracks[0].locked, false);
  assert.equal(branch.objectTracks[0].visible, true);
  assert.equal(branch.audioTracks[0].locked, false);
  assert.equal(branch.audioTracks[0].muted, false);
  assert.equal(runtime.assets[0].name, 'img-a.png');

  // 适配结果是合法的只读工程结构，且再次校验保持不变（幂等）。
  const revalidated = validateProject(runtime);
  assert.deepEqual(revalidated, runtime);
  assert.equal(revalidated.startPageId, runtime.startPageId);
});

test('page whose content is fully pruned keeps an empty runtime shell', () => {
  const input = {
    schemaVersion: 1,
    id: 'work-empty',
    name: '空页',
    revision: 1,
    width: 1280,
    height: 720,
    startPageId: 'page-e',
    pages: [
      {
        id: 'page-e',
        name: '只有禁用图层',
        position: { x: 0, y: 0 },
        layers: [layerBase('layer-e', 'image', { assetId: 'img-e', enabled: false })],
        exits: [],
        music: null,
        voice: null,
        transition: { type: 'none', duration: 0.5 },
        background: '#ffffff',
      },
    ],
    assets: [asset('img-e', 'image')],
  };
  const result = buildExportWork(input, '0.3.0', EXPORTED_AT);
  assert.deepEqual(result.issues, []);
  assert.ok(result.book);
  assert.equal(result.book.pages.length, 1);
  assert.deepEqual(result.book.pages[0].layers, []);
  assert.deepEqual(result.book.pages[0].objectTracks, []);
  assert.deepEqual(result.book.pages[0].audioTracks, []);
  assert.deepEqual(result.book.assets, []);
  const runtime = toRuntimeProject(result.book);
  assert.equal(runtime.pages[0].layers.length, 0);
  assert.equal(runtime.startPageId, 'page-e');
});

test('book survives a JSON round trip and capabilities are derived from content', () => {
  const book = bookOf();
  const revived = JSON.parse(JSON.stringify(book)) as ExportBook;
  assert.deepEqual(revived, book);
  assert.deepEqual(collectRequiredCapabilities(book), [
    'scene-v1',
    'audio',
    'effects-keyframes',
    'crop',
    'transitions',
  ]);
});

test('export preserves hidden interactive layers, dialogue style images, sfx/voice assets, strips graph coords and round-trips', () => {
  const input = {
    schemaVersion: 1,
    id: 'proj-int',
    name: '交互导出校验',
    revision: 1,
    width: 1280,
    height: 720,
    startPageId: 'p1',
    variables: [
      { id: 'v1', name: '钥匙', type: 'boolean', initialValue: false, note: '仅作者可见' },
      { id: 'v-unused', name: '未使用', type: 'number', initialValue: 0 },
    ],
    dialogueStyles: [
      {
        id: 'st1',
        name: '羊皮纸',
        boxRect: { x: 0.1, y: 0.7, width: 0.8, height: 0.25 },
        backgroundColor: '#111111ee',
        borderColor: '#ffffff',
        borderWidth: 2,
        borderRadius: 8,
        padding: { x: 16, y: 12 },
        boxAssetId: 'img-frame',
        boxSlice: { top: 16, right: 16, bottom: 16, left: 16 },
        textColor: '#ffffff',
        speakerColor: '#ffe066',
        fontSize: 24,
        lineHeight: 1.5,
        charsPerSecond: 30,
        choiceLayout: 'stack',
        choiceBgColor: '#222222',
        choiceTextColor: '#ffffff',
        choiceBorderColor: '#888888',
      },
    ],
    pages: [
      {
        id: 'p1',
        name: '探索页',
        position: { x: 0, y: 0 },
        objectTracks: [{ id: 'ot1', name: '对象 1', visible: true, locked: false }],
        audioTracks: [{ id: 'at1', name: '音频 1', muted: false, locked: false }],
        audioClips: [],
        markers: [{ id: 'm1', at: 1.5, label: '点', color: '#ffd166', note: '私密' }],
        layers: [
          layerBase('layer-hidden-key', 'image', {
            trackId: 'ot1',
            assetId: 'img-key',
            visible: false,
            enabled: true,
          }),
          layerBase('layer-unused-hidden', 'image', {
            trackId: 'ot1',
            assetId: 'img-unused',
            visible: false,
            enabled: true,
          }),
        ],
        exits: [],
        dialogue: {
          enabled: true,
          styleId: 'st1',
          beats: [{ id: 'b1', speaker: '旁白', text: '找到钥匙', voiceAssetId: 'aud-voice' }],
        },
        hotspots: [
          {
            id: 'hs1',
            name: '箱子',
            kind: 'rect',
            rect: { x: 10, y: 10, width: 100, height: 100 },
          },
        ],
        interactionGraph: {
          nodes: [
            {
              id: 'ev1',
              kind: 'event',
              label: '作者备注',
              x: 123,
              y: 456,
              trigger: { kind: 'hotspot-click', hotspotId: 'hs1' },
            },
            {
              id: 'ev2',
              kind: 'event',
              x: 0,
              y: 100,
              trigger: { kind: 'timeline-marker', markerId: 'm1' },
            },
            {
              id: 'act1',
              kind: 'action',
              x: 200,
              y: 0,
              action: { kind: 'set-layer-visible', layerId: 'layer-hidden-key', mode: 'show' },
            },
            {
              id: 'act2',
              kind: 'action',
              x: 300,
              y: 0,
              action: { kind: 'play-sfx', assetId: 'aud-sfx', volumeDb: 0 },
            },
            {
              id: 'act3',
              kind: 'action',
              x: 400,
              y: 0,
              action: {
                kind: 'mutate-variable',
                mutation: { variableId: 'v1', op: 'set', value: true },
              },
            },
          ],
          edges: [{ id: 'ed1', source: 'ev1', sourceHandle: 'out', target: 'act1' }],
        },
        music: null,
        voice: null,
        transition: { type: 'none', duration: 0.5 },
        background: '#000000',
      },
    ],
    assets: [
      asset('img-frame', 'image'),
      asset('img-key', 'image'),
      asset('img-unused', 'image'),
      asset('aud-voice', 'audio'),
      asset('aud-sfx', 'audio'),
    ],
  };

  const result = buildExportWork(input, '0.3.0', EXPORTED_AT);
  assert.ok(result.book);
  assert.ok(result.manifest);
  // Preserves hidden interactive key layer, drops unrelated hidden layer.
  assert.deepEqual(
    result.book.pages[0].layers.map((l) => l.id),
    ['layer-hidden-key'],
  );
  // Copies frame, key, voice, sfx; excludes unused hidden image.
  assert.deepEqual(result.book.assets.map((a) => a.id).sort(), [
    'aud-sfx',
    'aud-voice',
    'img-frame',
    'img-key',
  ]);
  // Strips note from variables and x/y/label from graph nodes.
  assert.deepEqual(
    result.book.variables?.map((v) => v.id),
    ['v1'],
  );
  assert.equal('note' in (result.book.variables?.[0] ?? {}), false);
  const exportedNode = result.book.pages[0].interactionGraph?.nodes[0] as Record<string, unknown>;
  assert.equal('x' in exportedNode, false);
  assert.equal('y' in exportedNode, false);
  assert.equal('label' in exportedNode, false);
  assert.deepEqual(result.book.pages[0].interactionMarkers, [{ id: 'm1', at: 1.5 }]);
  assert.ok(result.manifest.requiredCapabilities.includes('variables'));
  assert.ok(result.manifest.requiredCapabilities.includes('dialogue'));
  assert.ok(result.manifest.requiredCapabilities.includes('interaction'));
  // Round-trips cleanly into runtime Project.
  const runtime = toRuntimeProject(result.book);
  assert.equal(runtime.variables.length, 1);
  assert.equal(runtime.dialogueStyles.length, 1);
  assert.equal(runtime.pages[0].interactionGraph?.nodes.length, 5);
});

test('reachable page backgrounds and end behaviour reach the runtime whitelist', () => {
  const input = fixture();
  const pages = input.pages as Array<Record<string, unknown>>;
  const assets = input.assets as Array<Record<string, unknown>>;
  // page-a background image is not cited by any layer, but it is a real asset.
  pages[0].backgroundStyle = {
    kind: 'image',
    assetId: 'img-bg-only',
    fit: 'cover',
    opacity: 0.8,
  };
  pages[0].endBehavior = { mode: 'auto-next', delay: 1.5 };
  pages[1].backgroundStyle = {
    kind: 'gradient',
    mode: 'radial',
    angle: 0,
    from: '#000000',
    to: '#ffffff',
  };
  // The unreachable draft's background must not leak into the package.
  pages[2].backgroundStyle = { kind: 'image', assetId: 'img-unreachable-bg', fit: 'contain' };
  assets.push(asset('img-bg-only', 'image'), asset('img-unreachable-bg', 'image'));

  const result = buildExportWork(input, '0.3.0', EXPORTED_AT);
  assert.ok(result.book, JSON.stringify(result.issues));
  const book = result.book;
  assert.deepEqual(book.pages[0].backgroundStyle, {
    kind: 'image',
    assetId: 'img-bg-only',
    fit: 'cover',
    opacity: 0.8,
  });
  assert.deepEqual(book.pages[0].endBehavior, { mode: 'auto-next', delay: 1.5 });
  assert.equal(book.pages[1].backgroundStyle?.kind, 'gradient');
  assert.equal('endBehavior' in book.pages[1], false);
  assert.equal(
    book.assets.some((item) => item.id === 'img-bg-only'),
    true,
  );
  assert.equal(
    book.assets.some((item) => item.id === 'img-unreachable-bg'),
    false,
  );
  // A legacy page without the new fields keeps the exact pre-M4.1 shape.
  assert.equal('endBehavior' in book.pages[1], false);

  const broken = fixture();
  (broken.pages as Array<Record<string, unknown>>)[0].backgroundStyle = {
    kind: 'image',
    assetId: 'missing-bg',
    fit: 'cover',
  };
  const failed = buildExportWork(broken, '0.3.0');
  assert.equal(failed.book, null);
  assert.equal(failed.manifest, null);
  assert.equal(failed.issues[0].severity, 'error');
  assert.match(failed.issues[0].message, /页面背景图片/);
});

test('disabled transitions omit transitions capability and disabled pan suppresses offline audio-effects warning', () => {
  const source = validateProject(fixture());
  source.pages[0].transition = { type: 'fade', duration: 0.8, enabled: false };
  source.pages[1].transition = { type: 'none', duration: 0.5 };
  const clip = source.pages[0].audioClips[0];
  assert.ok(clip);
  clip.pan = 0.7;
  clip.audioEffects = {
    volumeEnabled: true,
    panEnabled: false,
    panKeyframes: [{ time: 0, value: -0.5 }],
  };
  clip.filter = { enabled: false, type: 'muffled', mix: 0.6 };

  const built = buildExportWork(source, '0.3.0');
  assert.ok(built.book && built.manifest);
  assert.equal(built.manifest.requiredCapabilities.includes('transitions'), false);
  assert.equal(
    built.issues.some((issue) => /声像|滤波/.test(issue.message)),
    false,
    JSON.stringify(built.issues),
  );
});
