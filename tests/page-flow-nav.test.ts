import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CommandService, createProject } from '../src/core/project.ts';
import {
  PageFlowNav,
  pageFlowMenuTargetIndex,
  pageFlowNextChoices,
  pageFlowPrevChoices,
  resolvePageFlowArrival,
  type PageFlowArrival,
} from '../src/ui/PageFlowNav.tsx';

const noop = () => {};

function buildFlow() {
  const service = new CommandService(createProject('导航测试', 1280, 720));
  const start = service.execute({ type: 'page.add', name: '起点' }).id!;
  const fork = service.execute({ type: 'page.add', name: '岔路' }).id!;
  const leaf = service.execute({ type: 'page.add', name: '林间' }).id!;
  const end = service.execute({ type: 'page.add', name: '终点' }).id!;
  const startFirst = service.execute({
    type: 'exit.add',
    pageId: start,
    label: '走进岔路',
    target: fork,
  }).id!;
  const startSecond = service.execute({
    type: 'exit.add',
    pageId: start,
    label: '另一条岔路',
    target: fork,
  }).id!;
  const forkLeaf = service.execute({
    type: 'exit.add',
    pageId: fork,
    label: '追随萤火',
    target: leaf,
  }).id!;
  const forkEnd = service.execute({
    type: 'exit.add',
    pageId: fork,
    label: '走向山谷',
    target: end,
  }).id!;
  const leafBack = service.execute({
    type: 'exit.add',
    pageId: leaf,
    label: '回到岔路',
    target: fork,
  }).id!;
  return {
    project: service.snapshot(),
    start,
    fork,
    leaf,
    end,
    startFirst,
    startSecond,
    forkLeaf,
    forkEnd,
    leafBack,
  };
}

/** Deep clone so each test can add editor-legal broken references safely. */
function withBrokenExits() {
  const base = buildFlow();
  const project = structuredClone(base.project);
  const forkPage = project.pages.find((page) => page.id === base.fork)!;
  forkPage.exits.push(
    { id: 'broken-empty', label: '尚未连线', target: null },
    { id: 'broken-missing', label: '通往虚空', target: 'missing-page' },
  );
  return { ...base, project };
}

const pageOf = (project: ReturnType<typeof buildFlow>['project'], id: string) =>
  project.pages.find((page) => page.id === id)!;

const renderNav = (
  project: ReturnType<typeof buildFlow>['project'],
  pageId: string,
  arrival: PageFlowArrival | null = null,
) =>
  renderToStaticMarkup(
    React.createElement(PageFlowNav, {
      project,
      page: pageOf(project, pageId),
      arrival,
      onNavigate: noop,
    }),
  );

test('next choices follow exit order, skip unconnected targets and keep repeated destinations', () => {
  const { project, start, fork, leaf, end, startFirst, startSecond, forkLeaf, forkEnd } =
    withBrokenExits();

  const forkChoices = pageFlowNextChoices(project, pageOf(project, fork));
  assert.deepEqual(
    forkChoices.map((choice) => [
      choice.exitId,
      choice.exitLabel,
      choice.targetPageId,
      choice.targetPageName,
    ]),
    [
      [forkLeaf, '追随萤火', leaf, '林间'],
      [forkEnd, '走向山谷', end, '终点'],
    ],
  );

  const startChoices = pageFlowNextChoices(project, pageOf(project, start));
  assert.equal(startChoices.length, 2, 'two exits with one shared target stay independent');
  assert.deepEqual(
    startChoices.map((choice) => [choice.exitId, choice.exitLabel, choice.targetPageId]),
    [
      [startFirst, '走进岔路', fork],
      [startSecond, '另一条岔路', fork],
    ],
  );
});

test('single exits and single upstream pages resolve directly', () => {
  const { project, fork, leaf } = buildFlow();
  const next = pageFlowNextChoices(project, pageOf(project, leaf));
  assert.deepEqual(
    next.map((choice) => [choice.exitLabel, choice.targetPageId]),
    [['回到岔路', fork]],
  );
  const previous = pageFlowPrevChoices(project, pageOf(project, leaf));
  assert.deepEqual(
    previous.map((choice) => [choice.pageId, choice.pageName, choice.recent]),
    [[fork, '岔路', false]],
  );
});

test('previous choices group incoming edges by source page and keep every exit label', () => {
  const { project, start, fork, leaf, startFirst, startSecond, leafBack } = buildFlow();
  const choices = pageFlowPrevChoices(project, pageOf(project, fork));
  assert.deepEqual(
    choices.map((choice) => [
      choice.pageId,
      choice.pageName,
      choice.exits.map((exit) => [exit.exitId, exit.exitLabel]),
      choice.recent,
    ]),
    [
      [
        start,
        '起点',
        [
          [startFirst, '走进岔路'],
          [startSecond, '另一条岔路'],
        ],
        false,
      ],
      [leaf, '林间', [[leafBack, '回到岔路']], false],
    ],
  );
});

test('a valid arrival is pinned first and marked as the recent route', () => {
  const { project, start, fork, leaf, leafBack } = buildFlow();
  const arrival = resolvePageFlowArrival(project, fork, {
    pageId: fork,
    fromPageId: leaf,
    exitId: leafBack,
  });
  assert.deepEqual(arrival, { pageId: fork, fromPageId: leaf, exitId: leafBack });
  const choices = pageFlowPrevChoices(project, pageOf(project, fork), arrival);
  assert.deepEqual(
    choices.map((choice) => [choice.pageId, choice.recent]),
    [
      [leaf, true],
      [start, false],
    ],
  );
  assert.equal(choices[0].pageName, '林间');
  assert.equal(choices[0].exits[0].exitLabel, '回到岔路');
});

test('stale arrivals are dropped when the page, source or exit no longer matches', () => {
  const { project, start, fork, leaf, startFirst, leafBack } = buildFlow();
  const valid: PageFlowArrival = { pageId: fork, fromPageId: leaf, exitId: leafBack };
  assert.deepEqual(resolvePageFlowArrival(project, fork, valid), valid);
  assert.equal(
    resolvePageFlowArrival(project, leaf, valid),
    null,
    'arrival belongs to another page',
  );
  assert.equal(
    resolvePageFlowArrival(project, fork, { pageId: fork, fromPageId: leaf, exitId: 'gone' }),
    null,
    'the recorded exit was deleted',
  );
  assert.equal(
    resolvePageFlowArrival(project, fork, { pageId: fork, fromPageId: 'missing-page' }),
    null,
    'the source page was deleted',
  );

  const retargeted = structuredClone(project);
  const exit = retargeted.pages
    .find((page) => page.id === start)!
    .exits.find((item) => item.id === startFirst)!;
  exit.target = leaf;
  assert.equal(
    resolvePageFlowArrival(retargeted, fork, {
      pageId: fork,
      fromPageId: start,
      exitId: startFirst,
    }),
    null,
    'the recorded exit no longer targets this page',
  );

  const staleBackward: PageFlowArrival = { pageId: start, fromPageId: fork };
  assert.equal(
    resolvePageFlowArrival(project, start, staleBackward),
    null,
    'a backward route must still be a real upstream page',
  );
  const backward: PageFlowArrival = { pageId: leaf, fromPageId: fork };
  assert.deepEqual(resolvePageFlowArrival(project, leaf, backward), backward);
});

test('navigation helpers never mutate the editor snapshot', () => {
  const { project, fork, leaf, leafBack } = buildFlow();
  const before = JSON.stringify(project);
  pageFlowNextChoices(project, pageOf(project, fork));
  pageFlowPrevChoices(project, pageOf(project, fork), {
    pageId: fork,
    fromPageId: leaf,
    exitId: leafBack,
  });
  resolvePageFlowArrival(project, fork, { pageId: fork, fromPageId: leaf, exitId: leafBack });
  assert.equal(JSON.stringify(project), before);
});

test('menu keyboard movement wraps in both directions and clamps an empty focus', () => {
  assert.equal(pageFlowMenuTargetIndex(0, 'ArrowDown', 3), 1);
  assert.equal(pageFlowMenuTargetIndex(2, 'ArrowDown', 3), 0);
  assert.equal(pageFlowMenuTargetIndex(0, 'ArrowUp', 3), 2);
  assert.equal(pageFlowMenuTargetIndex(2, 'ArrowUp', 3), 1);
  assert.equal(pageFlowMenuTargetIndex(-1, 'ArrowDown', 3), 0);
  assert.equal(pageFlowMenuTargetIndex(-1, 'ArrowUp', 3), 2);
  assert.equal(pageFlowMenuTargetIndex(1, 'Home', 3), 0);
  assert.equal(pageFlowMenuTargetIndex(1, 'End', 3), 2);
  assert.equal(pageFlowMenuTargetIndex(1, 'Enter', 3), 1);
});

test('endpoints disable the missing direction with the design wording', () => {
  const { project, start, end } = buildFlow();
  const startHtml = renderNav(project, start);
  assert.match(startHtml, /data-testid="page-flow-nav"/);
  assert.match(startHtml, /data-testid="page-flow-prev"[^>]*disabled=""/);
  assert.match(startHtml, /data-testid="page-flow-prev"[^>]*title="当前页没有上游页面"/);
  assert.match(startHtml, /data-testid="page-flow-current"[^>]*title="起点"/);
  assert.match(startHtml, /data-testid="page-flow-next"/);

  const endHtml = renderNav(project, end);
  assert.match(endHtml, /data-testid="page-flow-next"[^>]*disabled=""/);
  assert.match(endHtml, /data-testid="page-flow-next"[^>]*title="当前页没有已连接的下一页出口"/);
  assert.doesNotMatch(endHtml, /data-testid="page-flow-menu"/);
});

test('single choices stay direct and multiple choices advertise a closed menu', () => {
  const { project, start, leaf } = buildFlow();
  const leafHtml = renderNav(project, leaf);
  assert.match(leafHtml, /data-testid="page-flow-prev"(?![^>]*aria-haspopup)[^>]*>/);
  assert.match(leafHtml, /data-testid="page-flow-next"(?![^>]*aria-haspopup)[^>]*>/);
  assert.doesNotMatch(leafHtml, /data-testid="page-flow-menu"/);

  const startHtml = renderNav(project, start);
  assert.match(startHtml, /data-testid="page-flow-next"[^>]*aria-haspopup="menu"/);
  assert.match(startHtml, /data-testid="page-flow-next"[^>]*aria-expanded="false"/);
  assert.doesNotMatch(startHtml, /data-testid="page-flow-menu"/);
});
