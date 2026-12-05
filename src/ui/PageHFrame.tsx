import { PageRegionTree } from './PageRegionTree';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { H_REGION_ORDER, clamp, layoutHFrame, type FrameBarKind, type HRegionKey } from './hFrame';
import { bottomKeepsHost, pageRegionVisibility } from './pageFrame';
import type { ModuleDropTarget } from './moduleDrag';
import type { PanelPlacement, WorkspaceLayout } from './workspaceLayout';

type BarSpec = {
  kind: FrameBarKind;
  label: string;
  orientation: 'vertical' | 'horizontal';
  value: number;
  min: number;
  max: number;
  style: CSSProperties;
};

type DragState = {
  kind: FrameBarKind;
  startX: number;
  startY: number;
  width: number;
  height: number;
  startValue: number;
  scale: number;
};

/**
 * The accepted H frame, now carrying the real page editor: left/right panel groups,
 * canvas above and the in-page timeline below. Geometry and split rules come from the
 * panel lab; the side widths remain the persisted workspace widths.
 */
export function PageFrame({
  layout,
  patch,
  regions,
  renderModule,
  onModuleDrop,
  onPlace,
  detachedTimeline = false,
}: {
  layout: WorkspaceLayout;
  patch: (patch: Partial<WorkspaceLayout>) => void;
  detachedTimeline?: boolean;
  regions: Record<HRegionKey, ReactNode>;
  /** Renders a registered module that a split leaf received. */
  renderModule?: (id: string) => ReactNode;
  /** Moves one module tab between leaf groups, side groups and the center-bottom group. */
  onModuleDrop?: (id: string, target: ModuleDropTarget) => void;
  /** Places a module through the workspace controller (menus in the region tree). */
  onPlace?: (id: string, side: PanelPlacement) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1200);
  const [activeBar, setActiveBar] = useState<FrameBarKind | null>(null);
  const drag = useRef<DragState | null>(null);
  const visible = pageRegionVisibility(layout);
  // Detaching the timeline only collapses the center-bottom once nothing else lives there.
  if (detachedTimeline && !bottomKeepsHost(layout)) visible.bottom = false;
  const centerVisible = visible.top || visible.bottom;
  const sideSplit = layout.sideSplit ?? 50;
  const middleSplit = layout.middleSplit ?? 46;

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    if (frame.current) observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);

  const hostWidth = Math.max(1, width);
  const minCenter = Math.min(360, hostWidth * 0.45);
  const budget = Math.max(0, hostWidth - minCenter - 16);
  const wanted = (visible.left ? layout.leftWidth : 0) + (visible.right ? layout.rightWidth : 0);
  const scale = Math.min(1, budget / Math.max(1, wanted));
  const leftPx = visible.left ? Math.round(layout.leftWidth * scale) : 0;
  const rightPx = visible.right ? Math.round(layout.rightWidth * scale) : 0;
  const bars = {
    left: (leftPx / hostWidth) * 100,
    right: 100 - (rightPx / hostWidth) * 100,
    middle: middleSplit,
  };
  const geometry = layoutHFrame(bars, visible, sideSplit);
  const anyVisible = H_REGION_ORDER.some((region) => visible[region]);

  const specs: BarSpec[] = [];
  if (centerVisible && visible.left) {
    specs.push({
      kind: 'left',
      label: '左竖栏（拖动调整左区与中间区宽度）',
      orientation: 'vertical',
      value: layout.leftWidth,
      min: 180,
      max: 480,
      style: { left: `${bars.left}%` },
    });
  }
  if (centerVisible && visible.right) {
    specs.push({
      kind: 'right',
      label: '右竖栏（拖动调整右区与中间区宽度）',
      orientation: 'vertical',
      value: layout.rightWidth,
      min: 240,
      max: 520,
      style: { left: `${bars.right}%` },
    });
  }
  if (visible.top && visible.bottom) {
    specs.push({
      kind: 'middle',
      label: '中横栏（只调整中上区／中下区高度）',
      orientation: 'horizontal',
      value: Math.round(middleSplit),
      min: 10,
      max: 90,
      style: {
        left: `${geometry.centerLeft}%`,
        width: `${geometry.centerRight - geometry.centerLeft}%`,
        top: `${bars.middle}%`,
      },
    });
  }
  if (!centerVisible && visible.left && visible.right) {
    specs.push({
      kind: 'side',
      label: '侧区分隔栏（中区收起时调整左右宽度）',
      orientation: 'vertical',
      value: Math.round(sideSplit),
      min: 12,
      max: 88,
      style: { left: `${sideSplit}%` },
    });
  }

  function beginDrag(spec: BarSpec, event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    setActiveBar(spec.kind);
    const rect = frame.current?.getBoundingClientRect();
    drag.current = {
      kind: spec.kind,
      startX: event.clientX,
      startY: event.clientY,
      width: Math.max(1, rect?.width ?? 1),
      height: Math.max(1, rect?.height ?? 1),
      startValue: spec.value,
      scale: Math.max(scale, 0.01),
    };
  }

  function moveDrag(event: React.PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current) return;
    const dx = event.clientX - current.startX;
    const dy = event.clientY - current.startY;
    if (current.kind === 'left')
      patch({ leftWidth: clamp(current.startValue + dx / current.scale, 180, 480) });
    else if (current.kind === 'right')
      patch({ rightWidth: clamp(current.startValue - dx / current.scale, 240, 520) });
    else if (current.kind === 'middle')
      patch({ middleSplit: clamp(current.startValue + (dy / current.height) * 100, 10, 90) });
    else patch({ sideSplit: clamp(current.startValue + (dx / current.width) * 100, 12, 88) });
  }

  function endDrag() {
    drag.current = null;
    setActiveBar(null);
  }

  function keyBar(spec: BarSpec, event: React.KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey
      ? spec.kind === 'left' || spec.kind === 'right'
        ? 32
        : 5
      : spec.kind === 'left' || spec.kind === 'right'
        ? 16
        : 2;
    if (spec.kind === 'left' || spec.kind === 'right') {
      const positive =
        (spec.kind === 'left' && event.key === 'ArrowRight') ||
        (spec.kind === 'right' && event.key === 'ArrowLeft');
      const negative =
        (spec.kind === 'left' && event.key === 'ArrowLeft') ||
        (spec.kind === 'right' && event.key === 'ArrowRight');
      if (!positive && !negative) return;
      event.preventDefault();
      const value = clamp(spec.value + (positive ? step : -step), spec.min, spec.max);
      patch(spec.kind === 'left' ? { leftWidth: value } : { rightWidth: value });
      return;
    }
    const positive =
      (spec.kind === 'middle' && event.key === 'ArrowDown') ||
      (spec.kind === 'side' && event.key === 'ArrowRight');
    const negative =
      (spec.kind === 'middle' && event.key === 'ArrowUp') ||
      (spec.kind === 'side' && event.key === 'ArrowLeft');
    if (!positive && !negative) return;
    event.preventDefault();
    const value = clamp(spec.value + (positive ? step : -step), spec.min, spec.max);
    if (spec.kind === 'middle') patch({ middleSplit: value });
    else patch({ sideSplit: value });
  }

  return (
    <section className="workspace-shell" data-workspace="page">
      <div
        className="workspace-regions editor-layout"
        data-page-h-frame="true"
        data-testid="page-h-frame"
        ref={frame}
      >
        {H_REGION_ORDER.map((region) => {
          const rect = geometry.regions[region];
          if (!rect) return null;
          return (
            <div
              key={region}
              className={`page-h-region page-h-region-${region}`}
              data-testid={`page-h-region-${region}`}
              style={{
                left: `${rect.left}%`,
                top: `${rect.top}%`,
                width: `${rect.width}%`,
                height: `${rect.height}%`,
              }}
            >
              <PageRegionTree
                detachedTimeline={detachedTimeline}
                region={region}
                layout={layout}
                patch={patch}
                renderModule={renderModule}
                onModuleDrop={onModuleDrop}
                onPlace={onPlace}
              >
                {regions[region]}
              </PageRegionTree>
            </div>
          );
        })}
        {!anyVisible && (
          <div className="page-h-empty" data-testid="page-h-empty" role="status">
            <strong>四个区域都已收起</strong>
            <small>使用顶栏「面板」标签恢复任意区域；收起前的内部拆分与分隔比例会保留。</small>
          </div>
        )}
        {specs.map((spec) => (
          <div
            key={spec.kind}
            className={`page-h-bar page-h-bar-${spec.kind}${
              activeBar === spec.kind ? ' page-h-bar-active' : ''
            }`}
            role="separator"
            tabIndex={0}
            title={spec.label}
            aria-label={spec.label}
            aria-orientation={spec.orientation}
            aria-valuenow={spec.value}
            aria-valuemin={spec.min}
            aria-valuemax={spec.max}
            data-testid={`page-h-${spec.kind}-bar`}
            style={spec.style}
            onKeyDown={(event) => keyBar(spec, event)}
            onPointerDown={(event) => beginDrag(spec, event)}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onLostPointerCapture={endDrag}
          />
        ))}
      </div>
    </section>
  );
}
