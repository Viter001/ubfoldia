import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  compositionGuideLines,
  gridLinePositions,
  GUIDE_POSITION_LIMIT,
  rulerTickStep,
  snapGuidePosition,
  type CanvasGuide,
  type CanvasGuidePreferences,
  type GuideAxis,
} from '../core/canvas-guides';
import { pageToScreen, screenToPage, type CanvasViewportTransform } from '../core/canvas-geometry';

/** Ruler thickness in CSS pixels; shared by the overlay and the acceptance checks. */
export const CANVAS_RULER_SIZE = 20;
/** Horizontal hit target of one guide line, wide enough to grab with the mouse. */
const GUIDE_HIT_SIZE = 8;
const MAX_RULER_TICKS = 400;
const MAX_GRID_SEGMENTS = 2400;
const MIN_MINOR_TICK_PX = 8;

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function clampNumber(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

/** One screen-space grid segment; `major` marks every fourth grid line. */
export type CanvasGridSegment = {
  key: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  major: boolean;
};

function isMajorGridIndex(position: number, size: number): boolean {
  if (!Number.isFinite(position) || !Number.isFinite(size) || size <= 0) return false;
  const index = Math.round(position / size);
  if (Math.abs(position - index * size) > 1e-6) return false;
  return index !== 0 && index % 4 === 0;
}

/**
 * Grid segments that intersect the visible viewport only. Positions come from
 * the shared bounded `gridLinePositions` helper, so a pathological grid can
 * never explode into thousands of nodes; a too-dense grid simply renders none.
 */
export function visibleCanvasGrid(
  view: CanvasViewportTransform,
  pageWidth: number,
  pageHeight: number,
  size: number,
): CanvasGridSegment[] {
  const scale = finite(view?.effectiveScale);
  if (!view || scale <= 0) return [];
  const width = Math.max(0, finite(pageWidth));
  const height = Math.max(0, finite(pageHeight));
  const viewportWidth = Math.max(0, finite(view.viewportWidth));
  const viewportHeight = Math.max(0, finite(view.viewportHeight));
  if (viewportWidth <= 0 || viewportHeight <= 0 || width <= 0 || height <= 0) return [];
  const topLeftPage = screenToPage(view, { x: 0, y: 0 });
  const bottomRightPage = screenToPage(view, { x: viewportWidth, y: viewportHeight });
  const leftPage = Math.max(0, topLeftPage.x);
  const rightPage = Math.min(width, bottomRightPage.x);
  const topPage = Math.max(0, topLeftPage.y);
  const bottomPage = Math.min(height, bottomRightPage.y);
  if (rightPage - leftPage < 0.5 || bottomPage - topPage < 0.5) return [];
  const leftScreen = clampNumber(pageToScreen(view, { x: leftPage, y: 0 }).x, 0, viewportWidth);
  const rightScreen = clampNumber(pageToScreen(view, { x: rightPage, y: 0 }).x, 0, viewportWidth);
  const topScreen = clampNumber(pageToScreen(view, { x: 0, y: topPage }).y, 0, viewportHeight);
  const bottomScreen = clampNumber(
    pageToScreen(view, { x: 0, y: bottomPage }).y,
    0,
    viewportHeight,
  );
  // Avoid turning tiny grids at low zoom into a solid grey sheet: step up by
  // powers of 2 until adjacent rendered lines stay at least 6px apart on screen.
  let renderSize = size;
  while (renderSize > 0 && renderSize * scale < 6 && renderSize < Math.max(width, height)) {
    renderSize *= 2;
  }
  const segments: CanvasGridSegment[] = [];
  for (const at of gridLinePositions(width, renderSize)) {
    if (segments.length >= MAX_GRID_SEGMENTS) break;
    if (at < leftPage - 0.01 || at > rightPage + 0.01) continue;
    const x = pageToScreen(view, { x: at, y: 0 }).x;
    segments.push({
      key: 'v-' + at,
      x1: x,
      y1: topScreen,
      x2: x,
      y2: bottomScreen,
      major: isMajorGridIndex(at, renderSize),
    });
  }
  for (const at of gridLinePositions(height, renderSize)) {
    if (segments.length >= MAX_GRID_SEGMENTS) break;
    if (at < topPage - 0.01 || at > bottomPage + 0.01) continue;
    const y = pageToScreen(view, { x: 0, y: at }).y;
    segments.push({
      key: 'h-' + at,
      x1: leftScreen,
      y1: y,
      x2: rightScreen,
      y2: y,
      major: isMajorGridIndex(at, renderSize),
    });
  }
  return segments;
}

/** Screen-space hit box of one guide line, clamped to the page rectangle. */
export function guideScreenBox(
  view: CanvasViewportTransform,
  guide: Pick<CanvasGuide, 'axis' | 'position'>,
  viewportWidth: number = view.viewportWidth,
  viewportHeight: number = view.viewportHeight,
): { left: number; top: number; width: number; height: number; screenX: number; screenY: number } {
  const scale = Math.abs(finite(view?.effectiveScale, 1)) || 1;
  const pageWidth = Math.max(0, finite(view?.pageWidth));
  const pageHeight = Math.max(0, finite(view?.pageHeight));
  const originX = finite(view?.originX);
  const originY = finite(view?.originY);
  const width = Math.max(0, finite(viewportWidth));
  const height = Math.max(0, finite(viewportHeight));
  const screenX = originX + finite(guide?.position) * scale;
  const screenY = originY + finite(guide?.position) * scale;
  const pageLeft = pageToScreen(view, { x: 0, y: 0 }).x;
  const pageRight = pageToScreen(view, { x: pageWidth, y: 0 }).x;
  const pageTop = pageToScreen(view, { x: 0, y: 0 }).y;
  const pageBottom = pageToScreen(view, { x: 0, y: pageHeight }).y;
  if (guide?.axis === 'x') {
    const top = clampNumber(Math.min(pageTop, pageBottom), 0, height);
    const bottom = clampNumber(Math.max(pageTop, pageBottom), 0, height);
    return {
      left: screenX - GUIDE_HIT_SIZE / 2,
      top,
      width: GUIDE_HIT_SIZE,
      height: Math.max(0, bottom - top),
      screenX,
      screenY,
    };
  }
  const left = clampNumber(Math.min(pageLeft, pageRight), 0, width);
  const right = clampNumber(Math.max(pageLeft, pageRight), 0, width);
  return {
    left,
    top: screenY - GUIDE_HIT_SIZE / 2,
    width: Math.max(0, right - left),
    height: GUIDE_HIT_SIZE,
    screenX,
    screenY,
  };
}

/**
 * A guide released over a ruler band or outside the viewport is deleted; any
 * drop inside the stage keeps it. Hiding the ruler removes the ruler-band rule.
 */
export function shouldDeleteGuideDrop(input: {
  clientX: number;
  clientY: number;
  rect: { left: number; top: number; width: number; height: number } | null;
  rulerVisible: boolean;
  rulerSize?: number;
}): boolean {
  if (!input.rect) return true;
  const x = input.clientX - input.rect.left;
  const y = input.clientY - input.rect.top;
  if (x < 0 || y < 0 || x > input.rect.width || y > input.rect.height) return true;
  const ruler = Math.max(0, finite(input.rulerSize ?? CANVAS_RULER_SIZE));
  return Boolean(input.rulerVisible && (x <= ruler || y <= ruler));
}

/** Parse the precise-position input; `null` keeps the guide unchanged. */
export function parseGuidePosition(text: string): number | null {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;
  const value = Number(trimmed.replace(/px$/i, '').trim());
  if (!Number.isFinite(value)) return null;
  return round2(clampNumber(value, -GUIDE_POSITION_LIMIT, GUIDE_POSITION_LIMIT));
}

type RulerTick = { at: number; screen: number; major: boolean; label: string };

function rulerTicksFor(view: CanvasViewportTransform, axis: GuideAxis): RulerTick[] {
  const scale = Math.abs(finite(view.effectiveScale, 1)) || 1;
  const step = rulerTickStep(scale);
  const origin = axis === 'x' ? finite(view.originX) : finite(view.originY);
  const span =
    axis === 'x'
      ? Math.max(0, finite(view.viewportWidth))
      : Math.max(0, finite(view.viewportHeight));
  if (span <= CANVAS_RULER_SIZE) return [];
  // Clip ticks behind the 20x20 corner block so labels never get sliced in half.
  const start = (CANVAS_RULER_SIZE - origin) / scale;
  const end = (span - origin) / scale;
  const ticks: RulerTick[] = [];
  const firstIndex = Math.ceil(start / step);
  const lastIndex = Math.floor(end / step);
  // Populate every major numbered tick first so minor ticks can never starve labels.
  for (let index = firstIndex; index <= lastIndex && ticks.length < MAX_RULER_TICKS; index += 1) {
    const at = round2(index * step);
    const screen = origin + at * scale;
    if (screen < CANVAS_RULER_SIZE + 2) continue;
    ticks.push({
      at,
      screen,
      major: true,
      label: String(Math.round(at)),
    });
  }
  const minorStep = step / 5;
  const showMinor = minorStep * scale >= MIN_MINOR_TICK_PX;
  if (showMinor) {
    const firstMinor = Math.ceil(start / minorStep);
    const lastMinor = Math.floor(end / minorStep);
    for (let index = firstMinor; index <= lastMinor && ticks.length < MAX_RULER_TICKS; index += 1) {
      const at = round2(index * minorStep);
      if (Math.abs(at / step - Math.round(at / step)) < 1e-6) continue;
      const screen = origin + at * scale;
      if (screen < CANVAS_RULER_SIZE) continue;
      ticks.push({ at, screen, major: false, label: '' });
    }
  }
  return ticks;
}

/** A single checkable / actionable menu row used by both canvas menus. */
export function CanvasMenuItem({
  checked,
  onSelect,
  children,
  testId,
  title,
  disabled,
}: {
  checked?: boolean;
  onSelect: () => void;
  children: React.ReactNode;
  testId?: string;
  title?: string;
  disabled?: boolean;
}) {
  const checkable = checked !== undefined;
  return (
    <button
      type="button"
      role={checkable ? 'menuitemcheckbox' : 'menuitem'}
      aria-checked={checkable ? Boolean(checked) : undefined}
      className={'canvas-menu-item' + (checkable && checked ? ' checked' : '')}
      data-testid={testId}
      title={title}
      disabled={disabled}
      onClick={() => {
        if (!disabled) onSelect();
      }}
    >
      <span className="canvas-menu-check" aria-hidden="true">
        {checkable && checked ? '✓' : ''}
      </span>
      <span>{children}</span>
    </button>
  );
}

/** Compact inline choice chip for grid spacing / composition presets. */
export function CanvasMenuChip({
  checked,
  onSelect,
  children,
  testId,
  title,
}: {
  checked: boolean;
  onSelect: () => void;
  children: React.ReactNode;
  testId?: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      className="canvas-menu-chip"
      data-testid={testId}
      title={title}
      onClick={onSelect}
    >
      {children}
    </button>
  );
}

/**
 * Popup menu with semantic `menu`/`menuitem*` roles, Escape and outside-click
 * closing, and Arrow/Home/End focus movement for keyboard users.
 */
export function CanvasMenu({
  testId,
  label,
  icon,
  title,
  open,
  onOpenChange,
  onBeforeClose,
  menuLabel,
  triggerClassName,
  children,
}: {
  testId: string;
  label: string;
  icon?: string;
  title?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onBeforeClose?: () => void;
  menuLabel?: string;
  triggerClassName?: string;
  children: React.ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const pendingFocusFirstRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && rootRef.current?.contains(target)) return;
      onBeforeClose?.();
      onOpenChange(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [open, onOpenChange, onBeforeClose]);

  useEffect(() => {
    if (!open || !pendingFocusFirstRef.current) return;
    pendingFocusFirstRef.current = false;
    popoverRef.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus();
  }, [open]);

  function menuItems(): HTMLElement[] {
    return Array.from(
      popoverRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? [],
    );
  }

  function focusItem(index: number) {
    const list = menuItems();
    if (!list.length) return;
    list[((index % list.length) + list.length) % list.length].focus();
  }

  function onMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
      triggerRef.current?.focus();
      return;
    }
    if (!open) return;
    if (event.key === 'Tab') {
      onOpenChange(false);
      return;
    }
    const list = menuItems();
    if (!list.length) return;
    const current = list.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      focusItem(current + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      focusItem(current - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      focusItem(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      focusItem(list.length - 1);
    }
  }

  return (
    <div className="canvas-menu" ref={rootRef} onKeyDown={onMenuKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className={
          'page-canvas-tool-btn canvas-menu-trigger' +
          (triggerClassName ? ' ' + triggerClassName : '')
        }
        data-testid={testId}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={title ?? label}
        onClick={() => onOpenChange(!open)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            pendingFocusFirstRef.current = true;
            onOpenChange(true);
          }
        }}
      >
        {icon ? (
          <span className="canvas-menu-icon" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        <span className="page-canvas-tool-label">{label}</span>
        <span className="canvas-menu-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open ? (
        <div
          ref={popoverRef}
          className="canvas-menu-popover"
          role="menu"
          aria-label={menuLabel ?? label}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

type GuideDrag = {
  mode: 'new' | 'move';
  axis: GuideAxis;
  id: string | null;
  position: number;
};

export type CanvasGuidesOverlayProps = {
  /** Changes whenever the page (or project) changes; cancels a live gesture. */
  pageKey: string;
  /** Optional token (e.g. tool/playing state) whose change aborts guide drags. */
  cancelToken?: string;
  pageWidth: number;
  pageHeight: number;
  view: CanvasViewportTransform;
  preferences: CanvasGuidePreferences;
  guides: readonly CanvasGuide[];
  onCreateGuide: (axis: GuideAxis, position: number) => void;
  onChangeGuide: (id: string, position: number) => void;
  onDeleteGuide: (id: string) => void;
};

/**
 * Editor-only ruler / grid / guide layer. It receives the concrete page size and
 * the real viewport transform, draws only the visible range, and never touches
 * the project or the undo stack. The empty area stays click-through.
 */
export function CanvasGuidesOverlay({
  pageKey,
  cancelToken,
  pageWidth,
  pageHeight,
  view,
  preferences,
  guides,
  onCreateGuide,
  onChangeGuide,
  onDeleteGuide,
}: CanvasGuidesOverlayProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const horizontalMarkerRef = useRef<HTMLDivElement>(null);
  const verticalMarkerRef = useRef<HTMLDivElement>(null);
  const cancelDragRef = useRef<(() => void) | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const [drag, setDrag] = useState<GuideDrag | null>(null);
  const [readout, setReadout] = useState<{ text: string; x: number; y: number } | null>(null);
  const [editing, setEditing] = useState<{ id: string; axis: GuideAxis; draft: string } | null>(
    null,
  );

  const viewportWidth = Math.max(0, finite(view.viewportWidth));
  const viewportHeight = Math.max(0, finite(view.viewportHeight));

  const gridSegments = useMemo(
    () =>
      preferences.gridVisible
        ? visibleCanvasGrid(view, pageWidth, pageHeight, preferences.gridSize)
        : [],
    [preferences.gridVisible, preferences.gridSize, view, pageWidth, pageHeight],
  );

  const horizontalTicks = useMemo(
    () => (preferences.rulerVisible ? rulerTicksFor(view, 'x') : []),
    [preferences.rulerVisible, view],
  );

  const verticalTicks = useMemo(
    () => (preferences.rulerVisible ? rulerTicksFor(view, 'y') : []),
    [preferences.rulerVisible, view],
  );

  const composition = useMemo(() => {
    if (preferences.compositionMode === 'off') return null;
    const lines = compositionGuideLines(preferences.compositionMode, pageWidth, pageHeight);
    const isSafe =
      preferences.compositionMode === 'safe' &&
      lines.vertical.length === 2 &&
      lines.horizontal.length === 2;
    const top = pageToScreen(view, { x: 0, y: isSafe ? lines.horizontal[0] : 0 }).y;
    const bottom = pageToScreen(view, { x: 0, y: isSafe ? lines.horizontal[1] : pageHeight }).y;
    const left = pageToScreen(view, { x: isSafe ? lines.vertical[0] : 0, y: 0 }).x;
    const right = pageToScreen(view, { x: isSafe ? lines.vertical[1] : pageWidth, y: 0 }).x;
    return { ...lines, top, bottom, left, right };
  }, [preferences.compositionMode, pageWidth, pageHeight, view]);

  // A live jump to another page / project must never leak a half-finished edit.
  useEffect(() => {
    setEditing(null);
    return () => cancelDragRef.current?.();
  }, [pageKey]);

  useEffect(() => {
    if (cancelToken !== undefined) cancelDragRef.current?.();
  }, [cancelToken]);

  useEffect(() => {
    const onBlur = () => cancelDragRef.current?.();
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, []);

  useEffect(() => {
    if (preferences.guidesLocked || !preferences.guidesVisible) {
      cancelDragRef.current?.();
      setEditing(null);
    }
  }, [preferences.guidesLocked, preferences.guidesVisible]);

  // Logical-coordinate pointer projection on both rulers (direct DOM writes, so
  // a plain mouse move never re-renders the whole canvas).
  useEffect(() => {
    if (!preferences.rulerVisible) return;
    const onMove = (event: PointerEvent) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const inside = x >= 0 && y >= 0 && x <= rect.width && y <= rect.height;
      if (horizontalMarkerRef.current) {
        horizontalMarkerRef.current.style.opacity = inside && x >= CANVAS_RULER_SIZE ? '' : '0';
        horizontalMarkerRef.current.style.transform = 'translateX(' + x + 'px)';
      }
      if (verticalMarkerRef.current) {
        verticalMarkerRef.current.style.opacity = inside && y >= CANVAS_RULER_SIZE ? '' : '0';
        verticalMarkerRef.current.style.transform = 'translateY(' + y + 'px)';
      }
    };
    window.addEventListener('pointermove', onMove);
    return () => window.removeEventListener('pointermove', onMove);
  }, [preferences.rulerVisible]);

  function pagePositionAt(axis: GuideAxis, clientX: number, clientY: number): number {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return 0;
    const page = screenToPage(viewRef.current, { x: clientX - rect.left, y: clientY - rect.top });
    return axis === 'x' ? page.x : page.y;
  }

  function readoutFor(axis: GuideAxis, position: number, clientX: number, clientY: number) {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return {
      text: (axis === 'x' ? 'X: ' : 'Y: ') + Math.round(position) + ' px',
      x: clampNumber(clientX - rect.left + 14, 8, Math.max(8, viewportWidth - 92)),
      y: clampNumber(clientY - rect.top - 28, 8, Math.max(8, viewportHeight - 30)),
    };
  }

  function finishDrag(clientX: number, clientY: number): boolean {
    const rect = containerRef.current?.getBoundingClientRect() ?? null;
    return shouldDeleteGuideDrop({
      clientX,
      clientY,
      rect,
      rulerVisible: preferences.rulerVisible,
      rulerSize: CANVAS_RULER_SIZE,
    });
  }

  function beginMove(event: React.PointerEvent<HTMLDivElement>, guide: CanvasGuide) {
    if (event.button !== 0 || preferences.guidesLocked || cancelDragRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    setEditing(null);
    const startX = event.clientX;
    const startY = event.clientY;
    let position = guide.position;
    let moved = false;

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== event.pointerId) return;
      if (!moved && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 2) return;
      moved = true;
      const raw = pagePositionAt(guide.axis, moveEvent.clientX, moveEvent.clientY);
      position = snapGuidePosition({
        position: raw,
        axis: guide.axis,
        pageWidth,
        pageHeight,
        shift: moveEvent.shiftKey,
      });
      setDrag({ mode: 'move', axis: guide.axis, id: guide.id, position });
      setReadout(readoutFor(guide.axis, position, moveEvent.clientX, moveEvent.clientY));
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      if (cancelDragRef.current === cleanup) cancelDragRef.current = null;
      setDrag(null);
      setReadout(null);
    };
    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== event.pointerId) return;
      const shouldDelete = finishDrag(upEvent.clientX, upEvent.clientY);
      if (!shouldDelete) onMove(upEvent);
      const next = position;
      cleanup();
      if (shouldDelete && moved) onDeleteGuide(guide.id);
      else if (moved && Math.abs(next - guide.position) > 0.001) onChangeGuide(guide.id, next);
    };
    const onCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId === event.pointerId) cleanup();
    };
    const onKey = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== 'Escape') return;
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      cleanup();
    };

    cancelDragRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
  }

  function beginNew(event: React.PointerEvent<HTMLDivElement>, axis: GuideAxis) {
    // Locked guides block creating new lines too, not just moving existing ones.
    if (event.button !== 0 || preferences.guidesLocked || cancelDragRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    setEditing(null);
    const startX = event.clientX;
    const startY = event.clientY;
    let position = pagePositionAt(axis, event.clientX, event.clientY);
    let moved = false;
    setDrag({ mode: 'new', axis, id: null, position });
    setReadout(readoutFor(axis, position, event.clientX, event.clientY));

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== event.pointerId) return;
      if (!moved && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 3) return;
      moved = true;
      const raw = pagePositionAt(axis, moveEvent.clientX, moveEvent.clientY);
      position = snapGuidePosition({
        position: raw,
        axis,
        pageWidth,
        pageHeight,
        shift: moveEvent.shiftKey,
      });
      setDrag({ mode: 'new', axis, id: null, position });
      setReadout(readoutFor(axis, position, moveEvent.clientX, moveEvent.clientY));
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      if (cancelDragRef.current === cleanup) cancelDragRef.current = null;
      setDrag(null);
      setReadout(null);
    };
    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== event.pointerId) return;
      const outside = finishDrag(upEvent.clientX, upEvent.clientY);
      if (!outside) onMove(upEvent);
      const next = position;
      cleanup();
      if (!outside && moved) onCreateGuide(axis, next);
    };
    const onCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId === event.pointerId) cleanup();
    };
    const onKey = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== 'Escape') return;
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      cleanup();
    };

    cancelDragRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
  }

  function beginEdit(guide: CanvasGuide) {
    if (preferences.guidesLocked || !preferences.guidesVisible) return;
    setEditing({ id: guide.id, axis: guide.axis, draft: String(guide.position) });
  }

  function commitEditing(shift: boolean) {
    if (!editing) return;
    const parsed = parseGuidePosition(editing.draft);
    if (parsed === null) {
      setEditing(null);
      return;
    }
    const position = shift
      ? snapGuidePosition({
          position: parsed,
          axis: editing.axis,
          pageWidth,
          pageHeight,
          shift: true,
        })
      : parsed;
    const id = editing.id;
    setEditing(null);
    onChangeGuide(id, position);
  }

  const editorGuide = editing ? guides.find((guide) => guide.id === editing.id) : null;
  const editorBox = editorGuide
    ? guideScreenBox(view, editorGuide, viewportWidth, viewportHeight)
    : null;
  const rulerVisible = preferences.rulerVisible;

  return (
    <>
      {preferences.gridVisible || composition ? (
        <svg
          className="canvas-grid-overlay"
          data-testid="canvas-grid-overlay"
          width={viewportWidth}
          height={viewportHeight}
          aria-hidden="true"
        >
          {composition
            ? composition.vertical.map((at) => {
                const x = pageToScreen(view, { x: at, y: 0 }).x;
                return (
                  <line
                    key={'comp-v-' + at}
                    data-composition-line="vertical"
                    x1={x}
                    y1={composition.top}
                    x2={x}
                    y2={composition.bottom}
                    className="canvas-composition-line"
                  />
                );
              })
            : null}
          {composition
            ? composition.horizontal.map((at) => {
                const y = pageToScreen(view, { x: 0, y: at }).y;
                return (
                  <line
                    key={'comp-h-' + at}
                    data-composition-line="horizontal"
                    x1={composition.left}
                    y1={y}
                    x2={composition.right}
                    y2={y}
                    className="canvas-composition-line"
                  />
                );
              })
            : null}
          {gridSegments.map((segment) => (
            <line
              key={segment.key}
              x1={segment.x1}
              y1={segment.y1}
              x2={segment.x2}
              y2={segment.y2}
              className={'canvas-grid-line' + (segment.major ? ' major' : '')}
            />
          ))}
        </svg>
      ) : null}

      <div
        className="canvas-guides-layer"
        ref={containerRef}
        data-canvas-guides-ui="true"
        aria-hidden={preferences.guidesVisible ? undefined : 'true'}
      >
        {preferences.guidesVisible
          ? guides.map((guide) => {
              const position =
                drag && drag.mode === 'move' && drag.id === guide.id
                  ? drag.position
                  : guide.position;
              const box = guideScreenBox(
                view,
                { axis: guide.axis, position },
                viewportWidth,
                viewportHeight,
              );
              return (
                <div
                  key={guide.id}
                  className={
                    'canvas-guide' +
                    (preferences.guidesLocked ? ' locked' : '') +
                    (drag && drag.id === guide.id ? ' dragging' : '')
                  }
                  data-testid="canvas-reference-guide"
                  data-guide-id={guide.id}
                  data-axis={guide.axis}
                  data-position={position}
                  data-canvas-guides-ui="true"
                  title={
                    preferences.guidesLocked
                      ? '参考线已锁定'
                      : guide.axis === 'x'
                        ? '拖动移动垂直参考线，双击输入精确位置'
                        : '拖动移动水平参考线，双击输入精确位置'
                  }
                  style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
                  onPointerDown={(event) => beginMove(event, guide)}
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    beginEdit(guide);
                  }}
                />
              );
            })
          : null}

        {drag && drag.mode === 'new'
          ? (() => {
              const box = guideScreenBox(
                view,
                { axis: drag.axis, position: drag.position },
                viewportWidth,
                viewportHeight,
              );
              return (
                <div
                  className="canvas-guide draft"
                  data-axis={drag.axis}
                  data-position={drag.position}
                  aria-hidden="true"
                  style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
                />
              );
            })()
          : null}
      </div>

      {editing && editorBox ? (
        <input
          className="canvas-guide-editor"
          data-testid="canvas-guide-position"
          data-canvas-guides-ui="true"
          aria-label="参考线精确位置"
          autoFocus
          value={editing.draft}
          style={{
            left:
              editing.axis === 'x'
                ? clampNumber(editorBox.screenX + 10, 8, Math.max(8, viewportWidth - 96))
                : clampNumber(editorBox.left + 10, 8, Math.max(8, viewportWidth - 96)),
            top:
              editing.axis === 'x'
                ? 32
                : clampNumber(editorBox.screenY + 10, 8, Math.max(8, viewportHeight - 30)),
          }}
          onChange={(event) => setEditing({ ...editing, draft: event.currentTarget.value })}
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.stopPropagation();
              commitEditing(event.shiftKey);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setEditing(null);
            }
          }}
          onBlur={() => setEditing(null)}
          onPointerDown={(event) => event.stopPropagation()}
        />
      ) : null}

      {readout ? (
        <div
          className="canvas-guide-readout"
          data-testid="canvas-guide-readout"
          style={{ left: readout.x, top: readout.y }}
        >
          {readout.text}
        </div>
      ) : null}

      {rulerVisible ? (
        <div className="canvas-ruler-layer" data-canvas-guides-ui="true">
          <div
            className="canvas-ruler canvas-ruler-horizontal"
            data-testid="canvas-ruler-horizontal"
            data-canvas-guides-ui="true"
            title="从水平标尺拖入画布新建水平参考线"
            onPointerDown={(event) => beginNew(event, 'y')}
          >
            <svg width={viewportWidth} height={CANVAS_RULER_SIZE} aria-hidden="true">
              {horizontalTicks.map((tick) => (
                <g key={'tick-' + tick.at} transform={'translate(' + tick.screen + ', 0)'}>
                  <line
                    x1={0}
                    y1={tick.major ? 12 : 15}
                    x2={0}
                    y2={CANVAS_RULER_SIZE}
                    className="canvas-ruler-tick"
                  />
                  {tick.major ? (
                    <text x={3} y={10} className="canvas-ruler-label">
                      {tick.label}
                    </text>
                  ) : null}
                </g>
              ))}
            </svg>
            <div ref={horizontalMarkerRef} className="canvas-ruler-marker horizontal" />
          </div>
          <div
            className="canvas-ruler canvas-ruler-vertical"
            data-testid="canvas-ruler-vertical"
            data-canvas-guides-ui="true"
            title="从垂直标尺拖入画布新建垂直参考线"
            onPointerDown={(event) => beginNew(event, 'x')}
          >
            <svg width={CANVAS_RULER_SIZE} height={viewportHeight} aria-hidden="true">
              {verticalTicks.map((tick) => (
                <g key={'tick-' + tick.at} transform={'translate(0, ' + tick.screen + ')'}>
                  <line
                    x1={tick.major ? 12 : 15}
                    y1={0}
                    x2={CANVAS_RULER_SIZE}
                    y2={0}
                    className="canvas-ruler-tick"
                  />
                  {tick.major ? (
                    <text
                      x={10}
                      y={3}
                      className="canvas-ruler-label vertical"
                      transform="rotate(-90 10 3)"
                    >
                      {tick.label}
                    </text>
                  ) : null}
                </g>
              ))}
            </svg>
            <div ref={verticalMarkerRef} className="canvas-ruler-marker vertical" />
          </div>
          <div className="canvas-ruler-corner" aria-hidden="true" />
        </div>
      ) : null}
    </>
  );
}
