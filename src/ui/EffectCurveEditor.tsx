import { Fragment, useCallback, useMemo, useRef, useState } from 'react';
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  WheelEvent as ReactWheelEvent,
} from 'react';
import type { CubicBezier, KeyframeEasing, Layer } from '../core/project';
import {
  samplePropertyCurve,
  samplePropertyReadoutAt,
  setKeyframeBezier,
  setKeyframesEasing,
  setKeyframeValueAndTime,
  type AnimatableProperty,
  type CurveGraphMode,
  type KeyframeSelectionItem,
  type PropertyCurveNode,
  type PropertyCurveSegment,
} from '../core/effects';
import { roundMilliseconds, sameMillisecond } from '../core/timeline-model';
import { clamp, finite, formatSeconds } from './timeline-scale';

const GRAPH_PAD_Y = 12;
const MIN_GRAPH_HEIGHT = 84;
const MAX_GRAPH_HEIGHT = 240;
const SNAP_THRESHOLD_PX = 6;

const PRESET_BUTTONS: Array<{
  value: Exclude<KeyframeEasing, 'bezier'>;
  short: string;
  label: string;
}> = [
  { value: 'linear', short: '线', label: '线性 (Linear)' },
  { value: 'ease-in', short: '入', label: '缓入 (Ease In)' },
  { value: 'ease-out', short: '出', label: '缓出 (Ease Out)' },
  { value: 'ease-in-out', short: '入出', label: '缓入缓出 (Ease In Out)' },
  { value: 'hold', short: '定', label: '定格 (Hold)' },
];

const PROPERTY_LABELS: Record<AnimatableProperty, string> = {
  position: '位置',
  scale: '缩放',
  rotation: '旋转',
  opacity: '不透明度',
};

type DraftBezierState = {
  pageAt: number;
  bezier: CubicBezier;
};

type DraftNodeState = {
  oldPageAt: number;
  nextPageAt: number;
  nextValue: number;
};

function formatAxisNumber(value: number): string {
  const safe = finite(value);
  if (Math.abs(safe) >= 1000) return String(Math.round(safe));
  const fixed = safe.toFixed(1);
  return fixed.replace(/\.0$/, '');
}

function applyDraftToLayer(
  layer: Layer,
  property: AnimatableProperty,
  draftBezier: DraftBezierState | null,
  draftNode: DraftNodeState | null,
): Layer {
  let patch: Partial<Layer> = {};
  if (draftBezier) {
    patch = setKeyframeBezier(layer, property, draftBezier.pageAt, draftBezier.bezier);
  } else if (draftNode) {
    patch = setKeyframeValueAndTime(
      layer,
      property,
      draftNode.oldPageAt,
      draftNode.nextPageAt,
      draftNode.nextValue,
    );
  }
  if (Object.keys(patch).length === 0) return layer;
  return { ...layer, ...patch };
}

export type EffectCurveEditorProps = {
  layer: Layer;
  property: AnimatableProperty;
  mode: CurveGraphMode;
  height: number;
  time: number;
  rightWidth: number;
  pxPerSecond: number;
  bypassed: boolean;
  locked?: boolean;
  selectedKeys: readonly KeyframeSelectionItem[];
  allSnapTimes: readonly number[];
  timeToX: (seconds: number) => number;
  xToTime: (x: number) => number;
  onModeChange: (mode: CurveGraphMode) => void;
  onHeightChange: (height: number) => void;
  onPatch: (patch: Partial<Layer>) => void;
  onSeek: (time: number) => void;
  onSelectKeys: (keys: KeyframeSelectionItem[]) => void;
  onSnapGuide: (guide: number | null) => void;
  onWheel: (event: ReactWheelEvent<HTMLDivElement>) => void;
  onOpenContextMenu: (event: ReactMouseEvent<Element>, item: KeyframeSelectionItem) => void;
};

/**
 * Inline PR-style Speed / Value Bezier curve editor row.
 * Shares the parent grid's column split, `timeToX` scale, playhead needle and
 * snap guide so curve nodes remain vertically pixel-locked to the lane above.
 */
export function EffectCurveEditor({
  layer,
  property,
  mode,
  height,
  time,
  rightWidth,
  pxPerSecond,
  bypassed,
  locked = false,
  selectedKeys,
  allSnapTimes,
  timeToX,
  xToTime,
  onModeChange,
  onHeightChange,
  onPatch,
  onSeek,
  onSelectKeys,
  onSnapGuide,
  onWheel,
  onOpenContextMenu,
}: EffectCurveEditorProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const lockedRangeRef = useRef<{ minY: number; maxY: number } | null>(null);
  const [draftBezier, setDraftBezier] = useState<DraftBezierState | null>(null);
  const [draftNode, setDraftNode] = useState<DraftNodeState | null>(null);

  const previewLayer = useMemo(
    () => applyDraftToLayer(layer, property, draftBezier, draftNode),
    [layer, property, draftBezier, draftNode],
  );

  const curve = useMemo(
    () => samplePropertyCurve(previewLayer, property, mode, 28),
    [previewLayer, property, mode],
  );

  const readout = useMemo(
    () => samplePropertyReadoutAt(previewLayer, property, time, mode),
    [previewLayer, property, time, mode],
  );

  const minY = lockedRangeRef.current?.minY ?? curve.minY;
  const maxY = lockedRangeRef.current?.maxY ?? curve.maxY;
  const plotHeight = Math.max(24, height - GRAPH_PAD_Y * 2);
  const rangeY = Math.max(1e-6, maxY - minY);

  const valueToY = useCallback(
    (value: number) => GRAPH_PAD_Y + (1 - (value - minY) / rangeY) * plotHeight,
    [minY, plotHeight, rangeY],
  );
  const yToValue = useCallback(
    (y: number) => minY + (1 - (y - GRAPH_PAD_Y) / plotHeight) * rangeY,
    [minY, plotHeight, rangeY],
  );

  const propSelectedTimes = useMemo(
    () => selectedKeys.filter((item) => item.property === property).map((item) => item.at),
    [selectedKeys, property],
  );

  const isNodeSelected = useCallback(
    (pageAt: number) => propSelectedTimes.some((at) => sameMillisecond(at, pageAt)),
    [propSelectedTimes],
  );

  // Segments whose Bezier handles should be displayed.
  const activeSegmentIndices = useMemo(() => {
    const indices = new Set<number>();
    if (curve.segments.length === 0) return indices;
    for (const seg of curve.segments) {
      if (isNodeSelected(seg.startPageAt) || isNodeSelected(seg.endPageAt)) {
        indices.add(seg.index);
      }
    }
    if (indices.size === 0) {
      const enclosing = curve.segments.find(
        (seg) => time >= seg.startPageAt - 1e-4 && time <= seg.endPageAt + 1e-4,
      );
      indices.add(enclosing ? enclosing.index : 0);
    }
    return indices;
  }, [curve.segments, isNodeSelected, time]);

  // Preset bar targets active segment owner(s) so clicking while only the last
  // keyframe is selected immediately updates the visible segment.
  const presetTargets = useMemo<KeyframeSelectionItem[]>(() => {
    if (curve.segments.length === 0) return [];
    const selectedNonLast = curve.segments
      .filter((seg) => isNodeSelected(seg.startPageAt))
      .map((seg) => ({ property, at: seg.startPageAt }));
    if (selectedNonLast.length > 0) return selectedNonLast;
    const firstActive = [...activeSegmentIndices].sort((a, b) => a - b)[0];
    const seg = curve.segments[firstActive ?? 0];
    return seg ? [{ property, at: seg.startPageAt }] : [];
  }, [activeSegmentIndices, curve.segments, isNodeSelected, property]);

  const activePresetEasing: KeyframeEasing | null = useMemo(() => {
    if (presetTargets.length === 0) return null;
    const firstSeg = curve.segments.find((seg) =>
      sameMillisecond(seg.startPageAt, presetTargets[0].at),
    );
    return firstSeg?.easing ?? null;
  }, [curve.segments, presetTargets]);

  function beginHeightResize(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    const startY = event.clientY;
    const origin = height;
    const win = event.currentTarget.ownerDocument.defaultView ?? window;
    const move = (moveEvent: PointerEvent) => {
      onHeightChange(
        clamp(
          Math.round(origin + (moveEvent.clientY - startY)),
          MIN_GRAPH_HEIGHT,
          MAX_GRAPH_HEIGHT,
        ),
      );
    };
    const end = () => {
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerup', end);
      win.removeEventListener('pointercancel', end);
    };
    win.addEventListener('pointermove', move);
    win.addEventListener('pointerup', end);
    win.addEventListener('pointercancel', end);
  }

  function beginHandleDrag(
    event: ReactPointerEvent<SVGGElement>,
    segment: PropertyCurveSegment,
    which: 'p1' | 'p2',
  ) {
    if (locked || event.button !== 0 || !segment.bezier) return;
    const svg = svgRef.current;
    if (!svg) return;
    event.stopPropagation();
    event.preventDefault();

    const startNode = curve.nodes[segment.index];
    const endNode = curve.nodes[segment.index + 1];
    if (!startNode || !endNode) return;

    const dt = segment.endPageAt - segment.startPageAt;
    if (dt <= 1e-6) return;
    const dv = endNode.value - startNode.value;
    const originBezier: CubicBezier = [...segment.bezier];
    const win = svg.ownerDocument.defaultView ?? window;
    const svgRect = svg.getBoundingClientRect();

    lockedRangeRef.current = { minY, maxY };
    let latestBezier: CubicBezier = [...originBezier];

    const computeNextBezier = (clientX: number, clientY: number): CubicBezier => {
      const localX = clientX - svgRect.left;
      const localY = clientY - svgRect.top;
      const targetTime = xToTime(localX);
      const targetVal = yToValue(localY);
      const next: CubicBezier = [...originBezier];

      if (mode === 'speed') {
        const vAvg = segment.averageSpeed;
        const speedTarget = Math.max(0, targetVal);
        if (which === 'p1') {
          const x1 = clamp((targetTime - segment.startPageAt) / dt, 0.05, 0.95);
          const y1 = vAvg > 1e-6 ? clamp((speedTarget / vAvg) * x1, 0, 3) : 0;
          next[0] = x1;
          next[1] = y1;
        } else {
          const x2 = clamp((targetTime - segment.startPageAt) / dt, 0.05, 0.95);
          const y2 = vAvg > 1e-6 ? clamp(1 - (speedTarget / vAvg) * (1 - x2), -2, 1) : 1;
          next[2] = x2;
          next[3] = y2;
        }
      } else {
        if (which === 'p1') {
          next[0] = clamp((targetTime - segment.startPageAt) / dt, 0.02, 0.98);
          if (Math.abs(dv) > 1e-6) {
            next[1] = clamp((targetVal - startNode.value) / dv, -2, 3);
          }
        } else {
          next[2] = clamp((targetTime - segment.startPageAt) / dt, 0.02, 0.98);
          if (Math.abs(dv) > 1e-6) {
            next[3] = clamp((targetVal - startNode.value) / dv, -2, 3);
          }
        }
      }
      return next;
    };

    const move = (moveEvent: PointerEvent) => {
      latestBezier = computeNextBezier(moveEvent.clientX, moveEvent.clientY);
      setDraftBezier({ pageAt: segment.startPageAt, bezier: latestBezier });
    };

    const end = () => {
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerup', end);
      win.removeEventListener('pointercancel', end);
      lockedRangeRef.current = null;
      setDraftBezier(null);
      const changed = latestBezier.some((val, i) => Math.abs(val - originBezier[i]) > 1e-4);
      if (changed) {
        onPatch(setKeyframeBezier(layer, property, segment.startPageAt, latestBezier));
      }
    };

    win.addEventListener('pointermove', move);
    win.addEventListener('pointerup', end);
    win.addEventListener('pointercancel', end);
  }

  function beginNodeDrag(event: ReactPointerEvent<SVGGElement>, node: PropertyCurveNode) {
    if (event.button !== 0) return;
    const svg = svgRef.current;
    if (!svg) return;
    event.stopPropagation();
    event.preventDefault();

    const clicked: KeyframeSelectionItem = { property, at: node.pageAt };
    if (event.shiftKey) {
      const exists = isNodeSelected(node.pageAt);
      const next = exists
        ? selectedKeys.filter(
            (item) => !(item.property === property && sameMillisecond(item.at, node.pageAt)),
          )
        : [...selectedKeys, clicked];
      onSelectKeys(next);
      return;
    }
    onSelectKeys([clicked]);
    if (locked) return;

    const win = svg.ownerDocument.defaultView ?? window;
    const svgRect = svg.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const canDragValue = mode === 'value' && property !== 'position';
    const snapSecondsThreshold = SNAP_THRESHOLD_PX / Math.max(1, pxPerSecond);
    const snapCandidates = allSnapTimes.filter((t) => !sameMillisecond(t, node.pageAt));

    lockedRangeRef.current = { minY, maxY };
    let moved = false;
    let latestTime = node.pageAt;
    let latestValue = node.value;

    const move = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;

      let lockHorizontal = false;
      let lockVertical = false;
      if (moveEvent.shiftKey && canDragValue) {
        if (Math.abs(dx) >= Math.abs(dy)) lockHorizontal = true;
        else lockVertical = true;
      }

      let nextTime = node.pageAt;
      let snappedTo: number | null = null;
      if (!lockVertical) {
        nextTime = xToTime(moveEvent.clientX - svgRect.left);
        if (!moveEvent.altKey) {
          let bestDiff = snapSecondsThreshold;
          for (const candidate of snapCandidates) {
            const diff = Math.abs(candidate - nextTime);
            if (diff <= bestDiff) {
              bestDiff = diff;
              snappedTo = candidate;
            }
          }
          if (snappedTo !== null) nextTime = snappedTo;
        }
      }

      let nextValue = node.value;
      if (canDragValue && !lockHorizontal) {
        nextValue = yToValue(moveEvent.clientY - svgRect.top);
        if (property === 'opacity') nextValue = clamp(nextValue, 0, 100);
        else if (property === 'scale') nextValue = clamp(nextValue, 1, 10000);
        else if (property === 'rotation') nextValue = clamp(nextValue, -3600, 3600);
      }

      latestTime = roundMilliseconds(nextTime);
      latestValue = nextValue;
      onSnapGuide(snappedTo);
      setDraftNode({ oldPageAt: node.pageAt, nextPageAt: latestTime, nextValue: latestValue });
    };

    const end = () => {
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerup', end);
      win.removeEventListener('pointercancel', end);
      lockedRangeRef.current = null;
      onSnapGuide(null);
      setDraftNode(null);
      if (moved) {
        const patch = setKeyframeValueAndTime(
          layer,
          property,
          node.pageAt,
          latestTime,
          latestValue,
        );
        if (Object.keys(patch).length > 0) {
          onPatch(patch);
          onSelectKeys([{ property, at: latestTime }]);
        }
      }
    };

    win.addEventListener('pointermove', move);
    win.addEventListener('pointerup', end);
    win.addEventListener('pointercancel', end);
  }

  function buildPathD(points: Array<{ x: number; y: number }>): string {
    if (points.length === 0) return '';
    return points
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
      .join(' ');
  }

  const showHandles = !(property === 'position' && mode === 'value');
  const midY = (minY + maxY) / 2;

  return (
    <div
      className={'effects-row effects-graph-row' + (bypassed ? ' bypassed' : '')}
      data-testid={`effects-graph-${property}`}
      data-graph-mode={mode}
      style={{ height }}
    >
      {/* Left column: mode switch, live readout, 5-preset strip & vertical axis */}
      <div className="effects-cell-left effects-graph-left">
        <div className="effects-graph-meta">
          <div className="effects-graph-mode-row">
            <div
              className="effects-graph-mode-toggle"
              role="group"
              aria-label={`${PROPERTY_LABELS[property]}曲线模式`}
            >
              <button
                type="button"
                aria-pressed={mode === 'value'}
                data-testid={`graph-mode-value-${property}`}
                className={mode === 'value' ? 'active' : ''}
                onClick={() => onModeChange('value')}
              >
                数值
              </button>
              <button
                type="button"
                aria-pressed={mode === 'speed'}
                data-testid={`graph-mode-speed-${property}`}
                className={mode === 'speed' ? 'active' : ''}
                onClick={() => onModeChange('speed')}
              >
                速率
              </button>
            </div>
            {activePresetEasing === 'bezier' && (
              <span
                className="effects-graph-custom-tag"
                data-testid={`graph-custom-tag-${property}`}
              >
                自定义
              </span>
            )}
          </div>

          <div className="effects-graph-readout" data-testid={`graph-readout-${property}`}>
            {mode === 'speed' ? (
              <span>
                速率：<strong>{formatAxisNumber(readout.value)}</strong> {readout.unit}
              </span>
            ) : readout.secondaryValue !== undefined ? (
              <span>
                {property === 'position' ? 'X/Y' : '宽/高'}：
                <strong>
                  {formatAxisNumber(readout.value)} / {formatAxisNumber(readout.secondaryValue)}
                </strong>{' '}
                {readout.unit}
              </span>
            ) : (
              <span>
                数值：<strong>{formatAxisNumber(readout.value)}</strong> {readout.unit}
              </span>
            )}
          </div>

          <div
            className="effects-graph-presets"
            role="group"
            aria-label={`${PROPERTY_LABELS[property]}快捷缓动预设`}
          >
            {PRESET_BUTTONS.map((preset) => (
              <button
                key={preset.value}
                type="button"
                disabled={locked || presetTargets.length === 0}
                className={activePresetEasing === preset.value ? 'active' : ''}
                data-testid={`graph-preset-${property}-${preset.value}`}
                title={preset.label}
                aria-label={`${PROPERTY_LABELS[property]}设为${preset.label}`}
                onClick={() => {
                  if (locked || presetTargets.length === 0) return;
                  onPatch(setKeyframesEasing(layer, presetTargets, preset.value));
                }}
              >
                {preset.short}
              </button>
            ))}
          </div>
        </div>

        <div className="effects-graph-axis">
          <span className="effects-graph-axis-label" data-testid={`graph-max-${property}`}>
            {formatAxisNumber(maxY)}
          </span>
          <button
            type="button"
            className="effects-graph-resize"
            aria-label={`调整${PROPERTY_LABELS[property]}曲线区高度`}
            title="上下拖动调整曲线区高度"
            onPointerDown={beginHeightResize}
          >
            ↕
          </button>
          <span className="effects-graph-axis-label" data-testid={`graph-min-${property}`}>
            {formatAxisNumber(minY)}
          </span>
        </div>
      </div>

      {/* Right column: synchronized SVG curve & Bezier handle canvas */}
      <div className="effects-lane effects-graph-lane" onWheel={onWheel}>
        {curve.nodes.length < 2 ? (
          <div className="effects-graph-empty" data-testid={`graph-empty-${property}`}>
            <span>至少添加 2 个关键帧后可编辑过渡曲线</span>
          </div>
        ) : (
          <>
            <svg
              ref={svgRef}
              className="effects-graph-svg"
              width={rightWidth}
              height={height}
              viewBox={`0 0 ${rightWidth} ${height}`}
              aria-label={`${PROPERTY_LABELS[property]}${mode === 'speed' ? '速率' : '数值'}曲线图`}
            >
              {/* Horizontal reference gridlines */}
              <line
                className="effects-graph-grid"
                x1={0}
                x2={rightWidth}
                y1={valueToY(maxY)}
                y2={valueToY(maxY)}
              />
              <line
                className="effects-graph-grid"
                x1={0}
                x2={rightWidth}
                y1={valueToY(midY)}
                y2={valueToY(midY)}
              />
              <line
                className="effects-graph-grid"
                x1={0}
                x2={rightWidth}
                y1={valueToY(minY)}
                y2={valueToY(minY)}
              />
              {mode === 'value' && minY < 0 && maxY > 0 && (
                <line
                  className="effects-graph-zero"
                  x1={0}
                  x2={rightWidth}
                  y1={valueToY(0)}
                  y2={valueToY(0)}
                />
              )}
              {property === 'opacity' && mode === 'value' && (minY < 0 || maxY > 100) && (
                <>
                  <line
                    className="effects-graph-limit"
                    x1={0}
                    x2={rightWidth}
                    y1={valueToY(100)}
                    y2={valueToY(100)}
                  />
                  <line
                    className="effects-graph-limit"
                    x1={0}
                    x2={rightWidth}
                    y1={valueToY(0)}
                    y2={valueToY(0)}
                  />
                </>
              )}

              {/* Segment curve paths */}
              {curve.segments.map((segment, segIdx) => {
                if (segment.points.length === 0) return null;
                const prevSeg = segIdx > 0 ? curve.segments[segIdx - 1] : null;

                // Hold segment: flat step + vertical dashed jump
                if (segment.easing === 'hold') {
                  const p0 = segment.points[0];
                  const pLast = segment.points[segment.points.length - 1];
                  const x0 = timeToX(p0.pageAt);
                  const x1 = timeToX(pLast.pageAt);
                  const y0 = valueToY(p0.value);
                  const endNode = curve.nodes[segment.index + 1];
                  const yEnd = valueToY(mode === 'speed' ? 0 : (endNode?.value ?? p0.value));
                  return (
                    <Fragment key={`seg-${segment.index}`}>
                      <path
                        className="effects-graph-line primary"
                        d={`M ${x0.toFixed(1)} ${y0.toFixed(1)} L ${x1.toFixed(1)} ${y0.toFixed(1)}`}
                      />
                      {Math.abs(yEnd - y0) > 1 && (
                        <line className="effects-graph-jump" x1={x1} x2={x1} y1={y0} y2={yEnd} />
                      )}
                    </Fragment>
                  );
                }

                const primaryCoords = segment.points.map((pt) => ({
                  x: timeToX(pt.pageAt),
                  y: valueToY(pt.value),
                }));
                const hasSecondary =
                  mode === 'value' && segment.points.some((pt) => pt.secondaryValue !== undefined);
                const secondaryCoords = hasSecondary
                  ? segment.points.map((pt) => ({
                      x: timeToX(pt.pageAt),
                      y: valueToY(pt.secondaryValue ?? pt.value),
                    }))
                  : [];

                // Speed discontinuity connector lines
                const startX = primaryCoords[0].x;
                const endX = primaryCoords[primaryCoords.length - 1].x;
                const startY = primaryCoords[0].y;
                const endY = primaryCoords[primaryCoords.length - 1].y;
                const baseY = valueToY(0);
                const prevEndY = prevSeg ? valueToY(prevSeg.endSpeed) : baseY;

                return (
                  <Fragment key={`seg-${segment.index}`}>
                    {mode === 'speed' && Math.abs(startY - prevEndY) > 1 && (
                      <line
                        className="effects-graph-jump"
                        x1={startX}
                        x2={startX}
                        y1={prevEndY}
                        y2={startY}
                      />
                    )}
                    {mode === 'speed' &&
                      segIdx === curve.segments.length - 1 &&
                      Math.abs(endY - baseY) > 1 && (
                        <line
                          className="effects-graph-jump"
                          x1={endX}
                          x2={endX}
                          y1={endY}
                          y2={baseY}
                        />
                      )}
                    {hasSecondary && (
                      <path
                        className="effects-graph-line secondary"
                        d={buildPathD(secondaryCoords)}
                      />
                    )}
                    <path
                      className="effects-graph-line primary"
                      data-testid={`curve-segment-${property}-${segment.index}`}
                      d={buildPathD(primaryCoords)}
                    />
                  </Fragment>
                );
              })}

              {/* Interactive Bezier handles for active segment(s) */}
              {showHandles &&
                curve.segments.map((segment) => {
                  if (!activeSegmentIndices.has(segment.index) || !segment.bezier) return null;
                  const startNode = curve.nodes[segment.index];
                  const endNode = curve.nodes[segment.index + 1];
                  if (!startNode || !endNode) return null;

                  const dt = segment.endPageAt - segment.startPageAt;
                  if (dt <= 1e-6) return null;
                  const [x1, y1, x2, y2] = segment.bezier;

                  let a1x: number;
                  let a1y: number;
                  let h1x: number;
                  let h1y: number;
                  let a2x: number;
                  let a2y: number;
                  let h2x: number;
                  let h2y: number;

                  if (mode === 'speed') {
                    const vAvg = segment.averageSpeed;
                    const vStart =
                      vAvg > 1e-6 ? clamp(vAvg * (y1 / Math.max(0.05, x1)), 0, maxY) : 0;
                    const vEnd =
                      vAvg > 1e-6 ? clamp(vAvg * ((1 - y2) / Math.max(0.05, 1 - x2)), 0, maxY) : 0;
                    a1x = timeToX(segment.startPageAt);
                    a1y = valueToY(vStart);
                    h1x = timeToX(segment.startPageAt + x1 * dt);
                    h1y = a1y;
                    a2x = timeToX(segment.endPageAt);
                    a2y = valueToY(vEnd);
                    h2x = timeToX(segment.startPageAt + x2 * dt);
                    h2y = a2y;
                  } else {
                    const dv = endNode.value - startNode.value;
                    a1x = timeToX(segment.startPageAt);
                    a1y = valueToY(startNode.value);
                    h1x = timeToX(segment.startPageAt + x1 * dt);
                    h1y = valueToY(startNode.value + y1 * dv);
                    a2x = timeToX(segment.endPageAt);
                    a2y = valueToY(endNode.value);
                    h2x = timeToX(segment.startPageAt + x2 * dt);
                    h2y = valueToY(startNode.value + y2 * dv);
                  }

                  return (
                    <g key={`handles-${segment.index}`} className="effects-graph-handles">
                      <line className="effects-handle-stem" x1={a1x} y1={a1y} x2={h1x} y2={h1y} />
                      <line className="effects-handle-stem" x1={a2x} y1={a2y} x2={h2x} y2={h2y} />
                      <g
                        className="effects-handle-knob"
                        data-testid="curve-handle-p1"
                        data-property={property}
                        data-segment={segment.index}
                        transform={`translate(${h1x}, ${h1y})`}
                        onPointerDown={(e) => beginHandleDrag(e, segment, 'p1')}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          onPatch(
                            setKeyframesEasing(
                              layer,
                              [{ property, at: segment.startPageAt }],
                              'ease-in-out',
                            ),
                          );
                        }}
                      >
                        <title>{`出段贝塞尔手柄 P1（双击重置为缓入缓出；当前 ${x1.toFixed(2)}, ${y1.toFixed(2)}）`}</title>
                        <circle className="effects-handle-hit" r={9} />
                        <circle className="effects-handle-dot" r={4} />
                      </g>
                      <g
                        className="effects-handle-knob"
                        data-testid="curve-handle-p2"
                        data-property={property}
                        data-segment={segment.index}
                        transform={`translate(${h2x}, ${h2y})`}
                        onPointerDown={(e) => beginHandleDrag(e, segment, 'p2')}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          onPatch(
                            setKeyframesEasing(
                              layer,
                              [{ property, at: segment.startPageAt }],
                              'ease-in-out',
                            ),
                          );
                        }}
                      >
                        <title>{`入段贝塞尔手柄 P2（双击重置为缓入缓出；当前 ${x2.toFixed(2)}, ${y2.toFixed(2)}）`}</title>
                        <circle className="effects-handle-hit" r={9} />
                        <circle className="effects-handle-dot" r={4} />
                      </g>
                    </g>
                  );
                })}

              {/* Keyframe nodes */}
              {curve.nodes.map((node) => {
                const cx = timeToX(node.pageAt);
                const cy = valueToY(node.value);
                const selected = isNodeSelected(node.pageAt);
                return (
                  <g
                    key={`node-${node.index}-${node.pageAt}`}
                    className={'effects-graph-node' + (selected ? ' selected' : '')}
                    data-testid="curve-node"
                    data-property={property}
                    data-at={node.pageAt}
                    data-selected={selected ? 'true' : 'false'}
                    transform={`translate(${cx}, ${cy})`}
                    onPointerDown={(e) => beginNodeDrag(e, node)}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      onSeek(node.pageAt);
                    }}
                    onContextMenu={(e) => onOpenContextMenu(e, { property, at: node.pageAt })}
                  >
                    <title>
                      {`${PROPERTY_LABELS[property]}关键帧 @ ${formatSeconds(node.pageAt)}（${mode === 'speed' ? '左右拖动改时' : property === 'position' ? '左右拖动改时' : '拖动改时/改值，Shift 锁定单轴'}）`}
                    </title>
                    <circle className="effects-node-hit" r={8} />
                    <circle className="effects-node-dot" r={selected ? 4.5 : 3.6} />
                  </g>
                );
              })}
            </svg>
            {property === 'position' && mode === 'value' && (
              <span className="effects-graph-readonly-pill">
                只读预览（X 实线 / Y 虚线）· 切至速率模式拖拽手柄
              </span>
            )}
          </>
        )}
      </div>
    </div>
  );
}
