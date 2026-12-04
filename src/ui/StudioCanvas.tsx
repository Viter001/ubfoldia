import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type DragEvent as ReactDragEvent,
  type WheelEvent as ReactWheelEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import type { Asset, Project } from '../core/project';
import {
  defaultAdjustments,
  type StudioDocument,
  type StudioDraft,
  type StudioImageLayer,
  type StudioLayer,
  type StudioPaintLayer,
  type StudioShapeLayer,
  type StudioTextLayer,
  type StudioTool,
} from '../core/studio-model';
import { createTextStyle } from '../core/text-style';
import {
  alphaBounds,
  brushStamp,
  combineCoverage,
  coverageBounds,
  createCoverage,
  featherCoverage,
  hexToRgb,
  invertCoverage,
  maskPlaneFromImageData,
  maskPlaneToImageData,
  magicWandCoverage,
  padRect,
  polygonCoverage,
  rectCoverage,
  rgbToHex,
  subtractSelectionFromMask,
  type BrushStamp,
  type Coverage,
  type PixelPlane,
  type Point,
  type Rect,
  type SelectionMode,
} from '../core/studio-pixel';
import {
  clampPan,
  computeViewportTransform,
  solvePositionSnap,
  zoomAroundPoint,
  type ResizeHandleId,
  type SnapGuide,
} from '../core/canvas-geometry';
import {
  clipCanvasToCoverage,
  collectStudioSnapTargets,
  cropCanvas,
  hitStudioLayer,
  renderStudioDocument,
  solveStudioResize,
  solveStudioRotation,
  studioDocToSourcePoint,
  studioDocToSourceTransform,
  studioLayerAabb,
  studioLayerDocToLocal,
  studioLayerHandles,
  studioLayerLocalToDoc,
  studioLayerMatrix,
  studioRotationHandle,
  studioSourceToDocTransform,
  studioSourceScale,
  studioSourceRect,
  StudioRenderer,
  type StudioAssetImage,
  type StudioPixelImage,
  type StudioRenderSource,
} from './studio-render';
import { dragAssetId, isAssetDrag, previewDragAssetId } from './asset-drag';
import { assetURL } from './api';
import { hasWorkbenchModal } from './shortcut-routing';
import { ownsNativeSpace } from './shortcuts';
import './studio-canvas.css';

/** Tool parameters shared with the right-hand inspector (owned by the workspace). */
export type StudioToolOptions = {
  /** Brush diameter in document pixels (1..512). */
  size: number;
  /** 0 = soft edge, 1 = hard edge. */
  hardness: number;
  /** Brush opacity 0..1. */
  opacity: number;
  color: string;
  /** Magic-wand per-channel tolerance 0..255. */
  tolerance: number;
  contiguous: boolean;
  /** Selection feather radius in pixels. */
  feather: number;
  /** One-click background removal after a wand click. */
  instantWand: boolean;
  shape: StudioShapeLayer['shape'];
  grid: boolean;
  snap: boolean;
  /** 原图对比：the selected image layer renders without mask/adjustments. */
  compare: boolean;
};

export type StudioCanvasProps = {
  active: boolean;
  draft: StudioDraft;
  project: Project;
  missing: string[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onChange: (draft: StudioDraft) => void;
  onSelectionChange: (hasSelection: boolean) => void;
  onDropImage: (assetId: string) => void;
  tool: StudioTool;
  options: StudioToolOptions;
  onColor: (color: string) => void;
  onError: (message: string) => void;
};

export type StudioCanvasHandle = {
  /** Composite PNG data URL in document pixels. */
  output(scope: 'all' | 'layer' | 'selection', trim: boolean, padding: number): Promise<string>;
  clearSelection(): void;
  invertSelection(): void;
  /** Delete selected pixels from the active mask/paint layer. */
  eraseSelection(): void;
  /** Crop the canvas to the visible content's transparent bounds. */
  trimCanvas(): Promise<void>;
  /** Reset zoom/pan to fit the viewport. */
  fit(): void;
  /** Delete key routing: a live selection takes precedence over layer delete. */
  hasSelection(): boolean;
};

type DraftPatch = { id: string; patch: Partial<StudioLayer> };

type PixelEntry = {
  canvas: HTMLCanvasElement;
  /** Data URL the entry came from; empty when created locally for a new mask/paint. */
  source: string;
  width: number;
  height: number;
  revision: number;
};

type StrokeMode = 'mask-erase' | 'mask-restore' | 'paint' | 'eraser';

type BrushStroke = {
  entry: PixelEntry;
  stamp: HTMLCanvasElement;
  radius: number;
  composite: GlobalCompositeOperation;
  toTarget: (docPoint: Point) => Point;
  last: Point | null;
};

type TextEdit = {
  layerId: string;
  left: number;
  top: number;
  width: number;
  height: number;
  fontSize: number;
  value: string;
};

type LayerBaseFields = {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  flipX: boolean;
  flipY: boolean;
  opacity: number;
  blendMode: 'normal';
  adjustments: ReturnType<typeof defaultAdjustments>;
};

const HANDLE_IDS: ResizeHandleId[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const HANDLE_CURSOR: Record<ResizeHandleId, string> = {
  nw: 'nwse-resize',
  n: 'ns-resize',
  ne: 'nesw-resize',
  e: 'ew-resize',
  se: 'nwse-resize',
  s: 'ns-resize',
  sw: 'nesw-resize',
  w: 'ew-resize',
};
const GRID_STEP = 32;
const MIN_SHAPE = 2;
const ZOOM_MIN = 0.05;
const ZOOM_MAX = 8;
const HANDLE_HIT_SCREEN = 10;
const ROTATE_OFFSET_SCREEN = 26;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function createSurface(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('CANVAS_UNAVAILABLE');
  return ctx;
}

function isEmptyCoverage(coverage: Coverage): boolean {
  for (let index = 0; index < coverage.data.length; index += 1) {
    if (coverage.data[index] !== 0) return false;
  }
  return true;
}

function coverageAt(coverage: Coverage, x: number, y: number): number {
  const px = Math.floor(x);
  const py = Math.floor(y);
  if (px < 0 || py < 0 || px >= coverage.width || py >= coverage.height) return 0;
  return coverage.data[py * coverage.width + px];
}

function layerBase(
  id: string,
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
): LayerBaseFields {
  return {
    id,
    name,
    visible: true,
    locked: false,
    x,
    y,
    width: Math.max(1, width),
    height: Math.max(1, height),
    rotation: 0,
    flipX: false,
    flipY: false,
    opacity: 1,
    blendMode: 'normal',
    adjustments: defaultAdjustments(),
  };
}

function createPaintLayer(doc: StudioDocument): StudioPaintLayer {
  return {
    ...layerBase(crypto.randomUUID(), '补色层', 0, 0, doc.width, doc.height),
    type: 'paint',
    hasPixels: false,
  };
}

function createTextLayer(doc: StudioDocument, point: Point, text = '文字'): StudioTextLayer {
  const style = createTextStyle({ text });
  const width = Math.max(64, Math.min(320, doc.width - point.x));
  const height = Math.max(style.fontSize * style.lineHeight + 8, style.fontSize + 8);
  return {
    ...layerBase(
      crypto.randomUUID(),
      (text.trim() || '文字').slice(0, 24),
      point.x,
      point.y,
      width,
      height,
    ),
    type: 'text',
    style,
  };
}

function createShapeLayer(
  doc: StudioDocument,
  shape: StudioShapeLayer['shape'],
  start: Point,
  end: Point,
  color: string,
): StudioShapeLayer {
  const x = Math.min(start.x, end.x);
  const y = Math.min(start.y, end.y);
  const width = Math.max(MIN_SHAPE, Math.abs(end.x - start.x));
  const height = Math.max(MIN_SHAPE, Math.abs(end.y - start.y));
  const line = shape === 'line' || shape === 'arrow';
  const names: Record<StudioShapeLayer['shape'], string> = {
    rect: '矩形',
    'rounded-rect': '圆角矩形',
    ellipse: '椭圆',
    line: '直线',
    arrow: '箭头',
  };
  void doc;
  return {
    ...layerBase(crypto.randomUUID(), names[shape], x, y, width, height),
    type: 'shape',
    shape,
    fill: line ? null : color,
    stroke: line ? color : null,
    strokeWidth: line ? 4 : 0,
    cornerRadius: shape === 'rounded-rect' ? 16 : 0,
    flipX: end.x < start.x,
    flipY: end.y < start.y,
  };
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function buildStampCanvas(size: number, stamp: BrushStamp, color: string): HTMLCanvasElement {
  const canvas = createSurface(size, size);
  const ctx = context2d(canvas);
  const rgb = hexToRgb(color);
  const image = ctx.createImageData(size, size);
  for (let index = 0; index < stamp.data.length; index += 1) {
    image.data[index * 4] = rgb.r;
    image.data[index * 4 + 1] = rgb.g;
    image.data[index * 4 + 2] = rgb.b;
    image.data[index * 4 + 3] = stamp.data[index];
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function buildTintCanvas(coverage: Coverage): HTMLCanvasElement {
  // Preview-only tint: cap the buffer so a 4K/8K selection does not allocate a
  // full-resolution overlay. The overlay is drawn scaled to document pixels.
  const scale = Math.min(1, 2048 / Math.max(1, coverage.width, coverage.height));
  const width = Math.max(1, Math.round(coverage.width * scale));
  const height = Math.max(1, Math.round(coverage.height * scale));
  const canvas = createSurface(width, height);
  const ctx = context2d(canvas);
  const image = ctx.createImageData(width, height);
  for (let y = 0; y < height; y += 1) {
    const sourceY = Math.min(coverage.height - 1, Math.floor((y + 0.5) / scale));
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.min(coverage.width - 1, Math.floor((x + 0.5) / scale));
      const value = coverage.data[sourceY * coverage.width + sourceX];
      if (!value) continue;
      const index = (y * width + x) * 4;
      image.data[index] = 74;
      image.data[index + 1] = 158;
      image.data[index + 2] = 255;
      image.data[index + 3] = Math.round(value * 0.35);
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function imageDropSize(asset: Asset, doc: StudioDocument): { width: number; height: number } {
  const width = asset.width ?? Math.min(doc.width * 0.3, 320);
  const height = asset.height ?? Math.round((width * doc.height) / Math.max(1, doc.width));
  const ratio = Math.min(1, doc.width / Math.max(1, width), doc.height / Math.max(1, height));
  return { width: width * ratio, height: height * ratio };
}

export const StudioCanvas = forwardRef<StudioCanvasHandle, StudioCanvasProps>(
  function StudioCanvas(props, ref) {
    const {
      active,
      draft,
      project,
      missing,
      selectedId,
      tool,
      options,
      onChange,
      onSelectionChange,
      onSelect,
      onError,
      onColor,
      onDropImage,
    } = props;
    const doc = draft.doc;
    const viewportRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const overlayRef = useRef<HTMLCanvasElement>(null);
    const rendererRef = useRef<StudioRenderer | null>(null);
    if (!rendererRef.current) rendererRef.current = new StudioRenderer();
    const pixelStore = useRef(new Map<string, PixelEntry>());
    const pendingPixels = useRef(new Map<string, Promise<void>>());
    const pixelEpoch = useRef(0);
    const assetStore = useRef(new Map<string, StudioAssetImage>());
    const pendingAssets = useRef(new Map<string, Promise<void>>());
    const sourcePixelCache = useRef(new Map<string, { version: number; plane: PixelPlane }>());
    const stampCache = useRef(new Map<string, HTMLCanvasElement>());
    const tintRef = useRef<HTMLCanvasElement | null>(null);
    const selectionRef = useRef<Coverage | null>(null);
    const dragRef = useRef<DraftPatch | null>(null);
    const brushLayerRef = useRef<{ layer: StudioPaintLayer; index: number } | null>(null);
    const viewRef = useRef<ReturnType<typeof computeViewportTransform> | null>(null);
    const sizeRef = useRef({ width: 720, height: 420 });
    const spaceRef = useRef(false);
    const textEditRef = useRef<TextEdit | null>(null);
    const hoverCursorRef = useRef<string>('');
    const latest = useRef({ onChange, onSelect, onError, onColor, onSelectionChange });
    latest.current = { onChange, onSelect, onError, onColor, onSelectionChange };
    const latestDraft = useRef<StudioDraft>(draft);
    latestDraft.current = draft;
    const latestProject = useRef(project);
    latestProject.current = project;

    const [size, setSize] = useState({ width: 720, height: 420 });
    const [zoomMode, setZoomMode] = useState<'fit' | 'custom'>('fit');
    const [zoom, setZoom] = useState(1);
    const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
    const [dragPatch, setDragPatch] = useState<DraftPatch | null>(null);
    const [guides, setGuides] = useState<SnapGuide[]>([]);
    const [readout, setReadout] = useState<{ text: string; x: number; y: number } | null>(null);
    const [selectionVersion, setSelectionVersion] = useState(0);
    const [marquee, setMarquee] = useState<{ rect?: Rect; points?: Point[] } | null>(null);
    const [textEdit, setTextEdit] = useState<TextEdit | null>(null);
    const [notice, setNotice] = useState<{ text: string } | null>(null);
    const [drop, setDrop] = useState<{ point: Point; width: number; height: number } | null>(null);
    const [pixelRevision, setPixelRevision] = useState(0);
    const [assetRevision, setAssetRevision] = useState(0);
    const [spaceHeld, setSpaceHeld] = useState(false);
    const [panning, setPanning] = useState(false);
    const [cursor, setCursor] = useState('default');

    const selectedLayer = useMemo(
      () => doc.layers.find((layer) => layer.id === selectedId) ?? null,
      [doc.layers, selectedId],
    );
    const selectedIdRef = useRef(selectedId);
    selectedIdRef.current = selectedId;
    const selectedLayerRef = useRef<StudioLayer | null>(null);

    const displayDoc = useMemo(() => {
      if (!dragPatch) return doc;
      return {
        ...doc,
        layers: doc.layers.map((layer) =>
          layer.id === dragPatch.id ? ({ ...layer, ...dragPatch.patch } as StudioLayer) : layer,
        ),
      };
    }, [doc, dragPatch]);
    const displayDocRef = useRef(displayDoc);
    displayDocRef.current = displayDoc;

    const selectedDisplayLayer = useMemo(
      () =>
        selectedId ? (displayDoc.layers.find((layer) => layer.id === selectedId) ?? null) : null,
      [displayDoc.layers, selectedId],
    );
    selectedLayerRef.current = selectedLayer;

    const view = useMemo(
      () =>
        computeViewportTransform({
          viewportWidth: size.width,
          viewportHeight: size.height,
          pageWidth: displayDoc.width,
          pageHeight: displayDoc.height,
          zoomMode,
          zoom,
          panX: pan.x,
          panY: pan.y,
          padding: 28,
        }),
      [size.width, size.height, displayDoc.width, displayDoc.height, zoomMode, zoom, pan.x, pan.y],
    );
    viewRef.current = view;
    sizeRef.current = size;

    const emit = useCallback((next: StudioDraft) => {
      latestDraft.current = next;
      latest.current.onChange(next);
    }, []);

    const notify = useCallback((text: string) => {
      setNotice({ text });
      window.setTimeout(
        () => setNotice((current) => (current?.text === text ? null : current)),
        2600,
      );
    }, []);

    const renderSource = useMemo<StudioRenderSource>(
      () => ({
        asset: (assetId) => assetStore.current.get(assetId) ?? null,
        mask: (layerId) => {
          const entry = pixelStore.current.get('masks/' + layerId + '.png');
          return entry ? toPixelImage(entry) : null;
        },
        paint: (layerId) => {
          const entry = pixelStore.current.get('paint/' + layerId + '.png');
          return entry ? toPixelImage(entry) : null;
        },
      }),
      [],
    );
    const renderSourceRef = useRef(renderSource);
    renderSourceRef.current = renderSource;

    // ---- assets -------------------------------------------------------------

    const assetKey = JSON.stringify(
      project.assets
        .filter((asset) => asset.kind === 'image' && !missing.includes(asset.id))
        .map((asset) => [asset.id, asset.contentVersion ?? 0]),
    );

    useLayoutEffect(() => {
      let cancelled = false;
      const entries = JSON.parse(assetKey) as [string, number][];
      const wanted = new Set(entries.map(([id]) => id));
      const pending = pendingAssets.current;
      const project = latestProject.current;
      for (const [id, version] of entries) {
        const current = assetStore.current.get(id);
        if (current && current.version === version) continue;
        sourcePixelCache.current.delete(id);
        const url = assetURL(project, id);
        // Prefer a CORS-clean image so the canvas stays readable for export.
        // A protocol without Access-Control-Allow-Origin still gets a plain
        // (tainted) image for preview; export reports the limitation instead of
        // failing silently.
        const load = async (cors: boolean): Promise<HTMLImageElement> => {
          const image = new Image();
          if (cors) image.crossOrigin = 'anonymous';
          image.src = url;
          await image.decode();
          return image;
        };
        const request = load(true)
          .catch((error) => {
            if (cancelled) throw error;
            return load(false);
          })
          .then((image) => {
            if (cancelled) return;
            assetStore.current.set(id, {
              image,
              width: image.naturalWidth,
              height: image.naturalHeight,
              version,
            });
            sourcePixelCache.current.delete(id);
            setAssetRevision((value) => value + 1);
          })
          .catch(() => {
            if (cancelled) return;
            assetStore.current.delete(id);
            sourcePixelCache.current.delete(id);
            setAssetRevision((value) => value + 1);
          })
          .finally(() => {
            if (pending.get(id) === request) pending.delete(id);
          });
        pending.set(id, request);
      }
      for (const id of [...assetStore.current.keys()]) {
        if (!wanted.has(id)) {
          assetStore.current.delete(id);
          sourcePixelCache.current.delete(id);
          setAssetRevision((value) => value + 1);
        }
      }
      return () => {
        cancelled = true;
        pending.clear();
      };
    }, [assetKey]);

    // ---- pixel planes -------------------------------------------------------

    const bumpPixels = useCallback(() => setPixelRevision((value) => value + 1), []);

    useLayoutEffect(() => {
      let cancelled = false;
      const pixels = draft.pixels;
      const pending = pendingPixels.current;
      const started = new Map<string, Promise<void>>();
      let removed = false;
      for (const [key, entry] of pixelStore.current) {
        if (pixels[key] !== entry.source) {
          pixelStore.current.delete(key);
          removed = true;
        }
      }
      if (removed) bumpPixels();
      for (const [key, url] of Object.entries(pixels)) {
        const existing = pixelStore.current.get(key);
        if (existing && existing.source === url) continue;
        const image = new Image();
        image.src = url;
        const decoding = image
          .decode()
          .then(() => {
            if (cancelled || latestDraft.current.pixels[key] !== url) return;
            const canvas = createSurface(image.naturalWidth, image.naturalHeight);
            context2d(canvas).drawImage(image, 0, 0);
            pixelStore.current.set(key, {
              canvas,
              source: url,
              width: canvas.width,
              height: canvas.height,
              revision: ++pixelEpoch.current,
            });
            bumpPixels();
          })
          .catch(() => {
            if (!cancelled) latest.current.onError('无法载入处理稿的像素图层');
          })
          .finally(() => {
            if (pending.get(key) === decoding) pending.delete(key);
          });
        started.set(key, decoding);
        pending.set(key, decoding);
      }
      return () => {
        cancelled = true;
        for (const [key, decoding] of started) {
          if (pending.get(key) === decoding) pending.delete(key);
        }
      };
    }, [draft.pixels, bumpPixels]);

    useEffect(() => {
      selectionRef.current = null;
      latest.current.onSelectionChange(false);
      tintRef.current = null;
      setSelectionVersion((value) => value + 1);
      setTextEdit(null);
      textEditRef.current = null;
    }, [draft.doc.id, draft.doc.width, draft.doc.height]);

    useEffect(() => {
      textEditRef.current = textEdit;
    }, [textEdit]);

    useEffect(() => {
      if (!textEdit) return;
      if (!doc.layers.some((layer) => layer.id === textEdit.layerId)) {
        setTextEdit(null);
        textEditRef.current = null;
      }
    }, [doc.layers, textEdit]);

    // ---- pointers -----------------------------------------------------------

    const pointerToScreen = useCallback((clientX: number, clientY: number): Point => {
      const rect = viewportRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return { x: clientX - rect.left, y: clientY - rect.top };
    }, []);

    const screenToDoc = useCallback(
      (clientX: number, clientY: number): Point => {
        const current = viewRef.current;
        const screen = pointerToScreen(clientX, clientY);
        if (!current) return { x: 0, y: 0 };
        return {
          x: (screen.x - current.originX) / Math.max(1e-6, current.effectiveScale),
          y: (screen.y - current.originY) / Math.max(1e-6, current.effectiveScale),
        };
      },
      [pointerToScreen],
    );

    const docToScreen = useCallback((point: Point): Point => {
      const current = viewRef.current;
      if (!current) return { x: 0, y: 0 };
      return {
        x: current.originX + point.x * current.effectiveScale,
        y: current.originY + point.y * current.effectiveScale,
      };
    }, []);

    // ---- rendering ----------------------------------------------------------

    const drawOverlay = useCallback(
      (ctx: CanvasRenderingContext2D, dpr: number) => {
        const current = viewRef.current;
        const overlay = overlayRef.current;
        if (!current || !overlay) return;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, overlay.width, overlay.height);
        const active = displayDocRef.current;
        ctx.setTransform(
          dpr * current.effectiveScale,
          0,
          0,
          dpr * current.effectiveScale,
          dpr * current.originX,
          dpr * current.originY,
        );
        const tint = tintRef.current;
        if (tint)
          ctx.drawImage(tint, 0, 0, tint.width, tint.height, 0, 0, active.width, active.height);
        if (options.grid) {
          ctx.save();
          ctx.strokeStyle = 'rgba(255,255,255,0.16)';
          ctx.lineWidth = 0.5;
          ctx.beginPath();
          for (let x = GRID_STEP; x < active.width; x += GRID_STEP) {
            ctx.moveTo(x, 0);
            ctx.lineTo(x, active.height);
          }
          for (let y = GRID_STEP; y < active.height; y += GRID_STEP) {
            ctx.moveTo(0, y);
            ctx.lineTo(active.width, y);
          }
          ctx.stroke();
          ctx.restore();
        }
      },
      [options.grid],
    );

    const drawScene = useCallback(() => {
      const canvas = canvasRef.current;
      const overlay = overlayRef.current;
      const current = viewRef.current;
      if (!canvas || !overlay || !current) return;
      const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      const width = Math.max(1, Math.round(sizeRef.current.width * dpr));
      const height = Math.max(1, Math.round(sizeRef.current.height * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        overlay.width = width;
        overlay.height = height;
      }
      const ctx = canvas.getContext('2d');
      const overlayCtx = overlay.getContext('2d');
      if (!ctx || !overlayCtx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.setTransform(
        dpr * current.effectiveScale,
        0,
        0,
        dpr * current.effectiveScale,
        dpr * current.originX,
        dpr * current.originY,
      );
      const compareLayerId = options.compare ? selectedIdRef.current : null;
      const doc = displayDocRef.current;
      const brushLayer = brushLayerRef.current;
      const layers = brushLayer ? [...doc.layers] : doc.layers;
      if (brushLayer) layers.splice(brushLayer.index, 0, brushLayer.layer);
      rendererRef.current?.draw(ctx, { ...doc, layers }, renderSourceRef.current, {
        compareLayerId,
      });
      drawOverlay(overlayCtx, dpr);
    }, [drawOverlay, options.compare]);

    useEffect(() => {
      drawScene();
    });

    useEffect(() => {
      drawScene();
    }, [assetRevision, pixelRevision, selectionVersion, drawScene]);

    useEffect(() => {
      const target = viewportRef.current;
      if (!target) return;
      const measure = () => {
        const rect = target.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) return;
        setSize({ width: Math.round(rect.width), height: Math.round(rect.height) });
      };
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(target);
      return () => observer.disconnect();
    }, []);

    // ---- selection ----------------------------------------------------------

    const commitSelection = useCallback((next: Coverage | null) => {
      const empty = next ? isEmptyCoverage(next) : true;
      selectionRef.current = empty ? null : next;
      latest.current.onSelectionChange(!empty);
      tintRef.current = empty || !next ? null : buildTintCanvas(next);
      setSelectionVersion((value) => value + 1);
    }, []);

    // ---- layer mutation -----------------------------------------------------

    const commitLayer = useCallback(
      (layer: StudioLayer) => {
        const base = latestDraft.current;
        emit({
          ...base,
          doc: {
            ...base.doc,
            layers: base.doc.layers.map((item) => (item.id === layer.id ? layer : item)),
          },
        });
      },
      [emit],
    );

    const insertLayer = useCallback(
      (layer: StudioLayer, index: number, pixels?: Record<string, string>) => {
        const base = latestDraft.current;
        const layers = [...base.doc.layers];
        layers.splice(clamp(index, 0, layers.length), 0, layer);
        emit({
          ...base,
          pixels: pixels ? { ...base.pixels, ...pixels } : base.pixels,
          doc: { ...base.doc, layers },
        });
        latest.current.onSelect(layer.id);
      },
      [emit],
    );

    const appendLayer = useCallback(
      (layer: StudioLayer) => insertLayer(layer, latestDraft.current.doc.layers.length),
      [insertLayer],
    );

    // ---- pixel sources ------------------------------------------------------

    const assetFor = useCallback((assetId: string) => assetStore.current.get(assetId) ?? null, []);

    const sourcePixelPlane = useCallback(
      (assetId: string): PixelPlane | null => {
        const asset = assetFor(assetId);
        if (!asset) return null;
        const cached = sourcePixelCache.current.get(assetId);
        if (cached && cached.version === asset.version) return cached.plane;
        const canvas = createSurface(asset.width, asset.height);
        const ctx = context2d(canvas);
        ctx.drawImage(asset.image, 0, 0);
        let image: ImageData;
        try {
          image = ctx.getImageData(0, 0, asset.width, asset.height);
        } catch {
          latest.current.onError(
            '无法读取素材像素：图片受跨域限制（book-asset 需允许 CORS）。仍可移动/缩放图层，但抠图与吸管不可用。',
          );
          return null;
        }
        const plane: PixelPlane = { data: image.data, width: image.width, height: image.height };
        sourcePixelCache.current.set(assetId, { version: asset.version, plane });
        return plane;
      },
      [assetFor],
    );

    const ensureMask = useCallback(
      (layer: StudioImageLayer): PixelEntry | null => {
        const key = 'masks/' + layer.id + '.png';
        const existing = pixelStore.current.get(key);
        if (existing) return existing;
        if (pendingPixels.current.has(key)) {
          latest.current.onError('蒙版仍在加载，请稍后再画');
          return null;
        }
        const asset = assetFor(layer.assetId);
        if (!asset) {
          latest.current.onError('源图缺失，无法创建蒙版');
          return null;
        }
        const canvas = createSurface(asset.width, asset.height);
        const ctx = context2d(canvas);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        pixelEpoch.current += 1;
        const entry: PixelEntry = {
          canvas,
          source: '',
          width: canvas.width,
          height: canvas.height,
          revision: pixelEpoch.current,
        };
        pixelStore.current.set(key, entry);
        return entry;
      },
      [assetFor],
    );

    const ensurePaint = useCallback((layer: StudioPaintLayer): PixelEntry | null => {
      const key = 'paint/' + layer.id + '.png';
      const existing = pixelStore.current.get(key);
      if (existing) return existing;
      if (pendingPixels.current.has(key)) {
        latest.current.onError('补色层仍在加载，请稍后再画');
        return null;
      }
      const canvas = createSurface(layer.width, layer.height);
      pixelEpoch.current += 1;
      const entry: PixelEntry = {
        canvas,
        source: '',
        width: canvas.width,
        height: canvas.height,
        revision: pixelEpoch.current,
      };
      pixelStore.current.set(key, entry);
      return entry;
    }, []);

    const encodeEntry = useCallback((entry: PixelEntry): string => {
      const url = entry.canvas.toDataURL('image/png');
      entry.source = url;
      return url;
    }, []);

    const readCanvasPlane = useCallback((canvas: HTMLCanvasElement): PixelPlane => {
      const ctx = context2d(canvas);
      let image: ImageData;
      try {
        image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      } catch {
        throw Error(
          '无法读取画布像素：画面含跨域受限素材（book-asset 需允许 CORS 后重新打开处理稿）',
        );
      }
      return { data: image.data, width: image.width, height: image.height };
    }, []);

    // ---- output -------------------------------------------------------------

    const awaitPixels = useCallback(async (base: StudioDraft) => {
      const assetIds = base.doc.layers.flatMap((layer) =>
        layer.type === 'image' ? [layer.assetId] : [],
      );
      const collect = () => [
        ...pendingPixels.current.values(),
        ...assetIds.map((id) => pendingAssets.current.get(id)).filter((promise) => !!promise),
      ];
      let pending = collect();
      while (pending.length && base === latestDraft.current) {
        await Promise.all(pending);
        pending = collect();
      }
      if (base !== latestDraft.current) throw Error('处理稿已更改，请重试');
      for (const [key, url] of Object.entries(base.pixels)) {
        if (pixelStore.current.get(key)?.source !== url)
          throw Error('处理稿像素未能载入，请重新打开后重试');
      }
    }, []);

    const output = useCallback(
      async (scope: 'all' | 'layer' | 'selection', trim: boolean, padding: number) => {
        const base = latestDraft.current;
        await awaitPixels(base);
        const activeDoc = base.doc;
        const layer = selectedIdRef.current
          ? (activeDoc.layers.find((item) => item.id === selectedIdRef.current) ?? null)
          : null;
        let canvas: HTMLCanvasElement;
        let rect: Rect;
        if (scope === 'layer') {
          if (!layer) throw Error('请先选择一个图层');
          const aabb = studioLayerAabb(layer);
          const single = renderStudioDocument(
            { ...activeDoc, layers: [{ ...layer, visible: true } as StudioLayer] },
            renderSourceRef.current,
            { background: false },
            rendererRef.current ?? undefined,
          );
          const left = clamp(Math.floor(aabb.x), 0, Math.max(0, single.width - 1));
          const top = clamp(Math.floor(aabb.y), 0, Math.max(0, single.height - 1));
          const right = clamp(Math.ceil(aabb.x + aabb.width), left + 1, single.width);
          const bottom = clamp(Math.ceil(aabb.y + aabb.height), top + 1, single.height);
          rect = { x: left, y: top, width: right - left, height: bottom - top };
          if (!trim) {
            const ink = alphaBounds(readCanvasPlane(single));
            if (ink) {
              const x = Math.min(rect.x, ink.x);
              const y = Math.min(rect.y, ink.y);
              rect = {
                x,
                y,
                width: Math.max(right, ink.x + ink.width) - x,
                height: Math.max(bottom, ink.y + ink.height) - y,
              };
            }
          }
          canvas = single;
        } else if (scope === 'selection') {
          const cover = selectionRef.current;
          if (!cover || isEmptyCoverage(cover)) throw Error('当前没有选区');
          canvas = renderStudioDocument(
            activeDoc,
            renderSourceRef.current,
            {},
            rendererRef.current ?? undefined,
          );
          clipCanvasToCoverage(canvas, cover);
          const bounds = coverageBounds(cover);
          rect = bounds ?? { x: 0, y: 0, width: canvas.width, height: canvas.height };
        } else {
          canvas = renderStudioDocument(
            activeDoc,
            renderSourceRef.current,
            {},
            rendererRef.current ?? undefined,
          );
          rect = { x: 0, y: 0, width: canvas.width, height: canvas.height };
        }
        if (trim) {
          const bounds = alphaBounds(readCanvasPlane(canvas));
          if (bounds) rect = bounds;
        }
        if (padding > 0) rect = padRect(rect, padding, canvas.width, canvas.height);
        const cropped = cropCanvas(canvas, rect);
        try {
          return cropped.toDataURL('image/png');
        } catch {
          throw Error('导出失败：画面含跨域受限素材，主进程 book-asset 需允许 CORS 后才能写入 PNG');
        }
      },
      [awaitPixels, readCanvasPlane],
    );

    // ---- selection actions --------------------------------------------------

    const clearSelection = useCallback(() => {
      commitSelection(null);
      setMarquee(null);
    }, [commitSelection]);

    const invertSelection = useCallback(() => {
      const current = selectionRef.current;
      if (!current) {
        const next = createCoverage(displayDocRef.current.width, displayDocRef.current.height);
        next.data.fill(255);
        commitSelection(next);
        return;
      }
      commitSelection(invertCoverage(current));
    }, [commitSelection]);

    const eraseSelection = useCallback(() => {
      const cover = selectionRef.current;
      if (!cover) {
        latest.current.onError('当前没有选区');
        return;
      }
      const base = latestDraft.current;
      const layer = selectedIdRef.current
        ? (base.doc.layers.find((item) => item.id === selectedIdRef.current) ?? null)
        : null;
      if (!layer) {
        latest.current.onError('请先选择图层');
        return;
      }
      if (layer.locked) {
        latest.current.onError('图层已锁定');
        return;
      }
      if (layer.type === 'image') {
        const asset = assetFor(layer.assetId);
        const entry = ensureMask(layer);
        if (!asset || !entry) return;
        const ctx = context2d(entry.canvas);
        const image = ctx.getImageData(0, 0, entry.width, entry.height);
        const plane = maskPlaneFromImageData({
          data: image.data,
          width: image.width,
          height: image.height,
        });
        subtractSelectionFromMask(
          plane,
          entry.width,
          entry.height,
          cover,
          studioSourceToDocTransform(layer, entry),
          'erase',
        );
        const encoded = maskPlaneToImageData(plane, entry.width, entry.height);
        const next = ctx.createImageData(entry.width, entry.height);
        next.data.set(encoded.data);
        ctx.putImageData(next, 0, 0);
        pixelEpoch.current += 1;
        entry.revision = pixelEpoch.current;
        const url = encodeEntry(entry);
        emit({
          ...base,
          pixels: { ...base.pixels, ['masks/' + layer.id + '.png']: url },
          doc: {
            ...base.doc,
            layers: base.doc.layers.map((item) =>
              item.id === layer.id ? ({ ...item, hasMask: true } as StudioLayer) : item,
            ),
          },
        });
        bumpPixels();
        return;
      }
      if (layer.type === 'paint') {
        const entry = ensurePaint(layer);
        if (!entry) return;
        const ctx = context2d(entry.canvas);
        const image = ctx.getImageData(0, 0, entry.width, entry.height);
        const matrix = studioLayerMatrix(layer);
        const scaleX = layer.width / entry.width;
        const scaleY = layer.height / entry.height;
        for (let y = 0; y < entry.height; y += 1) {
          for (let x = 0; x < entry.width; x += 1) {
            const localX = (x + 0.5) * scaleX;
            const localY = (y + 0.5) * scaleY;
            const docX = matrix.a * localX + matrix.c * localY + matrix.e;
            const docY = matrix.b * localX + matrix.d * localY + matrix.f;
            const value = coverageAt(cover, docX, docY);
            if (!value) continue;
            const alphaIndex = (y * entry.width + x) * 4 + 3;
            image.data[alphaIndex] = Math.round(image.data[alphaIndex] * (1 - value / 255));
          }
        }
        ctx.putImageData(image, 0, 0);
        pixelEpoch.current += 1;
        entry.revision = pixelEpoch.current;
        const url = encodeEntry(entry);
        emit({
          ...base,
          pixels: { ...base.pixels, ['paint/' + layer.id + '.png']: url },
          doc: {
            ...base.doc,
            layers: base.doc.layers.map((item) =>
              item.id === layer.id ? ({ ...item, hasPixels: true } as StudioLayer) : item,
            ),
          },
        });
        bumpPixels();
        return;
      }
      latest.current.onError('当前图层不支持选区擦除');
    }, [assetFor, bumpPixels, emit, encodeEntry, ensureMask, ensurePaint]);

    // ---- canvas crop / trim -------------------------------------------------

    const applyCrop = useCallback(
      (crop: Rect) => {
        const base = latestDraft.current;
        const x = clamp(Math.round(crop.x), 0, base.doc.width - 1);
        const y = clamp(Math.round(crop.y), 0, base.doc.height - 1);
        const width = clamp(Math.round(crop.width), 1, base.doc.width - x);
        const height = clamp(Math.round(crop.height), 1, base.doc.height - y);
        emit({
          ...base,
          doc: {
            ...base.doc,
            width,
            height,
            layers: base.doc.layers.map(
              (layer) => ({ ...layer, x: layer.x - x, y: layer.y - y }) as StudioLayer,
            ),
          },
        });
        commitSelection(null);
      },
      [commitSelection, emit],
    );

    const trimCanvas = useCallback(async () => {
      const base = latestDraft.current;
      let bounds;
      try {
        await awaitPixels(base);
        const canvas = renderStudioDocument(
          base.doc,
          renderSourceRef.current,
          {},
          rendererRef.current ?? undefined,
        );
        bounds = alphaBounds(readCanvasPlane(canvas));
      } catch (failure) {
        latest.current.onError(failure instanceof Error ? failure.message : String(failure));
        return;
      }
      if (!bounds) {
        latest.current.onError('画布为空，没有可裁的透明边');
        return;
      }
      if (bounds.width === base.doc.width && bounds.height === base.doc.height) {
        notify('画布已贴合内容，无需裁剪');
        return;
      }
      applyCrop(bounds);
      notify('已裁去透明边（可撤销）');
    }, [applyCrop, awaitPixels, notify, readCanvasPlane]);

    const fit = useCallback(() => {
      setZoomMode('fit');
      setPan({ x: 0, y: 0 });
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        output,
        clearSelection,
        invertSelection,
        eraseSelection,
        trimCanvas,
        fit,
        hasSelection: () => selectionRef.current !== null,
      }),
      [clearSelection, eraseSelection, fit, invertSelection, output, trimCanvas],
    );

    // ---- brushes ------------------------------------------------------------

    const brushStamps = useCallback(
      (sizePx: number, color: string): HTMLCanvasElement => {
        const rounded = Math.round(clamp(sizePx, 1, 512));
        const key =
          rounded +
          '|' +
          options.hardness.toFixed(3) +
          '|' +
          options.opacity.toFixed(3) +
          '|' +
          color;
        const cached = stampCache.current.get(key);
        if (cached) return cached;
        const stamp = brushStamp({
          size: rounded,
          hardness: options.hardness,
          opacity: options.opacity,
        });
        const canvas = buildStampCanvas(rounded, stamp, color);
        if (stampCache.current.size > 24) stampCache.current.clear();
        stampCache.current.set(key, canvas);
        return canvas;
      },
      [options.hardness, options.opacity],
    );

    const beginBrush = useCallback(
      (mode: StrokeMode, startDoc: Point, event: ReactPointerEvent) => {
        if (brushLayerRef.current) return;
        const base = latestDraft.current;
        let layer = selectedIdRef.current
          ? (base.doc.layers.find((item) => item.id === selectedIdRef.current) ?? null)
          : null;
        let insertIndex: number | null = null;

        if (mode === 'paint' && layer?.type !== 'paint') {
          insertIndex = layer
            ? base.doc.layers.findIndex((item) => item.id === layer?.id) + 1
            : base.doc.layers.length;
          layer = createPaintLayer(base.doc);
        }
        if (mode === 'eraser' && layer?.type !== 'paint') {
          latest.current.onError('像素橡皮只作用于补色层');
          return;
        }
        if ((mode === 'mask-erase' || mode === 'mask-restore') && layer?.type !== 'image') {
          latest.current.onError('蒙版擦除只作用于图片图层');
          return;
        }
        if (!layer) {
          latest.current.onError('请先选择图层');
          return;
        }
        if (layer.locked) {
          latest.current.onError('图层已锁定');
          return;
        }
        event.preventDefault();

        let entry: PixelEntry | null;
        let radius: number;
        let toTarget: (point: Point) => Point;
        let stamp: HTMLCanvasElement;
        if (layer.type === 'image') {
          const asset = assetFor(layer.assetId);
          entry = ensureMask(layer);
          if (!asset || !entry) return;
          const scale = studioSourceScale(layer, entry);
          radius = Math.max(0.5, (options.size * scale) / 2);
          stamp = brushStamps(options.size * scale, '#ffffff');
          const transform = studioDocToSourceTransform(layer, entry);
          toTarget = (point) => ({
            x: transform.a * point.x + transform.c * point.y + transform.e,
            y: transform.b * point.x + transform.d * point.y + transform.f,
          });
        } else {
          const paint = layer as StudioPaintLayer;
          entry = ensurePaint(paint);
          if (!entry) return;
          const plane = entry;
          const scale =
            (plane.width / Math.max(1, paint.width) + plane.height / Math.max(1, paint.height)) / 2;
          radius = Math.max(0.5, (options.size * scale) / 2);
          stamp = brushStamps(options.size * scale, options.color);
          toTarget = (point) => {
            const local = studioLayerDocToLocal(paint, point);
            return {
              x: (local.x / Math.max(1, paint.width)) * plane.width,
              y: (local.y / Math.max(1, paint.height)) * plane.height,
            };
          };
        }
        if (!entry) return;
        if (insertIndex !== null && layer.type === 'paint') {
          brushLayerRef.current = { index: insertIndex, layer };
        }
        const ctx = context2d(entry.canvas);
        const composite: GlobalCompositeOperation =
          mode === 'mask-erase' || mode === 'eraser' ? 'destination-out' : 'source-over';
        const stampAt = (point: Point) => {
          const local = toTarget(point);
          ctx.save();
          ctx.globalCompositeOperation = composite;
          ctx.drawImage(stamp, local.x - radius, local.y - radius, radius * 2, radius * 2);
          ctx.restore();
        };
        stampAt(startDoc);
        // Invalidate the renderer's masked-surface cache for live stroke feedback.
        pixelEpoch.current += 1;
        entry.revision = pixelEpoch.current;
        const stroke: BrushStroke = {
          entry,
          stamp,
          radius,
          composite,
          toTarget,
          last: toTarget(startDoc),
        };
        drawScene();

        const onMove = (moveEvent: PointerEvent) => {
          const point = toTarget(screenToDoc(moveEvent.clientX, moveEvent.clientY));
          const previous = stroke.last ?? point;
          const distance = Math.hypot(point.x - previous.x, point.y - previous.y);
          const spacing = Math.max(0.75, radius * 0.4);
          const steps = Math.max(1, Math.ceil(distance / spacing));
          for (let step = 1; step <= steps; step += 1) {
            const at = {
              x: previous.x + ((point.x - previous.x) * step) / steps,
              y: previous.y + ((point.y - previous.y) * step) / steps,
            };
            ctx.save();
            ctx.globalCompositeOperation = composite;
            ctx.drawImage(stamp, at.x - radius, at.y - radius, radius * 2, radius * 2);
            ctx.restore();
          }
          stroke.last = point;
          pixelEpoch.current += 1;
          entry.revision = pixelEpoch.current;
          drawScene();
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          pixelEpoch.current += 1;
          entry.revision = pixelEpoch.current;
          const url = encodeEntry(entry);
          const fresh = latestDraft.current;
          const layers = [...fresh.doc.layers];
          if (insertIndex !== null) layers.splice(insertIndex, 0, layer);
          brushLayerRef.current = null;
          const key =
            (mode === 'paint' || mode === 'eraser' ? 'paint/' : 'masks/') + layer.id + '.png';
          emit({
            ...fresh,
            pixels: { ...fresh.pixels, [key]: url },
            doc: {
              ...fresh.doc,
              layers: layers.map((item) =>
                item.id === layer.id
                  ? layer.type === 'image'
                    ? ({ ...item, hasMask: true } as StudioLayer)
                    : ({ ...item, hasPixels: true } as StudioLayer)
                  : item,
              ),
            },
          });
          if (insertIndex !== null) latest.current.onSelect(layer.id);
          bumpPixels();
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      },
      [
        assetFor,
        brushStamps,
        bumpPixels,
        drawScene,
        emit,
        encodeEntry,
        ensureMask,
        ensurePaint,
        options.color,
        options.size,
        screenToDoc,
      ],
    );

    // ---- wand ---------------------------------------------------------------

    const runWand = useCallback(
      (docPoint: Point, mode: SelectionMode) => {
        const base = latestDraft.current;
        const layer = selectedIdRef.current
          ? (base.doc.layers.find((item) => item.id === selectedIdRef.current) ?? null)
          : null;
        if (!layer || layer.type !== 'image') {
          latest.current.onError('请先选择图片图层再使用魔棒');
          return;
        }
        const asset = assetFor(layer.assetId);
        const pixels = sourcePixelPlane(layer.assetId);
        if (!asset || !pixels) {
          latest.current.onError('源图缺失，无法取色');
          return;
        }
        const source = studioDocToSourcePoint(layer, asset, docPoint);
        const crop = studioSourceRect(layer, asset);
        const inCrop = (x: number, y: number) =>
          x >= crop.x && y >= crop.y && x < crop.x + crop.width && y < crop.y + crop.height;
        if (!inCrop(source.x, source.y)) {
          return;
        }
        const coverage = magicWandCoverage(pixels, source, {
          tolerance: options.tolerance,
          contiguous: options.contiguous,
          feather: options.feather,
        });
        const aabb = studioLayerAabb(layer);
        const documentCoverage = createCoverage(base.doc.width, base.doc.height);
        const transform = studioDocToSourceTransform(layer, asset);
        const left = clamp(Math.floor(aabb.x), 0, base.doc.width);
        const top = clamp(Math.floor(aabb.y), 0, base.doc.height);
        const right = clamp(Math.ceil(aabb.x + aabb.width), 0, base.doc.width);
        const bottom = clamp(Math.ceil(aabb.y + aabb.height), 0, base.doc.height);
        for (let y = top; y < bottom; y += 1) {
          for (let x = left; x < right; x += 1) {
            const sx = transform.a * (x + 0.5) + transform.c * (y + 0.5) + transform.e;
            const sy = transform.b * (x + 0.5) + transform.d * (y + 0.5) + transform.f;
            const value = inCrop(sx, sy) ? coverageAt(coverage, sx, sy) : 0;
            if (value) documentCoverage.data[y * base.doc.width + x] = value;
          }
        }
        commitSelection(combineCoverage(selectionRef.current, documentCoverage, mode));
        if (options.instantWand) eraseSelection();
      },
      [
        assetFor,
        commitSelection,
        eraseSelection,
        options.contiguous,
        options.feather,
        options.instantWand,
        options.tolerance,
        sourcePixelPlane,
      ],
    );

    // ---- transform gestures -------------------------------------------------

    const beginMove = useCallback(
      (layer: StudioLayer, startDoc: Point) => {
        const targets = options.snap
          ? collectStudioSnapTargets(displayDocRef.current, layer.id)
          : null;
        const threshold = 6 / Math.max(0.05, viewRef.current?.effectiveScale ?? 1);
        const aabb = studioLayerAabb(layer);
        const start = { x: layer.x, y: layer.y };
        let moved = false;
        const onMove = (moveEvent: PointerEvent) => {
          const point = screenToDoc(moveEvent.clientX, moveEvent.clientY);
          let dx = point.x - startDoc.x;
          let dy = point.y - startDoc.y;
          if (moveEvent.shiftKey) {
            if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
            else dx = 0;
          }
          if (!moved && Math.hypot(dx, dy) < 1) return;
          moved = true;
          if (targets && !moveEvent.altKey) {
            const snapped = solvePositionSnap(aabb, { x: dx, y: dy }, targets, threshold);
            dx = snapped.dx;
            dy = snapped.dy;
            setGuides(snapped.guides);
          } else {
            setGuides([]);
          }
          const patch: Partial<StudioLayer> = {
            x: Math.round((start.x + dx) * 100) / 100,
            y: Math.round((start.y + dy) * 100) / 100,
          };
          dragRef.current = { id: layer.id, patch };
          setDragPatch({ id: layer.id, patch });
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          const patch = dragRef.current;
          dragRef.current = null;
          setDragPatch(null);
          setGuides([]);
          if (moved && patch?.id === layer.id)
            commitLayer({ ...layer, ...patch.patch } as StudioLayer);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      },
      [commitLayer, options.snap, screenToDoc],
    );

    const beginResize = useCallback(
      (layer: StudioLayer, handle: ResizeHandleId, event: ReactPointerEvent) => {
        event.preventDefault();
        const targets = options.snap
          ? collectStudioSnapTargets(displayDocRef.current, layer.id)
          : null;
        const threshold = 6 / Math.max(0.05, viewRef.current?.effectiveScale ?? 1);
        let latestPatch: Partial<StudioLayer> | null = null;
        const onMove = (moveEvent: PointerEvent) => {
          const point = screenToDoc(moveEvent.clientX, moveEvent.clientY);
          const result = solveStudioResize(layer, handle, point, {
            keepAspect: moveEvent.shiftKey,
            minSize: 4,
            snapTargets: targets && !moveEvent.altKey ? targets : undefined,
            snapThresholdPage: targets && !moveEvent.altKey ? threshold : 0,
          });
          latestPatch = result.patch;
          dragRef.current = { id: layer.id, patch: result.patch };
          setDragPatch({ id: layer.id, patch: result.patch });
          setGuides(result.guides);
          const screen = pointerToScreen(moveEvent.clientX, moveEvent.clientY);
          setReadout({
            text:
              Math.round(result.patch.width ?? layer.width) +
              ' × ' +
              Math.round(result.patch.height ?? layer.height),
            x: screen.x + 14,
            y: screen.y - 10,
          });
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          dragRef.current = null;
          setDragPatch(null);
          setGuides([]);
          setReadout(null);
          if (latestPatch) commitLayer({ ...layer, ...latestPatch } as StudioLayer);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      },
      [commitLayer, options.snap, pointerToScreen, screenToDoc],
    );

    const beginRotate = useCallback(
      (layer: StudioLayer, startDoc: Point) => {
        let latestPatch: Partial<StudioLayer> | null = null;
        const onMove = (moveEvent: PointerEvent) => {
          const point = screenToDoc(moveEvent.clientX, moveEvent.clientY);
          const result = solveStudioRotation(
            layer,
            layer.rotation,
            startDoc,
            point,
            moveEvent.shiftKey,
          );
          latestPatch = result.patch;
          dragRef.current = { id: layer.id, patch: result.patch };
          setDragPatch({ id: layer.id, patch: result.patch });
          const screen = pointerToScreen(moveEvent.clientX, moveEvent.clientY);
          setReadout({
            text: Math.round(result.angle * 10) / 10 + '°',
            x: screen.x + 14,
            y: screen.y - 10,
          });
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          dragRef.current = null;
          setDragPatch(null);
          setReadout(null);
          if (latestPatch) commitLayer({ ...layer, ...latestPatch } as StudioLayer);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      },
      [commitLayer, pointerToScreen, screenToDoc],
    );

    // ---- selection gestures -------------------------------------------------

    const beginMarquee = useCallback(
      (kind: 'rect-select' | 'lasso' | 'crop', startDoc: Point, mode: SelectionMode) => {
        const points: Point[] = [startDoc];
        const first = { x: startDoc.x, y: startDoc.y };
        const onMove = (moveEvent: PointerEvent) => {
          const point = screenToDoc(moveEvent.clientX, moveEvent.clientY);
          if (kind === 'lasso') {
            points.push(point);
            setMarquee({ points: [...points] });
          } else {
            setMarquee({
              rect: {
                x: Math.min(first.x, point.x),
                y: Math.min(first.y, point.y),
                width: Math.abs(point.x - first.x),
                height: Math.abs(point.y - first.y),
              },
            });
          }
        };
        const onUp = (upEvent: PointerEvent) => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          setMarquee(null);
          const point = screenToDoc(upEvent.clientX, upEvent.clientY);
          const base = latestDraft.current;
          if (kind === 'crop') {
            const width = Math.abs(point.x - first.x);
            const height = Math.abs(point.y - first.y);
            if (width < 4 || height < 4) return;
            applyCrop({
              x: Math.min(first.x, point.x),
              y: Math.min(first.y, point.y),
              width,
              height,
            });
            notify('已裁剪画布（可撤销）');
            return;
          }
          let coverage: Coverage | null = null;
          if (kind === 'rect-select') {
            const rect = {
              x: Math.min(first.x, point.x),
              y: Math.min(first.y, point.y),
              width: Math.abs(point.x - first.x),
              height: Math.abs(point.y - first.y),
            };
            if (rect.width < 1 && rect.height < 1) {
              commitSelection(null);
              return;
            }
            coverage = rectCoverage(rect, base.doc.width, base.doc.height);
          } else {
            if (points.length < 3) {
              commitSelection(null);
              return;
            }
            coverage = polygonCoverage(points, base.doc.width, base.doc.height);
          }
          if (options.feather > 0) coverage = featherCoverage(coverage, options.feather);
          commitSelection(combineCoverage(selectionRef.current, coverage, mode));
        };
        const onCancel = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          setMarquee(null);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
      },
      [applyCrop, commitSelection, notify, options.feather, screenToDoc],
    );

    // ---- shape / text -------------------------------------------------------

    const beginShape = useCallback(
      (startDoc: Point) => {
        let end = startDoc;
        const onMove = (moveEvent: PointerEvent) => {
          end = screenToDoc(moveEvent.clientX, moveEvent.clientY);
          setMarquee({
            rect: {
              x: Math.min(startDoc.x, end.x),
              y: Math.min(startDoc.y, end.y),
              width: Math.abs(end.x - startDoc.x),
              height: Math.abs(end.y - startDoc.y),
            },
          });
        };
        const onUp = (upEvent: PointerEvent) => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          setMarquee(null);
          end = screenToDoc(upEvent.clientX, upEvent.clientY);
          if (
            Math.abs(end.x - startDoc.x) < MIN_SHAPE &&
            Math.abs(end.y - startDoc.y) < MIN_SHAPE
          ) {
            end = { x: startDoc.x + 96, y: startDoc.y + 96 };
          }
          const layer = createShapeLayer(
            latestDraft.current.doc,
            options.shape,
            startDoc,
            end,
            options.color,
          );
          appendLayer(layer);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      },
      [appendLayer, options.color, options.shape, screenToDoc],
    );

    const startTextEdit = useCallback(
      (layer: StudioTextLayer) => {
        const scale = viewRef.current?.effectiveScale ?? 1;
        const aabb = studioLayerAabb(layer);
        const screen = docToScreen({ x: aabb.x, y: aabb.y });
        setTextEdit({
          layerId: layer.id,
          left: screen.x,
          top: screen.y,
          width: Math.max(80, aabb.width * scale),
          height: Math.max(32, aabb.height * scale),
          fontSize: Math.max(11, layer.style.fontSize * scale),
          value: layer.style.text,
        });
      },
      [docToScreen],
    );

    const startTextLayer = useCallback(
      (point: Point) => {
        const base = latestDraft.current;
        const layer = createTextLayer(base.doc, {
          x: clamp(point.x, 0, Math.max(0, base.doc.width - 40)),
          y: clamp(point.y, 0, Math.max(0, base.doc.height - 20)),
        });
        appendLayer(layer);
        startTextEdit(layer);
      },
      [appendLayer, startTextEdit],
    );

    const commitTextEdit = useCallback(
      (edit: TextEdit) => {
        setTextEdit(null);
        textEditRef.current = null;
        const base = latestDraft.current;
        const layer = base.doc.layers.find((item) => item.id === edit.layerId);
        if (!layer || layer.type !== 'text') return;
        if (layer.style.text === edit.value) return;
        emit({
          ...base,
          doc: {
            ...base.doc,
            layers: base.doc.layers.map((item) =>
              item.id === layer.id
                ? ({ ...layer, style: { ...layer.style, text: edit.value } } as StudioLayer)
                : item,
            ),
          },
        });
      },
      [emit],
    );

    // ---- hit testing --------------------------------------------------------

    const handleAt = useCallback(
      (screen: Point): ResizeHandleId | 'rotate' | null => {
        const layer = selectedDisplayLayer;
        if (!layer || layer.locked) return null;
        const scale = viewRef.current?.effectiveScale ?? 1;
        const rotate = docToScreen(
          studioRotationHandle(layer, ROTATE_OFFSET_SCREEN / Math.max(0.05, scale)),
        );
        if (Math.hypot(rotate.x - screen.x, rotate.y - screen.y) <= HANDLE_HIT_SCREEN + 2) {
          return 'rotate';
        }
        const handles = studioLayerHandles(layer);
        for (const id of HANDLE_IDS) {
          const at = docToScreen(handles[id]);
          if (Math.hypot(at.x - screen.x, at.y - screen.y) <= HANDLE_HIT_SCREEN) return id;
        }
        return null;
      },
      [docToScreen, selectedDisplayLayer],
    );

    // ---- pointer down -------------------------------------------------------

    const onPointerDown = useCallback(
      (event: ReactPointerEvent<HTMLDivElement>) => {
        viewportRef.current?.focus({ preventScroll: true });
        if (textEditRef.current) return;
        if (event.button === 1 || spaceRef.current) {
          event.preventDefault();
          const startX = event.clientX;
          const startY = event.clientY;
          const current = viewRef.current;
          if (!current) return;
          const basePan = { x: current.panX, y: current.panY };
          setZoomMode('custom');
          setZoom(current.effectiveScale);
          setPanning(true);
          const onMove = (moveEvent: PointerEvent) => {
            const clamped = clampPan(
              basePan.x + (moveEvent.clientX - startX),
              basePan.y + (moveEvent.clientY - startY),
              sizeRef.current.width,
              sizeRef.current.height,
              displayDocRef.current.width,
              displayDocRef.current.height,
              current.effectiveScale,
            );
            setPan(clamped);
          };
          const onEnd = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onEnd);
            window.removeEventListener('pointercancel', onEnd);
            window.removeEventListener('blur', onEnd);
            setPanning(false);
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onEnd);
          window.addEventListener('pointercancel', onEnd);
          window.addEventListener('blur', onEnd);
          return;
        }
        if (event.button !== 0) return;
        const docPoint = screenToDoc(event.clientX, event.clientY);
        const screen = pointerToScreen(event.clientX, event.clientY);
        const mode: SelectionMode = event.shiftKey ? 'add' : event.altKey ? 'subtract' : 'replace';

        if (tool === 'select') {
          const handle = handleAt(screen);
          if (handle === 'rotate' && selectedDisplayLayer) {
            beginRotate(selectedDisplayLayer, docPoint);
            return;
          }
          if (handle && handle !== 'rotate' && selectedDisplayLayer) {
            beginResize(selectedDisplayLayer, handle, event);
            return;
          }
          const hit = hitStudioLayer(displayDocRef.current, docPoint);
          if (hit) {
            latest.current.onSelect(hit.id);
            beginMove(hit, docPoint);
          } else {
            latest.current.onSelect(null);
          }
          return;
        }
        if (tool === 'rect-select' || tool === 'lasso' || tool === 'crop') {
          beginMarquee(tool, docPoint, mode);
          return;
        }
        if (tool === 'wand') {
          runWand(docPoint, mode);
          return;
        }
        if (
          tool === 'mask-erase' ||
          tool === 'mask-restore' ||
          tool === 'paint' ||
          tool === 'eraser'
        ) {
          beginBrush(tool, docPoint, event);
          return;
        }
        if (tool === 'eyedropper') {
          const canvas = canvasRef.current;
          const current = viewRef.current;
          if (!canvas || !current) return;
          const dpr = canvas.width / Math.max(1, sizeRef.current.width);
          const px = clamp(
            Math.round((current.originX + docPoint.x * current.effectiveScale) * dpr),
            0,
            canvas.width - 1,
          );
          const py = clamp(
            Math.round((current.originY + docPoint.y * current.effectiveScale) * dpr),
            0,
            canvas.height - 1,
          );
          try {
            const ctx = context2d(canvas);
            const data = ctx.getImageData(px, py, 1, 1);
            latest.current.onColor(
              rgbToHex({ r: data.data[0], g: data.data[1], b: data.data[2], a: data.data[3] }),
            );
          } catch {
            latest.current.onError('取色失败');
          }
          return;
        }
        if (tool === 'shape') {
          beginShape(docPoint);
          return;
        }
        if (tool === 'text') {
          const hit = hitStudioLayer(displayDocRef.current, docPoint);
          if (hit && hit.type === 'text') {
            latest.current.onSelect(hit.id);
            startTextEdit(hit);
          } else {
            startTextLayer(docPoint);
          }
        }
      },
      [
        beginBrush,
        beginMarquee,
        beginMove,
        beginResize,
        beginRotate,
        beginShape,
        handleAt,
        pointerToScreen,
        runWand,
        screenToDoc,
        selectedDisplayLayer,
        startTextEdit,
        startTextLayer,
        tool,
      ],
    );

    const onDoubleClick = useCallback(
      (event: ReactMouseEvent<HTMLDivElement>) => {
        if (textEditRef.current) return;
        const docPoint = screenToDoc(event.clientX, event.clientY);
        const hit = hitStudioLayer(displayDocRef.current, docPoint, { skipLocked: false });
        if (hit && hit.type === 'text' && !hit.locked) {
          latest.current.onSelect(hit.id);
          startTextEdit(hit);
        }
      },
      [screenToDoc, startTextEdit],
    );

    const onPointerMove = useCallback(
      (event: ReactPointerEvent<HTMLDivElement>) => {
        if (tool !== 'select' || dragRef.current || textEditRef.current) return;
        const hover = handleAt(pointerToScreen(event.clientX, event.clientY));
        const next = hover ? (hover === 'rotate' ? 'grab' : HANDLE_CURSOR[hover]) : 'default';
        if (next !== hoverCursorRef.current) {
          hoverCursorRef.current = next;
          setCursor(next);
        }
      },
      [handleAt, pointerToScreen, tool],
    );

    const onPointerLeave = useCallback(() => {
      hoverCursorRef.current = 'default';
      setCursor('default');
    }, []);

    const onWheel = useCallback(
      (event: ReactWheelEvent<HTMLDivElement>) => {
        event.preventDefault();
        const current = viewRef.current;
        if (!current) return;
        const anchor = pointerToScreen(event.clientX, event.clientY);
        const factor = Math.exp(-event.deltaY * 0.0018);
        const nextZoom = clamp(current.effectiveScale * factor, ZOOM_MIN, ZOOM_MAX);
        const result = zoomAroundPoint(current, nextZoom, anchor);
        setZoomMode('custom');
        setZoom(result.zoom);
        setPan({ x: result.panX, y: result.panY });
      },
      [pointerToScreen],
    );

    const onKeyDown = useCallback(
      (event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (isTypingTarget(event.target)) return;
        if (event.key === 'Escape') {
          if (selectionRef.current) {
            clearSelection();
            return;
          }
          if (textEditRef.current) {
            const edit = textEditRef.current;
            commitTextEdit(edit);
          }
        }
      },
      [clearSelection, commitTextEdit],
    );

    useEffect(() => {
      const release = () => {
        spaceRef.current = false;
        setSpaceHeld(false);
      };
      if (!active) {
        release();
        return;
      }
      const onDown = (event: KeyboardEvent) => {
        if (
          event.code !== 'Space' ||
          event.defaultPrevented ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          ownsNativeSpace(event.target) ||
          textEditRef.current ||
          hasWorkbenchModal(document)
        )
          return;
        event.preventDefault();
        spaceRef.current = true;
        setSpaceHeld(true);
      };
      const onUp = (event: KeyboardEvent) => {
        if (event.code === 'Space') release();
      };
      window.addEventListener('keydown', onDown);
      window.addEventListener('keyup', onUp);
      window.addEventListener('blur', release);
      return () => {
        window.removeEventListener('keydown', onDown);
        window.removeEventListener('keyup', onUp);
        window.removeEventListener('blur', release);
      };
    }, [active]);

    // ---- drag & drop --------------------------------------------------------

    const onDragOver = useCallback(
      (event: ReactDragEvent<HTMLDivElement>) => {
        if (!isAssetDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'copy';
        const asset = project.assets.find(
          (item) => item.id === previewDragAssetId(event.dataTransfer) && item.kind === 'image',
        );
        if (!asset) return;
        setDrop({
          point: screenToDoc(event.clientX, event.clientY),
          ...imageDropSize(asset, displayDocRef.current),
        });
      },
      [project.assets, screenToDoc],
    );

    const onDragLeave = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      setDrop(null);
    }, []);

    const onDrop = useCallback(
      (event: ReactDragEvent<HTMLDivElement>) => {
        if (!isAssetDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.stopPropagation();
        setDrop(null);
        const assetId = dragAssetId(event.dataTransfer);
        const asset = project.assets.find((item) => item.id === assetId);
        if (!asset || asset.kind !== 'image') {
          latest.current.onError('只能把图片素材拖入画布');
          return;
        }
        if (missing.includes(asset.id)) {
          latest.current.onError('素材文件缺失，无法放入画布');
          return;
        }
        onDropImage(asset.id);
      },
      [missing, onDropImage, project.assets],
    );

    // ---- render -------------------------------------------------------------

    const pageScreen = {
      left: view.originX,
      top: view.originY,
      width: displayDoc.width * view.effectiveScale,
      height: displayDoc.height * view.effectiveScale,
    };

    const transformBox = selectedDisplayLayer
      ? (() => {
          const handles = studioLayerHandles(selectedDisplayLayer);
          const screen = Object.fromEntries(
            HANDLE_IDS.map((id) => [id, docToScreen(handles[id])]),
          ) as Record<ResizeHandleId, Point>;
          const corners = ['nw', 'ne', 'se', 'sw'].map((id) =>
            docToScreen(handles[id as ResizeHandleId]),
          );
          const rotate = docToScreen(
            studioRotationHandle(
              selectedDisplayLayer,
              ROTATE_OFFSET_SCREEN / Math.max(0.05, view.effectiveScale),
            ),
          );
          return { screen, corners, rotate };
        })()
      : null;

    const selectionBounds = useMemo(() => {
      void selectionVersion;
      const current = selectionRef.current;
      return current ? coverageBounds(current) : null;
    }, [selectionVersion]);

    const marqueeRect = marquee?.rect ?? null;
    const marqueeScreen = marqueeRect
      ? (() => {
          const topLeft = docToScreen({ x: marqueeRect.x, y: marqueeRect.y });
          return {
            left: topLeft.x,
            top: topLeft.y,
            width: marqueeRect.width * view.effectiveScale,
            height: marqueeRect.height * view.effectiveScale,
          };
        })()
      : null;

    const marqueePath = marquee?.points
      ? marquee.points
          .map((point, index) => {
            const screen = docToScreen(point);
            return (index === 0 ? 'M ' : 'L ') + screen.x + ' ' + screen.y;
          })
          .join(' ') + ' Z'
      : '';

    const baseCursor = panning || spaceHeld ? 'grabbing' : cursor;

    return (
      <div
        ref={viewportRef}
        className={
          'studio-canvas-viewport' +
          (panning || spaceHeld ? ' panning' : '') +
          (drop ? ' drop-active' : '')
        }
        tabIndex={0}
        data-testid="studio-canvas"
        style={{ cursor: baseCursor }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
        onDoubleClick={onDoubleClick}
        onWheel={onWheel}
        onKeyDown={onKeyDown}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <div
          className={
            'studio-canvas-paper' + (displayDoc.background === 'transparent' ? ' checkerboard' : '')
          }
          style={{
            left: pageScreen.left,
            top: pageScreen.top,
            width: pageScreen.width,
            height: pageScreen.height,
            ...(displayDoc.background !== 'transparent'
              ? { backgroundColor: displayDoc.background }
              : {}),
          }}
        />
        <canvas ref={canvasRef} className="studio-canvas-surface" />
        <canvas ref={overlayRef} className="studio-canvas-surface studio-canvas-selection" />
        <svg
          className="studio-canvas-svg"
          width={size.width}
          height={size.height}
          aria-hidden="true"
        >
          {guides.map((guide, index) =>
            guide.orientation === 'vertical' ? (
              <line
                key={'guide-v-' + index}
                x1={guide.at * view.effectiveScale + view.originX}
                y1={guide.from * view.effectiveScale + view.originY}
                x2={guide.at * view.effectiveScale + view.originX}
                y2={guide.to * view.effectiveScale + view.originY}
                className="studio-canvas-guide"
              />
            ) : (
              <line
                key={'guide-h-' + index}
                x1={guide.from * view.effectiveScale + view.originX}
                y1={guide.at * view.effectiveScale + view.originY}
                x2={guide.to * view.effectiveScale + view.originX}
                y2={guide.at * view.effectiveScale + view.originY}
                className="studio-canvas-guide"
              />
            ),
          )}
          {selectionBounds && (
            <rect
              className="studio-canvas-selection-box"
              x={selectionBounds.x * view.effectiveScale + view.originX}
              y={selectionBounds.y * view.effectiveScale + view.originY}
              width={selectionBounds.width * view.effectiveScale}
              height={selectionBounds.height * view.effectiveScale}
            />
          )}
          {marqueeScreen && (
            <rect
              className="studio-canvas-marquee"
              x={marqueeScreen.left}
              y={marqueeScreen.top}
              width={marqueeScreen.width}
              height={marqueeScreen.height}
            />
          )}
          {marqueePath && <path d={marqueePath} className="studio-canvas-marquee" />}
          {transformBox && (
            <g className="studio-canvas-transform">
              <polygon
                points={transformBox.corners.map((point) => point.x + ',' + point.y).join(' ')}
                className="studio-canvas-transform-outline"
              />
              <line
                x1={transformBox.screen.n.x}
                y1={transformBox.screen.n.y}
                x2={transformBox.rotate.x}
                y2={transformBox.rotate.y}
                className="studio-canvas-transform-arm"
              />
              <circle
                cx={transformBox.rotate.x}
                cy={transformBox.rotate.y}
                r={5}
                className="studio-canvas-rotate-handle"
              />
              {HANDLE_IDS.map((id) => (
                <rect
                  key={id}
                  x={transformBox.screen[id].x - 4}
                  y={transformBox.screen[id].y - 4}
                  width={8}
                  height={8}
                  className="studio-canvas-handle"
                  data-handle={id}
                />
              ))}
            </g>
          )}
        </svg>
        {drop && (
          <div
            className="studio-canvas-drop"
            data-testid="studio-canvas-drop-preview"
            style={{
              left: view.originX + (drop.point.x - drop.width / 2) * view.effectiveScale,
              top: view.originY + (drop.point.y - drop.height / 2) * view.effectiveScale,
              width: drop.width * view.effectiveScale,
              height: drop.height * view.effectiveScale,
            }}
          />
        )}
        {textEdit && (
          <textarea
            className="studio-canvas-text-editor"
            autoFocus
            value={textEdit.value}
            style={{
              left: textEdit.left,
              top: textEdit.top,
              width: textEdit.width,
              height: textEdit.height,
              fontSize: textEdit.fontSize,
            }}
            onChange={(event) => {
              const next = { ...textEdit, value: event.target.value };
              setTextEdit(next);
              textEditRef.current = next;
            }}
            onBlur={() => commitTextEdit(textEdit)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                commitTextEdit(textEdit);
              }
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
          />
        )}
        {readout && (
          <div className="studio-canvas-readout" style={{ left: readout.x, top: readout.y }}>
            {readout.text}
          </div>
        )}
        {notice && <div className="studio-canvas-notice">{notice.text}</div>}
        <div className="studio-canvas-zoom" aria-hidden="true">
          {Math.round(view.effectiveScale * 100)}%
        </div>
      </div>
    );
  },
);

function toPixelImage(entry: PixelEntry): StudioPixelImage {
  return {
    canvas: entry.canvas,
    width: entry.width,
    height: entry.height,
    revision: entry.revision,
  };
}
