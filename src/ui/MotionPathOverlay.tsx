import React from 'react';
import {
  pageToScreen,
  type CanvasViewportTransform,
  type MotionPathCurveSegment,
  type MotionPathEditingSample,
  type MotionPathHandleNode,
  type Point2D,
  type Rect2D,
} from '../core/canvas-geometry';
import type { MotionPathInsertBlocker } from '../core/motion-path-edit';

export type MotionPathOverlayProps = {
  sample: MotionPathEditingSample;
  view: CanvasViewportTransform;
  /** Single, visible, unlocked layer: only then do hit targets exist. */
  editable: boolean;
  /** Pen hover-to-insert is offered only by the pen tool, not pen-convert. */
  showInsert: boolean;
  /** Per-segment blocker: a non-null entry hides that insert target. */
  insertBlockers: ReadonlyArray<MotionPathInsertBlocker | null>;
  hover: { segmentIndex: number; point: Point2D } | null;
  onKeyframePointerDown: (index: number, event: React.PointerEvent<HTMLButtonElement>) => void;
  onHandlePointerDown: (
    handle: MotionPathHandleNode,
    event: React.PointerEvent<HTMLButtonElement>,
  ) => void;
  onInsertPointerDown: (segmentIndex: number, event: React.PointerEvent<SVGPathElement>) => void;
  onInsertPointerMove: (segmentIndex: number, event: React.PointerEvent<SVGPathElement>) => void;
  onInsertPointerLeave: () => void;
};

export function motionPathScreenData(
  segment: MotionPathCurveSegment,
  view: CanvasViewportTransform,
): string {
  const screenPoint = (point: Point2D) => {
    const { x, y } = pageToScreen(view, point);
    return `${x} ${y}`;
  };
  const start = screenPoint(segment.start);
  const end = screenPoint(segment.end);
  const curve = segment.cubic;
  return curve && !segment.hold
    ? `M ${start} C ${screenPoint(curve[1])} ${screenPoint(curve[2])} ${end}`
    : `M ${start} L ${end}`;
}

/**
 * Screen-space pen/shape editing layer (M3.3-C). It reuses the page-space
 * sample from the canvas geometry, so handle knobs, hit targets and the drawn
 * polyline stay on the same curve at any zoom/pan. The container takes no
 * pointer events; only knobs, nodes and the thin segment hit strokes are
 * interactive, leaving the toolbar, guide bands and selection transform alone.
 */
export function MotionPathOverlay({
  sample,
  view,
  editable,
  showInsert,
  insertBlockers,
  hover,
  onKeyframePointerDown,
  onHandlePointerDown,
  onInsertPointerDown,
  onInsertPointerMove,
  onInsertPointerLeave,
}: MotionPathOverlayProps) {
  if (!editable) return null;
  const hoverPoint = hover ? pageToScreen(view, hover.point) : null;
  return (
    <>
      <svg
        className="page-canvas-motion-edit-svg"
        width={view.viewportWidth}
        height={view.viewportHeight}
        aria-hidden="true"
      >
        {sample.handles.map((handle) => {
          const anchor = pageToScreen(view, handle.anchor);
          const tip = pageToScreen(view, handle.point);
          return (
            <line
              key={'stem-' + handle.side + '-' + handle.index}
              className="page-canvas-motion-handle-stem"
              data-testid={'canvas-motion-handle-stem-' + handle.side + '-' + handle.index}
              x1={anchor.x}
              y1={anchor.y}
              x2={tip.x}
              y2={tip.y}
            />
          );
        })}
      </svg>
      <svg
        className="page-canvas-motion-hit-svg"
        width={view.viewportWidth}
        height={view.viewportHeight}
        aria-hidden="true"
      >
        {showInsert
          ? sample.curves.map((segment, index) => {
              if (segment.hold) return null;
              const blocker = index < insertBlockers.length ? insertBlockers[index] : null;
              if (blocker) return null;
              return (
                <path
                  key={'insert-' + index}
                  className="page-canvas-motion-insert-hit"
                  data-testid={'canvas-motion-insert-' + index}
                  data-segment-index={index}
                  d={motionPathScreenData(segment, view)}
                  onPointerDown={(event) => onInsertPointerDown(index, event)}
                  onPointerMove={(event) => onInsertPointerMove(index, event)}
                  onPointerLeave={onInsertPointerLeave}
                />
              );
            })
          : null}
        {hoverPoint ? (
          <circle
            className="page-canvas-motion-insert-marker"
            data-testid="canvas-motion-insert-marker"
            cx={hoverPoint.x}
            cy={hoverPoint.y}
            r={5}
          />
        ) : null}
      </svg>
      <div className="page-canvas-motion-edit-layer">
        {sample.handles.map((handle) => {
          const tip = pageToScreen(view, handle.point);
          return (
            <button
              key={'handle-' + handle.side + '-' + handle.index}
              type="button"
              className="page-canvas-motion-handle"
              data-testid={'canvas-motion-handle-' + handle.side + '-' + handle.index}
              aria-label={
                (handle.side === 'in' ? '入切线手柄 ' : '出切线手柄 ') + (handle.index + 1)
              }
              title="拖动调整切线（按住 Alt 只掰断这一侧）"
              style={{ left: tip.x, top: tip.y }}
              onPointerDown={(event) => onHandlePointerDown(handle, event)}
            />
          );
        })}
        {sample.keyframes.map((node, index) => {
          const point = pageToScreen(view, node.point);
          return (
            <button
              key={'node-' + index}
              type="button"
              className={'page-canvas-motion-node' + (node.active ? ' active' : '')}
              data-testid={'canvas-motion-node-' + index}
              aria-label={'运动路径关键帧 ' + node.pageAt.toFixed(2) + ' 秒'}
              title={
                '关键帧 ' +
                node.pageAt.toFixed(2) +
                ' 秒（P 拖动改位置 / Alt 单击尖角圆滑 / 单击跳转）'
              }
              style={{ left: point.x, top: point.y }}
              onPointerDown={(event) => onKeyframePointerDown(index, event)}
            />
          );
        })}
      </div>
    </>
  );
}

export type MotionShapeDraftProps = {
  bounds: Rect2D;
  view: CanvasViewportTransform;
};

/**
 * Dashed live preview of the U drag box. The real frames are only generated
 * from the pointer-up bounds with one layer.patch.
 */
export function MotionShapeDraft({ bounds, view }: MotionShapeDraftProps) {
  const topLeft = pageToScreen(view, { x: bounds.x, y: bounds.y });
  return (
    <div
      className="page-canvas-motion-shape-draft"
      data-testid="canvas-motion-shape-draft"
      style={{
        left: topLeft.x,
        top: topLeft.y,
        width: bounds.width * view.effectiveScale,
        height: bounds.height * view.effectiveScale,
      }}
    />
  );
}
