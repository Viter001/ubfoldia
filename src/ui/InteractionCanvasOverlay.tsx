import { useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import type { Hotspot, Layer, Page, Project } from '../core/project';
import { sampleLayerEffects } from '../core/effects';
import { layerVisualTransform } from '../player/Playback';

function layerOverlayBoxStyle(layer: Layer): CSSProperties {
  const sampled = sampleLayerEffects(layer, 0);
  const transform = layerVisualTransform(layer, sampled);
  return {
    left: layer.x,
    top: layer.y,
    width: layer.width,
    height: layer.height,
    transformOrigin: `${layer.pivot.x * 100}% ${layer.pivot.y * 100}%`,
    ...(transform ? { transform } : {}),
  };
}

type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
const HANDLES: ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const MIN_HOTSPOT_SIZE = 16;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function InteractionCanvasOverlay({
  project,
  page,
  selectedHotspotId,
  highlightedHotspotIds,
  highlightedLayerIds,
  drawingPolygon,
  polygonDraft,
  pickingLayer,
  onSelectHotspot,
  onPatchHotspot,
  onAddPolygonPoint,
  onFinishPolygon,
  onConvertLayer,
}: {
  project: Project;
  page: Page;
  selectedHotspotId: string | null;
  highlightedHotspotIds: ReadonlySet<string>;
  highlightedLayerIds: ReadonlySet<string>;
  drawingPolygon: boolean;
  polygonDraft: Array<{ x: number; y: number }>;
  pickingLayer: boolean;
  onSelectHotspot: (id: string) => void;
  onPatchHotspot: (hotspotId: string, patch: Partial<Hotspot>) => void;
  onAddPolygonPoint: (point: { x: number; y: number }) => void;
  onFinishPolygon: () => void;
  onConvertLayer: (layerId: string) => void;
}) {
  const [rectDraft, setRectDraft] = useState<{
    id: string;
    rect: NonNullable<Hotspot['rect']>;
  } | null>(null);
  const [polyDraft, setPolyDraft] = useState<{
    id: string;
    points: Array<{ x: number; y: number }>;
  } | null>(null);

  const hotspots = page.hotspots ?? [];
  const boundLayerIds = new Set(
    hotspots
      .filter((item) => item.kind === 'layer' && item.targetLayerId)
      .map((item) => item.targetLayerId!),
  );

  function toStagePoint(
    clientX: number,
    clientY: number,
    stageElement: Element | null,
  ): { x: number; y: number } | null {
    const box = stageElement?.getBoundingClientRect();
    if (!box || box.width <= 0 || box.height <= 0) return null;
    return {
      x: round1(clamp(((clientX - box.left) / box.width) * project.width, 0, project.width)),
      y: round1(clamp(((clientY - box.top) / box.height) * project.height, 0, project.height)),
    };
  }

  function startRectDrag(
    event: ReactPointerEvent<HTMLElement>,
    hotspot: Hotspot,
    handle?: ResizeHandle,
  ) {
    if (event.button !== 0 || !hotspot.rect) return;
    event.stopPropagation();
    onSelectHotspot(hotspot.id);
    const target = event.currentTarget;
    const stageEl = target.closest('.scene');
    const stageBox = stageEl?.getBoundingClientRect();
    if (!stageBox || stageBox.width <= 0 || stageBox.height <= 0) return;
    target.setPointerCapture(event.pointerId);
    const scaleX = project.width / stageBox.width;
    const scaleY = project.height / stageBox.height;
    const startX = event.clientX;
    const startY = event.clientY;
    const initial = hotspot.rect;
    let latest = initial;
    let moved = false;
    const move = (moveEvent: PointerEvent) => {
      const dx = (moveEvent.clientX - startX) * scaleX;
      const dy = (moveEvent.clientY - startY) * scaleY;
      if (!moved && Math.hypot(dx, dy) < 1) return;
      moved = true;
      if (!handle) {
        latest = {
          x: round1(clamp(initial.x + dx, 0, Math.max(0, project.width - initial.width))),
          y: round1(clamp(initial.y + dy, 0, Math.max(0, project.height - initial.height))),
          width: initial.width,
          height: initial.height,
        };
      } else {
        let left = initial.x;
        let top = initial.y;
        let right = initial.x + initial.width;
        let bottom = initial.y + initial.height;
        if (handle.includes('w')) left = clamp(initial.x + dx, 0, right - MIN_HOTSPOT_SIZE);
        if (handle.includes('e')) right = clamp(right + dx, left + MIN_HOTSPOT_SIZE, project.width);
        if (handle.includes('n')) top = clamp(initial.y + dy, 0, bottom - MIN_HOTSPOT_SIZE);
        if (handle.includes('s'))
          bottom = clamp(bottom + dy, top + MIN_HOTSPOT_SIZE, project.height);
        latest = {
          x: round1(left),
          y: round1(top),
          width: round1(right - left),
          height: round1(bottom - top),
        };
      }
      setRectDraft({ id: hotspot.id, rect: latest });
    };
    const finish = (endEvent: PointerEvent) => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', finish);
      target.removeEventListener('pointercancel', finish);
      setRectDraft(null);
      if (endEvent.type === 'pointerup' && moved) onPatchHotspot(hotspot.id, { rect: latest });
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', finish);
    target.addEventListener('pointercancel', finish);
  }

  function startVertexDrag(
    event: ReactPointerEvent<SVGCircleElement>,
    hotspot: Hotspot,
    vertexIndex: number,
  ) {
    if (event.button !== 0 || !hotspot.points) return;
    event.stopPropagation();
    onSelectHotspot(hotspot.id);
    const target = event.currentTarget;
    const stageEl = target.closest('.scene');
    if (!stageEl) return;
    target.setPointerCapture(event.pointerId);
    const initialPoints = hotspot.points;
    let latestPoints = initialPoints;
    let moved = false;
    const move = (moveEvent: PointerEvent) => {
      const pt = toStagePoint(moveEvent.clientX, moveEvent.clientY, stageEl);
      if (!pt) return;
      moved = true;
      latestPoints = initialPoints.map((item, idx) => (idx === vertexIndex ? pt : item));
      setPolyDraft({ id: hotspot.id, points: latestPoints });
    };
    const finish = (endEvent: PointerEvent) => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', finish);
      target.removeEventListener('pointercancel', finish);
      setPolyDraft(null);
      if (endEvent.type === 'pointerup' && moved)
        onPatchHotspot(hotspot.id, { points: latestPoints });
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', finish);
    target.addEventListener('pointercancel', finish);
  }

  return (
    <div className="interaction-canvas-overlays">
      {hotspots.map((hotspot) => {
        const selected = hotspot.id === selectedHotspotId;
        const linked =
          highlightedHotspotIds.has(hotspot.id) ||
          (hotspot.kind === 'layer' &&
            !!hotspot.targetLayerId &&
            highlightedLayerIds.has(hotspot.targetLayerId));
        if (hotspot.kind === 'rect' && hotspot.rect) {
          const rect = rectDraft?.id === hotspot.id ? rectDraft.rect : hotspot.rect;
          return (
            <div
              key={hotspot.id}
              data-design-hotspot={hotspot.id}
              className={
                'interaction-hotspot-rect' +
                (selected ? ' selected' : '') +
                (linked ? ' is-linked-highlight' : '') +
                (hotspot.enabled === false ? ' disabled' : '')
              }
              style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
              onPointerDown={(event) => startRectDrag(event, hotspot)}
            >
              <span className="interaction-hotspot-tag">{hotspot.name}</span>
              {selected &&
                HANDLES.map((handle) => (
                  <span
                    key={handle}
                    className={'interaction-hotspot-handle ' + handle}
                    onPointerDown={(event) => startRectDrag(event, hotspot, handle)}
                  />
                ))}
            </div>
          );
        }
        if (hotspot.kind === 'layer' && hotspot.targetLayerId) {
          const layer = page.layers.find((item) => item.id === hotspot.targetLayerId);
          if (!layer) return null;
          return (
            <button
              key={hotspot.id}
              type="button"
              data-design-hotspot={hotspot.id}
              className={
                'interaction-hotspot-layer' +
                (selected ? ' selected' : '') +
                (linked ? ' is-linked-highlight' : '') +
                (hotspot.enabled === false ? ' disabled' : '')
              }
              style={layerOverlayBoxStyle(layer)}
              onClick={(event) => {
                event.stopPropagation();
                onSelectHotspot(hotspot.id);
              }}
            >
              <span className="interaction-hotspot-tag cyan">{hotspot.name}</span>
            </button>
          );
        }
        if (hotspot.kind === 'polygon' && hotspot.points?.length) {
          const points = polyDraft?.id === hotspot.id ? polyDraft.points : hotspot.points;
          const labelPoint = points[0];
          return (
            <svg
              key={hotspot.id}
              className="interaction-hotspot-svg"
              width={project.width}
              height={project.height}
              viewBox={'0 0 ' + project.width + ' ' + project.height}
            >
              <polygon
                data-design-hotspot={hotspot.id}
                className={
                  'interaction-hotspot-poly' +
                  (selected ? ' selected' : '') +
                  (linked ? ' is-linked-highlight' : '')
                }
                points={points.map((pt) => pt.x + ',' + pt.y).join(' ')}
                onClick={(event) => {
                  event.stopPropagation();
                  onSelectHotspot(hotspot.id);
                }}
              />
              {labelPoint && (
                <text
                  x={labelPoint.x + 6}
                  y={Math.max(18, labelPoint.y - 6)}
                  className="interaction-hotspot-svg-label"
                >
                  {hotspot.name}
                </text>
              )}
              {selected &&
                points.map((pt, index) => (
                  <circle
                    key={index}
                    cx={pt.x}
                    cy={pt.y}
                    r={7}
                    className="interaction-hotspot-vertex"
                    onPointerDown={(event) => startVertexDrag(event, hotspot, index)}
                  />
                ))}
            </svg>
          );
        }
        return null;
      })}

      {/* Highlight unbound layers referenced by set-layer-visible actions */}
      {page.layers
        .filter((layer) => !boundLayerIds.has(layer.id) && highlightedLayerIds.has(layer.id))
        .map((layer) => (
          <div
            key={'hl-' + layer.id}
            className="interaction-hotspot-layer is-linked-highlight readonly"
            style={{ left: layer.x, top: layer.y, width: layer.width, height: layer.height }}
          >
            <span className="interaction-hotspot-tag cyan">{layer.name}</span>
          </div>
        ))}

      {/* Layer-to-hotspot conversion picker mode */}
      {pickingLayer &&
        page.layers
          .filter((layer) => !boundLayerIds.has(layer.id))
          .map((layer) => (
            <button
              key={'pick-' + layer.id}
              type="button"
              className="interaction-layer-pick"
              style={layerOverlayBoxStyle(layer)}
              onClick={(event) => {
                event.stopPropagation();
                onConvertLayer(layer.id);
              }}
            >
              <span className="interaction-hotspot-tag cyan">＋ 转为可点图层：{layer.name}</span>
            </button>
          ))}

      {/* Polygon drawing capture overlay */}
      {drawingPolygon && (
        <div
          className="interaction-polygon-draw"
          aria-label="多边形热区绘制层"
          onClick={(event) => {
            event.stopPropagation();
            const pt = toStagePoint(event.clientX, event.clientY, event.currentTarget);
            if (pt) onAddPolygonPoint(pt);
          }}
          onDoubleClick={(event) => {
            event.stopPropagation();
            if (polygonDraft.length >= 3) onFinishPolygon();
          }}
        >
          {polygonDraft.length > 0 && (
            <svg
              className="interaction-hotspot-svg"
              width={project.width}
              height={project.height}
              viewBox={'0 0 ' + project.width + ' ' + project.height}
            >
              <polyline
                className="interaction-hotspot-draft-line"
                points={polygonDraft.map((pt) => pt.x + ',' + pt.y).join(' ')}
              />
              {polygonDraft.map((pt, index) => (
                <circle
                  key={index}
                  cx={pt.x}
                  cy={pt.y}
                  r={6}
                  className="interaction-hotspot-vertex"
                />
              ))}
            </svg>
          )}
        </div>
      )}
    </div>
  );
}
