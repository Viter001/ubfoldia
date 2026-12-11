import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Page, Project } from '../core/project';
import { Icon } from './Icons';

/** In-memory record of the page edit route that led to the current page. */
export type PageFlowArrival = {
  /** Page this arrival belongs to; stale arrivals for other pages are ignored. */
  pageId: string;
  /** Page the author jumped from. */
  fromPageId: string;
  /** Exact forward exit used by the jump; a backward jump omits it. */
  exitId?: string;
};

export type PageFlowNextChoice = {
  exitId: string;
  exitLabel: string;
  targetPageId: string;
  targetPageName: string;
};

export type PageFlowPrevExit = {
  exitId: string;
  exitLabel: string;
};

export type PageFlowPrevChoice = {
  pageId: string;
  pageName: string;
  /** Every incoming edge from this source page, in editor order. */
  exits: PageFlowPrevExit[];
  /** True only for the page recorded by the last actual page-edit jump. */
  recent: boolean;
};

export const PAGE_FLOW_NO_NEXT_HINT = '当前页没有已连接的下一页出口';
export const PAGE_FLOW_NO_PREV_HINT = '当前页没有上游页面';

/** Forward choices use the editor's exit order and only require a real target page. */
export function pageFlowNextChoices(project: Project, page: Page): PageFlowNextChoice[] {
  const pages = new Map(project.pages.map((candidate) => [candidate.id, candidate]));
  const choices: PageFlowNextChoice[] = [];
  for (const exit of page.exits) {
    if (!exit.target) continue;
    const target = pages.get(exit.target);
    if (!target) continue;
    choices.push({
      exitId: exit.id,
      exitLabel: exit.label,
      targetPageId: target.id,
      targetPageName: target.name,
    });
  }
  return choices;
}

/** One menu entry per upstream page; repeated incoming edges stay visible as labels. */
export function pageFlowPrevChoices(
  project: Project,
  page: Page,
  arrival?: PageFlowArrival | null,
): PageFlowPrevChoice[] {
  const validArrival = resolvePageFlowArrival(project, page.id, arrival);
  const choices: PageFlowPrevChoice[] = [];
  for (const source of project.pages) {
    const exits = source.exits
      .filter((exit) => exit.target === page.id)
      .map((exit) => ({ exitId: exit.id, exitLabel: exit.label }));
    if (!exits.length) continue;
    choices.push({
      pageId: source.id,
      pageName: source.name,
      exits,
      recent: validArrival?.fromPageId === source.id,
    });
  }
  const recentIndex = choices.findIndex((choice) => choice.recent);
  if (recentIndex > 0) choices.unshift(...choices.splice(recentIndex, 1));
  return choices;
}

/**
 * Validate an in-memory arrival against the current editor snapshot. A forward
 * arrival keeps its exit identity so a retargeted/deleted edge drops the mark;
 * a backward arrival only depends on the source page still existing.
 */
export function resolvePageFlowArrival(
  project: Project,
  pageId: string,
  arrival?: PageFlowArrival | null,
): PageFlowArrival | null {
  if (!arrival || arrival.pageId !== pageId) return null;
  const source = project.pages.find((page) => page.id === arrival.fromPageId);
  if (!source) return null;
  if (arrival.exitId) {
    const exit = source.exits.find((candidate) => candidate.id === arrival.exitId);
    if (!exit || exit.target !== pageId) return null;
    return { pageId, fromPageId: arrival.fromPageId, exitId: arrival.exitId };
  }
  // A backward jump has no forward exit identity, but the source must still be
  // a real upstream page; otherwise a later re-connection must not resurrect it.
  if (!source.exits.some((exit) => exit.target === pageId)) return null;
  return { pageId, fromPageId: arrival.fromPageId };
}

/** Roving-focus movement for the flow menu, including wrap-around at both ends. */
export function pageFlowMenuTargetIndex(current: number, key: string, count: number): number {
  if (count <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (current < 0 || current >= count) return key === 'ArrowUp' ? count - 1 : 0;
  if (key === 'ArrowDown') return (current + 1) % count;
  if (key === 'ArrowUp') return (current - 1 + count) % count;
  return current;
}

type OpenMenu = 'prev' | 'next' | null;

type MenuEntry = {
  pageId: string;
  exitId?: string;
  label: string;
  detail?: string;
  recent?: boolean;
  onSelect: () => void;
};

export type PageFlowNavProps = {
  project: Project;
  page: Page;
  arrival?: PageFlowArrival | null;
  onNavigate: (pageId: string, arrival: PageFlowArrival | null) => void;
};

/**
 * Page-flow navigation for the top bar: previous/current/next. It derives routes
 * only from the editor snapshot, so station 2 and future workspaces can reuse it
 * without depending on this workspace's state or command pipeline.
 */
export function PageFlowNav({ project, page, arrival = null, onNavigate }: PageFlowNavProps) {
  const nextChoices = useMemo(() => pageFlowNextChoices(project, page), [project, page]);
  const prevChoices = useMemo(
    () => pageFlowPrevChoices(project, page, arrival),
    [project, page, arrival],
  );
  const [open, setOpen] = useState<OpenMenu>(null);
  const openRef = useRef<OpenMenu>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const prevRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const focusEdge = useRef<'first' | 'last'>('first');
  const menuId = useId();

  const close = useCallback((restoreFocus = false) => {
    const current = openRef.current;
    openRef.current = null;
    setOpen(null);
    if (!restoreFocus || !current) return;
    (current === 'prev' ? prevRef.current : nextRef.current)?.focus();
  }, []);

  const openAt = useCallback((kind: Exclude<OpenMenu, null>, edge: 'first' | 'last') => {
    focusEdge.current = edge;
    openRef.current = kind;
    setOpen(kind);
  }, []);

  useEffect(() => {
    const owner = rootRef.current?.ownerDocument;
    if (!open || !owner) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    owner.addEventListener('pointerdown', onPointerDown, true);
    const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    const target = focusEdge.current === 'last' ? items?.[items.length - 1] : items?.[0];
    target?.focus();
    return () => owner.removeEventListener('pointerdown', onPointerDown, true);
  }, [open, close]);

  useEffect(() => {
    // A real page edit jump closes the menu; the new route is owned by the host.
    openRef.current = null;
    setOpen(null);
  }, [page.id]);

  useEffect(() => {
    if (open === 'next' && nextChoices.length < 2) close();
    if (open === 'prev' && prevChoices.length < 2) close();
  }, [open, nextChoices.length, prevChoices.length, close]);

  function jumpNext(choice: PageFlowNextChoice) {
    close();
    onNavigate(choice.targetPageId, {
      pageId: choice.targetPageId,
      fromPageId: page.id,
      exitId: choice.exitId,
    });
  }

  function jumpPrev(choice: PageFlowPrevChoice) {
    close();
    onNavigate(choice.pageId, { pageId: choice.pageId, fromPageId: page.id });
  }

  function chooseNext() {
    if (nextChoices.length === 1) jumpNext(nextChoices[0]);
    else if (nextChoices.length > 1) {
      if (openRef.current === 'next') close();
      else openAt('next', 'first');
    }
  }

  function choosePrev() {
    if (prevChoices.length === 1) jumpPrev(prevChoices[0]);
    else if (prevChoices.length > 1) {
      if (openRef.current === 'prev') close();
      else openAt('prev', 'first');
    }
  }

  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    // Keep editor tool/global shortcuts (bound on native `window`) from firing while the menu has focus.
    event.stopPropagation();
    event.nativeEvent.stopPropagation();
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ??
        [],
    );
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(
      event.currentTarget.ownerDocument.activeElement as HTMLButtonElement,
    );
    items[pageFlowMenuTargetIndex(index, event.key, items.length)]?.focus();
  }

  let entries: MenuEntry[] = [];
  if (open === 'next') {
    entries = nextChoices.map((choice) => ({
      pageId: choice.targetPageId,
      exitId: choice.exitId,
      label: '「' + (choice.exitLabel || '继续') + '」→ ' + choice.targetPageName,
      onSelect: () => jumpNext(choice),
    }));
  } else if (open === 'prev') {
    entries = prevChoices.map((choice) => ({
      pageId: choice.pageId,
      label: choice.pageName,
      detail: '出口：' + choice.exits.map((exit) => exit.exitLabel || '继续').join(' / '),
      recent: choice.recent,
      onSelect: () => jumpPrev(choice),
    }));
  }

  return (
    <div
      ref={rootRef}
      className="page-flow-nav"
      data-testid="page-flow-nav"
      role="group"
      aria-label="页内流程导航"
      onBlur={(event) => {
        if (openRef.current && !event.currentTarget.contains(event.relatedTarget as Node)) close();
      }}
      onKeyDownCapture={(event) => {
        if (openRef.current && event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          close(true);
        }
      }}
    >
      <button
        ref={prevRef}
        type="button"
        className="toolbar-btn icon-only page-flow-nav__step"
        data-testid="page-flow-prev"
        aria-label="上一页"
        aria-haspopup={prevChoices.length > 1 ? 'menu' : undefined}
        aria-expanded={prevChoices.length > 1 ? open === 'prev' : undefined}
        aria-controls={open === 'prev' ? menuId : undefined}
        title={prevChoices.length ? '上一页' : PAGE_FLOW_NO_PREV_HINT}
        disabled={!prevChoices.length}
        onClick={choosePrev}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          if (prevChoices.length < 2) return;
          event.preventDefault();
          openAt('prev', event.key === 'ArrowUp' ? 'last' : 'first');
        }}
      >
        <Icon name="arrow-left" size={13} />
      </button>
      <strong
        className="page-flow-nav__current"
        data-testid="page-flow-current"
        title={page.name}
        aria-label={'当前页面：' + page.name}
      >
        {page.name}
      </strong>
      <button
        ref={nextRef}
        type="button"
        className="toolbar-btn icon-only page-flow-nav__step page-flow-nav__step--next"
        data-testid="page-flow-next"
        aria-label="下一页"
        aria-haspopup={nextChoices.length > 1 ? 'menu' : undefined}
        aria-expanded={nextChoices.length > 1 ? open === 'next' : undefined}
        aria-controls={open === 'next' ? menuId : undefined}
        title={nextChoices.length ? '下一页' : PAGE_FLOW_NO_NEXT_HINT}
        disabled={!nextChoices.length}
        onClick={chooseNext}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          if (nextChoices.length < 2) return;
          event.preventDefault();
          openAt('next', event.key === 'ArrowUp' ? 'last' : 'first');
        }}
      >
        <Icon name="arrow-left" size={13} className="ui-icon page-flow-nav__next-icon" />
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          className="page-flow-nav__menu"
          data-testid="page-flow-menu"
          role="menu"
          aria-label={open === 'next' ? '下一页出口' : '上一页来源'}
          onKeyDown={onMenuKeyDown}
        >
          {entries.map((entry) => (
            <button
              key={entry.exitId ?? entry.pageId}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="page-flow-nav__item"
              data-page-id={entry.pageId}
              data-exit-id={entry.exitId}
              onClick={entry.onSelect}
            >
              <span className="page-flow-nav__item-head">
                <span className="page-flow-nav__item-label">{entry.label}</span>
                {entry.recent && <span className="page-flow-nav__recent">刚才来路</span>}
              </span>
              {entry.detail && <span className="page-flow-nav__item-detail">{entry.detail}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
