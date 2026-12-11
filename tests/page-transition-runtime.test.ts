import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CommandService,
  createProject,
  validateProject,
  type Page,
  type PageTransition,
} from '../src/core/project.ts';
import {
  createInteractionSession,
  resolveNavigation,
  visibleChoices,
  MAX_GRAPH_STEPS,
} from '../src/core/interaction-runtime.ts';
import { pagePlaybackDuration } from '../src/core/timeline.ts';
import {
  AUTO_NEXT_CHAIN_LIMIT,
  DEFAULT_AUTO_NEXT_DELAY,
  dialogueBlocksAutoNext,
  isPageTransitionActive,
  pageAutoNextWait,
  pageBackgroundPaint,
  planPageAutoNext,
  samplePageTransition,
} from '../src/core/page-presentation.ts';
import { PageTransitionFrame } from '../src/player/PageTransitionFrame.tsx';
import { Player, Scene } from '../src/player/Playback.tsx';
import { toRuntimeProject } from '../src/player/book.ts';
import type { ExportBook } from '../src/core/export-work.ts';

const RESOLVE = (_project: unknown, id: string) => 'book-asset://test/' + id;

function transition(
  type: PageTransition['type'],
  extra: Partial<PageTransition> = {},
): PageTransition {
  return { type, duration: 1, easing: 'linear', ...extra } as PageTransition;
}

function serviceFixture() {
  const service = new CommandService(createProject('转场测试', 960, 540));
  const a = service.execute({ type: 'page.add', name: '红页' }).id!;
  const b = service.execute({ type: 'page.add', name: '蓝页' }).id!;
  return { service, a, b };
}

function pageOf(service: CommandService, id: string): Page {
  return service.project.pages.find((page) => page.id === id)!;
}

function renderScene(
  service: CommandService,
  pageId: string,
  extra: Record<string, unknown> = {},
): string {
  return renderToStaticMarkup(
    React.createElement(Scene, {
      project: service.project,
      page: pageOf(service, pageId),
      resolveAssetUrl: RESOLVE,
      ...extra,
    } as never),
  );
}

function fakeExit(id: string, target: string | null): Page['exits'][number] {
  return { id, label: id, target } as Page['exits'][number];
}

function fakePage(id: string, extra: Partial<Page> & { exits?: Page['exits'] } = {}): Page {
  return {
    id,
    name: id,
    position: { x: 0, y: 0 },
    markers: [],
    layers: [],
    exits: [],
    objectTracks: [],
    audioTracks: [],
    audioClips: [],
    transition: { type: 'none', duration: 0.5 },
    background: '#ffffff',
    ...extra,
  } as Page;
}

// ── 九种轨迹与缓动 ───────────────────────────────────────────────────────────

test('none and enabled:false clear immediately without scheduling a frame', () => {
  assert.equal(isPageTransitionActive(null), false);
  assert.equal(isPageTransitionActive(transition('none')), false);
  assert.equal(isPageTransitionActive(transition('fade', { enabled: false })), false);
  assert.equal(isPageTransitionActive(transition('fade')), true);
  const idle = samplePageTransition(transition('none'), 0.4);
  assert.equal(idle.active, false);
  assert.deepEqual(idle.incoming, {});
  assert.deepEqual(idle.outgoing, {});
  assert.equal(idle.curtain, null);
});

test('fade cross-fades the incoming page over the frozen outgoing frame', () => {
  const half = samplePageTransition(transition('fade'), 0.5);
  assert.equal(half.active, true);
  assert.equal(half.incoming.opacity, 0.5);
  assert.deepEqual(half.outgoing, { zIndex: 1 });
  assert.equal(half.curtain, null);
});

test('fade-black and fade-white use a full-stage curtain with the exact midpoint peak', () => {
  const blackQuarter = samplePageTransition(transition('fade-black'), 0.25);
  assert.deepEqual(blackQuarter.curtain, { color: '#000000', opacity: 0.5 });
  assert.equal(blackQuarter.incoming.opacity, 0);
  const blackMid = samplePageTransition(transition('fade-black'), 0.5);
  assert.equal(blackMid.curtain?.opacity, 1);
  const blackLate = samplePageTransition(transition('fade-black'), 0.75);
  assert.deepEqual(blackLate.curtain, { color: '#000000', opacity: 0.5 });
  assert.equal(blackLate.incoming.opacity, 1);
  const white = samplePageTransition(transition('fade-white'), 0.5);
  assert.equal(white.curtain?.color, '#ffffff');
  assert.equal(white.curtain?.opacity, 1);
});

test('push moves both pages together in all four directions', () => {
  const cases = [
    ['left', 'translateX(-25%)', 'translateX(75%)'],
    ['right', 'translateX(25%)', 'translateX(-75%)'],
    ['up', 'translateY(-25%)', 'translateY(75%)'],
    ['down', 'translateY(25%)', 'translateY(-75%)'],
  ] as const;
  for (const [direction, outgoing, incoming] of cases) {
    const sample = samplePageTransition(transition('push', { direction }), 0.25);
    assert.equal(sample.outgoing.transform, outgoing, direction);
    assert.equal(sample.incoming.transform, incoming, direction);
  }
});

test('cover keeps the old page still while reveal slides it off the new page', () => {
  const cover = samplePageTransition(transition('cover', { direction: 'left' }), 0.5);
  assert.equal('transform' in cover.outgoing, false);
  assert.equal(cover.incoming.transform, 'translateX(50%)');
  const reveal = samplePageTransition(transition('reveal', { direction: 'up' }), 0.5);
  assert.equal(reveal.outgoing.transform, 'translateY(-50%)');
  assert.equal('transform' in reveal.incoming, false);
  // The old page sits visually above the new layer but CSS clips its pointer input.
  assert.ok(Number(reveal.outgoing.zIndex) > Number(reveal.incoming.zIndex));
});

test('wipe reveals the incoming page from the matching edge in all four directions', () => {
  assert.equal(
    samplePageTransition(transition('wipe', { direction: 'left' }), 0.25).incoming.clipPath,
    'inset(0% 0% 0% 75%)',
  );
  assert.equal(
    samplePageTransition(transition('wipe', { direction: 'right' }), 0.25).incoming.clipPath,
    'inset(0% 75% 0% 0%)',
  );
  assert.equal(
    samplePageTransition(transition('wipe', { direction: 'up' }), 0.25).incoming.clipPath,
    'inset(75% 0% 0% 0%)',
  );
  assert.equal(
    samplePageTransition(transition('wipe', { direction: 'down' }), 0.25).incoming.clipPath,
    'inset(0% 0% 75% 0%)',
  );
});

test('zoom pushes the incoming page forward while the outgoing page fades softly', () => {
  const half = samplePageTransition(transition('zoom'), 0.5);
  assert.equal(half.incoming.opacity, 0.5);
  assert.equal(half.incoming.transform, 'scale(1.04)');
  assert.equal(half.outgoing.opacity, 0.5);
});

test('progress is eased, clamped and defaults to ease-in-out over linear', () => {
  const linear = samplePageTransition(transition('fade', { easing: 'linear' }), 0.25);
  assert.equal(linear.incoming.opacity, 0.25);
  const explicit = samplePageTransition(transition('fade', { easing: 'ease-in-out' }), 0.25);
  assert.equal(explicit.incoming.opacity, 0.0625);
  const fallback = samplePageTransition({ type: 'fade', duration: 1 } as PageTransition, 0.25);
  assert.equal(fallback.incoming.opacity, explicit.incoming.opacity);
  const before = samplePageTransition(transition('fade', { easing: 'linear' }), -1);
  assert.equal(before.incoming.opacity, 0);
  const after = samplePageTransition(transition('fade', { easing: 'linear' }), 2);
  assert.equal(after.incoming.opacity, 1);
});

// ── 共享双页视图 ─────────────────────────────────────────────────────────────

test('the frame exposes the two page identities and the curtain for Electron pickers', () => {
  const html = renderToStaticMarkup(
    React.createElement(PageTransitionFrame, {
      transition: transition('fade-black'),
      progress: 0.5,
      incomingPageId: 'page-b',
      outgoingPageId: 'page-a',
      aspectRatio: 16 / 9,
      incoming: React.createElement('div', { id: 'incoming' }, 'new'),
      outgoing: React.createElement('div', { id: 'outgoing' }, 'old'),
    }),
  );
  assert.match(html, /data-testid="page-transition-incoming"/);
  assert.match(html, /data-testid="page-transition-outgoing"/);
  assert.match(html, /data-testid="page-transition-curtain"/);
  assert.match(html, /data-page-id="page-a"/);
  assert.match(html, /data-page-id="page-b"/);
  assert.match(html, /background-color:#000000/);
  assert.match(html, /page-transition-outgoing/);
  assert.match(html, /\binert=""/);
  assert.match(html, /--page-transition-aspect:1\.777/);
  assert.match(html, /id="incoming"/);
  assert.match(html, /id="outgoing"/);
});

test('the incoming scene remains fully visible if the transition has no outgoing scene', () => {
  const html = renderToStaticMarkup(
    React.createElement(PageTransitionFrame, {
      transition: transition('push'),
      progress: 0.2,
      incoming: React.createElement('div', { id: 'incoming' }, 'new'),
    }),
  );
  assert.match(html, /data-transition-state="idle"/);
  assert.match(html, /id="incoming"/);
  assert.doesNotMatch(html, /translate|data-testid="page-transition-incoming"/);
});

test('the frame removes both transition layers when the target page has no transition', () => {
  const html = renderToStaticMarkup(
    React.createElement(PageTransitionFrame, {
      transition: transition('none'),
      progress: 1,
      incomingPageId: 'page-b',
      outgoingPageId: 'page-a',
      incoming: React.createElement('div', { id: 'incoming' }, 'new'),
      outgoing: React.createElement('div', { id: 'outgoing' }, 'old'),
    }),
  );
  assert.equal(html.includes('data-testid="page-transition-incoming"'), false);
  assert.equal(html.includes('data-testid="page-transition-outgoing"'), false);
  assert.equal(html.includes('data-testid="page-transition-curtain"'), false);
  assert.equal(html.includes('data-page-id'), false);
  assert.match(html, /id="incoming"/);
  assert.equal(html.includes('id="outgoing"'), false);
});

// ── 页面背景语义 ─────────────────────────────────────────────────────────────

test('background paint preserves the legacy colour and resolves all three advanced kinds', () => {
  assert.deepEqual(pageBackgroundPaint({ background: '#faf8f2' }), {
    color: '#faf8f2',
    gradient: null,
    image: null,
  });
  assert.deepEqual(
    pageBackgroundPaint({
      background: '#faf8f2',
      backgroundStyle: { kind: 'solid', color: '#abcdef' },
    }),
    { color: '#abcdef', gradient: null, image: null },
  );
  assert.equal(
    pageBackgroundPaint({
      background: '#faf8f2',
      backgroundStyle: {
        kind: 'gradient',
        mode: 'linear',
        angle: 45,
        from: '#000000',
        to: '#ffffff',
      },
    }).gradient,
    'linear-gradient(45deg, #000000 0%, #ffffff 100%)',
  );
  assert.equal(
    pageBackgroundPaint({
      background: '#faf8f2',
      backgroundStyle: {
        kind: 'gradient',
        mode: 'radial',
        angle: 0,
        from: '#000000',
        to: '#ffffff',
      },
    }).gradient,
    'radial-gradient(circle at 50% 50%, #000000 0%, #ffffff 100%)',
  );
  assert.deepEqual(
    pageBackgroundPaint({
      background: '#faf8f2',
      backgroundStyle: { kind: 'image', assetId: 'img-1', fit: 'contain' },
    }),
    {
      color: '#faf8f2',
      gradient: null,
      image: { assetId: 'img-1', fit: 'contain', opacity: 1 },
    },
  );
});

test('unsafe or incomplete colours fall back to the legacy background', () => {
  const paint = pageBackgroundPaint({
    background: '#123456',
    backgroundStyle: {
      kind: 'gradient',
      mode: 'linear',
      angle: 10,
      from: 'red;background:url(x)',
      to: '#ffffff',
    } as never,
  });
  assert.deepEqual(paint, { color: '#123456', gradient: null, image: null });
});

test('Scene renders gradient, image fit/opacity and the missing-image fallback', () => {
  const { service, a } = serviceFixture();
  service.execute({
    type: 'page.patch',
    pageId: a,
    patch: {
      background: '#123456',
      backgroundStyle: {
        kind: 'gradient',
        mode: 'linear',
        angle: 90,
        from: '#ff0000',
        to: '#00ff00',
      },
    },
  });
  const gradient = renderScene(service, a);
  assert.match(gradient, /background-color:#123456/);
  assert.match(gradient, /background-image:linear-gradient\(90deg, #ff0000 0%, #00ff00 100%\)/);

  service.execute({
    type: 'asset.add',
    asset: {
      id: 'img-bg',
      name: '背景',
      kind: 'image',
      path: 'assets/img-bg.png',
      mime: 'image/png',
      width: 1200,
      height: 800,
    },
  });
  service.execute({
    type: 'page.patch',
    pageId: a,
    patch: {
      backgroundStyle: { kind: 'image', assetId: 'img-bg', fit: 'contain', opacity: 0.4 },
    },
  });
  const image = renderScene(service, a);
  assert.match(image, /class="scene-background-image"/);
  assert.match(image, /object-fit:contain/);
  assert.match(image, /opacity:0.4/);
  assert.match(image, /src="book-asset:\/\/test\/img-bg"/);

  const missingFile = renderScene(service, a, { missing: ['img-bg'] });
  assert.equal(missingFile.includes('scene-background-image'), false);

  pageOf(service, a).backgroundStyle = { kind: 'image', assetId: 'img-ghost', fit: 'cover' };
  const missingAsset = renderScene(service, a);
  assert.equal(missingAsset.includes('scene-background-image'), false);
  assert.equal(missingAsset.includes('img-ghost'), false);
  assert.match(missingAsset, /background-color:#123456/);
});

// ── 页尾 auto-next 判定与计时 ────────────────────────────────────────────────

test('hold is the default and auto-next waits after the real timeline length', () => {
  const hold = fakePage('hold');
  assert.equal(pageAutoNextWait(hold, 4), null);
  assert.deepEqual(
    planPageAutoNext({ page: hold, dialogueBlocking: false, choices: [], chainCount: 0 }),
    { kind: 'stop', reason: 'hold' },
  );
  const auto = fakePage('auto', { endBehavior: { mode: 'auto-next' } });
  assert.equal(pageAutoNextWait(auto, 2), 2 + DEFAULT_AUTO_NEXT_DELAY);
  assert.equal(
    pageAutoNextWait(fakePage('auto-delay', { endBehavior: { mode: 'auto-next', delay: 1.5 } }), 2),
    3.5,
  );
});

test('a zero-length page starts counting the default delay from 0s', () => {
  const { service, a } = serviceFixture();
  const page = pageOf(service, a);
  assert.equal(pagePlaybackDuration(service.project, page), 0);
  service.execute({ type: 'page.patch', pageId: a, patch: { endBehavior: { mode: 'auto-next' } } });
  assert.equal(pageAutoNextWait(pageOf(service, a), 0), DEFAULT_AUTO_NEXT_DELAY);
});

test('auto-next jumps only when exactly one usable outlet is live', () => {
  const page = fakePage('route', { endBehavior: { mode: 'auto-next' } });
  const only = fakeExit('exit-a', 'page-b');
  assert.deepEqual(
    planPageAutoNext({
      page,
      dialogueBlocking: false,
      choices: [{ exit: only, locked: false }],
      chainCount: 0,
    }),
    { kind: 'navigate', exit: only, targetPageId: 'page-b' },
  );
  assert.deepEqual(
    planPageAutoNext({
      page,
      dialogueBlocking: false,
      choices: [
        { exit: only, locked: false },
        { exit: fakeExit('exit-b', 'page-c'), locked: false },
      ],
      chainCount: 0,
    }),
    { kind: 'stop', reason: 'ambiguous' },
  );
  assert.deepEqual(
    planPageAutoNext({ page, dialogueBlocking: false, choices: [], chainCount: 0 }),
    { kind: 'stop', reason: 'no-exit' },
  );
  assert.deepEqual(
    planPageAutoNext({
      page,
      dialogueBlocking: false,
      choices: [{ exit: fakeExit('exit-dangling', null), locked: false }],
      chainCount: 0,
    }),
    { kind: 'stop', reason: 'no-exit' },
  );
});

test('locked outlets stay locked and never become the auto-next route', () => {
  const session = createInteractionSession([
    { id: 'has-key', name: '钥匙', type: 'boolean', initialValue: false },
  ]);
  const lockedExit = fakeExit('exit-locked', 'page-b');
  lockedExit.whenLocked = 'disable';
  lockedExit.condition = {
    match: 'all',
    rules: [{ variableId: 'has-key', op: 'eq', value: true }],
  };
  const choices = visibleChoices([lockedExit], session);
  assert.equal(choices.length, 1);
  assert.equal(choices[0].locked, true);
  assert.deepEqual(
    planPageAutoNext({
      page: fakePage('locked', { endBehavior: { mode: 'auto-next' } }),
      dialogueBlocking: false,
      choices,
      chainCount: 0,
    }),
    { kind: 'stop', reason: 'no-exit' },
  );
});

test('visible dialogue blocks auto-next until it closes, while disabled or empty dialogue does not', () => {
  const page = fakePage('talk', {
    endBehavior: { mode: 'auto-next' },
    dialogue: {
      enabled: true,
      autoStart: true,
      beats: [{ id: 'beat-1', speaker: '', text: '你好' }],
    },
  });
  assert.equal(dialogueBlocksAutoNext(page, 'beat', 0, 0), true);
  const plan = planPageAutoNext({
    page,
    dialogueBlocking: dialogueBlocksAutoNext(page, 'beat', 0, 0),
    choices: [{ exit: fakeExit('exit-a', 'page-b'), locked: false }],
    chainCount: 0,
  });
  assert.deepEqual(plan, { kind: 'wait' });
  // autoStart=false means playback opens with a closed dialogue; no UI, no block.
  assert.equal(dialogueBlocksAutoNext(page, 'closed', 0, 0), false);
  // 空对白：选择阶段但没有任何可见选项，也不误拦。
  assert.equal(dialogueBlocksAutoNext(page, 'choices', 0, 0), false);
  // 禁用对白的页面同样不阻塞（phase 由 startingDialogue 保持 closed）。
  const disabled = fakePage('silent', { dialogue: { enabled: false, beats: [] } });
  assert.equal(dialogueBlocksAutoNext(disabled, 'closed', -1, 0), false);
});

test('auto-next chains share MAX_GRAPH_STEPS and stop at the bound', () => {
  assert.equal(AUTO_NEXT_CHAIN_LIMIT, MAX_GRAPH_STEPS);
  const page = fakePage('chain', { endBehavior: { mode: 'auto-next', delay: 0 } });
  const choices = [{ exit: fakeExit('exit-a', 'page-b'), locked: false }];
  assert.equal(
    planPageAutoNext({ page, dialogueBlocking: false, choices, chainCount: MAX_GRAPH_STEPS - 1 })
      .kind,
    'navigate',
  );
  assert.deepEqual(
    planPageAutoNext({ page, dialogueBlocking: false, choices, chainCount: MAX_GRAPH_STEPS }),
    { kind: 'stop', reason: 'chain' },
  );
});

test('entry guards, conditions and exit effects still run before an auto-next route', () => {
  const guard = {
    match: 'all' as const,
    rules: [{ variableId: 'has-key', op: 'eq' as const, value: true }],
  };
  const target = fakePage('target', { entryGuard: { condition: guard, onFail: 'block' } });
  const start = fakePage('start', { exits: [fakeExit('exit-a', 'target')] });
  const definitions = [
    { id: 'has-key', name: '钥匙', type: 'boolean' as const, initialValue: false },
  ];
  const exit = start.exits[0];
  assert.equal(
    resolveNavigation(
      [start, target],
      definitions,
      createInteractionSession(definitions),
      'start',
      exit,
    ).pageId,
    null,
  );
  exit.effects = [{ variableId: 'has-key', op: 'set', value: true }];
  assert.equal(
    resolveNavigation(
      [start, target],
      definitions,
      createInteractionSession(definitions),
      'start',
      exit,
    ).pageId,
    'target',
  );
  const fallbackPage = fakePage('fallback');
  const redirectTarget = fakePage('redirect', {
    entryGuard: { condition: guard, onFail: 'redirect', fallbackPageId: 'fallback' },
  });
  assert.equal(
    resolveNavigation(
      [start, redirectTarget, fallbackPage],
      definitions,
      createInteractionSession(definitions),
      'start',
      'redirect',
    ).pageId,
    'fallback',
  );
});

// ── 离线书籍投影 ─────────────────────────────────────────────────────────────

test('toRuntimeProject forwards backgroundStyle/endBehavior and keeps old pages short', () => {
  const page = {
    id: 'page-a',
    name: '起点',
    transition: { type: 'fade', duration: 0.4 },
    background: '#faf8f2',
    backgroundStyle: {
      kind: 'gradient',
      mode: 'radial',
      angle: 0,
      from: '#000000',
      to: '#ffffff',
    },
    endBehavior: { mode: 'auto-next', delay: 1 },
    layers: [],
    exits: [],
    objectTracks: [],
    audioTracks: [],
    audioClips: [],
  };
  const book = {
    id: 'book',
    name: '书',
    revision: 1,
    width: 960,
    height: 540,
    startPageId: 'page-a',
    pages: [page],
    assets: [],
    audioCues: [],
  } as unknown as ExportBook;
  const runtime = toRuntimeProject(book);
  assert.deepEqual(runtime.pages[0].backgroundStyle, page.backgroundStyle);
  assert.deepEqual(runtime.pages[0].endBehavior, { mode: 'auto-next', delay: 1 });
  const revalidated = validateProject(runtime);
  assert.deepEqual(revalidated.pages[0].backgroundStyle, page.backgroundStyle);
  assert.deepEqual(revalidated.pages[0].endBehavior, { mode: 'auto-next', delay: 1 });

  const legacyPage = {
    id: 'page-old',
    name: '旧页',
    transition: { type: 'none', duration: 0.5 },
    background: '#ffffff',
    layers: [],
    exits: [],
    objectTracks: [],
    audioTracks: [],
    audioClips: [],
  };
  const legacy = toRuntimeProject({
    ...book,
    startPageId: 'page-old',
    pages: [legacyPage],
  } as unknown as ExportBook);
  assert.equal('backgroundStyle' in legacy.pages[0], false);
  assert.equal('endBehavior' in legacy.pages[0], false);
});

test('a freshly mounted player exposes one active scene and no frozen layer', () => {
  const { service, a } = serviceFixture();
  const html = renderToStaticMarkup(
    React.createElement(Player, {
      snapshot: service.project,
      startId: a,
      resolveAssetUrl: RESOLVE,
      reader: true,
    } as never),
  );
  assert.match(html, /data-testid="player-active-scene"/);
  assert.match(html, /class="player-stage"/);
  assert.equal(html.includes('data-testid="page-transition-incoming"'), false);
  assert.equal(html.includes('data-testid="page-transition-outgoing"'), false);
  assert.equal(html.includes('data-testid="page-transition-curtain"'), false);
});

// ── M4 审查回归：非有限数值、失效缓动与未知背景兜底 ──────────────────────────

test('isPageTransitionActive rejects Infinity, NaN, non-positive durations and unknown types', () => {
  assert.equal(
    isPageTransitionActive(transition('fade', { duration: Number.POSITIVE_INFINITY })),
    false,
  );
  assert.equal(isPageTransitionActive(transition('fade', { duration: Number.NaN })), false);
  assert.equal(isPageTransitionActive(transition('fade', { duration: 0 })), false);
  assert.equal(isPageTransitionActive(transition('fade', { duration: -1 })), false);
  assert.equal(
    isPageTransitionActive({ type: 'slide' as PageTransition['type'], duration: 1 }),
    false,
  );
});

test('hold and bezier transition easings safely fall back to ease-in-out instead of freezing', () => {
  const expected = samplePageTransition(transition('fade-black', { easing: 'ease-in-out' }), 0.5);
  const holdSample = samplePageTransition(transition('fade-black', { easing: 'hold' }), 0.5);
  const bezierSample = samplePageTransition(transition('fade-black', { easing: 'bezier' }), 0.5);
  assert.equal(holdSample.curtain?.opacity, 1);
  assert.deepEqual(holdSample, expected);
  assert.deepEqual(bezierSample, expected);
});

test('pageAutoNextWait clamps out-of-range and non-finite delays and planPageAutoNext guards NaN chainCount', () => {
  assert.equal(
    pageAutoNextWait(fakePage('neg', { endBehavior: { mode: 'auto-next', delay: -5 } }), 2),
    2,
  );
  assert.equal(
    pageAutoNextWait(fakePage('huge', { endBehavior: { mode: 'auto-next', delay: 99 } }), 1),
    31,
  );
  assert.equal(
    pageAutoNextWait(fakePage('nan', { endBehavior: { mode: 'auto-next', delay: Number.NaN } }), 2),
    2 + DEFAULT_AUTO_NEXT_DELAY,
  );
  assert.equal(
    pageAutoNextWait(
      fakePage('inf', { endBehavior: { mode: 'auto-next', delay: Number.POSITIVE_INFINITY } }),
      2,
    ),
    2 + DEFAULT_AUTO_NEXT_DELAY,
  );
  assert.deepEqual(
    planPageAutoNext({
      page: fakePage('nan-chain', { endBehavior: { mode: 'auto-next', delay: 0 } }),
      dialogueBlocking: false,
      choices: [{ exit: fakeExit('exit-a', 'page-b'), locked: false }],
      chainCount: Number.NaN,
    }),
    { kind: 'stop', reason: 'chain' },
  );
});

test('pageBackgroundPaint falls back cleanly on unknown kind, invalid fit, empty assetId and NaN opacity', () => {
  assert.deepEqual(
    pageBackgroundPaint({
      background: '#123456',
      backgroundStyle: { kind: 'video', assetId: 'v-1' } as never,
    }),
    { color: '#123456', gradient: null, image: null },
  );
  assert.deepEqual(
    pageBackgroundPaint({
      background: '#123456',
      backgroundStyle: { kind: 'image', assetId: '', fit: 'cover' },
    }),
    { color: '#123456', gradient: null, image: null },
  );
  assert.deepEqual(
    pageBackgroundPaint({
      background: '#123456',
      backgroundStyle: {
        kind: 'image',
        assetId: 'img-1',
        fit: 'stretch' as never,
        opacity: Number.NaN,
      },
    }),
    { color: '#123456', gradient: null, image: { assetId: 'img-1', fit: 'cover', opacity: 1 } },
  );
});
