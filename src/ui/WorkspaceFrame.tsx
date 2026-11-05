import { Children, useEffect, useRef, useState, type ReactNode } from 'react';
import type { WorkspaceLayout } from './workspaceLayout';

/** Fixed docking regions. Stored widths remain intact when a small window constrains them. */
export function WorkspaceFrame({
  children,
  layout,
  patch,
  reset,
  mode,
}: {
  children: ReactNode;
  layout: WorkspaceLayout;
  patch: (patch: Partial<WorkspaceLayout>) => void;
  reset: () => void;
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
  const leftOpen = mode === 'page' && !layout.leftCollapsed;
  const rightOpen = !layout.rightCollapsed;
  const budget = Math.max(0, width - Math.min(360, width * 0.45) - 16);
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
        aria-label={side === 'left' ? '调整素材栏宽度' : '调整属性栏宽度'}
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
      <div className="layout-toolbar">
        <span>{mode === 'page' ? '页面布局' : '流程布局'}</span>
        {mode === 'page' && (
          <button
            aria-expanded={leftOpen}
            onClick={() => patch({ leftCollapsed: !layout.leftCollapsed })}
          >
            {leftOpen ? '收起素材栏' : '展开素材栏'}
          </button>
        )}
        <button
          aria-expanded={rightOpen}
          onClick={() => patch({ rightCollapsed: !layout.rightCollapsed })}
        >
          {rightOpen ? '收起属性栏' : '展开属性栏'}
        </button>
        <button className="workspace-reset" onClick={reset}>
          重置当前布局
        </button>
      </div>
      <div ref={host} className={`workspace-regions ${mode === 'page' ? 'editor' : 'flow'}-layout`}>
        {mode === 'page' && (
          <>
            <div className="workspace-panel" hidden={!leftOpen} style={{ width: leftWidth }}>
              {parts[0]}
            </div>
            {leftOpen && divider('left')}
          </>
        )}
        <div className="workspace-center">{parts[mode === 'page' ? 1 : 0]}</div>
        {rightOpen && divider('right')}
        <div className="workspace-panel" hidden={!rightOpen} style={{ width: rightWidth }}>
          {parts[mode === 'page' ? 2 : 1]}
        </div>
      </div>
    </section>
  );
}

export function PanelTabs({
  items,
  value,
  onChange,
}: {
  items: [string, string][];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="workspace-tabs" role="tablist" aria-label="属性面板">
      {items.map(([id, title], index) => (
        <button
          key={id}
          role="tab"
          aria-selected={value === id}
          tabIndex={value === id ? 0 : -1}
          onClick={() => onChange(id)}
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
    </div>
  );
}
