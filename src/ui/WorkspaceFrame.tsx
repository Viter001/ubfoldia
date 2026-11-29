import { Children, useEffect, useRef, useState, type ReactNode } from 'react';
import { readModuleDropTarget, type ModuleDropTarget } from './moduleDrag';
import type { WorkspaceLayout } from './workspaceLayout';

/** Fixed docking regions. Stored widths remain intact when a small window constrains them. */
export function WorkspaceFrame({
  children,
  layout,
  patch,
  mode,
}: {
  children: ReactNode;
  layout: WorkspaceLayout;
  patch: (patch: Partial<WorkspaceLayout>) => void;
  mode: 'page' | 'flow';
}) {
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1200);
  const dragging = useRef<{
    side: 'left' | 'right';
    x: number;
    width: number;
    scale: number;
  } | null>(null);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    if (host.current) observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  const parts = Children.toArray(children);
  const hasLeft = layout.leftPanels.length > 0;
  const hasRight = layout.rightPanels.length > 0;
  const leftOpen = hasLeft && !layout.leftCollapsed;
  const rightOpen = hasRight && !layout.rightCollapsed;
  const budget = Math.max(
    0,
    width - Math.min(360, width * 0.45) - 16 - (leftOpen ? 0 : 36) - (rightOpen ? 0 : 36),
  );
  const wanted = (leftOpen ? layout.leftWidth : 0) + (rightOpen ? layout.rightWidth : 0);
  const ratio = Math.min(1, budget / Math.max(1, wanted));
  const leftWidth = leftOpen ? Math.round(layout.leftWidth * ratio) : 0;
  const rightWidth = rightOpen ? Math.round(layout.rightWidth * ratio) : 0;
  function divider(side: 'left' | 'right') {
    const key = side === 'left' ? 'leftWidth' : 'rightWidth';
    return (
      <div
        className="workspace-divider"
        role="separator"
        tabIndex={0}
        aria-label={side === 'left' ? '调整左侧栏宽度' : '调整右侧栏宽度'}
        aria-orientation="vertical"
        aria-valuemin={side === 'left' ? 180 : 240}
        aria-valuemax={side === 'left' ? 480 : 520}
        aria-valuenow={layout[key]}
        aria-valuetext={`当前显示 ${Math.round(layout[key] * ratio)} 像素，记忆宽度 ${layout[key]} 像素`}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          patch({
            [key]:
              layout[key] + (event.key === 'ArrowRight' ? 16 : -16) * (side === 'left' ? 1 : -1),
          });
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          dragging.current = {
            side,
            x: event.clientX,
            width: layout[key],
            scale: Math.max(ratio, 0.01),
          };
        }}
        onPointerMove={(event) => {
          const start = dragging.current;
          if (start?.side === side)
            patch({
              [key]:
                start.width +
                ((event.clientX - start.x) / start.scale) * (side === 'left' ? 1 : -1),
            });
        }}
        onPointerUp={() => {
          dragging.current = null;
        }}
        onPointerCancel={() => {
          dragging.current = null;
        }}
        onLostPointerCapture={() => {
          dragging.current = null;
        }}
      />
    );
  }
  return (
    <section className="workspace-shell" data-workspace={mode}>
      <div ref={host} className={`workspace-regions ${mode === 'page' ? 'editor' : 'flow'}-layout`}>
        <div className="workspace-panel" style={{ width: leftOpen ? leftWidth : 36 }}>
          {parts[0]}
        </div>
        {leftOpen && divider('left')}
        <div className="workspace-center">{parts[1]}</div>
        {rightOpen && divider('right')}
        <div className="workspace-panel" style={{ width: rightOpen ? rightWidth : 36 }}>
          {parts[2]}
        </div>
      </div>
    </section>
  );
}

export function PanelTabs({
  items,
  value,
  onChange,
  label = '属性面板',
  idPrefix,
  onModuleDrop,
  nonDraggableIds,
}: {
  items: [string, string][];
  value: string;
  onChange: (value: string) => void;
  label?: string;
  idPrefix?: string;
  /** Enables a pointer drag; the callback receives the dropped module id and target. */
  onModuleDrop?: (id: string, target: ModuleDropTarget) => void;
  /** Anchored tabs stay clickable but never start a drag, so the group still moves freely. */
  nonDraggableIds?: ReadonlySet<string>;
}) {
  const drag = useRef<{
    id: string;
    title: string;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  const highlighted = useRef<HTMLElement | null>(null);
  const suppressClick = useRef(0);
  const [ghost, setGhost] = useState<{ title: string; x: number; y: number } | null>(null);

  function clearHighlight() {
    highlighted.current?.classList.remove('module-drop-hover');
    highlighted.current = null;
  }

  useEffect(
    () => () => {
      clearHighlight();
      document.body.classList.remove('module-dragging');
    },
    [],
  );

  function begin(event: React.PointerEvent<HTMLButtonElement>, id: string, title: string) {
    if (!onModuleDrop || nonDraggableIds?.has(id) || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id, title, startX: event.clientX, startY: event.clientY, active: false };
  }

  function move(event: React.PointerEvent<HTMLButtonElement>) {
    const state = drag.current;
    if (!state) return;
    if (!state.active) {
      if (Math.hypot(event.clientX - state.startX, event.clientY - state.startY) < 6) return;
      state.active = true;
      document.body.classList.add('module-dragging');
    }
    setGhost({ title: state.title, x: event.clientX, y: event.clientY });
    const hovered =
      document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLElement>('[data-module-drop]') ?? null;
    const next = hovered && readModuleDropTarget(hovered) ? hovered : null;
    if (next !== highlighted.current) {
      highlighted.current?.classList.remove('module-drop-hover');
      highlighted.current = next;
      highlighted.current?.classList.add('module-drop-hover');
    }
  }

  function end(event: React.PointerEvent<HTMLButtonElement>) {
    const state = drag.current;
    drag.current = null;
    if (!state?.active) {
      clearHighlight();
      return;
    }
    suppressClick.current = Date.now() + 250;
    document.body.classList.remove('module-dragging');
    clearHighlight();
    setGhost(null);
    const target = readModuleDropTarget(document.elementFromPoint(event.clientX, event.clientY));
    if (target) onModuleDrop?.(state.id, target);
  }

  function cancel() {
    drag.current = null;
    document.body.classList.remove('module-dragging');
    clearHighlight();
    setGhost(null);
  }

  return (
    <div className="workspace-tabs" role="tablist" aria-label={label}>
      {items.map(([id, title], index) => (
        <button
          key={id}
          role="tab"
          id={idPrefix ? `${idPrefix}-tab-${id}` : undefined}
          aria-controls={idPrefix ? `${idPrefix}-panel-${id}` : undefined}
          aria-selected={value === id}
          tabIndex={value === id ? 0 : -1}
          className={onModuleDrop && !nonDraggableIds?.has(id) ? 'module-tab' : undefined}
          data-module-tab={onModuleDrop && !nonDraggableIds?.has(id) ? id : undefined}
          onPointerDown={(event) => begin(event, id, title)}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={cancel}
          onClick={() => {
            if (Date.now() < suppressClick.current) return;
            onChange(id);
          }}
          onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? items.length - 1
                  : (index + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
            onChange(items[next][0]);
            (event.currentTarget.parentElement?.children[next] as HTMLElement)?.focus();
          }}
        >
          {title}
        </button>
      ))}
      {ghost && (
        <div
          className="module-drag-ghost"
          style={{ left: ghost.x + 12, top: ghost.y + 12 }}
          aria-hidden="true"
        >
          {ghost.title}
        </div>
      )}
    </div>
  );
}
