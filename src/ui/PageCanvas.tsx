import { useShortcutHints } from './useShortcutHints';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Command, Layer, Motion, Page, Project } from '../core/project';
import { listLayerKeyframeTimes, sampleLayerEffects, setPropertyValueAt } from '../core/effects';
import { layerVisibleOnTrack, pagePlaybackDuration } from '../core/timeline';
import {
  alignLayerPatches,
  arrangementBounds,
  distributeLayerPatches,
  fitLayerPatches,
  flipLayerPatches,
  type LayerArrangementUpdate,
} from '../core/layer-arrangement';
import {
  clampPan,
  collectSnapTargets,
  computeLayerFrame,
  isMeaningfulMotionShape,
  motionShapeBounds,
  nearestMotionPathInsertion,
  sampleMotionPathForEditing,
  computeRotationHandlePage,
  computeViewportTransform,
  layerLocalToPage,
  pageToScreen,
  sampleMotionPath,
  screenToPage,
  signedLayerScale,
  solveAnimatedScale,
  solveCropDrag,
  solvePivotDrag,
  solvePinnedResizeOrigin,
  solvePointSnap,
  solvePositionSnap,
  solveRotationDrag,
  solveStaticResize,
  snapThresholdPage,
  zoomAroundPoint,
  type CropHandleId,
  type MotionPathHandleNode,
  type Point2D,
  type ResizeHandleId,
  type SnapGuide,
} from '../core/canvas-geometry';
import {
  appendMotionPathPoint,
  createMotionShape,
  insertMotionPathPoint,
  motionPathInsertBlocker,
  moveMotionPathHandle,
  moveMotionPathPoint,
  toggleMotionPathPoint,
  type MotionPathBounds,
  type MotionPathInsertBlocker,
} from '../core/motion-path-edit';
import { MotionPathOverlay, MotionShapeDraft, motionPathScreenData } from './MotionPathOverlay';
import { assetURL } from './api';
import {
  addCanvasGuide,
  centerCanvasGuides,
  effectiveGridStep,
  loadCanvasGuidePreferences,
  loadCanvasGuides,
  MAX_GUIDES_PER_PAGE,
  mergeCanvasGuides,
  saveCanvasGuidePreferences,
  saveCanvasGuides,
  thirdsCanvasGuides,
  type CanvasGuide,
  type CanvasGuidePreferences,
  type GuideAxis,
} from '../core/canvas-guides';
import {
  CanvasGuidesOverlay,
  CanvasMenu,
  CanvasMenuChip,
  CanvasMenuItem,
} from './CanvasGuidesOverlay';
import { Scene } from './Scene';
import {
  InlinePageText,
  inlineTextPatch,
  isMeaningfulTextBox,
  normalizeTextBoxFrame,
  clampTextPoint,
  TEXT_DRAG_SLOP_PX,
  type TextBoxRect,
} from './InlinePageText';
import { withLiveTextHeight } from '../player/LiveTextRenderer';
import { composeLayerEnterExit } from '../player/Playback';
import type { PageTextWritingMode } from '../core/text-style';
import { dialogueStyleFor } from '../core/dialogue';
import { dialogueRectStyle } from '../player/DialogueOverlay';
import { runShortcutSteps } from './shortcut-routing';
import { isTyping } from './timeline-gestures';
import { formatTimecode, parseTimecode } from './timeline-scale';
import { isMotionPathTool, pathShapeKindForTool, type PageTool } from './page-tools';
import { PLAYBACK_RATES, type PagePlayback } from './usePagePlayback';

import {
  ASSET_MIME,
  IMAGE_MIME,
  AUDIO_MIME,
  dragAssetId,
  previewDragAssetId,
  isAssetDrag,
} from './asset-drag';

const ZOOM_PRESETS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4] as const;
const GRID_SIZE_PRESETS = [16, 20, 32, 40, 64, 80] as const;
const CANVAS_ALIGNMENTS = [
  ['left', '左对齐'],
  ['horizontal-center', '水平居中'],
  ['right', '右对齐'],
  ['top', '顶对齐'],
  ['vertical-center', '垂直居中'],
  ['bottom', '底对齐'],
] as const;
const HANDLE_IDS: readonly ResizeHandleId[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const HANDLE_BASE_ANGLE: Record<ResizeHandleId, number> = {
  e: 0,
  se: 45,
  s: 90,
  sw: 135,
  w: 180,
  nw: 225,
  n: 270,
  ne: 315,
};

function cursorForHandle(
  handle: ResizeHandleId,
  angleDeg: number,
  flipX?: boolean,
  flipY?: boolean,
): string {
  const oddFlip = Boolean(flipX) !== Boolean(flipY);
  const base = oddFlip ? (360 - HANDLE_BASE_ANGLE[handle]) % 360 : HANDLE_BASE_ANGLE[handle];
  const total = (((base + angleDeg) % 180) + 180) % 180;
  if (total < 22.5 || total >= 157.5) return 'ew-resize';
  if (total < 67.5) return 'nwse-resize';
  if (total < 112.5) return 'ns-resize';
  return 'nesw-resize';
}

function stepZoomLevel(current: number, direction: 1 | -1): number {
  if (direction > 0) {
    const next = ZOOM_PRESETS.find((z) => z > current + 0.01);
    return next ?? ZOOM_PRESETS[ZOOM_PRESETS.length - 1];
  }
  for (let i = ZOOM_PRESETS.length - 1; i >= 0; i -= 1) {
    if (ZOOM_PRESETS[i] < current - 0.01) return ZOOM_PRESETS[i];
  }
  return ZOOM_PRESETS[0];
}

function samePatch(a: Partial<Layer> | null, b: Partial<Layer> | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export type PageCanvasProps = {
  project: Project;
  page: Page;
  selectedLayerId: string;
  /** Shared page multi-selection; the active layer is its last valid entry. */
  selectedLayerIds?: readonly string[];
  missing: string[];
  playback: PagePlayback;
  detachedTimeline: boolean;
  onDockTimeline: () => void;
  onSelectLayer: (layerId: string) => void;
  /** Shared selection callback; preferred over onSelectLayer when provided. */
  onSelectLayers?: (layerIds: string[], activeId: string) => void;
  onCommand: (command: Command) => void | Promise<unknown>;
  /** Session tool from PageWorkspace; optional so direct canvas mounts keep V. */
  activeTool?: PageTool;
  onToolChange?: (tool: PageTool) => void;
  /** Session T corner-menu choice; horizontal when direct canvas mounts omit it. */
  textOrientation?: PageTextWritingMode;
};

type InlineTextEdit = {
  projectId: string;
  pageId: string;
  layerId: string;
  text: string;
};

export function PageCanvas({
  project,
  page,
  selectedLayerId,
  selectedLayerIds,
  missing,
  playback,
  detachedTimeline,
  onDockTimeline,
  onSelectLayer,
  onSelectLayers,
  onCommand,
  activeTool,
  onToolChange,
  textOrientation = 'horizontal',
}: PageCanvasProps) {
  const hints = useShortcutHints();
  // Controlled by PageWorkspace in the real page workspace; the local fallback
  // keeps a direct canvas mount's double-click and H/G behaviour working.
  const [localTool, setLocalTool] = useState<PageTool>('select');
  const tool = activeTool ?? localTool;
  const onToolChangeRef = useRef(onToolChange);
  onToolChangeRef.current = onToolChange;
  const setTool = useCallback((next: PageTool) => {
    if (onToolChangeRef.current) onToolChangeRef.current(next);
    else setLocalTool(next);
  }, []);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [vpSize, setVpSize] = useState({ width: 720, height: 420 });
  const [zoomMode, setZoomMode] = useState<'fit' | 'custom'>('fit');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point2D>({ x: 0, y: 0 });
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const [rateMenuOpen, setRateMenuOpen] = useState(false);
  const scrubberRailRef = useRef<HTMLDivElement>(null);
  const [scrubbing, setScrubbing] = useState(false);

  const [snapEnabled, setSnapEnabled] = useState(true);
  const [showMotionPath, setShowMotionPath] = useState(true);
  // Pen/shape editing previews are local drafts; only pointer-up writes one patch.
  const [motionShapeDraft, setMotionShapeDraft] = useState<MotionPathBounds | null>(null);
  const [motionInsert, setMotionInsert] = useState<{ segmentIndex: number; point: Point2D } | null>(
    null,
  );
  // Editor-only aids: global preferences live in localStorage (never in the
  // project), and custom guides are keyed by project + page.
  const [guidePreferences, setGuidePreferences] = useState<CanvasGuidePreferences>(
    loadCanvasGuidePreferences,
  );
  const [arrangementTarget, setArrangementTarget] = useState<'selection' | 'canvas'>('selection');
  const guidePageKey = project.id + ':' + page.id;
  const [guideState, setGuideState] = useState<{ key: string; lines: CanvasGuide[] }>(() => ({
    key: guidePageKey,
    lines: loadCanvasGuides(project.id, page.id),
  }));
  // Never flash the previous page's guides for one frame during a page switch.
  const guideLines = guideState.key === guidePageKey ? guideState.lines : [];
  const [guidesMenuOpen, setGuidesMenuOpen] = useState(false);
  const [gridMenuOpen, setGridMenuOpen] = useState(false);
  const [gridSizeDraft, setGridSizeDraft] = useState(String(guidePreferences.gridSize));
  // Hidden guides never take part in snapping; the grid only does when it is
  // both visible and explicitly checked.
  const visibleGuideLines = guidePreferences.guidesVisible ? guideLines : [];
  const gridSnapForCanvas =
    guidePreferences.gridVisible && guidePreferences.gridSnap
      ? { size: guidePreferences.gridSize }
      : null;
  const handMode = tool === 'hand';
  const zoomTool = tool === 'zoom';
  const textTool = tool === 'text';
  const [panning, setPanning] = useState(false);
  const [altHeld, setAltHeld] = useState(false);
  const [zoomMarquee, setZoomMarquee] = useState<{ start: Point2D; current: Point2D } | null>(null);
  const [marquee, setMarquee] = useState<{
    start: Point2D;
    current: Point2D;
    additive: boolean;
  } | null>(null);
  const gestureCleanupRef = useRef<(() => void) | null>(null);
  // T drag-box preview and the one in-place editor binding. Both are local
  // session state: the draft never enters the project until a single commit.
  const [textBoxDraft, setTextBoxDraft] = useState<TextBoxRect | null>(null);
  const [inlineEdit, setInlineEdit] = useState<InlineTextEdit | null>(null);
  const inlineEditRef = useRef<InlineTextEdit | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const creatingTextRef = useRef(false);
  const contextRef = useRef({ projectId: project.id, pageId: page.id, tool });
  useLayoutEffect(() => {
    contextRef.current = { projectId: project.id, pageId: page.id, tool };
  }, [project.id, page.id, tool]);

  // One array covers both single-layer gestures and a page group drag; Scene
  // applies every entry for a live preview without touching the project.
  const [drafts, setDrafts] = useState<Array<{ id: string; patch: Partial<Layer> }> | null>(null);
  const draftById = useMemo(() => {
    const map = new Map<string, Partial<Layer>>();
    for (const item of drafts ?? []) map.set(item.id, item.patch);
    return map;
  }, [drafts]);
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const [readout, setReadout] = useState<{ text: string; x: number; y: number } | null>(null);
  const [notice, setNotice] = useState<{ text: string; x: number; y: number } | null>(null);
  const [assetDrop, setAssetDrop] = useState<{
    point: Point2D;
    width: number;
    height: number;
  } | null>(null);
  const assetDropNoticeRef = useRef<string | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shuttleDelayRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shuttleIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const [clockDraft, setClockDraft] = useState(() => formatTimecode(playback.time));
  useEffect(() => {
    setClockDraft(formatTimecode(playback.time));
  }, [playback.time]);

  // Reset zoom/pan on project switch; exit transient modes on selection/page/play change.
  useEffect(() => {
    setZoomMode('fit');
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [project.id]);

  useEffect(() => {
    setDrafts(null);
    setGuides([]);
    setReadout(null);
    setZoomMarquee(null);
    setMotionShapeDraft(null);
    setMotionInsert(null);
  }, [selectedLayerId, page.id]);

  // Guides are per project + page; a page switch must never show the previous
  // page's lines (and never persists them into this page).
  useEffect(() => {
    setGuideState({ key: guidePageKey, lines: loadCanvasGuides(project.id, page.id) });
    setGuidesMenuOpen(false);
    setGridMenuOpen(false);
  }, [guidePageKey, project.id, page.id]);

  useEffect(() => {
    setGridSizeDraft(String(guidePreferences.gridSize));
  }, [guidePreferences.gridSize]);

  // D-102/M1.2B: a tool change or page switch releases whatever pointer gesture
  // was in flight without committing it. An active inline text draft commits
  // cleanly instead of being silently dropped.
  useLayoutEffect(() => {
    cancelActiveGesture();
    setZoomMarquee(null);
    setTextBoxDraft(null);
    setMotionShapeDraft(null);
    setMotionInsert(null);
    if (inlineEditRef.current) {
      endInlineEditRef.current?.(true);
    }
  }, [tool, page.id, project.id]);

  useEffect(
    () => () => {
      cancelActiveGesture();
    },
    [],
  );

  // Run playback-entry cleanup once when playback starts so 60fps time ticks
  // never cancel active pan/zoom gestures or trigger extra per-frame renders.
  useEffect(() => {
    if (!playback.playing) return;
    if (inlineEditRef.current) endInlineEditRef.current?.(true);
    cancelActiveGesture();
    setDrafts(null);
    setGuides((prev) => (prev.length ? [] : prev));
    setReadout(null);
    setMotionShapeDraft(null);
    setMotionInsert(null);
  }, [playback.playing]);

  useEffect(() => {
    if (!playback.playing) return;
    if (tool === 'crop' || tool === 'pivot') setTool('select');
  }, [playback.playing, tool, setTool]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setVpSize({ width, height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onDown = (event: KeyboardEvent) => {
      if (event.key === 'Alt') setAltHeld(true);
    };
    const onUp = (event: KeyboardEvent) => {
      if (event.key === 'Alt') setAltHeld(false);
    };
    const onBlur = () => {
      setAltHeld(false);
      cancelActiveGesture();
    };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  useEffect(() => {
    if (!zoomMenuOpen && !rateMenuOpen) return;
    const close = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (zoomMenuOpen && !target?.closest('.page-canvas-zoom')) setZoomMenuOpen(false);
      if (rateMenuOpen && !target?.closest('.page-canvas-rate')) setRateMenuOpen(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [zoomMenuOpen, rateMenuOpen]);

  useEffect(
    () => () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      if (shuttleDelayRef.current) clearTimeout(shuttleDelayRef.current);
      if (shuttleIntervalRef.current) clearInterval(shuttleIntervalRef.current);
    },
    [],
  );

  const view = useMemo(
    () =>
      computeViewportTransform({
        viewportWidth: vpSize.width,
        viewportHeight: vpSize.height,
        pageWidth: project.width,
        pageHeight: project.height,
        zoomMode,
        zoom,
        panX: pan.x,
        panY: pan.y,
        padding: guidePreferences.rulerVisible ? 28 : 16,
      }),
    [
      vpSize.width,
      vpSize.height,
      project.width,
      project.height,
      zoomMode,
      zoom,
      pan.x,
      pan.y,
      guidePreferences.rulerVisible,
    ],
  );

  const selectedOriginal = useMemo(
    () => page.layers.find((item) => item.id === selectedLayerId),
    [page.layers, selectedLayerId],
  );

  const selectedLayer = useMemo(() => {
    if (!selectedOriginal) return undefined;
    const patch = draftById.get(selectedOriginal.id);
    if (patch) return { ...selectedOriginal, ...patch };
    return selectedOriginal;
  }, [selectedOriginal, draftById]);

  // The active layer is always the tail of the shared selection, and both the
  // layer list and this canvas write through the same callback.
  const selectionIds = useMemo(() => {
    const source =
      selectedLayerIds && selectedLayerIds.length
        ? selectedLayerIds
        : selectedLayerId
          ? [selectedLayerId]
          : [];
    const existing = new Set(page.layers.map((item) => item.id));
    const ids = [...new Set(source.filter((id) => existing.has(id)))];
    if (selectedLayerId && ids.includes(selectedLayerId) && ids[ids.length - 1] !== selectedLayerId)
      return [...ids.filter((id) => id !== selectedLayerId), selectedLayerId];
    return ids;
  }, [selectedLayerIds, selectedLayerId, page.layers]);
  const selectionSet = useMemo(() => new Set(selectionIds), [selectionIds]);

  // One screen-space box per selected layer that is actually on screen at the
  // playhead, using the existing rotated/cropped/playhead-pose frame.
  const selectionFrames = useMemo(
    () =>
      selectionIds
        .map((id) => {
          const original = page.layers.find((item) => item.id === id);
          if (!original) return null;
          const patch = draftById.get(id);
          const layer = patch ? { ...original, ...patch } : original;
          if (!layerVisibleOnTrack(page, layer, playback.time)) return null;
          return { id, frame: computeLayerFrame(layer, playback.time) };
        })
        .filter((item) => item !== null),
    [selectionIds, page, draftById, playback.time],
  );

  function selectLayers(ids: readonly string[], activeId?: string) {
    const next = [...new Set(ids.filter(Boolean))];
    const active = activeId && next.includes(activeId) ? activeId : (next[next.length - 1] ?? '');
    if (onSelectLayers) onSelectLayers(next, active);
    else onSelectLayer(active);
  }

  // The editor is bound by ids, never by "the latest layer". A command ack from
  // another project/page, or a layer that vanished/hid/locked, simply resolves
  // to no editor instead of editing the wrong text.
  const editingLayer =
    inlineEdit && inlineEdit.projectId === project.id && inlineEdit.pageId === page.id
      ? page.layers.find((item) => item.id === inlineEdit.layerId)
      : undefined;
  const editingLayerTrack = editingLayer
    ? page.objectTracks.find((item) => item.id === editingLayer.trackId)
    : undefined;
  const editingLayerUsable = Boolean(
    editingLayer &&
    editingLayer.type === 'text' &&
    !editingLayer.locked &&
    !editingLayerTrack?.locked &&
    editingLayer.visible &&
    editingLayerTrack?.visible !== false &&
    layerVisibleOnTrack(page, editingLayer, playback.time),
  );
  const inlineEditing = Boolean(inlineEdit && editingLayerUsable);

  // If the editing layer is deleted, hidden, locked or moved off-window externally,
  // clear the stale inline edit state so canvas overlays are never left stuck.
  useEffect(() => {
    if (!inlineEdit) return;
    if (!editingLayerUsable) {
      inlineEditRef.current = null;
      setInlineEdit(null);
    }
  }, [inlineEdit, editingLayerUsable]);

  function startInlineEdit(layer: Layer, ids?: { projectId: string; pageId: string }) {
    if (layer.type !== 'text') return;
    if (playback.playing) playback.pause();
    cancelActiveGesture();
    setDrafts(null);
    setGuides([]);
    setTextBoxDraft(null);
    selectLayers([layer.id], layer.id);
    const edit: InlineTextEdit = {
      projectId: ids?.projectId ?? project.id,
      pageId: ids?.pageId ?? page.id,
      layerId: layer.id,
      text: layer.text ?? '',
    };
    inlineEditRef.current = edit;
    setInlineEdit(edit);
  }

  const endInlineEditRef = useRef<((commit: boolean, restoreCanvasFocus?: boolean) => void) | null>(
    null,
  );

  /**
   * Single commit latch: keyboard handlers and the following blur both call
   * here, but the second call sees the cleared ref and does nothing. Point text
   * merges its measured height into the same `layer.patch`; unchanged drafts
   * produce no revision at all.
   */
  function endInlineEdit(commit: boolean, restoreCanvasFocus = false) {
    const edit = inlineEditRef.current;
    if (!edit) return;
    // Read the live DOM value before unmounting so an IME/input event that has
    // not reached React state yet is still included.
    const value = editorRef.current?.value ?? edit.text;
    inlineEditRef.current = null;
    setInlineEdit(null);
    if (restoreCanvasFocus) viewportRef.current?.focus({ preventScroll: true });
    if (!commit) return;
    if (edit.projectId !== project.id) return;
    const targetPage =
      edit.pageId === page.id ? page : project.pages.find((item) => item.id === edit.pageId);
    if (!targetPage) return;
    const layer = targetPage.layers.find((item) => item.id === edit.layerId);
    if (!layer || layer.type !== 'text') return;
    const targetTrack = targetPage.objectTracks.find((item) => item.id === layer.trackId);
    if (layer.locked || targetTrack?.locked) return;
    const patch = inlineTextPatch(layer, value);
    if (patch) onCommand({ type: 'layer.patch', pageId: targetPage.id, layerId: layer.id, patch });
  }
  endInlineEditRef.current = endInlineEdit;

  const selectedTrack = useMemo(
    () =>
      selectedOriginal
        ? page.objectTracks.find((item) => item.id === selectedOriginal.trackId)
        : undefined,
    [page.objectTracks, selectedOriginal],
  );

  // A layer-level lock blocks every edit as well; the old track-lock message is
  // kept verbatim because the timeline still reports track locks that way.
  const selectedSelfLocked = Boolean(selectedOriginal?.locked);
  const isSelectedLocked = Boolean(selectedTrack?.locked || selectedSelfLocked);
  const selectedLockMessage = selectedTrack?.locked ? '所在轨道已锁定' : '图层已锁定';

  const selectedVisible = useMemo(
    () => (selectedLayer ? layerVisibleOnTrack(page, selectedLayer, playback.time) : false),
    [page, selectedLayer, playback.time],
  );

  const offWindowReason = useMemo(() => {
    if (!selectedLayer || selectedVisible) return null;
    if (
      !selectedLayer.visible ||
      !selectedLayer.enabled ||
      (selectedTrack && !selectedTrack.visible)
    )
      return 'hidden' as const;
    return 'time' as const;
  }, [selectedLayer, selectedVisible, selectedTrack]);

  const selectedFrame = useMemo(
    () =>
      selectedLayer && selectedVisible ? computeLayerFrame(selectedLayer, playback.time) : null,
    [selectedLayer, selectedVisible, playback.time],
  );

  // The real page length and stage drive the same enter/exit sampling as the
  // rendered scene, so an open-ended exit window never disagrees with the body.
  const pageDuration = useMemo(() => pagePlaybackDuration(project, page), [project, page]);
  const stage = useMemo(
    () => ({ width: project.width, height: project.height }),
    [project.width, project.height],
  );

  /**
   * Base-pose fallback for a selected layer whose enter/exit body is degenerate:
   * the first enter frame, a fully wiped clip or a body flown out of the
   * viewport. `dashed` keeps the visible frame; `hit` adds the drag target only
   * when the body itself is truly unclickable, so an alpha-0 body never steals
   * clicks from the layers above it. Ordinary layers keep their old hit zones.
   */
  const selectionBaseFrame = useMemo(() => {
    if (!selectedLayer || !selectedVisible) return { dashed: false, hit: false };
    const sampled = sampleLayerEffects(selectedLayer, playback.time, pageDuration, stage);
    const enterExit = sampled.enterExit;
    const animated =
      enterExit.dx !== 0 ||
      enterExit.dy !== 0 ||
      enterExit.scale !== 1 ||
      enterExit.angle !== 0 ||
      enterExit.alpha !== 1 ||
      enterExit.clipInset !== null ||
      enterExit.textProgress !== null;
    if (!animated) return { dashed: false, hit: false };
    const clip = enterExit.clipInset;
    const fullyClipped = Boolean(clip && (clip[0] + clip[2] >= 100 || clip[1] + clip[3] >= 100));
    let offViewport = false;
    let displacedFromBase = false;
    if (!fullyClipped) {
      const visual = composeLayerEnterExit(selectedLayer, sampled);
      const { width, height } = selectedLayer;
      const baseCorners = [
        layerLocalToPage(selectedLayer, sampled, { x: 0, y: 0 }),
        layerLocalToPage(selectedLayer, sampled, { x: width, y: 0 }),
        layerLocalToPage(selectedLayer, sampled, { x: width, y: height }),
        layerLocalToPage(selectedLayer, sampled, { x: 0, y: height }),
      ].map((point) => pageToScreen(view, point));
      const corners = [
        layerLocalToPage(selectedLayer, visual, { x: 0, y: 0 }),
        layerLocalToPage(selectedLayer, visual, { x: width, y: 0 }),
        layerLocalToPage(selectedLayer, visual, { x: width, y: height }),
        layerLocalToPage(selectedLayer, visual, { x: 0, y: height }),
      ].map((point) => pageToScreen(view, point));
      const minX = Math.min(...corners.map((point) => point.x));
      const maxX = Math.max(...corners.map((point) => point.x));
      const minY = Math.min(...corners.map((point) => point.y));
      const maxY = Math.max(...corners.map((point) => point.y));
      offViewport = !(maxX > 0 && minX < vpSize.width && maxY > 0 && minY < vpSize.height);
      const baseMinX = Math.min(...baseCorners.map((point) => point.x));
      const baseMaxX = Math.max(...baseCorners.map((point) => point.x));
      const baseMinY = Math.min(...baseCorners.map((point) => point.y));
      const baseMaxY = Math.max(...baseCorners.map((point) => point.y));
      displacedFromBase = !(
        maxX > baseMinX &&
        minX < baseMaxX &&
        maxY > baseMinY &&
        minY < baseMaxY
      );
    }
    const textHidden = Boolean(enterExit.textProgress && enterExit.textProgress.progress <= 0.001);
    const invisible = sampled.effectiveOpacity <= 0.01 || textHidden;
    const blocking = fullyClipped || offViewport || displacedFromBase;
    return { dashed: blocking || invisible, hit: blocking };
  }, [selectedLayer, selectedVisible, playback.time, pageDuration, stage, view, vpSize]);

  const cropEligible = Boolean(
    selectedOriginal && selectedOriginal.type === 'image' && selectedVisible && !isSelectedLocked,
  );
  const anchorEligible = Boolean(selectedOriginal && selectedVisible && !isSelectedLocked);
  // Crop and pivot are views of the same single activeTool state; no local copy exists.
  const cropMode = tool === 'crop' && cropEligible;
  const anchorMode = tool === 'pivot' && anchorEligible;

  // M3.3-C: the pen/shape tools read the single PageWorkspace tool state. P and
  // U temporarily force the path overlay on (the per-page toggle stays the V
  // preference and is never rewritten); editing controls additionally need one
  // visible, unlocked, track-unlocked layer whose motion is not bypassed.
  const motionToolMode = isMotionPathTool(tool);
  const motionShapeKind = pathShapeKindForTool(tool);
  const motionEditEnabled = Boolean(
    motionToolMode &&
    selectionIds.length === 1 &&
    selectedOriginal &&
    selectedVisible &&
    !isSelectedLocked &&
    selectedOriginal.motion?.enabled !== false,
  );

  useLayoutEffect(() => {
    if (!motionToolMode) return;
    cancelActiveGesture();
    setMotionInsert(null);
  }, [motionToolMode, motionEditEnabled, selectedLayerId, project.revision]);

  const legacyMotionPath = useMemo(() => {
    if (motionToolMode || !showMotionPath || cropMode || !selectedLayer || !selectedVisible)
      return null;
    return sampleMotionPath(selectedLayer, playback.time);
  }, [motionToolMode, showMotionPath, cropMode, selectedLayer, selectedVisible, playback.time]);

  const editingMotionPath = useMemo(() => {
    if (!motionToolMode || !selectedLayer || !selectedVisible) return null;
    return sampleMotionPathForEditing(selectedLayer, playback.time);
  }, [motionToolMode, selectedLayer, selectedVisible, playback.time]);

  const motionPath = motionToolMode ? editingMotionPath : legacyMotionPath;

  // A full 64-frame track or a sub-millisecond window hides its insert target
  // entirely; the click handler re-checks the blocker and never writes.
  const motionInsertBlockers = useMemo<Array<MotionPathInsertBlocker | null>>(() => {
    if (!motionEditEnabled || tool !== 'pen' || !selectedOriginal) return [];
    const keys = selectedOriginal.motion?.translate ?? [];
    return keys
      .slice(0, Math.max(0, keys.length - 1))
      .map((_, index) => motionPathInsertBlocker(selectedOriginal, index));
  }, [motionEditEnabled, tool, selectedOriginal]);

  const keyframeDots = useMemo(() => {
    if (!selectedOriginal) return [];
    return listLayerKeyframeTimes(selectedOriginal);
  }, [selectedOriginal]);

  function showFloatingNotice(text: string, clientX?: number, clientY?: number) {
    const rect = viewportRef.current?.getBoundingClientRect();
    let x = vpSize.width / 2 - 70;
    let y = guidePreferences.rulerVisible ? 28 : 14;
    if (rect && clientX !== undefined && clientY !== undefined) {
      x = Math.max(8, Math.min(rect.width - 190, clientX - rect.left + 12));
      y = Math.max(
        guidePreferences.rulerVisible ? 26 : 8,
        Math.min(rect.height - 34, clientY - rect.top - 28),
      );
    }
    setNotice({ text, x, y });
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice(null), 1800);
  }

  function pointerToViewport(clientX: number, clientY: number): Point2D {
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: clientX - rect.left, y: clientY - rect.top };
  }

  function pointerToPage(clientX: number, clientY: number): Point2D {
    return screenToPage(view, pointerToViewport(clientX, clientY));
  }

  // ---- Ruler / guide / grid controls (editor-only, zero project impact) ----
  function updateGuidePreferences(patch: Partial<CanvasGuidePreferences>) {
    setGuidePreferences((previous) => saveCanvasGuidePreferences({ ...previous, ...patch }));
  }

  function commitGuideLines(next: CanvasGuide[]) {
    setGuideState({ key: guidePageKey, lines: saveCanvasGuides(project.id, page.id, next) });
  }

  function createGuide(axis: GuideAxis, position: number) {
    if (guideLines.length >= MAX_GUIDES_PER_PAGE) {
      showFloatingNotice(`参考线已达 ${MAX_GUIDES_PER_PAGE} 条上限`);
      return;
    }
    const next = addCanvasGuide(guideLines, axis, position);
    if (next.length === guideLines.length) return;
    if (!guidePreferences.guidesVisible) updateGuidePreferences({ guidesVisible: true });
    commitGuideLines(next);
  }

  function changeGuide(id: string, position: number) {
    commitGuideLines(guideLines.map((guide) => (guide.id === id ? { ...guide, position } : guide)));
  }

  function deleteGuide(id: string) {
    commitGuideLines(guideLines.filter((guide) => guide.id !== id));
  }

  function addPresetGuides(kind: 'center' | 'thirds') {
    if (guideLines.length >= MAX_GUIDES_PER_PAGE) {
      showFloatingNotice(`参考线已达 ${MAX_GUIDES_PER_PAGE} 条上限`);
      return;
    }
    const preset =
      kind === 'center'
        ? centerCanvasGuides(project.width, project.height)
        : thirdsCanvasGuides(project.width, project.height);
    const next = mergeCanvasGuides(guideLines, preset);
    if (next.length === guideLines.length) return;
    if (!guidePreferences.guidesVisible) updateGuidePreferences({ guidesVisible: true });
    if (next.length >= MAX_GUIDES_PER_PAGE && next.length > guideLines.length) {
      showFloatingNotice(`参考线已达 ${MAX_GUIDES_PER_PAGE} 条上限`);
    }
    commitGuideLines(next);
  }

  function clearGuides() {
    if (!guideLines.length) return;
    commitGuideLines([]);
  }

  function applyGridSizeDraft() {
    const trimmed = gridSizeDraft.trim();
    const parsed = trimmed === '' ? Number.NaN : Number(trimmed.replace(/px$/i, '').trim());
    if (!Number.isFinite(parsed)) {
      setGridSizeDraft(String(guidePreferences.gridSize));
      return;
    }
    const next = saveCanvasGuidePreferences({
      ...guidePreferences,
      gridSize: parsed,
    });
    setGuidePreferences(next);
    setGridSizeDraft(String(next.gridSize));
  }

  /** Snap targets for the current canvas drag; guides/grid respect visibility. */
  function canvasSnapTargetsFor(excludeLayerId: string, excludeLayerIds?: readonly string[]) {
    const grid = gridSnapForCanvas
      ? {
          size: effectiveGridStep(
            gridSnapForCanvas.size,
            view.effectiveScale,
            project.width,
            project.height,
          ),
        }
      : null;
    return collectSnapTargets(page, project.width, project.height, excludeLayerId, playback.time, {
      excludeLayerIds,
      guides: visibleGuideLines,
      grid,
    });
  }

  /** Only snap the text origin when a guide or the snapping grid is in play. */
  function snapTextOrigin(point: Point2D): Point2D {
    if (!snapEnabled) return point;
    if (!visibleGuideLines.length && !gridSnapForCanvas) return point;
    const targets = canvasSnapTargetsFor('');
    return solvePointSnap(point, targets, snapThresholdPage(view.effectiveScale)).point;
  }

  function pointInQuad(point: Point2D, quad: readonly Point2D[]): boolean {
    let inside = false;
    for (let i = 0, j = quad.length - 1; i < quad.length; j = i++) {
      const a = quad[i];
      const b = quad[j];
      if (
        a.y > point.y !== b.y > point.y &&
        point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
      )
        inside = !inside;
    }
    return inside;
  }

  function layerIsRendered(layer: Layer): boolean {
    return layerVisibleOnTrack(page, layer, playback.time);
  }

  /** Top-most rendered layer under the pointer, skipping self-locked layers. */
  function editableLayerAt(clientX: number, clientY: number): Layer | undefined {
    const point = pointerToPage(clientX, clientY);
    for (let index = page.layers.length - 1; index >= 0; index -= 1) {
      const layer = page.layers[index];
      if (layer.locked || !layerIsRendered(layer)) continue;
      const { corners } = computeLayerFrame(layer, playback.time);
      if (pointInQuad(point, [corners.nw, corners.ne, corners.se, corners.sw])) return layer;
    }
    return undefined;
  }

  function trackLocked(layer: Layer): boolean {
    return Boolean(page.objectTracks.find((item) => item.id === layer.trackId)?.locked);
  }

  /** Editable = visible at the playhead and neither layer- nor track-locked. */
  function layerIsEditable(layer: Layer): boolean {
    return layerIsRendered(layer) && !layer.locked && !trackLocked(layer);
  }

  function unionAabb(
    frames: ReadonlyArray<{ aabb: { x: number; y: number; width: number; height: number } }>,
  ) {
    const minX = Math.min(...frames.map((frame) => frame.aabb.x));
    const minY = Math.min(...frames.map((frame) => frame.aabb.y));
    const maxX = Math.max(...frames.map((frame) => frame.aabb.x + frame.aabb.width));
    const maxY = Math.max(...frames.map((frame) => frame.aabb.y + frame.aabb.height));
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  /** Preview the new layer at the size the command service will create it. */
  function imageDropSize(assetId: string) {
    const asset = project.assets.find((item) => item.id === assetId);
    if (asset?.width && asset?.height) {
      const ratio = Math.min(project.width / asset.width, project.height / asset.height);
      return { width: asset.width * ratio, height: asset.height * ratio };
    }
    const width = Math.min(project.width * 0.3, 320);
    return { width, height: width * (project.height / Math.max(1, project.width)) };
  }

  function showDropNotice(text: string, event: React.DragEvent<HTMLDivElement>) {
    if (assetDropNoticeRef.current === text) return;
    assetDropNoticeRef.current = text;
    showFloatingNotice(text, event.clientX, event.clientY);
  }

  function onAssetDragOver(event: React.DragEvent<HTMLDivElement>) {
    const types = new Set(Array.from(event.dataTransfer.types));
    const single = types.has(ASSET_MIME);
    const typedImage = types.has(IMAGE_MIME);
    const typedAudio = types.has(AUDIO_MIME);
    if (!single && !typedImage && !typedAudio) return;
    event.preventDefault();
    event.stopPropagation();
    if (typedAudio && !typedImage) {
      event.dataTransfer.dropEffect = 'none';
      setAssetDrop(null);
      showDropNotice('只能把音频素材拖到音频轨', event);
      return;
    }
    const point = pointerToPage(event.clientX, event.clientY);
    const size = imageDropSize(previewDragAssetId(event.dataTransfer));
    event.dataTransfer.dropEffect = 'copy';
    assetDropNoticeRef.current = null;
    setAssetDrop({ point, ...size });
  }

  function onAssetDragLeave(event: React.DragEvent<HTMLDivElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setAssetDrop(null);
    assetDropNoticeRef.current = null;
  }

  function onAssetDrop(event: React.DragEvent<HTMLDivElement>) {
    if (!isAssetDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    setAssetDrop(null);
    assetDropNoticeRef.current = null;
    const asset = project.assets.find((item) => item.id === dragAssetId(event.dataTransfer));
    if (!asset) {
      showFloatingNotice('未找到素材，无法放入画布', event.clientX, event.clientY);
      return;
    }
    if (asset.kind !== 'image') {
      showFloatingNotice('只能把音频素材拖到音频轨', event.clientX, event.clientY);
      return;
    }
    if (missing.includes(asset.id)) {
      showFloatingNotice('素材文件缺失，无法放入画布', event.clientX, event.clientY);
      return;
    }
    const point = pointerToPage(event.clientX, event.clientY);
    onCommand({
      type: 'layer.add',
      pageId: page.id,
      kind: 'image',
      assetId: asset.id,
      at: playback.time,
      center: { x: point.x, y: point.y },
    });
    showFloatingNotice('已添加到页面', event.clientX, event.clientY);
  }

  function setFitZoom() {
    setZoomMode('fit');
    setPan({ x: 0, y: 0 });
    setZoomMenuOpen(false);
  }

  function setCustomZoom(nextZoom: number, anchor?: Point2D) {
    const screenAnchor = anchor ?? { x: vpSize.width / 2, y: vpSize.height / 2 };
    const result = zoomAroundPoint(view, nextZoom, screenAnchor);
    setZoomMode('custom');
    setZoom(result.zoom);
    setPan({ x: result.panX, y: result.panY });
    setZoomMenuOpen(false);
  }

  function startPan(event: React.PointerEvent) {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const baseScale = view.effectiveScale;
    const basePanX = view.panX;
    const basePanY = view.panY;
    setZoomMode('custom');
    setZoom(baseScale);
    setPanning(true);

    const onMove = (moveEvent: PointerEvent) => {
      const clamped = clampPan(
        basePanX + (moveEvent.clientX - startX),
        basePanY + (moveEvent.clientY - startY),
        vpSize.width,
        vpSize.height,
        project.width,
        project.height,
        baseScale,
      );
      setPan(clamped);
    };
    const onEnd = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      if (gestureCleanupRef.current === onEnd) gestureCleanupRef.current = null;
      setPanning(false);
    };
    gestureCleanupRef.current = onEnd;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  }

  function onViewportWheel(event: React.WheelEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
      setCustomZoom(view.effectiveScale * factor, pointerToViewport(event.clientX, event.clientY));
      return;
    }
    if (zoomMode === 'custom') {
      event.preventDefault();
      const clamped = clampPan(
        view.panX - event.deltaX,
        view.panY - event.deltaY,
        vpSize.width,
        vpSize.height,
        project.width,
        project.height,
        view.effectiveScale,
      );
      setPan(clamped);
    }
  }

  function cancelActiveGesture() {
    const cleanup = gestureCleanupRef.current;
    gestureCleanupRef.current = null;
    cleanup?.();
  }

  function applyZoom(next: number, anchor: Point2D) {
    const result = zoomAroundPoint(view, next, anchor);
    setZoomMode('custom');
    setZoom(result.zoom);
    setPan({ x: result.panX, y: result.panY });
    setZoomMenuOpen(false);
  }

  function startZoomGesture(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const start = pointerToViewport(event.clientX, event.clientY);
    let current = start;
    let moved = false;
    let cancelled = false;
    setZoomMarquee({ start, current: start });

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      setZoomMarquee(null);
      if (gestureCleanupRef.current === cleanup) gestureCleanupRef.current = null;
    };
    const onMove = (moveEvent: PointerEvent) => {
      if (cancelled) return;
      current = pointerToViewport(moveEvent.clientX, moveEvent.clientY);
      if (Math.hypot(current.x - start.x, current.y - start.y) > 3) moved = true;
      setZoomMarquee({ start, current });
    };
    const onUp = (upEvent: PointerEvent) => {
      if (cancelled) return;
      const end = pointerToViewport(upEvent.clientX, upEvent.clientY);
      const boxWidth = Math.abs(end.x - start.x);
      const boxHeight = Math.abs(end.y - start.y);
      const alt = upEvent.altKey || event.altKey;
      cancelActiveGesture();
      if (!moved || boxWidth < 8 || boxHeight < 8) {
        applyZoom(
          view.effectiveScale * (alt ? 1 / 1.5 : 1.5),
          pointerToViewport(event.clientX, event.clientY),
        );
        return;
      }
      const pageWidth = boxWidth / Math.max(0.0001, view.effectiveScale);
      const pageHeight = boxHeight / Math.max(0.0001, view.effectiveScale);
      const nextZoom = Math.min(vpSize.width / pageWidth, vpSize.height / pageHeight) * 0.94;
      const anchor = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
      const result = zoomAroundPoint(view, nextZoom, anchor);
      const centreX = vpSize.width / 2 - anchor.x;
      const centreY = vpSize.height / 2 - anchor.y;
      setZoomMode('custom');
      setZoom(result.zoom);
      setPan(
        clampPan(
          result.panX + centreX,
          result.panY + centreY,
          vpSize.width,
          vpSize.height,
          project.width,
          project.height,
          result.zoom,
        ),
      );
    };
    const onCancel = () => {
      cancelled = true;
      cleanup();
    };
    gestureCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  function startMarqueeGesture(event: React.PointerEvent, additive: boolean) {
    if (event.button !== 0) return;
    event.preventDefault();
    const start = pointerToViewport(event.clientX, event.clientY);
    let current = start;
    let moved = false;
    setMarquee({ start, current: start, additive });

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      setMarquee(null);
      if (gestureCleanupRef.current === cleanup) gestureCleanupRef.current = null;
    };
    const onMove = (moveEvent: PointerEvent) => {
      current = pointerToViewport(moveEvent.clientX, moveEvent.clientY);
      if (Math.hypot(current.x - start.x, current.y - start.y) > 3) moved = true;
      setMarquee({ start, current, additive });
    };
    const onUp = () => {
      const end = current;
      cleanup();
      if (!moved) {
        // A plain empty click drops the selection; a Shift click keeps it.
        if (!additive) selectLayers([], '');
        return;
      }
      const left = Math.min(start.x, end.x);
      const top = Math.min(start.y, end.y);
      const right = Math.max(start.x, end.x);
      const bottom = Math.max(start.y, end.y);
      const hits = page.layers
        .filter((layer) => {
          if (!layerIsEditable(layer)) return false;
          const { aabb } = computeLayerFrame(layer, playback.time);
          const topLeft = pageToScreen(view, { x: aabb.x, y: aabb.y });
          const bottomRight = pageToScreen(view, {
            x: aabb.x + aabb.width,
            y: aabb.y + aabb.height,
          });
          return (
            topLeft.x <= right &&
            bottomRight.x >= left &&
            topLeft.y <= bottom &&
            bottomRight.y >= top
          );
        })
        .map((layer) => layer.id);
      const base = additive ? selectionIds : [];
      const next = [...base, ...hits.filter((id) => !base.includes(id))];
      selectLayers(next, hits.length ? hits[hits.length - 1] : (next[next.length - 1] ?? ''));
    };
    const onCancel = () => cleanup();

    gestureCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  /** Empty canvas/pasteboard pointerdown: clear on click, marquee on drag. */
  function handleBackgroundPointerDown(event: React.PointerEvent) {
    if (event.button === 1 || handMode) {
      startPan(event);
      return;
    }
    if (event.button !== 0) return;
    if (motionToolMode) {
      // P/U own the blank canvas: U drags a shape box, P appends a frame and
      // pen-convert only converts existing frames. Nothing writes until up.
      if (motionShapeKind) {
        startMotionShapeGesture(event);
        return;
      }
      if (tool === 'pen') startPenAppendGesture(event);
      return;
    }
    if (tool === 'crop' || tool === 'pivot') {
      // Leaving crop/pivot by clicking empty space also drops the selection,
      // matching the old canvas buttons.
      setTool('select');
      selectLayers([], '');
      return;
    }
    if (tool === 'zoom' || tool === 'text') {
      // Z/T own their own gestures; only the capture handler consumes in-page
      // taps, so an off-page tap keeps the old "clear" behaviour.
      selectLayers([], '');
      return;
    }
    startMarqueeGesture(event, event.shiftKey && tool === 'select');
  }

  type TextCommandAck = { commandResultId?: unknown; project?: Project | null };

  /**
   * One text creation command at a time. Only the command's real ack id opens
   * the editor, and only while the same project/page/tool still owns the view;
   * old hosts returning void keep the original "add a layer" entry behaviour.
   */
  async function createTextLayer(options: {
    center?: Point2D;
    frame?: TextBoxRect;
    notice?: { clientX: number; clientY: number };
  }) {
    if (creatingTextRef.current) return;
    const projectId = project.id;
    const pageId = page.id;
    const writingMode = textOrientation;
    creatingTextRef.current = true;
    try {
      const command: Command = {
        type: 'layer.add',
        pageId,
        kind: 'text',
        at: playback.time,
        textBox: options.frame ? { writingMode, frame: options.frame } : { writingMode },
        ...(options.frame ? {} : { center: options.center }),
      };
      const result = await onCommand(command);
      if (result === null) return;
      showFloatingNotice('已添加文字图层', options.notice?.clientX, options.notice?.clientY);
      const ack = result as TextCommandAck | null | undefined;
      if (!ack || typeof ack !== 'object') return;
      const id = typeof ack.commandResultId === 'string' ? ack.commandResultId : '';
      if (!id) return;
      const context = contextRef.current;
      if (context.projectId !== projectId || context.pageId !== pageId || context.tool !== 'text')
        return;
      if (!ack.project || ack.project.id !== projectId) return;
      const ackPage = ack.project.pages.find((item) => item.id === pageId);
      const created = ackPage?.layers.find((item) => item.id === id);
      if (!created || created.type !== 'text') return;
      if (created.appearAt > playback.time) playback.seek(created.appearAt);
      startInlineEdit(created, { projectId, pageId });
    } catch {
      // App already reports command failures in its banner.
    } finally {
      creatingTextRef.current = false;
    }
  }

  /**
   * T gesture: a click lands a point box at the snapped pointer, a drag previews
   * a dashed frame whose moving corner snaps with the shared M2.2 targets. The
   * frame is clipped to the stage; cancel/page switch/blur never writes.
   */
  function startTextGesture(event: React.PointerEvent<HTMLDivElement>): boolean {
    if (event.button !== 0 || gestureCleanupRef.current) return false;
    const startPage = pointerToPage(event.clientX, event.clientY);
    if (
      startPage.x < 0 ||
      startPage.y < 0 ||
      startPage.x > project.width ||
      startPage.y > project.height
    )
      return false;
    event.preventDefault();
    event.stopPropagation();
    viewportRef.current?.focus({ preventScroll: true });
    if (playback.playing) playback.pause();
    const pointerId = event.pointerId;
    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const snapTargets = canvasSnapTargetsFor('');
    const thresholdPage = snapThresholdPage(view.effectiveScale);
    const originPoint =
      snapEnabled && !event.altKey
        ? clampTextPoint(
            solvePointSnap(startPage, snapTargets, thresholdPage).point,
            project.width,
            project.height,
          )
        : startPage;
    let moved = false;
    let latestFrame: TextBoxRect | null = null;

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (gestureCleanupRef.current === cleanup) gestureCleanupRef.current = null;
      setTextBoxDraft(null);
      setGuides([]);
    };
    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const distance = Math.hypot(
        moveEvent.clientX - startClientX,
        moveEvent.clientY - startClientY,
      );
      if (!moved && distance < TEXT_DRAG_SLOP_PX) return;
      moved = true;
      let current = clampTextPoint(
        pointerToPage(moveEvent.clientX, moveEvent.clientY),
        project.width,
        project.height,
      );
      if (snapEnabled && !moveEvent.altKey) {
        const snapped = solvePointSnap(current, snapTargets, thresholdPage);
        current = clampTextPoint(snapped.point, project.width, project.height);
        setGuides(snapped.guides);
      } else {
        setGuides([]);
      }
      const frame = normalizeTextBoxFrame(
        moveEvent.altKey ? startPage : originPoint,
        current,
        project.width,
        project.height,
      );
      latestFrame = frame;
      setTextBoxDraft(frame);
    };
    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      onMove(upEvent);
      const frame = latestFrame;
      const alt = upEvent.altKey || event.altKey;
      cleanup();
      if (!moved || !isMeaningfulTextBox(frame)) {
        // Alt keeps the exact M1.2/M2.2 landing point; otherwise only visible
        // guides/grid participate, preserving the old coordinate assertions.
        const point = alt ? startPage : snapTextOrigin(startPage);
        void createTextLayer({
          center: point,
          notice: { clientX: startClientX, clientY: startClientY },
        });
        return;
      }
      void createTextLayer({
        frame,
        notice: { clientX: startClientX, clientY: startClientY },
      });
    };
    const onCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId === pointerId) cleanup();
    };

    gestureCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return true;
  }

  function onViewportPointerDownCapture(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || event.defaultPrevented) return;
    // Keep real controls above the stage (off-window pill, any future overlay
    // button) clickable while Z/T own only the scene/pasteboard surface.
    const target = event.target as Element | null;
    if (
      target?.closest?.(
        'button, a, input, select, textarea, [role="button"], .page-canvas-offwindow, [data-canvas-guides-ui]',
      )
    )
      return;
    if (inlineEditRef.current) {
      // An outside click only commits (V may then select normally). This same
      // capture pass must never also create a second text layer.
      endInlineEdit(true);
      if (textTool) {
        event.preventDefault();
        event.stopPropagation();
        viewportRef.current?.focus({ preventScroll: true });
      }
      return;
    }
    viewportRef.current?.focus({ preventScroll: true });
    if (zoomTool) {
      event.preventDefault();
      event.stopPropagation();
      startZoomGesture(event);
      return;
    }
    if (textTool && startTextGesture(event)) return;
  }

  function onViewportPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    viewportRef.current?.focus({ preventScroll: true });
    if (event.button === 1 || (handMode && event.button === 0)) {
      startPan(event);
      return;
    }
    // Clicking the empty pasteboard clears the selection; dragging from it
    // starts a layer marquee, exactly like the empty page area.
    if (event.button === 0 && event.target === event.currentTarget)
      handleBackgroundPointerDown(event);
  }

  function commitLayerPatch(layerId: string, patch: Partial<Layer>) {
    if (!Object.keys(patch).length) return;
    onCommand({ type: 'layer.patch', pageId: page.id, layerId, patch });
  }

  function startLayerBodyDrag(event: React.PointerEvent, targetLayer: Layer) {
    if (event.button === 1 || handMode) {
      event.stopPropagation();
      startPan(event);
      return;
    }
    if (event.button !== 0) return;

    // U draws its track from anywhere on the stage; P appends points when
    // clicking over other layers (such as full-canvas backgrounds) without
    // stealing selection, while keeping direct taps on the selected body inert.
    if (motionShapeKind && startMotionShapeGesture(event)) return;
    if (tool === 'pen' && targetLayer.id !== selectedLayerId) {
      startPenAppendGesture(event);
      return;
    }

    // A self-locked layer lets the pointer fall through to the first editable
    // layer underneath, or to the empty page when there is none. Track locks
    // keep the old behaviour (select and explain) because the timeline owns it.
    if (targetLayer.locked) {
      event.stopPropagation();
      viewportRef.current?.focus({ preventScroll: true });
      const behind = editableLayerAt(event.clientX, event.clientY);
      if (behind) startLayerBodyDrag(event, behind);
      else handleBackgroundPointerDown(event);
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    viewportRef.current?.focus({ preventScroll: true });

    // Shift click toggles one unlocked layer and never starts a drag.
    if (event.shiftKey && tool === 'select') {
      const member = selectionSet.has(targetLayer.id);
      const next = member
        ? selectionIds.filter((id) => id !== targetLayer.id)
        : [...selectionIds, targetLayer.id];
      selectLayers(next, member ? (next[next.length - 1] ?? '') : targetLayer.id);
      return;
    }

    const wasMember = selectionSet.has(targetLayer.id);
    const groupIds = wasMember ? selectionIds : [targetLayer.id];
    if (!wasMember) selectLayers([targetLayer.id], targetLayer.id);
    else if (selectedLayerId !== targetLayer.id) selectLayers(selectionIds, targetLayer.id);

    if (trackLocked(targetLayer)) {
      showFloatingNotice('所在轨道已锁定', event.clientX, event.clientY);
      return;
    }

    if (motionToolMode) return;

    if (playback.playing) playback.pause();

    // In Crop Mode on the selected image, dragging inside the box pans the cropped source window.
    if (cropMode && targetLayer.id === selectedLayerId && targetLayer.type === 'image') {
      startCropHandleDrag(event, targetLayer, 'move');
      return;
    }

    // Dragging any member moves the whole writable selection by one page-space
    // delta; locked members stay put and are never sent to the command service.
    const writableMembers = page.layers.filter(
      (layer) => groupIds.includes(layer.id) && !layer.locked && !trackLocked(layer),
    );
    const members = writableMembers.length ? writableMembers : [targetLayer];
    const memberIds = new Set(members.map((layer) => layer.id));

    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const startPagePt = pointerToPage(startClientX, startClientY);
    const startFrames = members.map((layer) => ({
      layer,
      frame: computeLayerFrame(layer, playback.time),
    }));
    const groupAabb = unionAabb(startFrames.map((item) => item.frame));
    // Snap to everything except the moving group itself; guides only count
    // while visible and the grid only while visible + checked.
    const snapTargets = canvasSnapTargetsFor('', [...memberIds]);
    const thresholdPage = snapThresholdPage(view.effectiveScale);
    let moved = false;
    let latest: Array<{ id: string; patch: Partial<Layer> }> | null = null;

    const onMove = (moveEvent: PointerEvent) => {
      const dist = Math.hypot(moveEvent.clientX - startClientX, moveEvent.clientY - startClientY);
      if (!moved && dist < 2) return;
      moved = true;

      const currPagePt = pointerToPage(moveEvent.clientX, moveEvent.clientY);
      let dx = currPagePt.x - startPagePt.x;
      let dy = currPagePt.y - startPagePt.y;

      // Shift still locks one axis when snapping is active: the lock applies
      // before and is re-applied after the shared snap solver.
      const axisLock = moveEvent.shiftKey ? (Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y') : null;
      if (axisLock === 'x') dy = 0;
      else if (axisLock === 'y') dx = 0;

      if (snapEnabled && !moveEvent.altKey) {
        const snapped = solvePositionSnap(groupAabb, { x: dx, y: dy }, snapTargets, thresholdPage);
        dx = snapped.dx;
        dy = snapped.dy;
        if (axisLock === 'x') {
          dy = 0;
          setGuides(snapped.guides.filter((guide) => guide.orientation === 'vertical'));
        } else if (axisLock === 'y') {
          dx = 0;
          setGuides(snapped.guides.filter((guide) => guide.orientation === 'horizontal'));
        } else {
          setGuides(snapped.guides);
        }
      } else {
        setGuides([]);
      }

      latest = startFrames.map(({ layer, frame }) => {
        const nextAbsX = Math.round((layer.x + frame.sampled.x + dx) * 100) / 100;
        const nextAbsY = Math.round((layer.y + frame.sampled.y + dy) * 100) / 100;
        return {
          id: layer.id,
          patch: setPropertyValueAt(layer, 'position', { x: nextAbsX, y: nextAbsY }, playback.time),
        };
      });
      setDrafts(latest);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (gestureCleanupRef.current === cleanup) gestureCleanupRef.current = null;
      setDrafts(null);
      setGuides([]);
    };
    const onUp = () => {
      const updates = latest?.filter((item) => Object.keys(item.patch).length) ?? [];
      cleanup();
      if (moved && updates.length) {
        if (updates.length > 1)
          onCommand({
            type: 'layers.batchPatch',
            pageId: page.id,
            updates: updates.map((item) => ({ layerId: item.id, patch: item.patch })),
          });
        else commitLayerPatch(updates[0].id, updates[0].patch);
      } else if (!moved && wasMember && selectionIds.length > 1) {
        // A plain click inside the group collapses to that layer; a real drag
        // keeps the group so one gesture means one intent.
        selectLayers([targetLayer.id], targetLayer.id);
      }
    };
    const onCancel = () => cleanup();

    gestureCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  function startResizeDrag(event: React.PointerEvent, handle: ResizeHandleId) {
    if (event.button !== 0 || !selectedOriginal || !selectedFrame) return;
    event.preventDefault();
    event.stopPropagation();
    if (isSelectedLocked) {
      showFloatingNotice(selectedLockMessage, event.clientX, event.clientY);
      return;
    }
    if (playback.playing) playback.pause();

    const startLayer = selectedOriginal;
    const isAnimatedScale = selectedFrame.sampled.hasScaleAnimation;
    const startHandlePt = selectedFrame.handles[handle];
    const startClickPt = pointerToPage(event.clientX, event.clientY);
    const handleOffset = {
      x: startHandlePt.x - startClickPt.x,
      y: startHandlePt.y - startClickPt.y,
    };
    const snapTargets = canvasSnapTargetsFor(startLayer.id);
    const thresholdPage = snapThresholdPage(view.effectiveScale);
    const isCorner = handle === 'nw' || handle === 'ne' || handle === 'se' || handle === 'sw';
    let latestPatch: Partial<Layer> | null = null;

    const onMove = (moveEvent: PointerEvent) => {
      let currPagePt = pointerToPage(moveEvent.clientX, moveEvent.clientY);
      if (isAnimatedScale) {
        // Keyframe scaling stays factor-based; snap the true handle position
        // on active axes only so irrelevant guide lines never flash.
        let handlePt = { x: currPagePt.x + handleOffset.x, y: currPagePt.y + handleOffset.y };
        if (snapEnabled && !moveEvent.altKey) {
          const axisTargets = {
            vertical: handle === 'n' || handle === 's' ? [] : snapTargets.vertical,
            horizontal: handle === 'e' || handle === 'w' ? [] : snapTargets.horizontal,
          };
          const snapped = solvePointSnap(handlePt, axisTargets, thresholdPage);
          handlePt = snapped.point;
          setGuides(snapped.guides);
        } else {
          setGuides([]);
        }
        const patch = solveAnimatedScale(
          startLayer,
          playback.time,
          handle,
          startHandlePt,
          handlePt,
        );
        latestPatch = patch;
        setDrafts([{ id: startLayer.id, patch }]);
      } else {
        const keepAspect =
          isCorner && (startLayer.type === 'image' ? !moveEvent.shiftKey : moveEvent.shiftKey);
        const result = solveStaticResize(startLayer, playback.time, handle, currPagePt, {
          keepAspect,
          snapTargets: snapEnabled && !moveEvent.altKey ? snapTargets : undefined,
          snapThresholdPage: snapEnabled && !moveEvent.altKey ? thresholdPage : 0,
        });
        // Point text keeps its measured natural height when a side/corner
        // handle changes the wrap width; area text keeps the authored frame.
        let patch =
          startLayer.type === 'text' ? withLiveTextHeight(startLayer, result.patch) : result.patch;
        if (
          startLayer.type === 'text' &&
          startLayer.textStyle?.frameMode === 'point' &&
          (patch.width !== result.patch.width || patch.height !== result.patch.height)
        ) {
          const finalW = patch.width ?? startLayer.width;
          const finalH = patch.height ?? startLayer.height;
          const origin = solvePinnedResizeOrigin(startLayer, playback.time, handle, finalW, finalH);
          patch = { ...patch, x: origin.x, y: origin.y };
        }
        latestPatch = patch;
        setDrafts([{ id: startLayer.id, patch }]);
        setGuides(result.guides);
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (gestureCleanupRef.current === cleanup) gestureCleanupRef.current = null;
      setDrafts(null);
      setGuides([]);
    };
    const onUp = () => {
      const patchToCommit = latestPatch;
      cleanup();
      if (patchToCommit && !samePatch(patchToCommit, {}))
        commitLayerPatch(startLayer.id, patchToCommit);
    };
    const onCancel = () => cleanup();

    gestureCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  function startRotationDrag(event: React.PointerEvent) {
    if (event.button !== 0 || !selectedOriginal || !selectedFrame) return;
    event.preventDefault();
    event.stopPropagation();
    if (isSelectedLocked) {
      showFloatingNotice(selectedLockMessage, event.clientX, event.clientY);
      return;
    }
    if (selectedOriginal.motion?.enabled === false) {
      showFloatingNotice('运动效果已关闭，请在效果控件中启用', event.clientX, event.clientY);
      return;
    }
    if (playback.playing) playback.pause();

    const startLayer = selectedOriginal;
    const startAngle = selectedFrame.sampled.angle;
    const startPagePt = pointerToPage(event.clientX, event.clientY);
    let latestPatch: Partial<Layer> | null = null;

    const onMove = (moveEvent: PointerEvent) => {
      const currPagePt = pointerToPage(moveEvent.clientX, moveEvent.clientY);
      const { patch, angle } = solveRotationDrag(
        startLayer,
        playback.time,
        startAngle,
        startPagePt,
        currPagePt,
        moveEvent.shiftKey,
      );
      latestPatch = patch;
      setDrafts([{ id: startLayer.id, patch }]);
      const vpPt = pointerToViewport(moveEvent.clientX, moveEvent.clientY);
      setReadout({ text: `${Math.round(angle * 10) / 10}°`, x: vpPt.x + 14, y: vpPt.y - 10 });
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (gestureCleanupRef.current === cleanup) gestureCleanupRef.current = null;
      setDrafts(null);
      setReadout(null);
    };
    const onUp = () => {
      const patchToCommit = latestPatch;
      cleanup();
      if (patchToCommit) commitLayerPatch(startLayer.id, patchToCommit);
    };
    const onCancel = () => cleanup();

    gestureCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  function startPivotDrag(event: React.PointerEvent) {
    if (event.button !== 0 || !selectedOriginal) return;
    event.preventDefault();
    event.stopPropagation();
    if (isSelectedLocked) {
      showFloatingNotice(selectedLockMessage, event.clientX, event.clientY);
      return;
    }
    if (playback.playing) playback.pause();

    const startLayer = selectedOriginal;
    const thresholdPage = 6 / Math.max(0.05, view.effectiveScale);
    let latestPatch: Partial<Layer> | null = null;

    const onMove = (moveEvent: PointerEvent) => {
      const currPagePt = pointerToPage(moveEvent.clientX, moveEvent.clientY);
      const allowSnap = anchorMode && !moveEvent.altKey && snapEnabled;
      const { patch, pivot } = solvePivotDrag(startLayer, playback.time, currPagePt, {
        snapThresholdPage: allowSnap ? thresholdPage : 0,
      });
      latestPatch = patch;
      setDrafts([{ id: startLayer.id, patch }]);
      const vpPt = pointerToViewport(moveEvent.clientX, moveEvent.clientY);
      setReadout({
        text: `锚点 ${Math.round(pivot.x * 100)}%, ${Math.round(pivot.y * 100)}%`,
        x: vpPt.x + 14,
        y: vpPt.y - 10,
      });
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (gestureCleanupRef.current === cleanup) gestureCleanupRef.current = null;
      setDrafts(null);
      setReadout(null);
    };
    const onUp = () => {
      const patchToCommit = latestPatch;
      cleanup();
      if (patchToCommit) commitLayerPatch(startLayer.id, patchToCommit);
    };
    const onCancel = () => cleanup();

    gestureCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  function startCropHandleDrag(
    event: React.PointerEvent,
    targetLayer: Layer,
    handle: CropHandleId,
  ) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.preventDefault();
    event.stopPropagation();
    viewportRef.current?.focus({ preventScroll: true });
    const track = page.objectTracks.find((item) => item.id === targetLayer.trackId);
    if (targetLayer.locked || track?.locked) {
      showFloatingNotice(
        targetLayer.locked ? '图层已锁定' : '所在轨道已锁定',
        event.clientX,
        event.clientY,
      );
      return;
    }
    if (playback.playing) playback.pause();

    const startPagePt = pointerToPage(event.clientX, event.clientY);
    let latestPatch: Partial<Layer> | null = null;

    const onMove = (moveEvent: PointerEvent) => {
      const currPagePt = pointerToPage(moveEvent.clientX, moveEvent.clientY);
      const { patch } = solveCropDrag(targetLayer, playback.time, handle, startPagePt, currPagePt);
      latestPatch = patch;
      setDrafts([{ id: targetLayer.id, patch }]);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (gestureCleanupRef.current === cleanup) gestureCleanupRef.current = null;
      setDrafts(null);
    };
    const onUp = () => {
      const patchToCommit = latestPatch;
      cleanup();
      if (patchToCommit) commitLayerPatch(targetLayer.id, patchToCommit);
    };
    const onCancel = () => cleanup();

    gestureCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  function startMotionNodeDrag(event: React.PointerEvent, keyPageAt: number) {
    if (event.button !== 0 || !selectedOriginal) return;
    event.preventDefault();
    event.stopPropagation();
    if (isSelectedLocked) {
      showFloatingNotice(selectedLockMessage, event.clientX, event.clientY);
      return;
    }
    if (playback.playing) playback.pause();

    const startLayer = selectedOriginal;
    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const startPagePt = pointerToPage(startClientX, startClientY);
    const keySampled = sampleLayerEffects(startLayer, keyPageAt);
    const baseAbsX = startLayer.x + keySampled.x;
    const baseAbsY = startLayer.y + keySampled.y;
    // Motion path nodes render at the layer's pivot, so snap that visual pivot
    // point rather than the un-offset top-left origin.
    const pivotOffsetX = startLayer.pivot.x * startLayer.width;
    const pivotOffsetY = startLayer.pivot.y * startLayer.height;
    const snapTargets = canvasSnapTargetsFor(startLayer.id);
    const thresholdPage = snapThresholdPage(view.effectiveScale);
    let moved = false;
    let latestPatch: Partial<Layer> | null = null;

    const onMove = (moveEvent: PointerEvent) => {
      if (
        !moved &&
        Math.hypot(moveEvent.clientX - startClientX, moveEvent.clientY - startClientY) < 3
      )
        return;
      moved = true;
      const currPagePt = pointerToPage(moveEvent.clientX, moveEvent.clientY);
      let nodePoint = {
        x: baseAbsX + pivotOffsetX + (currPagePt.x - startPagePt.x),
        y: baseAbsY + pivotOffsetY + (currPagePt.y - startPagePt.y),
      };
      if (snapEnabled && !moveEvent.altKey) {
        const snapped = solvePointSnap(nodePoint, snapTargets, thresholdPage);
        nodePoint = snapped.point;
        setGuides(snapped.guides);
      } else {
        setGuides([]);
      }
      const nextX = Math.round((nodePoint.x - pivotOffsetX) * 100) / 100;
      const nextY = Math.round((nodePoint.y - pivotOffsetY) * 100) / 100;
      const patch = setPropertyValueAt(startLayer, 'position', { x: nextX, y: nextY }, keyPageAt);
      latestPatch = patch;
      setDrafts([{ id: startLayer.id, patch }]);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (gestureCleanupRef.current === cleanup) gestureCleanupRef.current = null;
      setDrafts(null);
      setGuides([]);
    };
    const onUp = () => {
      const patchToCommit = latestPatch;
      cleanup();
      if (!moved) {
        playback.seek(keyPageAt);
      } else if (patchToCommit) {
        commitLayerPatch(startLayer.id, patchToCommit);
      }
    };
    const onCancel = () => cleanup();

    gestureCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  function motionLayerWritable(layerId: string): Layer | null {
    const layer = page.layers.find((item) => item.id === layerId);
    if (!layer || !layerIsEditable(layer)) return null;
    return layer;
  }

  function motionEditableLayer(): Layer | null {
    if (selectionIds.length !== 1 || !selectedOriginal) return null;
    if (selectedOriginal.motion?.enabled === false) return null;
    return layerIsEditable(selectedOriginal) ? selectedOriginal : null;
  }

  function notifyMotionUnavailable(clientX?: number, clientY?: number) {
    if (selectionIds.length > 1) showFloatingNotice('多选时无法编辑运动路径', clientX, clientY);
    else if (selectedOriginal && isSelectedLocked)
      showFloatingNotice(selectedLockMessage, clientX, clientY);
    else if (selectedOriginal?.motion?.enabled === false)
      showFloatingNotice('位置动画已旁路，请先在效果控件开启运动', clientX, clientY);
    else showFloatingNotice('请先选择一个可编辑图层', clientX, clientY);
  }

  /**
   * P blank click/drag: appends one frame at the playhead (or last frame +0.5s).
   * The anchor stays at pointer-down and the drag vector becomes symmetric
   * in/out handles; the local draft previews the real curve and pointer-up
   * commits exactly one layer.patch at the final coordinates.
   */
  function startPenAppendGesture(event: React.PointerEvent) {
    if (event.button !== 0) return;
    const layer = motionEditableLayer();
    if (!layer) {
      notifyMotionUnavailable(event.clientX, event.clientY);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    viewportRef.current?.focus({ preventScroll: true });
    if (playback.playing) playback.pause();

    const pointerId = event.pointerId;
    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const rawAnchor = pointerToPage(startClientX, startClientY);
    const anchor =
      snapEnabled && !event.altKey && (visibleGuideLines.length || gridSnapForCanvas)
        ? solvePointSnap(
            rawAnchor,
            canvasSnapTargetsFor(layer.id),
            snapThresholdPage(view.effectiveScale),
          ).point
        : rawAnchor;
    let moved = false;
    let latest: Motion | null = null;

    const draftFor = (clientX: number, clientY: number): Motion | null => {
      const point = pointerToPage(clientX, clientY);
      const handle = moved ? { dx: point.x - anchor.x, dy: point.y - anchor.y } : undefined;
      return appendMotionPathPoint(layer, playback.time, anchor, handle);
    };
    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const distance = Math.hypot(
        moveEvent.clientX - startClientX,
        moveEvent.clientY - startClientY,
      );
      if (!moved && distance < 3) return;
      moved = true;
      latest = draftFor(moveEvent.clientX, moveEvent.clientY);
      setDrafts(latest ? [{ id: layer.id, patch: { motion: latest } }] : null);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (gestureCleanupRef.current === cleanup) gestureCleanupRef.current = null;
      setDrafts(null);
      setGuides([]);
    };
    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      onMove(upEvent);
      const finalMotion = latest ?? draftFor(upEvent.clientX, upEvent.clientY);
      cleanup();
      if (!finalMotion) {
        showFloatingNotice('无法追加路径点：64 帧已满或时间不足');
        return;
      }
      if (!motionLayerWritable(layer.id)) return;
      commitLayerPatch(layer.id, { motion: finalMotion });
    };
    const onCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId === pointerId) cleanup();
    };

    gestureCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  /**
   * P drag of an existing frame. pen-convert (or Alt) instead toggles sharp /
   * smooth. A zero-movement tap keeps the old V "seek to the frame" behaviour
   * and never produces an empty undo step.
   */
  function startMotionNodeEditDrag(event: React.PointerEvent, index: number) {
    if (event.button !== 0) return;
    const layer = motionEditableLayer();
    if (!layer) {
      notifyMotionUnavailable(event.clientX, event.clientY);
      return;
    }
    const keyframe = editingMotionPath?.keyframes[index];
    if (!layer.motion?.translate[index]) {
      if (tool === 'pen') startPenAppendGesture(event);
      return;
    }
    if (!keyframe) return;
    event.preventDefault();
    event.stopPropagation();
    viewportRef.current?.focus({ preventScroll: true });
    if (playback.playing) playback.pause();

    if (event.altKey || tool === 'pen-convert') {
      const toggled = toggleMotionPathPoint(layer, index);
      if (toggled) commitLayerPatch(layer.id, { motion: toggled });
      return;
    }

    const pointerId = event.pointerId;
    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const start = pointerToPage(startClientX, startClientY);
    const snapTargets = canvasSnapTargetsFor(layer.id);
    const thresholdPage = snapThresholdPage(view.effectiveScale);
    let moved = false;
    let latest: Motion | null = null;

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const distance = Math.hypot(
        moveEvent.clientX - startClientX,
        moveEvent.clientY - startClientY,
      );
      if (!moved && distance < 3) return;
      moved = true;
      const point = pointerToPage(moveEvent.clientX, moveEvent.clientY);
      let target = {
        x: keyframe.point.x + (point.x - start.x),
        y: keyframe.point.y + (point.y - start.y),
      };
      if (snapEnabled && !moveEvent.altKey && (visibleGuideLines.length || gridSnapForCanvas)) {
        const snapped = solvePointSnap(target, snapTargets, thresholdPage);
        target = snapped.point;
        setGuides(snapped.guides);
      } else {
        setGuides([]);
      }
      const draft = moveMotionPathPoint(layer, index, target);
      latest = draft;
      setDrafts(draft ? [{ id: layer.id, patch: { motion: draft } }] : null);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (gestureCleanupRef.current === cleanup) gestureCleanupRef.current = null;
      setDrafts(null);
      setGuides([]);
    };
    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      // Dragging out and back to the origin is not an edit: no pseudo undo.
      const returned =
        Math.hypot(upEvent.clientX - startClientX, upEvent.clientY - startClientY) < 3;
      onMove(upEvent);
      const patchToCommit = latest;
      cleanup();
      if (!moved || returned) {
        if (!moved) playback.seek(keyframe.pageAt);
        return;
      }
      if (patchToCommit && motionLayerWritable(layer.id))
        commitLayerPatch(layer.id, { motion: patchToCommit });
    };
    const onCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId === pointerId) cleanup();
    };

    gestureCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  /**
   * Dragging a visible tangent knob mirrors the other side live; holding Alt
   * breaks the pair and keeps the opposite side at its current value.
   */
  function startMotionHandleDrag(event: React.PointerEvent, handle: MotionPathHandleNode) {
    if (event.button !== 0) return;
    const layer = motionEditableLayer();
    if (!layer) {
      notifyMotionUnavailable(event.clientX, event.clientY);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    viewportRef.current?.focus({ preventScroll: true });
    if (playback.playing) playback.pause();

    const pointerId = event.pointerId;
    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const start = pointerToPage(startClientX, startClientY);
    let moved = false;
    let latest: Motion | null = null;

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const distance = Math.hypot(
        moveEvent.clientX - startClientX,
        moveEvent.clientY - startClientY,
      );
      if (!moved && distance < 3) return;
      moved = true;
      // Always recompute from the committed layer: a plain drag mirrors both
      // sides every move, while Alt keeps the opposite side at its authored
      // value (never the transient mirrored draft).
      const point = pointerToPage(moveEvent.clientX, moveEvent.clientY);
      const draft = moveMotionPathHandle(
        layer,
        handle.index,
        handle.side,
        { x: handle.point.x + (point.x - start.x), y: handle.point.y + (point.y - start.y) },
        moveEvent.altKey,
      );
      latest = draft;
      setDrafts(draft ? [{ id: layer.id, patch: { motion: draft } }] : null);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (gestureCleanupRef.current === cleanup) gestureCleanupRef.current = null;
      setDrafts(null);
    };
    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      const returned =
        Math.hypot(upEvent.clientX - startClientX, upEvent.clientY - startClientY) < 3;
      onMove(upEvent);
      const patchToCommit = latest;
      cleanup();
      if (returned) return;
      if (patchToCommit && motionLayerWritable(layer.id))
        commitLayerPatch(layer.id, { motion: patchToCommit });
    };
    const onCancel = () => cleanup();

    gestureCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  /**
   * Hovering a non-hold segment shows the exact insertable point. Clicking splits
   * with the shared de Casteljau helper; null (64 frames, 1 ms window or an
   * extreme split that cannot keep its shape) is treated as a no-write.
   */
  function onMotionInsertPointerMove(
    segmentIndex: number,
    event: React.PointerEvent<SVGPathElement>,
  ) {
    if (!motionEditEnabled || !selectedOriginal) return;
    const hit = nearestMotionPathInsertion(
      selectedOriginal,
      pointerToPage(event.clientX, event.clientY),
      16 / Math.max(0.05, view.effectiveScale),
      segmentIndex,
    );
    if (!hit) {
      setMotionInsert(null);
      return;
    }
    setMotionInsert({ segmentIndex: hit.segmentIndex, point: hit.point });
  }

  function onMotionInsertPointerDown(
    segmentIndex: number,
    event: React.PointerEvent<SVGPathElement>,
  ) {
    if (event.button !== 0) return;
    const layer = motionEditableLayer();
    if (!layer) return;
    event.preventDefault();
    event.stopPropagation();
    viewportRef.current?.focus({ preventScroll: true });
    if (playback.playing) playback.pause();
    if (motionPathInsertBlocker(layer, segmentIndex)) return;
    const hit = nearestMotionPathInsertion(
      layer,
      pointerToPage(event.clientX, event.clientY),
      20 / Math.max(0.05, view.effectiveScale),
      segmentIndex,
    );
    setMotionInsert(null);
    if (!hit) return;
    const draft = insertMotionPathPoint(layer, hit.segmentIndex, hit.parameter);
    if (!draft) {
      showFloatingNotice(
        '此处无法精确插点：保持曲线形状需要更大空间',
        event.clientX,
        event.clientY,
      );
      return;
    }
    if (!motionLayerWritable(layer.id)) return;
    commitLayerPatch(layer.id, { motion: draft });
  }

  /**
   * U drag: dashed live box with reverse-drag, Shift square, guide -> layer ->
   * grid snapping and Alt bypass. Pointer-up generates the whole frame group
   * with one layer.patch; a click or a tiny box never writes a tiny track.
   */
  function startMotionShapeGesture(event: React.PointerEvent): boolean {
    if (event.button !== 0) return false;
    const kind = pathShapeKindForTool(tool);
    if (!kind) return false;
    const layer = motionEditableLayer();
    if (!layer) {
      notifyMotionUnavailable(event.clientX, event.clientY);
      return true;
    }
    event.preventDefault();
    event.stopPropagation();
    viewportRef.current?.focus({ preventScroll: true });
    if (playback.playing) playback.pause();

    const pointerId = event.pointerId;
    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const startPage = pointerToPage(startClientX, startClientY);
    const snapTargets = canvasSnapTargetsFor(layer.id);
    const thresholdPage = snapThresholdPage(view.effectiveScale);
    let moved = false;
    let latest: MotionPathBounds | null = null;

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const distance = Math.hypot(
        moveEvent.clientX - startClientX,
        moveEvent.clientY - startClientY,
      );
      if (!moved && distance < 3) return;
      moved = true;
      let corner = pointerToPage(moveEvent.clientX, moveEvent.clientY);
      if (snapEnabled && !moveEvent.altKey) {
        const snapped = solvePointSnap(corner, snapTargets, thresholdPage);
        corner = snapped.point;
        setGuides(snapped.guides);
      } else {
        setGuides([]);
      }
      const bounds = motionShapeBounds(startPage, corner, { square: moveEvent.shiftKey });
      latest = bounds;
      setMotionShapeDraft(bounds);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (gestureCleanupRef.current === cleanup) gestureCleanupRef.current = null;
      setMotionShapeDraft(null);
      setGuides([]);
    };
    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      onMove(upEvent);
      const bounds = latest;
      cleanup();
      const current = motionLayerWritable(layer.id);
      if (!current) return;
      if (!moved || !bounds || !isMeaningfulMotionShape(bounds)) return;
      const motion = createMotionShape(current, kind, bounds);
      if (!motion) {
        showFloatingNotice('无法生成运动轨道：时长或范围不足', upEvent.clientX, upEvent.clientY);
        return;
      }
      commitLayerPatch(current.id, { motion });
    };
    const onCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId === pointerId) cleanup();
    };

    gestureCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return true;
  }

  function onCanvasKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (isTyping(event.target)) return;
    // Panel-local cancel runs before the mode-level page.stop: when there is
    // nothing left to cancel, the step declines instead of consuming Escape.
    runShortcutSteps(event, [
      {
        id: 'canvas.cancel',
        run: () => {
          // Escape aborts an in-flight marquee/group drag without committing,
          // keeping the existing selection until a second Escape clears it.
          if (marquee || gestureCleanupRef.current) {
            cancelActiveGesture();
            return true;
          }
          if (
            tool === 'crop' ||
            tool === 'pivot' ||
            tool === 'hand' ||
            tool === 'zoom' ||
            tool === 'text' ||
            motionToolMode
          ) {
            setTool('select');
            return true;
          }
          if (selectionIds.length) {
            selectLayers([], '');
            return true;
          }
          return false;
        },
      },
      {
        id: 'canvas.cropConfirm',
        run: () => {
          if (tool !== 'crop') return false;
          setTool('select');
          return true;
        },
      },
      {
        id: 'canvas.fit',
        run: () => {
          setFitZoom();
          return true;
        },
      },
      {
        id: 'canvas.actual',
        run: () => {
          setCustomZoom(1);
          return true;
        },
      },
      {
        id: 'canvas.zoomIn',
        run: () => {
          setCustomZoom(stepZoomLevel(view.effectiveScale, 1));
          return true;
        },
      },
      {
        id: 'canvas.zoomOut',
        run: () => {
          setCustomZoom(stepZoomLevel(view.effectiveScale, -1));
          return true;
        },
      },
      {
        id: 'canvas.home',
        run: () => {
          playback.seek(0);
          return true;
        },
      },
      {
        id: 'canvas.end',
        run: () => {
          playback.seek(playback.duration);
          return true;
        },
      },
      {
        id: 'canvas.hand',
        run: () => {
          if (!event.repeat) setTool(tool === 'hand' ? 'select' : 'hand');
          return true;
        },
      },
      {
        id: 'canvas.pivot',
        run: () => {
          if (!anchorEligible) return false;
          if (!event.repeat) setTool(tool === 'pivot' ? 'select' : 'pivot');
          return true;
        },
      },
      {
        id: 'canvas.move',
        run: () => {
          const visibleSelected = selectionIds
            .map((id) => page.layers.find((item) => item.id === id))
            .filter((item): item is Layer => Boolean(item && layerIsRendered(item)));
          if (!visibleSelected.length) return false;
          const writable = visibleSelected.filter((item) => !item.locked && !trackLocked(item));
          if (!writable.length) {
            showFloatingNotice(selectedLockMessage);
            return true;
          }
          const stepPx = event.shiftKey ? 10 : 1;
          const dx = event.key === 'ArrowLeft' ? -stepPx : event.key === 'ArrowRight' ? stepPx : 0;
          const dy = event.key === 'ArrowUp' ? -stepPx : event.key === 'ArrowDown' ? stepPx : 0;
          const updates = writable
            .map((item) => {
              const sampled = sampleLayerEffects(item, playback.time);
              return {
                layerId: item.id,
                patch: setPropertyValueAt(
                  item,
                  'position',
                  { x: item.x + sampled.x + dx, y: item.y + sampled.y + dy },
                  playback.time,
                ),
              };
            })
            .filter((item) => Object.keys(item.patch).length > 0);
          if (updates.length > 1) {
            onCommand({ type: 'layers.batchPatch', pageId: page.id, updates });
          } else if (updates.length === 1) {
            commitLayerPatch(updates[0].layerId, updates[0].patch);
          }
          return true;
        },
      },
    ]);
  }

  function stopShuttle() {
    if (shuttleDelayRef.current) {
      clearTimeout(shuttleDelayRef.current);
      shuttleDelayRef.current = null;
    }
    if (shuttleIntervalRef.current) {
      clearInterval(shuttleIntervalRef.current);
      shuttleIntervalRef.current = null;
    }
  }

  function startShuttle(event: React.PointerEvent<HTMLButtonElement>, direction: -1 | 1) {
    if (event.button !== 0) return;
    stopShuttle();
    const delta = (event.shiftKey ? 0.1 : 1) * direction;
    playback.step(delta);
    shuttleDelayRef.current = setTimeout(() => {
      shuttleIntervalRef.current = setInterval(() => {
        playback.step(delta);
      }, 120);
    }, 350);
  }

  function startScrub(event: React.PointerEvent<HTMLDivElement>, clickKeyframeAt?: number) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget;
    const rail = scrubberRailRef.current;
    if (!rail) return;
    const startX = event.clientX;
    let dragged = false;

    const seekAtClientX = (clientX: number) => {
      const rect = rail.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      playback.seek(ratio * playback.duration);
    };

    target.setPointerCapture(event.pointerId);
    setScrubbing(true);
    if (clickKeyframeAt === undefined) {
      dragged = true;
      seekAtClientX(event.clientX);
    }

    const onMove = (moveEvent: PointerEvent) => {
      if (!dragged && Math.abs(moveEvent.clientX - startX) >= 3) dragged = true;
      if (dragged) seekAtClientX(moveEvent.clientX);
    };
    const onEnd = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onEnd);
      target.removeEventListener('pointercancel', onEnd);
      if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
      setScrubbing(false);
      if (!dragged && clickKeyframeAt !== undefined) playback.seek(clickKeyframeAt);
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onEnd);
    target.addEventListener('pointercancel', onEnd);
  }

  function onShuttleClick(event: React.MouseEvent<HTMLButtonElement>, direction: -1 | 1) {
    // Pointer interactions already fired on pointerdown; handle keyboard Enter/Space here.
    if (event.detail !== 0) return;
    const delta = (event.shiftKey ? 0.1 : 1) * direction;
    playback.step(delta);
  }

  const pageScreenW = project.width * view.effectiveScale;
  const pageScreenH = project.height * view.effectiveScale;
  const pasteboardPath = `M 0 0 H ${vpSize.width} V ${vpSize.height} H 0 Z M ${view.originX} ${view.originY} H ${view.originX + pageScreenW} V ${view.originY + pageScreenH} H ${view.originX} Z`;

  // Compute screen-space overlay geometry for the active layer; every selected
  // layer also gets its own marker polygon below.
  const screenHandles = selectedFrame
    ? (Object.fromEntries(
        HANDLE_IDS.map((id) => [id, pageToScreen(view, selectedFrame.handles[id])]),
      ) as Record<ResizeHandleId, Point2D>)
    : null;

  const screenPivot = selectedFrame ? pageToScreen(view, selectedFrame.pivotPage) : null;
  const screenRotate = selectedFrame
    ? pageToScreen(view, computeRotationHandlePage(selectedFrame, view.effectiveScale, 24))
    : null;

  const cancelKey = hints.keys('canvas.cancel');
  const activeBadge = cropMode
    ? selectedFrame &&
      (selectedFrame.sampled.hasPositionAnimation ||
        selectedFrame.sampled.hasScaleAnimation ||
        selectedFrame.sampled.hasRotationAnimation)
      ? '动画图层调整裁剪窗 · ' + hints.keys('canvas.cropConfirm') + ' 完成'
      : '裁剪模式 · ' + hints.keys('canvas.cropConfirm') + ' 完成'
    : anchorMode
      ? '轴点模式 · ' + cancelKey + ' 退出'
      : handMode
        ? '抓手模式 · 拖动画布平移 · ' + cancelKey + ' 退出'
        : zoomTool
          ? '缩放模式 · 单击放大 / Alt 单击缩小 / 拖框放大 · ' + cancelKey + ' 退出'
          : textTool
            ? '文字工具 · 单击落点 / 拖框创建文本框 · ' + cancelKey + ' 退出'
            : motionToolMode
              ? tool === 'pen-convert'
                ? '转换路径点 · 单击关键帧切换尖角/圆滑 · ' + cancelKey + ' 退出'
                : motionShapeKind
                  ? '形状轨道 · 拖拽拉出' +
                    (motionShapeKind === 'ellipse'
                      ? '椭圆'
                      : motionShapeKind === 'rectangle'
                        ? '矩形'
                        : '弧线') +
                    ' · Shift 等边 · ' +
                    cancelKey +
                    ' 退出'
                  : '钢笔轨道 · 单击追加 / 拖拽拉柄 / 悬停线段插点 · ' + cancelKey + ' 退出'
              : inlineEditing
                ? '原位编辑文字 · Enter 换行 · Esc 提交'
                : selectedFrame?.sampled.hasScaleAnimation
                  ? '关键帧缩放'
                  : null;
  // Handles and motion hot zones step aside while the transparent textarea owns
  // mouse positioning; they return as soon as the draft commits.
  // Pen/shape mode replaces the resize/rotate chrome with path editing controls,
  // so the two never fight for the same pointer targets.
  const selectionOverlay = !handMode && !zoomTool && !textTool && !inlineEditing && !motionToolMode;

  // Crop ghost image metrics when cropping an image layer.
  const cropGhost = useMemo(() => {
    if (!cropMode || !selectedLayer || selectedLayer.type !== 'image' || !selectedFrame)
      return null;
    if (!selectedLayer.assetId || missing.includes(selectedLayer.assetId)) return null;
    const effectiveCrop =
      selectedLayer.crop && selectedLayer.crop.enabled !== false
        ? selectedLayer.crop
        : { x: 0, y: 0, width: 1, height: 1 };
    const fullW = selectedLayer.width / effectiveCrop.width;
    const fullH = selectedLayer.height / effectiveCrop.height;
    const left = -effectiveCrop.x * fullW;
    const top = -effectiveCrop.y * fullH;
    const s = selectedFrame.sampled;
    const signed = signedLayerScale(selectedLayer, s);
    const parts: string[] = [];
    if (s.x !== 0 || s.y !== 0) parts.push(`translate(${s.x}px, ${s.y}px)`);
    if (s.angle !== 0) parts.push(`rotate(${s.angle}deg)`);
    if (signed.x !== 1 || signed.y !== 1)
      parts.push(signed.x === signed.y ? `scale(${signed.x})` : `scale(${signed.x}, ${signed.y})`);
    return {
      src: assetURL(project, selectedLayer.assetId),
      layerStyle: {
        position: 'absolute' as const,
        left: selectedLayer.x,
        top: selectedLayer.y,
        width: selectedLayer.width,
        height: selectedLayer.height,
        transformOrigin: `${selectedLayer.pivot.x * 100}% ${selectedLayer.pivot.y * 100}%`,
        transform: parts.length ? parts.join(' ') : undefined,
      },
      imgStyle: {
        position: 'absolute' as const,
        left,
        top,
        width: fullW,
        height: fullH,
        maxWidth: 'none',
      },
    };
  }, [cropMode, selectedLayer, selectedFrame, missing, project]);

  const zoomLabel = zoomMode === 'fit' ? '适配' : `${Math.round(view.effectiveScale * 100)}%`;
  const pivotInteractive = anchorEligible && !cropMode && !handMode && (anchorMode || altHeld);
  // The empty-selection hint derives from the live binding so a remap updates it.
  const playHint = hints.keys('page.play');
  const idleHint = playHint ? '拖动图层或按 ' + playHint + ' 播放' : '拖动图层以安排出场';

  const [showDialogueReference, setShowDialogueReference] = useState(false);
  const [arrangementMenuOpen, setArrangementMenuOpen] = useState(false);
  useEffect(() => setArrangementMenuOpen(false), [page.id, selectionIds]);
  const arrangementLayers = page.layers.filter(
    (layer) => selectionSet.has(layer.id) && !layer.locked && !trackLocked(layer),
  );

  function runCanvasArrangement(compute: (layers: readonly Layer[]) => LayerArrangementUpdate[]) {
    const skipped = selectionIds.length - arrangementLayers.length;
    if (skipped) showFloatingNotice(`已跳过 ${skipped} 个锁定图层`);
    const updates = compute(arrangementLayers);
    setArrangementMenuOpen(false);
    viewportRef.current?.focus({ preventScroll: true });
    if (updates.length) onCommand({ type: 'layers.batchPatch', pageId: page.id, updates });
  }
  return (
    <main
      className="editor-canvas"
      data-page-canvas="true"
      data-timeline-host="true"
      data-active-tool={tool}
      data-testid="page-canvas"
      tabIndex={-1}
      onKeyDown={onCanvasKeyDown}
    >
      {/* Top Canvas Toolbar */}
      <div className="page-canvas-topbar" role="toolbar" aria-label="画布工具栏">
        <div
          className="canvas-caption"
          title={`${page.name} · ${project.width} × ${project.height}`}
        >
          <span className="canvas-caption-title">{page.name}</span>
          <span className="canvas-caption-size">
            {project.width} × {project.height}
          </span>
        </div>

        <div className="page-canvas-tools">
          <div className="page-canvas-zoom">
            <button
              type="button"
              className="page-canvas-zoom-step"
              aria-label="缩小画布"
              {...hints.button('canvas.zoomOut', '缩小画布')}
              onClick={() => setCustomZoom(stepZoomLevel(view.effectiveScale, -1))}
            >
              −
            </button>
            <button
              type="button"
              className="page-canvas-zoom-trigger"
              aria-label="画布缩放倍率"
              aria-expanded={zoomMenuOpen}
              data-testid="canvas-zoom-trigger"
              title="切换缩放倍率（双击恢复适配）"
              onClick={() => setZoomMenuOpen((v) => !v)}
              onDoubleClick={setFitZoom}
            >
              <span>{zoomLabel}</span>
              <span aria-hidden="true">▾</span>
            </button>
            <button
              type="button"
              className="page-canvas-zoom-step"
              aria-label="放大画布"
              {...hints.button('canvas.zoomIn', '放大画布')}
              onClick={() => setCustomZoom(stepZoomLevel(view.effectiveScale, 1))}
            >
              +
            </button>
            {zoomMenuOpen && (
              <div className="page-canvas-zoom-menu" role="menu" aria-label="画布缩放菜单">
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={zoomMode === 'fit'}
                  onClick={setFitZoom}
                  {...hints.button('canvas.fit', '适配画布')}
                >
                  {hints.button('canvas.fit', '适配画布').title}
                </button>
                {[0.25, 0.5, 0.75, 1, 1.5, 2].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    role="menuitemradio"
                    aria-checked={
                      zoomMode === 'custom' && Math.abs(view.effectiveScale - preset) < 0.01
                    }
                    onClick={() => setCustomZoom(preset)}
                    {...(preset === 1 ? hints.button('canvas.actual', '缩放到 100%') : {})}
                  >
                    {Math.round(preset * 100)}%
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            className="page-canvas-tool-btn soft-toggle"
            aria-pressed={guidePreferences.rulerVisible}
            aria-label="标尺"
            data-testid="canvas-ruler-toggle"
            title="显示画布标尺；从标尺拖入画布即可新建参考线"
            onClick={() => updateGuidePreferences({ rulerVisible: !guidePreferences.rulerVisible })}
          >
            <span aria-hidden="true">▏</span>
            <span className="page-canvas-tool-label">标尺</span>
          </button>
          <CanvasMenu
            testId="canvas-guides-menu"
            label="参考线"
            icon="╫"
            title="参考线显示、锁定与构图预设（仅编辑器可见）"
            menuLabel="参考线菜单"
            triggerClassName={
              guidePreferences.guidesLocked || (guidePreferences.guidesVisible && guideLines.length)
                ? 'active-menu'
                : undefined
            }
            open={guidesMenuOpen}
            onOpenChange={setGuidesMenuOpen}
          >
            <CanvasMenuItem
              checked={guidePreferences.guidesVisible}
              title="参考线只在编辑器内可见，开关不写入工程、不进撤销栈"
              onSelect={() => {
                updateGuidePreferences({ guidesVisible: !guidePreferences.guidesVisible });
                setGuidesMenuOpen(false);
              }}
            >
              显示参考线
            </CanvasMenuItem>
            <CanvasMenuItem
              checked={guidePreferences.guidesLocked}
              title="锁定后现有与新建参考线都不响应编辑"
              onSelect={() => {
                updateGuidePreferences({ guidesLocked: !guidePreferences.guidesLocked });
                setGuidesMenuOpen(false);
              }}
            >
              锁定参考线
            </CanvasMenuItem>
            <div className="canvas-menu-separator" role="none" />
            <CanvasMenuItem
              disabled={guidePreferences.guidesLocked}
              onSelect={() => {
                addPresetGuides('center');
                setGuidesMenuOpen(false);
              }}
            >
              中心十字参考线
            </CanvasMenuItem>
            <CanvasMenuItem
              disabled={guidePreferences.guidesLocked}
              onSelect={() => {
                addPresetGuides('thirds');
                setGuidesMenuOpen(false);
              }}
            >
              三分构图参考线
            </CanvasMenuItem>
            <CanvasMenuItem
              testId="canvas-guides-clear"
              disabled={guidePreferences.guidesLocked || !guideLines.length}
              onSelect={() => {
                clearGuides();
                setGuidesMenuOpen(false);
              }}
            >
              清除本页参考线
            </CanvasMenuItem>
            <div className="canvas-menu-note" role="none">
              {guideLines.length} / {MAX_GUIDES_PER_PAGE} 条
            </div>
          </CanvasMenu>
          <CanvasMenu
            testId="canvas-grid-menu"
            label="网格"
            icon="▦"
            title="方格网格、间距吸附与构图辅助线"
            menuLabel="网格菜单"
            triggerClassName={
              guidePreferences.gridVisible || guidePreferences.compositionMode !== 'off'
                ? 'active-menu'
                : undefined
            }
            open={gridMenuOpen}
            onOpenChange={setGridMenuOpen}
            onBeforeClose={applyGridSizeDraft}
          >
            <CanvasMenuItem
              checked={guidePreferences.gridVisible}
              onSelect={() => {
                updateGuidePreferences({ gridVisible: !guidePreferences.gridVisible });
                setGridMenuOpen(false);
              }}
            >
              显示方格
            </CanvasMenuItem>
            <CanvasMenuItem
              checked={guidePreferences.gridSnap}
              title="仅在方格可见且勾选时参与吸附"
              onSelect={() => {
                updateGuidePreferences({ gridSnap: !guidePreferences.gridSnap });
                setGridMenuOpen(false);
              }}
            >
              吸附网格
            </CanvasMenuItem>
            <div className="canvas-menu-separator" role="none" />
            <div className="canvas-menu-label" role="none">
              方格间距
            </div>
            <div className="canvas-menu-sizes" role="group" aria-label="方格间距">
              {GRID_SIZE_PRESETS.map((size) => (
                <CanvasMenuChip
                  key={size}
                  checked={guidePreferences.gridSize === size}
                  testId={`canvas-grid-size-${size}`}
                  onSelect={() => {
                    updateGuidePreferences({ gridSize: size });
                    setGridSizeDraft(String(size));
                  }}
                >
                  {size}
                </CanvasMenuChip>
              ))}
            </div>
            <div className="canvas-menu-field">
              <span>自定义</span>
              <input
                type="text"
                inputMode="numeric"
                aria-label="自定义网格间距"
                data-testid="canvas-grid-custom-size"
                value={gridSizeDraft}
                onChange={(event) => setGridSizeDraft(event.currentTarget.value)}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    applyGridSizeDraft();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    setGridSizeDraft(String(guidePreferences.gridSize));
                    setGridMenuOpen(false);
                  }
                }}
                onBlur={applyGridSizeDraft}
              />
              <span>px</span>
            </div>
            <div className="canvas-menu-separator" role="none" />
            <div className="canvas-menu-label" role="none">
              构图辅助线
            </div>
            <CanvasMenuItem
              checked={guidePreferences.compositionMode === 'off'}
              onSelect={() => {
                updateGuidePreferences({ compositionMode: 'off' });
                setGridMenuOpen(false);
              }}
            >
              无构图线
            </CanvasMenuItem>
            <CanvasMenuItem
              checked={guidePreferences.compositionMode === 'thirds'}
              onSelect={() => {
                updateGuidePreferences({ compositionMode: 'thirds' });
                setGridMenuOpen(false);
              }}
            >
              三分构图
            </CanvasMenuItem>
            <CanvasMenuItem
              checked={guidePreferences.compositionMode === 'safe'}
              onSelect={() => {
                updateGuidePreferences({ compositionMode: 'safe' });
                setGridMenuOpen(false);
              }}
            >
              90% 安全框
            </CanvasMenuItem>
          </CanvasMenu>
          <button
            type="button"
            className="page-canvas-tool-btn soft-toggle"
            aria-pressed={snapEnabled}
            aria-label="吸附"
            data-testid="canvas-toggle-snap"
            title="智能对齐吸附（拖动时按住 Alt 可临时关闭）"
            onClick={() => setSnapEnabled((v) => !v)}
          >
            <span aria-hidden="true">⌖</span>
            <span className="page-canvas-tool-label">吸附</span>
          </button>
          <button
            type="button"
            className="page-canvas-tool-btn soft-toggle"
            aria-pressed={showDialogueReference}
            aria-label="阅读框参考"
            title="在画布叠加阅读框参考区域，避免立绘被对话框遮挡"
            onClick={() => setShowDialogueReference((value) => !value)}
          >
            <span aria-hidden="true">▭</span>
            <span className="page-canvas-tool-label">阅读框参考</span>
          </button>
          <button
            type="button"
            className="page-canvas-tool-btn soft-toggle"
            aria-pressed={showMotionPath}
            aria-label="轨迹"
            data-testid="canvas-toggle-path"
            title="显示位置关键帧运动轨迹"
            onClick={() => setShowMotionPath((v) => !v)}
          >
            <span aria-hidden="true">〰</span>
            <span className="page-canvas-tool-label">轨迹</span>
          </button>
        </div>
      </div>

      {/* Flexible Canvas Viewport */}
      <div
        ref={viewportRef}
        className={
          'page-canvas-viewport page-stage' +
          (handMode ? ' hand-mode' : '') +
          (zoomTool ? ' zoom-tool-mode' : '') +
          (textTool ? ' text-tool-mode' : '') +
          (panning ? ' panning' : '') +
          (assetDrop ? ' asset-drop-active' : '') +
          (inlineEditing ? ' inline-text-editing' : '') +
          (guidePreferences.rulerVisible ? ' ruler-visible' : '')
        }
        data-active-tool={tool}
        data-testid="page-canvas-viewport"
        tabIndex={0}
        onWheel={onViewportWheel}
        onPointerDownCapture={onViewportPointerDownCapture}
        onPointerDown={onViewportPointerDown}
        onDragOver={onAssetDragOver}
        onDragLeave={onAssetDragLeave}
        onDrop={onAssetDrop}
      >
        {/* Pure Scene rendered unclipped inside stage anchor (Option 2B) */}
        <div
          className="page-canvas-stage-anchor"
          style={{ transform: `translate(${view.originX}px, ${view.originY}px)` }}
        >
          <Scene
            project={project}
            page={page}
            missing={missing}
            editing
            clipToPage={false}
            scaleOverride={view.effectiveScale}
            selected={selectedLayerId}
            elapsed={playback.time}
            overlay={
              showDialogueReference ? (
                <div
                  aria-hidden="true"
                  className="dialogue-reference"
                  style={dialogueRectStyle(
                    dialogueStyleFor(page.dialogue, project.dialogueStyles ?? []).boxRect,
                  )}
                />
              ) : undefined
            }
            drafts={drafts}
            onSelect={onSelectLayer}
            onLayerPointerDown={startLayerBodyDrag}
            textEditor={
              editingLayer && inlineEdit
                ? {
                    layerId: editingLayer.id,
                    element: (
                      <InlinePageText
                        layer={editingLayer}
                        value={inlineEdit.text}
                        onChange={(value) => {
                          const current = inlineEditRef.current;
                          if (!current) return;
                          const next: InlineTextEdit = { ...current, text: value };
                          inlineEditRef.current = next;
                          setInlineEdit(next);
                        }}
                        onCommit={(source) => endInlineEdit(true, source === 'keyboard')}
                        inputRef={editorRef}
                      />
                    ),
                  }
                : null
            }
            onLayerDoubleClick={(event, targetLayer) => {
              // P/U own the canvas while drawing: a double-click must not switch
              // to crop or bind an editor. V keeps the original behaviour.
              if (handMode || zoomTool || textTool || motionToolMode) return;
              // Self-locked layers fall through just like pointerdown so a
              // locked overlay never blocks the editable layer underneath.
              const resolved = targetLayer.locked
                ? editableLayerAt(event.clientX, event.clientY)
                : targetLayer;
              if (!resolved) return;
              if (resolved.type === 'text') {
                if (tool !== 'select') return;
                if (!layerIsEditable(resolved)) {
                  if (trackLocked(resolved))
                    showFloatingNotice('所在轨道已锁定', event.clientX, event.clientY);
                  return;
                }
                event.preventDefault();
                event.stopPropagation();
                startInlineEdit(resolved);
                return;
              }
              if (resolved.type !== 'image') return;
              if (trackLocked(resolved)) {
                showFloatingNotice('所在轨道已锁定', event.clientX, event.clientY);
                return;
              }
              event.stopPropagation();
              selectLayers([resolved.id], resolved.id);
              setTool('crop');
            }}
            onBackgroundPointerDown={(event) => {
              event.stopPropagation();
              handleBackgroundPointerDown(event);
            }}
          />
        </div>

        {/* Semi-transparent Pasteboard Dimming Mask (Option 2B) */}
        <svg
          className="page-canvas-pasteboard-mask"
          aria-hidden="true"
          width={vpSize.width}
          height={vpSize.height}
        >
          <path d={pasteboardPath} fillRule="evenodd" className="page-canvas-pasteboard-shade" />
          <rect
            x={view.originX}
            y={view.originY}
            width={pageScreenW}
            height={pageScreenH}
            className="page-canvas-page-border"
          />
        </svg>

        {/* Editor-only rulers, guides and grid; never mounted in the player. */}
        <CanvasGuidesOverlay
          pageKey={guidePageKey}
          cancelToken={`${tool}:${playback.playing ? 1 : 0}`}
          pageWidth={project.width}
          pageHeight={project.height}
          view={view}
          preferences={guidePreferences}
          guides={guideLines}
          onCreateGuide={createGuide}
          onChangeGuide={changeGuide}
          onDeleteGuide={deleteGuide}
        />

        {tool === 'select' && selectionIds.length >= 2 && arrangementLayers.length > 0 ? (
          <div className="canvas-arrange-quick" data-canvas-guides-ui="true">
            <CanvasMenu
              testId="canvas-arrange-menu"
              label="排版"
              menuLabel="画布选区排版"
              open={arrangementMenuOpen}
              onOpenChange={setArrangementMenuOpen}
            >
              <CanvasMenuItem
                checked={arrangementTarget === 'canvas'}
                onSelect={() =>
                  setArrangementTarget((current) => (current === 'canvas' ? 'selection' : 'canvas'))
                }
              >
                对齐到画板
              </CanvasMenuItem>
              <div className="canvas-menu-separator" role="none" />
              {CANVAS_ALIGNMENTS.map(([direction, label]) => (
                <CanvasMenuItem
                  key={direction}
                  onSelect={() =>
                    runCanvasArrangement((layers) =>
                      alignLayerPatches(
                        layers,
                        direction,
                        arrangementBounds(
                          layers,
                          arrangementTarget,
                          project.width,
                          project.height,
                          playback.time,
                        ),
                        playback.time,
                      ),
                    )
                  }
                >
                  {label}
                </CanvasMenuItem>
              ))}
              <div className="canvas-menu-separator" role="none" />
              {(['horizontal', 'vertical'] as const).map((axis) => (
                <CanvasMenuItem
                  key={axis}
                  disabled={arrangementLayers.length < 3}
                  onSelect={() =>
                    runCanvasArrangement((layers) =>
                      distributeLayerPatches(layers, axis, playback.time),
                    )
                  }
                >
                  {axis === 'horizontal' ? '水平等距分布' : '垂直等距分布'}
                </CanvasMenuItem>
              ))}
              {(['contain', 'cover'] as const).map((fit) => (
                <CanvasMenuItem
                  key={fit}
                  onSelect={() =>
                    runCanvasArrangement((layers) =>
                      fitLayerPatches(layers, fit, project.width, project.height, playback.time),
                    )
                  }
                >
                  {fit === 'contain' ? '适配画布' : '铺满画布'}
                </CanvasMenuItem>
              ))}
              {(['horizontal', 'vertical'] as const).map((axis) => (
                <CanvasMenuItem
                  key={axis}
                  onSelect={() => runCanvasArrangement((layers) => flipLayerPatches(layers, axis))}
                >
                  {axis === 'horizontal' ? '水平翻转' : '垂直翻转'}
                </CanvasMenuItem>
              ))}
            </CanvasMenu>
          </div>
        ) : null}

        {/* Drop-point preview for an image dragged from the assets panel */}
        {assetDrop &&
          (() => {
            const topLeft = pageToScreen(view, {
              x: assetDrop.point.x - assetDrop.width / 2,
              y: assetDrop.point.y - assetDrop.height / 2,
            });
            return (
              <div
                className="page-canvas-drop-preview"
                data-testid="canvas-drop-preview"
                style={{
                  left: topLeft.x,
                  top: topLeft.y,
                  width: assetDrop.width * view.effectiveScale,
                  height: assetDrop.height * view.effectiveScale,
                }}
              />
            );
          })()}

        {/* T drag-box preview; logical frame is committed on pointer up only. */}
        {textBoxDraft &&
          (() => {
            const topLeft = pageToScreen(view, { x: textBoxDraft.x, y: textBoxDraft.y });
            return (
              <div
                className="page-canvas-text-box-draft"
                data-testid="canvas-text-box-draft"
                style={{
                  left: topLeft.x,
                  top: topLeft.y,
                  width: textBoxDraft.width * view.effectiveScale,
                  height: textBoxDraft.height * view.effectiveScale,
                }}
              />
            );
          })()}

        {/* Dashed U drag preview; the real frame group commits once on pointer up. */}
        {motionShapeDraft && <MotionShapeDraft bounds={motionShapeDraft} view={view} />}

        {/* Full-source dimmed ghost when cropping an image */}
        {cropGhost && (
          <div
            className="page-canvas-crop-ghost"
            style={{
              transform: `translate(${view.originX}px, ${view.originY}px) scale(${view.effectiveScale})`,
              transformOrigin: '0 0',
              width: project.width,
              height: project.height,
            }}
          >
            <div style={cropGhost.layerStyle}>
              <img src={cropGhost.src} alt="" draggable={false} style={cropGhost.imgStyle} />
            </div>
          </div>
        )}

        {/* Screen-Space Interactive Overlay (Guides, Motion Path, Selection Frame & Handles) */}
        <div className="page-canvas-overlay" data-testid="page-canvas-overlay">
          <svg
            className="page-canvas-overlay-svg"
            width={vpSize.width}
            height={vpSize.height}
            aria-hidden="true"
          >
            {/* Smart Snap Guides */}
            {guides.map((guide, index) => {
              if (guide.orientation === 'vertical') {
                const p1 = pageToScreen(view, { x: guide.at, y: guide.from });
                const p2 = pageToScreen(view, { x: guide.at, y: guide.to });
                return (
                  <line
                    key={`v-${index}`}
                    x1={p1.x}
                    y1={p1.y}
                    x2={p2.x}
                    y2={p2.y}
                    className={
                      'page-canvas-snap-line' +
                      (guide.source === 'guide' ? ' from-guide' : '') +
                      (guide.source === 'grid' ? ' from-grid' : '')
                    }
                  />
                );
              }
              const p1 = pageToScreen(view, { x: guide.from, y: guide.at });
              const p2 = pageToScreen(view, { x: guide.to, y: guide.at });
              return (
                <line
                  key={`h-${index}`}
                  x1={p1.x}
                  y1={p1.y}
                  x2={p2.x}
                  y2={p2.y}
                  className={
                    'page-canvas-snap-line' +
                    (guide.source === 'guide' ? ' from-guide' : '') +
                    (guide.source === 'grid' ? ' from-grid' : '')
                  }
                />
              );
            })}

            {/* Motion Path Polyline & Speed Ticks */}
            {motionPath &&
              motionPath.segments.map((seg, segIdx) => {
                const curve = editingMotionPath?.curves[segIdx];
                const className = 'page-canvas-motion-line' + (seg.hold ? ' hold' : '');
                return (
                  <g key={`seg-${segIdx}`}>
                    {curve ? (
                      <path d={motionPathScreenData(curve, view)} className={className} />
                    ) : (
                      <polyline
                        points={seg.points
                          .map((point) => {
                            const { x, y } = pageToScreen(view, point);
                            return `${x},${y}`;
                          })
                          .join(' ')}
                        className={className}
                      />
                    )}
                    {seg.ticks.map((tick, tickIdx) => {
                      const s = pageToScreen(view, tick);
                      return (
                        <circle
                          key={`t-${tickIdx}`}
                          cx={s.x}
                          cy={s.y}
                          r={1.75}
                          className="page-canvas-motion-tick"
                        />
                      );
                    })}
                  </g>
                );
              })}

            {/* One marker per selected layer; the active one stays crisp and
                carries the resize/rotation handles. */}
            {selectionFrames.map(({ id, frame }) => {
              const nw = pageToScreen(view, frame.corners.nw);
              const ne = pageToScreen(view, frame.corners.ne);
              const se = pageToScreen(view, frame.corners.se);
              const sw = pageToScreen(view, frame.corners.sw);
              const primary = id === selectedLayerId;
              // Degenerate animated bodies (alpha 0, wiped, flown off-screen)
              // keep a dashed base-pose frame that can start the normal layer
              // drag instead of forcing the author into the layer list.
              const baseFrame = primary && selectionBaseFrame.dashed && selectionOverlay;
              const baseHit = primary && selectionBaseFrame.hit && selectionOverlay;
              return (
                <polygon
                  key={id}
                  data-testid="canvas-layer-selection"
                  data-selection-id={id}
                  data-primary={primary ? 'true' : 'false'}
                  data-base-hit={baseHit ? 'true' : undefined}
                  points={`${nw.x},${nw.y} ${ne.x},${ne.y} ${se.x},${se.y} ${sw.x},${sw.y}`}
                  className={
                    'page-canvas-selection-poly' +
                    (primary ? '' : ' secondary') +
                    (primary && cropMode ? ' crop-mode' : '') +
                    (baseFrame ? ' base-frame' : '') +
                    (baseHit ? ' base-hit' : '')
                  }
                  onPointerDown={
                    baseHit
                      ? (event) => {
                          if (selectedOriginal) startLayerBodyDrag(event, selectedOriginal);
                        }
                      : undefined
                  }
                />
              );
            })}
            {screenHandles && screenRotate && !cropMode && selectionOverlay && (
              <line
                x1={screenHandles.n.x}
                y1={screenHandles.n.y}
                x2={screenRotate.x}
                y2={screenRotate.y}
                className="page-canvas-rotate-stem"
              />
            )}
          </svg>

          {/* Draggable Motion Path Keyframe Nodes */}
          {motionPath &&
            selectionOverlay &&
            motionPath.keyframes.map((node, index) => {
              const pt = pageToScreen(view, node.point);
              return (
                <button
                  key={`mp-${node.pageAt}-${index}`}
                  type="button"
                  className={'page-canvas-motion-node' + (node.active ? ' active' : '')}
                  data-testid={`canvas-motion-node-${index}`}
                  aria-label={`运动路径关键帧 ${node.pageAt.toFixed(2)} 秒`}
                  title={`关键帧 ${formatTimecode(node.pageAt)}（单击跳转，拖动改位置）`}
                  style={{ left: pt.x, top: pt.y }}
                  onPointerDown={(event) => startMotionNodeDrag(event, node.pageAt)}
                />
              );
            })}

          {/* 8-Way Resize / Crop Handles */}
          {screenHandles &&
            selectedFrame &&
            selectionOverlay &&
            HANDLE_IDS.map((id) => {
              const pt = screenHandles[id];
              return (
                <button
                  key={id}
                  type="button"
                  className={'page-canvas-handle' + (cropMode ? ' crop-handle' : '')}
                  data-testid={`canvas-handle-${id}`}
                  aria-label={
                    cropMode ? `裁剪手柄 ${id}` : id === 'se' ? '调整图层大小' : `缩放手柄 ${id}`
                  }
                  style={{
                    left: pt.x,
                    top: pt.y,
                    cursor: cursorForHandle(
                      id,
                      selectedFrame.sampled.angle,
                      selectedLayer?.flipX,
                      selectedLayer?.flipY,
                    ),
                  }}
                  onPointerDown={(event) => {
                    if (cropMode && selectedOriginal) {
                      startCropHandleDrag(event, selectedOriginal, id);
                    } else {
                      startResizeDrag(event, id);
                    }
                  }}
                />
              );
            })}

          {/* Rotation Handle */}
          {screenRotate && !cropMode && selectionOverlay && (
            <button
              type="button"
              className="page-canvas-rotate-handle"
              data-testid="canvas-rotate-handle"
              aria-label="旋转图层"
              title="拖动旋转（按住 Shift 吸附 15°）"
              style={{ left: screenRotate.x, top: screenRotate.y }}
              onPointerDown={startRotationDrag}
            />
          )}

          {/* Pivot Indicator / Interactive Handle (Option 1A) */}
          {screenPivot && !cropMode && selectionOverlay && (
            <div
              className={'page-canvas-pivot' + (pivotInteractive ? ' interactive' : '')}
              data-testid="canvas-pivot-handle"
              role={pivotInteractive ? 'button' : undefined}
              aria-label={pivotInteractive ? '拖动锚点' : undefined}
              title={pivotInteractive ? '拖动调整锚点（保持画面位置不变）' : undefined}
              style={{ left: screenPivot.x, top: screenPivot.y }}
              onPointerDown={pivotInteractive ? startPivotDrag : undefined}
            >
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
                <line x1="7" y1="0.5" x2="7" y2="13.5" stroke="currentColor" strokeWidth="1.2" />
                <line x1="0.5" y1="7" x2="13.5" y2="7" stroke="currentColor" strokeWidth="1.2" />
              </svg>
            </div>
          )}
        </div>

        {/* Pen editing: frame nodes, tangent knobs and insert hits.
            It sits outside the selection overlay so segment hit strokes can lie
            under the guide bands while nodes/knobs stay above the curve. */}
        {editingMotionPath && motionEditEnabled && !motionShapeKind && (
          <MotionPathOverlay
            sample={editingMotionPath}
            view={view}
            editable={motionEditEnabled}
            showInsert={tool === 'pen'}
            insertBlockers={motionInsertBlockers}
            hover={motionInsert}
            onKeyframePointerDown={(index, event) => startMotionNodeEditDrag(event, index)}
            onHandlePointerDown={(handle, event) => startMotionHandleDrag(event, handle)}
            onInsertPointerDown={onMotionInsertPointerDown}
            onInsertPointerMove={onMotionInsertPointerMove}
            onInsertPointerLeave={() => setMotionInsert(null)}
          />
        )}

        {/* Selection marquee from empty canvas/pasteboard space. */}
        {marquee && (
          <div
            className="page-canvas-layer-marquee"
            data-testid="canvas-layer-marquee"
            style={{
              left: Math.min(marquee.start.x, marquee.current.x),
              top: Math.min(marquee.start.y, marquee.current.y),
              width: Math.abs(marquee.current.x - marquee.start.x),
              height: Math.abs(marquee.current.y - marquee.start.y),
            }}
          />
        )}

        {/* Zoom marquee for the Z tool; the real zoom is applied on pointer up. */}
        {zoomMarquee && (
          <div
            className="page-canvas-zoom-marquee"
            data-testid="canvas-zoom-marquee"
            style={{
              left: Math.min(zoomMarquee.start.x, zoomMarquee.current.x),
              top: Math.min(zoomMarquee.start.y, zoomMarquee.current.y),
              width: Math.abs(zoomMarquee.current.x - zoomMarquee.start.x),
              height: Math.abs(zoomMarquee.current.y - zoomMarquee.start.y),
            }}
          />
        )}

        {/* Mode Badge */}
        {activeBadge && (
          <div className="page-canvas-badge" data-testid="canvas-mode-badge">
            {activeBadge}
          </div>
        )}

        {/* Dragging Readout (Angle / Pivot) */}
        {readout && (
          <div className="page-canvas-readout" style={{ left: readout.x, top: readout.y }}>
            {readout.text}
          </div>
        )}

        {/* Near-Cursor Floating Notice (Locked Track / Bypassed Motion) */}
        {notice && (
          <div
            className="page-canvas-notice"
            role="status"
            data-testid="canvas-notice"
            style={{ left: notice.x, top: notice.y }}
          >
            {notice.text}
          </div>
        )}

        {/* Selected Layer Off-Window / Hidden Pill */}
        {offWindowReason && selectedLayer && (
          <div className="page-canvas-offwindow" data-testid="canvas-offwindow-pill">
            {offWindowReason === 'time' ? (
              <>
                <span>当前时刻此图层未显示</span>
                <button type="button" onClick={() => playback.seek(selectedLayer.appearAt)}>
                  跳到出现时刻
                </button>
              </>
            ) : (
              <span>当前图层或所属轨道已隐藏/停用</span>
            )}
          </div>
        )}
      </div>

      {/* Bottom Mini-Timeline & Transport Bar */}
      <div className="page-canvas-transport" data-testid="page-canvas-transport">
        <div className="page-canvas-scrub-row">
          <input
            className="page-canvas-timecode"
            aria-label="画布时间码"
            data-testid="canvas-timecode"
            title="单击输入时间码跳转"
            value={clockDraft}
            onChange={(event) => setClockDraft(event.currentTarget.value)}
            onFocus={(event) => event.currentTarget.select()}
            onBlur={() => setClockDraft(formatTimecode(playback.time))}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                const parsed = parseTimecode(clockDraft);
                if (parsed !== null) playback.seek(parsed);
                else setClockDraft(formatTimecode(playback.time));
                event.currentTarget.blur();
              } else if (event.key === 'Escape') {
                setClockDraft(formatTimecode(playback.time));
                event.currentTarget.blur();
              }
            }}
          />

          <div
            className={'page-canvas-scrubber' + (scrubbing ? ' scrubbing' : '')}
            data-testid="canvas-scrubber-track"
            onPointerDown={(event) => startScrub(event)}
          >
            <input
              type="range"
              className="page-canvas-scrubber-native"
              aria-label="紧凑播放头"
              data-testid="canvas-scrubber"
              min={0}
              max={playback.duration}
              step={0.001}
              value={Math.min(playback.duration, playback.time)}
              onChange={(event) => playback.seek(Number(event.currentTarget.value))}
            />
            <div className="page-canvas-scrubber-rail" ref={scrubberRailRef}>
              <div className="page-canvas-scrubber-ticks" aria-hidden="true">
                {[0, 25, 50, 75, 100].map((mark) => (
                  <span
                    key={mark}
                    className="page-canvas-scrubber-tick"
                    style={{ left: `${mark}%` }}
                  />
                ))}
              </div>
              <div className="page-canvas-scrubber-track-bg" aria-hidden="true" />
              <div
                className="page-canvas-scrubber-fill"
                aria-hidden="true"
                style={{
                  width: `${Math.max(0, Math.min(100, (playback.time / Math.max(0.001, playback.duration)) * 100))}%`,
                }}
              />
              {keyframeDots.map((at) => {
                const pct = Math.max(
                  0,
                  Math.min(100, (at / Math.max(0.001, playback.duration)) * 100),
                );
                return (
                  <div
                    key={at}
                    role="button"
                    tabIndex={-1}
                    className="page-canvas-kf-dot"
                    aria-label={`跳到关键帧 ${formatTimecode(at)}`}
                    title={`跳到关键帧 ${formatTimecode(at)}（拖动仍可平滑定位）`}
                    style={{ left: `${pct}%` }}
                    onPointerDown={(event) => startScrub(event, at)}
                  />
                );
              })}
              <div
                className="page-canvas-playhead"
                aria-hidden="true"
                style={{
                  left: `${Math.max(0, Math.min(100, (playback.time / Math.max(0.001, playback.duration)) * 100))}%`,
                }}
              >
                <span className="page-canvas-playhead-cap" />
                <span className="page-canvas-playhead-stem" />
              </div>
            </div>
          </div>

          <span className="page-canvas-duration" data-testid="canvas-duration">
            {formatTimecode(playback.duration)}
          </span>
        </div>

        <div className="page-canvas-controls-row">
          <div className="page-canvas-controls-left">
            {selectedOriginal ? selectedOriginal.name : idleHint}
          </div>

          <div className="page-canvas-controls-center" role="group" aria-label="画布播控">
            <button
              type="button"
              className="page-canvas-transport-btn"
              aria-label="跳到页首"
              data-testid="canvas-jump-start"
              {...hints.button('canvas.home', '跳到页首')}
              onClick={() => playback.seek(0)}
            >
              |◀
            </button>
            <button
              type="button"
              className="page-canvas-transport-btn"
              aria-label="快退"
              data-testid="canvas-step-back"
              title="快退 1 秒（Shift 退 0.1 秒，长按连续穿梭）"
              onPointerDown={(event) => startShuttle(event, -1)}
              onPointerUp={stopShuttle}
              onPointerCancel={stopShuttle}
              onPointerLeave={stopShuttle}
              onBlur={stopShuttle}
              onClick={(event) => onShuttleClick(event, -1)}
            >
              ◀◀
            </button>
            <button
              type="button"
              className="page-canvas-transport-btn play-btn"
              aria-label={playback.playing ? '暂停' : '播放'}
              aria-pressed={playback.playing}
              data-testid="canvas-play"
              {...hints.button('page.play', playback.playing ? '暂停' : '播放')}
              onClick={playback.togglePlay}
            >
              {playback.playing ? '❚❚' : '▶'}
            </button>
            <button
              type="button"
              className="page-canvas-transport-btn"
              aria-label="快进"
              data-testid="canvas-step-forward"
              title="快进 1 秒（Shift 进 0.1 秒，长按连续穿梭）"
              onPointerDown={(event) => startShuttle(event, 1)}
              onPointerUp={stopShuttle}
              onPointerCancel={stopShuttle}
              onPointerLeave={stopShuttle}
              onBlur={stopShuttle}
              onClick={(event) => onShuttleClick(event, 1)}
            >
              ▶▶
            </button>
            <button
              type="button"
              className="page-canvas-transport-btn"
              aria-label="跳到页尾"
              data-testid="canvas-jump-end"
              {...hints.button('canvas.end', '跳到页尾')}
              onClick={() => playback.seek(playback.duration)}
            >
              ▶|
            </button>
          </div>

          <div className="page-canvas-controls-right">
            <div className="page-canvas-rate">
              <button
                type="button"
                className={
                  'page-canvas-transport-btn page-canvas-rate-trigger' +
                  (playback.rate !== 1 ? ' rate-active' : '')
                }
                aria-label="播放倍速"
                aria-expanded={rateMenuOpen}
                data-testid="canvas-rate"
                title="选择播放倍速（双击恢复 1×）"
                onClick={() => setRateMenuOpen((v) => !v)}
                onDoubleClick={() => {
                  playback.setRate(1);
                  setRateMenuOpen(false);
                }}
              >
                <span>{playback.rate}×</span>
                <span aria-hidden="true">▾</span>
              </button>
              {rateMenuOpen && (
                <div className="page-canvas-rate-menu" role="menu" aria-label="播放倍速菜单">
                  {PLAYBACK_RATES.map((option) => (
                    <button
                      key={option}
                      type="button"
                      role="menuitemradio"
                      aria-checked={playback.rate === option}
                      onClick={() => {
                        playback.setRate(option);
                        setRateMenuOpen(false);
                      }}
                    >
                      {option}×{option === 1 ? '（正常）' : ''}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {detachedTimeline && (
              <button
                type="button"
                className="page-canvas-transport-btn"
                data-testid="canvas-dock-timeline"
                onClick={onDockTimeline}
              >
                回停时间线
              </button>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
