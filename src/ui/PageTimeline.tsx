import { useShortcutHints } from './useShortcutHints';
import { TimelineWindowContext, TimelineWindowControls } from './TimelineWindowControls';
import { Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  CSSProperties,
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import type { AudioClip, Command, Layer, Page, Project } from '../core/project';
import { PAGE_TIME_LIMIT } from '../core/timeline-model';
import { listLayerKeyframeTimes } from '../core/effects';
import {
  clampLayerAnimationDuration,
  getLayerAnimation,
  getLayerAnimationWindows,
  LAYER_ANIMATION_MAX_DURATION,
  LAYER_ANIMATION_MIN_DURATION,
  layerAnimationDuration,
  type LayerAnimationPhase,
  type LayerAnimationWindow,
} from '../core/layer-animation';
import { pagePlaybackDuration } from '../core/timeline';
import type { ClipRef } from '../core/timeline-model';
import {
  DEFAULT_CLIP_SECONDS,
  findFreeObjectTrack,
  canDeleteTimelineTrack,
  clipGroupId,
  clipLocked,
  clipRefKey,
  findClip,
  groupMembers,
  layerClipEnd,
  layersOnTrack,
  MIN_CLIP_SECONDS,
  roundMilliseconds,
} from '../core/timeline-model';
import {
  captureClipboard,
  pasteRefusalMessage,
  planClipboardPaste,
} from '../core/timeline-clipboard';
import type { TimelineClipboard } from '../core/timeline-clipboard';
import { usePagePlayback, type PagePlayback } from './usePagePlayback';
import { hasWorkbenchModal, runShortcutSteps } from './shortcut-routing';
import { TimelineWaveform } from './TimelineWaveform';
import {
  TimelineGlobalAudioLanes,
  focusAudioCue,
  globalAudioConfigured,
} from './TimelineGlobalAudio';
import { useGlobalChannelPreview } from './global-audio-preview';
import { canSplitAudioClip, MIN_AUDIO_SPLIT_SECONDS } from '../core/audio-effects';
import { uniformShift } from './timeline-move';
import { assetURL } from './api';
import type { LayerPatch } from './TimelineInspectorControls';
import type { PageTool } from './page-tools';
import {
  forwardSelection,
  groupShiftLimits,
  planRazorSplit,
  planSlipCommit,
  slipBounds,
  slipOffsetAt,
} from './page-timeline-tools';
import {
  audioTrackLabel,
  buildTimelineTicks,
  clamp,
  DIVIDER_HEIGHT,
  formatSeconds,
  formatTimecode,
  parseTimecode,
  RANGE_BAR_HEIGHT,
  roundTime,
  RULER_HEIGHT,
  timelineExtent,
  trackLabel,
} from './timeline-scale';
import {
  computeClipGesturePreview,
  isTyping,
  type Draft,
  type Gesture,
  type GestureMode,
  type TimelineSelection,
  type TrackFamily,
} from './timeline-gestures';
import {
  FloatingNotice,
  TimelineDialogs,
  TimelineRuler,
  TimelineTrackHeads,
  VerticalRange,
  type MenuAction,
  type NoticePoint,
  type TimelineMenu,
  type TimelineMessage,
} from './TimelineParts';

import { ASSET_MIME, IMAGE_MIME, AUDIO_MIME, dragAssetId, isAssetDrag } from './asset-drag';

export type PageTimelineProps = {
  project: Project;
  page: Page;
  selectedLayerId: string;
  selectedTrackId: string;
  time: number;
  onTime: (time: number) => void;
  onSelectTrack: (trackId: string) => void;
  onSelectLayer: (layerId: string) => void;
  onCommand: (command: Command) => void | Promise<unknown>;
  missing: string[];
  onPlay?: (assetId: string) => void;
  onStop?: () => void;
  onOpenEffects?: () => void;
  /** Notifies PageWorkspace when the primary audio clip changes; '' means none. */
  onSelectAudioClip?: (id: string) => void;
  /** Shared page playback clock from PageWorkspace (falls back locally when omitted). */
  playback?: PagePlayback;
  /**
   * Page-editing tool shared with the tool panel / canvas. M1.2B wires this
   * from PageWorkspace; omitting it keeps the original select-tool gestures.
   */
  activeTool?: PageTool;
};

/** The audio id PageWorkspace should inspect, or '' when no audio clip is primary. */
export function selectedAudioClipId(page: Page, selection: TimelineSelection): string {
  return selection?.kind === 'audio' && page.audioClips.some((clip) => clip.id === selection.id)
    ? selection.id
    : '';
}

/** Fade duration after dragging a corner handle, bounded to the clip length. */
export function fadeDurationFromDrag(
  initial: number,
  deltaSeconds: number,
  maximum: number,
): number {
  return clamp(
    roundTime(initial + (Number.isFinite(deltaSeconds) ? deltaSeconds : 0), 0.001),
    0,
    Math.max(0, maximum),
  );
}

/** One enter/exit animation segment drawn inside a timeline object clip. */
export type LayerAnimationSegment = {
  phase: LayerAnimationPhase;
  /** Absolute page-local window shared with the scene through the core contract. */
  window: LayerAnimationWindow;
  /** Clip-local CSS pixel box of the striped block. */
  left: number;
  width: number;
  /** Clip-local CSS pixel of the draggable inner boundary (enter end / exit start). */
  handleLeft: number;
  /** Largest duration the handle may commit, for the slider range. */
  max: number;
};

/**
 * M3.2-D: enter/exit segments of one object clip on the clip's own time axis.
 *
 * The windows come from the single core contract
 * (`getLayerAnimationWindows` with the real `pagePlaybackDuration`), so a fixed
 * clip, a proportionally compressed pair and an open tail all stay aligned with
 * the scene, and a zoomed or scrolled timeline only changes `pxPerSecond`.
 */
export function layerAnimationSegments(input: {
  layer: Layer;
  /** `pagePlaybackDuration(project, page)`: the real page playback tail. */
  pageDuration: number;
  /** Page-local start of the drawn clip box (draft aware). */
  clipStart: number;
  /** Width of the drawn clip box in CSS pixels (minimum 12). */
  clipWidth: number;
  pxPerSecond: number;
}): { enter: LayerAnimationSegment | null; exit: LayerAnimationSegment | null } {
  const { layer, pageDuration, clipStart, clipWidth, pxPerSecond } = input;
  const windows = getLayerAnimationWindows(layer, pageDuration);
  const available = Math.max(0, windows.clipEnd - Math.max(0, layer.appearAt));
  const max = Math.min(
    LAYER_ANIMATION_MAX_DURATION,
    Math.max(LAYER_ANIMATION_MIN_DURATION, available),
  );
  const segment = (phase: LayerAnimationPhase, window: LayerAnimationWindow | null) => {
    if (!window) return null;
    const left = clamp((window.start - clipStart) * pxPerSecond, 0, clipWidth);
    const right = clamp((window.end - clipStart) * pxPerSecond, 0, clipWidth);
    if (right - left <= 0.01) return null;
    // The grip is 9px wide and centered on the boundary; keep it inside the
    // clipped clip box so an edge-aligned segment stays grabbable.
    const half = 4.5;
    const boundary = phase === 'enter' ? right : left;
    const handleLeft =
      clipWidth > half * 2 ? clamp(boundary, half, clipWidth - half) : clipWidth / 2;
    return {
      phase,
      window,
      left,
      width: right - left,
      handleLeft,
      max,
    };
  };
  return { enter: segment('enter', windows.enter), exit: segment('exit', windows.exit) };
}

/**
 * The layer as it would look while dragging one duration: used only for the
 * live preview so the striped block follows the pointer without writing the
 * project mid-gesture.
 */
export function layerWithAnimationDuration(
  layer: Layer,
  phase: LayerAnimationPhase,
  duration: number,
): Layer {
  const current = getLayerAnimation(layer, phase);
  const animation = { ...(current ?? { preset: 'fade' as const }), duration };
  const next: Layer = { ...layer };
  if (phase === 'enter') next.enterAnimation = animation;
  else next.exitAnimation = animation;
  return next;
}

/**
 * Authored duration of one side after a pointer or keyboard delta, or null when
 * the stored value would not change (a drag that ends where it started must not
 * create an undo step, and it must not migrate a legacy fade by itself).
 *
 * The pointer delta applies to the *visible* (compressed) window; because the
 * core splits an over-long pair proportionally, the authored duration is the
 * inverse of that split while keeping the other side authored as-is. That keeps
 * the dragged edge under the pointer and still lets a compressed pair be edited.
 */
export function layerAnimationDurationFromDrag(
  layer: Layer,
  pageDuration: number,
  phase: LayerAnimationPhase,
  deltaSeconds: number,
): number | null {
  const windows = getLayerAnimationWindows(layer, pageDuration);
  const window = windows[phase];
  if (!window) return null;
  const delta = roundMilliseconds(deltaSeconds);
  if (delta === 0) return null;
  const current = layerAnimationDuration(getLayerAnimation(layer, phase));
  // Open-ended layers expand the page tail rather than squeezing against a fixed
  // clip end: adjust the authored duration directly so dragging longer never
  // stalls at `available` or explodes via inverse fixed-window compression.
  if (layer.duration === null) {
    const next = clamp(
      roundMilliseconds(current + delta),
      LAYER_ANIMATION_MIN_DURATION,
      LAYER_ANIMATION_MAX_DURATION,
    );
    return Math.abs(next - current) < 0.0005 ? null : next;
  }
  const available = Math.max(0, windows.clipEnd - Math.max(0, layer.appearAt));
  if (available < LAYER_ANIMATION_MIN_DURATION) return null;
  const other: LayerAnimationPhase = phase === 'enter' ? 'exit' : 'enter';
  const otherAuthored = layerAnimationDuration(getLayerAnimation(layer, other));
  const target = clamp(
    roundMilliseconds(window.duration + delta),
    LAYER_ANIMATION_MIN_DURATION,
    available,
  );
  if (Math.abs(target - window.duration) < 0.0005) return null;
  let next = target;
  if (target + otherAuthored > available + 1e-9) {
    const headroom = available - target;
    next = headroom <= 1e-9 ? LAYER_ANIMATION_MAX_DURATION : (target * otherAuthored) / headroom;
  }
  next = clamp(roundMilliseconds(next), LAYER_ANIMATION_MIN_DURATION, LAYER_ANIMATION_MAX_DURATION);
  return Math.abs(next - current) < 0.0005 ? null : next;
}

/**
 * The single `layer.patch` a released handle (or one arrow-key step) commits:
 * only the dragged side's preset object with the new duration. The core retires
 * the legacy `effect` fade in the same transaction, so undo restores both.
 */
export function layerAnimationPatch(
  layer: Layer,
  phase: LayerAnimationPhase,
  duration: number,
): LayerPatch | null {
  const current = getLayerAnimation(layer, phase);
  if (!current) return null;
  const animation = { ...current, duration: clampLayerAnimationDuration(duration) };
  const patch: LayerPatch = {};
  if (phase === 'enter') patch.enterAnimation = animation;
  else patch.exitAnimation = animation;
  return patch;
}

/** Split eligibility for the toolbar, context menu and tests (single audio clip only). */
export function timelineSplitState(
  page: Page,
  refs: readonly ClipRef[],
  time: number,
): { clip: AudioClip | undefined; locked: boolean; ready: boolean } {
  const ref = refs.length === 1 && refs[0].kind === 'audio' ? refs[0] : null;
  const clip = ref ? page.audioClips.find((item) => item.id === ref.id) : undefined;
  const track = clip ? page.audioTracks.find((item) => item.id === clip.trackId) : undefined;
  return {
    clip,
    locked: Boolean(track?.locked),
    ready: Boolean(clip && !track?.locked && canSplitAudioClip(clip, time)),
  };
}

export function PageTimeline({
  project,
  page,
  selectedLayerId,
  selectedTrackId,
  time,
  onTime,
  onSelectTrack,
  onSelectLayer,
  onCommand,
  missing,
  onOpenEffects,
  onSelectAudioClip,
  playback: externalPlayback,
  activeTool = 'select',
}: PageTimelineProps) {
  const timelineWindow = useContext(TimelineWindowContext);
  const fallbackPlayback = usePagePlayback({
    project,
    page,
    time,
    onTime,
    extraDocument: timelineWindow?.popupDocument ?? null,
    enabled: !externalPlayback,
  });
  const playback = externalPlayback ?? fallbackPlayback;
  const duration = playback.duration;
  const playing = playback.playing;
  // M3.2-D: exit windows must sit on the real playback tail, never on the
  // authoring extent that only pads the visible timeline.
  const pageDuration = useMemo(() => pagePlaybackDuration(project, page), [project, page]);
  const hints = useShortcutHints();
  const [view, setView] = useState({ start: 0, end: 300 });
  const [rangeExtent, setRangeExtent] = useState(0);
  const editingEnd = Math.max(300, duration, rangeExtent, view.end, time);
  const [width, setWidth] = useState(640);
  const [selection, setSelection] = useState<TimelineSelection>(
    selectedLayerId ? { kind: 'layer', id: selectedLayerId } : null,
  );
  const [selectedRefs, setSelectedRefs] = useState<ClipRef[]>(
    selectedLayerId ? [{ kind: 'layer', id: selectedLayerId }] : [],
  );
  const [clipboard, setClipboard] = useState<TimelineClipboard | null>(null);
  const [objectViewportHeight, setObjectViewportHeight] = useState(0);
  const [objectRowHeight, setObjectRowHeight] = useState(34);
  const [audioRowHeight, setAudioRowHeight] = useState(34);
  const [objectScroll, setObjectScroll] = useState(0);
  const objectOverflow = Math.max(
    0,
    page.objectTracks.length * objectRowHeight - objectViewportHeight,
  );
  const objectBottomOffset = Math.min(objectScroll, objectOverflow);
  const [audioScroll, setAudioScroll] = useState(0);
  const [split, setSplit] = useState(0.5);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [snapGuide, setSnapGuide] = useState<number | null>(null);
  const [settingsMenu, setSettingsMenu] = useState<{
    doc: Document;
    left: number;
    top: number;
  } | null>(null);
  const [showNames, setShowNames] = useState(true);
  const [showMarkers, setShowMarkers] = useState(true);
  const [editingMarker, setEditingMarker] = useState<{
    id: string;
    label: string;
    color: string;
    note: string;
  } | null>(null);
  const [showThumbnails, setShowThumbnails] = useState(false);
  const [showWaveforms, setShowWaveforms] = useState(true);
  const [globalAudioPreview, toggleChannelPreview] = useGlobalChannelPreview();
  // Expanded/collapsed is transient UI state: never written to the project.
  const [globalAudioExpanded, setGlobalAudioExpanded] = useState(() =>
    globalAudioConfigured(project, page),
  );
  const globalAudioReady = globalAudioConfigured(project, page);
  useEffect(() => {
    setGlobalAudioExpanded(globalAudioReady);
  }, [page.id, globalAudioReady]);
  const audioRowCount = (globalAudioExpanded ? 2 : 1) + page.audioTracks.length;
  const [fadeDraft, setFadeDraft] = useState<{
    clipId: string;
    side: 'in' | 'out';
    duration: number;
  } | null>(null);
  // Transient authored duration of one enter/exit side while its handle drags.
  const [animationDraft, setAnimationDraft] = useState<{
    layerId: string;
    phase: LayerAnimationPhase;
    duration: number;
  } | null>(null);
  const cancelAnimationGesture = useRef<(() => void) | null>(null);
  const [razorHover, setRazorHover] = useState<{
    clipId: string;
    at: number;
    y: number;
  } | null>(null);
  /** Cancels a tool-only drag (track-select / slip) on mode, page or window change. */
  const cancelToolGesture = useRef<(() => void) | null>(null);
  const forwardSelectionTool = useRef<PageTool | null>(null);
  const forwardTool = activeTool === 'track-select' || activeTool === 'track-select-current';
  const [clockDraft, setClockDraft] = useState(formatTimecode(time));
  const [menu, setMenu] = useState<TimelineMenu | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null);
    };
    (
      menuRef.current?.querySelector<HTMLButtonElement>('button:enabled') ?? menuRef.current
    )?.focus();
    menu.doc.addEventListener('pointerdown', close, true);
    return () => menu.doc.removeEventListener('pointerdown', close, true);
  }, [menu]);
  const settingsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!settingsMenu) return;
    const close = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      if (settingsRef.current?.contains(target)) return;
      if (target.closest('[data-testid="timeline-settings"]')) return;
      setSettingsMenu(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setSettingsMenu(null);
    };
    settingsMenu.doc.addEventListener('pointerdown', close, true);
    settingsMenu.doc.addEventListener('keydown', escape, true);
    return () => {
      settingsMenu.doc.removeEventListener('pointerdown', close, true);
      settingsMenu.doc.removeEventListener('keydown', escape, true);
    };
  }, [settingsMenu]);
  const [notice, showNotice] = useState<TimelineMessage | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{
    pageId: string;
    group: TrackFamily;
    trackId: string;
    label: string;
    count: number;
  } | null>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (pendingDelete && !deleteDialog.current?.open) deleteDialog.current?.showModal();
  }, [pendingDelete]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const held = useRef(false);
  const pointerAnchor = useRef<NoticePoint | null>(null);
  const skipHeadClick = useRef(false);
  const [insertLine, setInsertLine] = useState<{ id: string; after: boolean } | null>(null);
  const [dropTrack, setDropTrack] = useState<string | null>(null);
  const [objectDropTrack, setObjectDropTrack] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  // Last layer id this panel reported upward; suppresses the parent's echo so a
  // multi-selection survives the round trip through `selectedLayerId`.
  const reportedLayerRef = useRef(selectedLayerId);
  const reportedAudioRef = useRef('');
  const objectGroupRef = useRef<HTMLDivElement>(null);
  const audioGroupRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  const rangeRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLElement>(null);
  function setNotice(text: string) {
    const root = rootRef.current;
    if (!text || !root) {
      showNotice(null);
      return;
    }
    const doc = root.ownerDocument;
    const anchor =
      doc.activeElement && root.contains(doc.activeElement) && doc.activeElement !== root
        ? doc.activeElement
        : (root.querySelector('.timeline-clip.selected') ?? root);
    const rect = anchor.getBoundingClientRect();
    showNotice({ doc, text, ...(pointerAnchor.current ?? { x: rect.left, y: rect.bottom }) });
  }

  const span = Math.max(0.2, view.end - view.start);
  const cssPx = width / span;
  const { tickStep, ticks, minorTicks } = buildTimelineTicks(view.start, view.end, cssPx);
  const currentX = (time - view.start) * cssPx;
  const withinView = currentX >= -1 && currentX <= width + 1;

  const selectedLayer = page.layers.find((layer) => layer.id === selectedLayerId);
  const selectedAudio =
    selection?.kind === 'audio'
      ? page.audioClips.find((clip) => clip.id === selection.id)
      : undefined;
  const activeTrackId =
    selection?.kind === 'layer'
      ? selectedLayer?.trackId
      : selection?.kind === 'audio'
        ? selectedAudio?.trackId
        : selectedTrackId;
  const splitState = timelineSplitState(page, selectedRefs, time);
  const splitTarget = splitState.clip;
  const splitReady = splitState.ready;
  useEffect(() => {
    const element = rightRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      setWidth(Math.max(200, entry.contentRect.width));
      setObjectViewportHeight(objectGroupRef.current?.clientHeight ?? 0);
    });
    observer.observe(element);
    if (objectGroupRef.current) observer.observe(objectGroupRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setRangeExtent(0);
    setPendingDelete(null);
    showNotice(null);
    setView({ start: 0, end: 300 });
    playback.pause();
    setSelection(null);
    setDraft(null);
    setDropTrack(null);
    setObjectDropTrack(null);
    setObjectScroll(0);
    setAudioScroll(0);
    setFadeDraft(null);
    setAnimationDraft(null);
  }, [page.id]);

  // Tool-only gestures and razor feedback must not survive a mode switch, a
  // page change, a detach/re-dock or the panel unmounting.
  useLayoutEffect(
    () => () => {
      cancelToolGesture.current?.();
      cancelToolGesture.current = null;
      forwardSelectionTool.current = null;
      setRazorHover(null);
    },
    [activeTool, page.id, timelineWindow?.popupDocument],
  );

  useLayoutEffect(
    () => () => cancelAnimationGesture.current?.(),
    [activeTool, page.id, project.id, project.revision, timelineWindow?.popupDocument],
  );

  // When the page grows while the view is still fully zoomed out, follow it.
  const previousDuration = useRef(duration);
  useEffect(() => {
    if (duration < previousDuration.current && view.end === previousDuration.current) {
      const nextSpan = Math.min(view.end - view.start, duration);
      setView({ start: duration - nextSpan, end: duration });
    } else if (Math.abs(view.end - previousDuration.current) < 0.01 && duration > view.end)
      setView((current) => ({ ...current, end: duration }));
    previousDuration.current = duration;
  }, [duration]);

  useEffect(() => {
    if (selectedLayerId === reportedLayerRef.current) return;
    reportedLayerRef.current = selectedLayerId;
    if (selectedLayerId) {
      setSelection({ kind: 'layer', id: selectedLayerId });
      const groupId = page.layers.find((layer) => layer.id === selectedLayerId)?.groupId;
      const members = groupId
        ? groupMembers(page, groupId)
        : [{ kind: 'layer' as const, id: selectedLayerId }];
      setSelectedRefs(members);
    } else setSelection((current) => (current?.kind === 'layer' ? null : current));
    // Every unchanged `page.layers` render must not reset a multi-selection, so the
    // effect only follows a real change of the parent's layer id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLayerId]);

  useEffect(() => {
    if (selection?.kind === 'layer' && !page.layers.some((layer) => layer.id === selection.id))
      setSelection(null);
    if (selection?.kind === 'audio' && !page.audioClips.some((clip) => clip.id === selection.id))
      setSelection(null);
    setSelectedRefs((current) => {
      if (!current.length) return current;
      const filtered = current.filter((ref) =>
        ref.kind === 'layer'
          ? page.layers.some((layer) => layer.id === ref.id)
          : page.audioClips.some((clip) => clip.id === ref.id),
      );
      return filtered.length === current.length ? current : filtered;
    });
  }, [page.layers, page.audioClips, selection]);

  useEffect(() => {
    setAudioScroll((current) => {
      const visible = audioGroupRef.current ? audioGroupRef.current.clientHeight : 0;
      const maxScroll = Math.max(0, audioRowCount * audioRowHeight - visible);
      return clamp(current, 0, maxScroll);
    });
  }, [audioRowCount, audioRowHeight]);

  // Keep the host's audio inspector in step with the primary timeline selection.
  // An empty string is the explicit "no audio clip" value the host expects.
  useEffect(() => {
    const id = selectedAudioClipId(page, selection);
    if (id === reportedAudioRef.current) return;
    reportedAudioRef.current = id;
    onSelectAudioClip?.(id);
  }, [page, selection, onSelectAudioClip]);

  // The timeline heads and the mixer strips share one session switch; the
  // shared store keeps both surfaces (and the runtime) in agreement.

  useEffect(() => {
    if (!notice || held.current) return;
    const timer = setTimeout(() => showNotice(null), 2100);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => setClockDraft(formatTimecode(time)), [time]);

  useEffect(() => {
    if (!playback.audioNotice) return;
    setNotice(playback.audioNotice);
    playback.clearAudioNotice();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playback.audioNotice]);

  function clampScroll(kind: TrackFamily, value: number) {
    const rows = kind === 'object' ? page.objectTracks.length : audioRowCount;
    const rowHeight = kind === 'object' ? objectRowHeight : audioRowHeight;
    const element = kind === 'object' ? objectGroupRef.current : audioGroupRef.current;
    const visible = element ? element.clientHeight : 0;
    return clamp(value, 0, Math.max(0, rows * rowHeight - visible));
  }

  function seek(next: number) {
    const position = clamp(roundMilliseconds(next), 0, PAGE_TIME_LIMIT);
    playback.seek(position);
    if (position > view.end)
      setView((current) =>
        position > current.end
          ? { start: position - (current.end - current.start), end: position }
          : current,
      );
  }

  /** Report the layer the canvas/inspector should follow without re-syncing back. */
  function reportLayer(layerId: string) {
    reportedLayerRef.current = layerId;
    onSelectLayer(layerId);
  }

  function fitTimeline() {
    setRangeExtent(0);
    setView({ start: 0, end: duration });
  }

  function togglePlay() {
    playback.togglePlay();
  }

  /**
   * A horizontal drag on the clock browses time; typing stays the precise entry.
   * The input keeps its caret path by focusing only when the pointer did not move.
   */
  function beginClockScrub(event: ReactPointerEvent<HTMLInputElement>) {
    if (event.button !== 0) return;
    const input = event.currentTarget;
    const inputWindow = input.ownerDocument.defaultView ?? window;
    event.preventDefault();
    const startX = event.clientX;
    const origin = time;
    let scrubbed = false;
    const move = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      if (!scrubbed && Math.abs(dx) < 3) return;
      scrubbed = true;
      seek(origin + dx * (moveEvent.shiftKey ? 0.1 : 0.01));
    };
    const end = () => {
      inputWindow.removeEventListener('pointermove', move);
      inputWindow.removeEventListener('pointerup', end);
      inputWindow.removeEventListener('pointercancel', end);
      if (!scrubbed) {
        input.focus();
        input.select();
      }
    };
    inputWindow.addEventListener('pointermove', move);
    inputWindow.addEventListener('pointerup', end);
    inputWindow.addEventListener('pointercancel', end);
  }

  function expandGroups(refs: ClipRef[]) {
    const expanded = new Map<string, ClipRef>();
    for (const ref of refs) {
      const groupId = clipGroupId(page, ref);
      const members = groupId ? groupMembers(page, groupId) : [ref];
      for (const member of members) expanded.set(clipRefKey(member), member);
    }
    return [...expanded.values()];
  }

  function selectRef(ref: ClipRef, additive = false) {
    const members = expandGroups([ref]);
    const currentKeys = new Set(selectedRefs.map(clipRefKey));
    let next = members;
    if (additive) {
      const memberKeys = new Set(members.map(clipRefKey));
      next = members.every((member) => currentKeys.has(clipRefKey(member)))
        ? selectedRefs.filter((item) => !memberKeys.has(clipRefKey(item)))
        : expandGroups([...selectedRefs, ...members]);
    }
    setSelectedRefs(next);
    if (ref.kind === 'layer') {
      const layer = page.layers.find((item) => item.id === ref.id);
      if (layer) {
        setSelection(ref);
        onSelectTrack(layer.trackId);
        reportLayer(layer.id);
      }
    } else {
      const clip = page.audioClips.find((item) => item.id === ref.id);
      if (clip) {
        setSelection(ref);
        onSelectTrack(clip.trackId);
        reportLayer('');
      }
    }
    setNotice('');
    return next;
  }

  function selectLayerClip(layer: Layer, additive = false) {
    selectRef({ kind: 'layer', id: layer.id }, additive);
  }

  function selectAudioClip(clip: AudioClip, additive = false) {
    selectRef({ kind: 'audio', id: clip.id }, additive);
  }

  /** Page-local second under a client X in the current scroll/zoom window. */
  function timeAtClientX(clientX: number): number {
    const rect = rightRef.current?.getBoundingClientRect();
    if (!rect || !rect.width) return time;
    return clamp(view.start + (clientX - rect.left) / cssPx, 0, PAGE_TIME_LIMIT);
  }

  function trackLockedNotice(kind: 'layer' | 'audio', trackId: string) {
    if (kind === 'layer') {
      const index = page.objectTracks.findIndex((track) => track.id === trackId);
      setNotice(trackLabel(page.objectTracks.length, index) + ' 已锁定，先解锁再移动或裁剪');
    } else {
      const index = page.audioTracks.findIndex((track) => track.id === trackId);
      setNotice(audioTrackLabel(index) + ' 已锁定，先解锁再移动或裁剪');
    }
  }

  function applyForwardSelection(refs: ClipRef[], primary: ClipRef | null, trackId: string) {
    forwardSelectionTool.current = activeTool;
    setSelectedRefs(refs);
    if (primary && refs.some((ref) => clipRefKey(ref) === clipRefKey(primary))) {
      setSelection(primary);
      reportLayer(primary.kind === 'layer' ? primary.id : '');
    } else {
      setSelection(null);
      reportLayer('');
    }
    onSelectTrack(trackId);
    setNotice('');
  }

  /** Track-select on a lane's empty area only replaces the selection. */
  function beginForwardLaneSelect(
    event: ReactPointerEvent<HTMLElement>,
    kind: TrackFamily,
    trackId: string,
  ) {
    if (!forwardTool || event.button !== 0) return;
    event.preventDefault();
    const result = forwardSelection(page, {
      at: timeAtClientX(event.clientX),
      duration,
      track:
        activeTool === 'track-select-current'
          ? { id: trackId, kind: kind === 'object' ? 'layer' : 'audio' }
          : undefined,
    });
    applyForwardSelection(result.refs, null, trackId);
    if (!result.refs.length && result.blockedGroups.length)
      setNotice('编组内含锁定轨道，整组未参与向前选择');
  }

  /**
   * Track-select press: a clip that is already selected keeps the whole set so
   * the user can drag it again; otherwise the pointer second reseeds the forward
   * selection and that set becomes the drag. The pressed clip is kept inside its
   * own open interval by 1 ms so a press on its right edge still selects it.
   */
  function beginForwardDrag(
    event: ReactPointerEvent<HTMLElement>,
    kind: 'layer' | 'audio',
    id: string,
  ) {
    const clip =
      kind === 'layer'
        ? page.layers.find((item) => item.id === id)
        : page.audioClips.find((item) => item.id === id);
    if (!clip) return;
    const trackId = clip.trackId;
    const track =
      kind === 'layer'
        ? page.objectTracks.find((item) => item.id === trackId)
        : page.audioTracks.find((item) => item.id === trackId);
    if (kind === 'layer' && (clip as Layer).locked) {
      event.preventDefault();
      event.stopPropagation();
      setNotice('图层「' + (clip as Layer).name + '」已锁定，先解锁再移动或裁剪');
      return;
    }
    if (track?.locked) {
      event.preventDefault();
      event.stopPropagation();
      trackLockedNotice(kind, trackId);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const pressed: ClipRef = { kind, id };
    const pressedKey = clipRefKey(pressed);
    let refs: ClipRef[];
    if (
      forwardSelectionTool.current === activeTool &&
      selectedRefs.some((ref) => clipRefKey(ref) === pressedKey) &&
      !selectedRefs.some((ref) => clipLocked(page, ref))
    ) {
      refs = expandGroups(selectedRefs);
      setSelection(pressed);
      onSelectTrack(trackId);
      reportLayer(kind === 'layer' ? id : '');
    } else {
      const end =
        kind === 'layer'
          ? layerClipEnd(page, clip as Layer, duration)
          : (clip as AudioClip).startAt + (clip as AudioClip).duration;
      const at = Math.min(timeAtClientX(event.clientX), Math.max(0, end - 0.001));
      const result = forwardSelection(page, {
        at,
        duration,
        track: activeTool === 'track-select-current' ? { id: trackId, kind } : undefined,
      });
      if (!result.refs.some((ref) => clipRefKey(ref) === pressedKey)) {
        applyForwardSelection(result.refs, null, trackId);
        if (result.blockedGroups.length) setNotice('编组内含锁定轨道，整组未参与向前选择');
        return;
      }
      refs = result.refs;
      applyForwardSelection(refs, pressed, trackId);
    }
    beginGesture(event, kind, id, 'move', false, refs);
  }

  /**
   * Slip (外滑): start, duration and track stay fixed while the source offset
   * follows the drag inside the asset's legal range. Release emits one
   * `audio.patch` with only `offset`; cancel, blur, page or tool changes drop
   * the draft without writing.
   */
  function beginSlipDrag(event: ReactPointerEvent<HTMLElement>, clip: AudioClip) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const trackIndex = page.audioTracks.findIndex((track) => track.id === clip.trackId);
    if (page.audioTracks[trackIndex]?.locked) {
      setNotice(audioTrackLabel(trackIndex) + ' 已锁定，先解锁再外滑');
      return;
    }
    const asset = project.assets.find((item) => item.id === clip.assetId);
    const bounds = slipBounds(clip, asset?.duration);
    if (!bounds.known) {
      setNotice('素材时长未知，无法外滑');
      return;
    }
    playback.pause();
    cancelToolGesture.current?.();
    const target = event.currentTarget;
    const pointerId = event.pointerId;
    const inputWindow = target.ownerDocument.defaultView ?? window;
    const startX = event.clientX;
    const initialOffset = clip.offset;
    let offset = initialOffset;
    let moved = false;
    function update(clientX: number) {
      offset = slipOffsetAt(bounds, initialOffset, (clientX - startX) / cssPx);
      setDraft({
        kind: 'audio',
        id: clip.id,
        trackId: clip.trackId,
        start: clip.startAt,
        end: clip.startAt + clip.duration,
        offset,
      });
    }
    function move(moveEvent: PointerEvent) {
      if (moveEvent.pointerId !== pointerId) return;
      if (!moved && Math.abs(moveEvent.clientX - startX) < 1) return;
      moved = true;
      update(moveEvent.clientX);
    }
    function cleanup() {
      inputWindow.removeEventListener('pointermove', move);
      inputWindow.removeEventListener('pointerup', end);
      inputWindow.removeEventListener('pointercancel', cancel);
      inputWindow.removeEventListener('blur', cancel);
      target.removeEventListener('lostpointercapture', cancel);
      if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
      cancelToolGesture.current = null;
      setDraft(null);
    }
    function cancel() {
      cleanup();
    }
    function end(endEvent: Event) {
      if ('pointerId' in endEvent && (endEvent as PointerEvent).pointerId !== pointerId) return;
      const commit =
        endEvent.type === 'pointerup' && moved
          ? planSlipCommit(page.id, clip.id, initialOffset, offset)
          : null;
      cleanup();
      if (!commit || commit.type !== 'audio.patch') return;
      onCommand(commit);
      setNotice('外滑至 ' + formatSeconds(commit.patch.offset ?? offset));
    }
    update(startX);
    cancelToolGesture.current = cancel;
    inputWindow.addEventListener('pointermove', move);
    inputWindow.addEventListener('pointerup', end);
    inputWindow.addEventListener('pointercancel', cancel);
    inputWindow.addEventListener('blur', cancel);
    target.addEventListener('lostpointercapture', cancel);
    try {
      target.setPointerCapture(pointerId);
    } catch {
      // Synthetic or detached pointer events still finish via window listeners.
    }
  }

  function razorSplitAtPointer(event: ReactPointerEvent<HTMLElement>, clip: AudioClip) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const plan = planRazorSplit(page, clip.id, timeAtClientX(event.clientX));
    setRazorHover(null);
    if (!plan.ok) {
      setNotice(plan.message);
      return;
    }
    playback.pause();
    onCommand(plan.command);
    if (plan.command.type === 'audio.split')
      setNotice('已在 ' + formatTimecode(plan.command.at) + ' 处剪开音频');
  }

  function updateRazorHover(event: ReactPointerEvent<HTMLElement>, clip: AudioClip) {
    if (activeTool !== 'razor' || gestureRef.current) return;
    const rect = rightRef.current?.getBoundingClientRect();
    if (!rect || !rect.width) return;
    const at = clamp(
      roundMilliseconds(timeAtClientX(event.clientX)),
      clip.startAt,
      clip.startAt + clip.duration,
    );
    setRazorHover({
      clipId: clip.id,
      at,
      y: clamp(event.clientY - rect.top, 0, rect.height),
    });
  }

  function clearRazorHover(clipId: string) {
    setRazorHover((current) => (current && current.clipId === clipId ? null : current));
  }

  /**
   * Tool routing for a clip press. Only the tools this milestone implements act
   * here; other tools, trim handles, object clips and Global Cue lanes keep the
   * original move/trim gestures.
   */
  function onClipPointerDown(
    event: ReactPointerEvent<HTMLElement>,
    kind: 'layer' | 'audio',
    id: string,
    mode: GestureMode,
    additive = false,
  ) {
    if (event.button !== 0) return;
    if (forwardTool) {
      beginForwardDrag(event, kind, id);
      return;
    }
    if (activeTool === 'razor' || activeTool === 'slip') {
      event.stopPropagation();
      const clip = kind === 'audio' ? page.audioClips.find((item) => item.id === id) : undefined;
      if (clip && activeTool === 'razor') razorSplitAtPointer(event, clip);
      if (clip && activeTool === 'slip') beginSlipDrag(event, clip);
      return;
    }
    beginGesture(event, kind, id, mode, additive);
  }

  function splitAudioClipAt(clip: AudioClip) {
    const index = page.audioTracks.findIndex((track) => track.id === clip.trackId);
    if (page.audioTracks[index]?.locked) {
      setNotice(audioTrackLabel(index) + ' 已锁定，先解锁再剪开');
      return;
    }
    if (!canSplitAudioClip(clip, time)) {
      setNotice('播放头需位于音频片段内部，距两端至少 0.05 秒');
      return;
    }
    playback.pause();
    onCommand({
      type: 'audio.split',
      pageId: page.id,
      clipId: clip.id,
      at: roundMilliseconds(time),
    });
    setNotice('已在播放头处剪开音频');
  }

  /** Current fade duration, including a live drag preview. */
  function fadeDurationOf(clip: AudioClip, side: 'in' | 'out'): number {
    const drafted =
      fadeDraft?.clipId === clip.id && fadeDraft.side === side ? fadeDraft.duration : null;
    const base = side === 'in' ? (clip.fadeIn?.duration ?? 0) : (clip.fadeOut?.duration ?? 0);
    return clamp(drafted ?? base, 0, clip.duration);
  }

  function patchAudioFade(clip: AudioClip, side: 'in' | 'out', duration: number): boolean {
    const index = page.audioTracks.findIndex((track) => track.id === clip.trackId);
    if (page.audioTracks[index]?.locked) {
      setNotice(audioTrackLabel(index) + ' 已锁定，先解锁再调整淡入淡出');
      return false;
    }
    const curve =
      side === 'in'
        ? (clip.fadeIn?.curve ?? 'equal-power')
        : (clip.fadeOut?.curve ?? 'equal-power');
    onCommand({
      type: 'audio.patch',
      pageId: page.id,
      clipId: clip.id,
      patch: side === 'in' ? { fadeIn: { duration, curve } } : { fadeOut: { duration, curve } },
    });
    return true;
  }

  function adjustAudioFade(clip: AudioClip, side: 'in' | 'out', delta: number) {
    const current = fadeDurationOf(clip, side);
    const next = clamp(roundTime(current + delta, 0.001), 0, clip.duration);
    if (Math.abs(next - current) < 0.001) return;
    if (patchAudioFade(clip, side, next))
      setNotice('淡' + (side === 'in' ? '入' : '出') + ' ' + next.toFixed(2) + ' 秒');
  }

  /**
   * The corner triangles drag the fade ramp inwards. Only a local draft updates
   * during the gesture; one audio.patch is committed on pointer release so the
   * whole adjustment remains a single undo step.
   */
  function beginFadeDrag(
    event: ReactPointerEvent<HTMLElement>,
    clip: AudioClip,
    side: 'in' | 'out',
  ) {
    if (event.button !== 0) return;
    if (forwardTool || activeTool === 'razor' || activeTool === 'slip') {
      onClipPointerDown(event, 'audio', clip.id, 'move');
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (!selectedRefs.some((ref) => ref.kind === 'audio' && ref.id === clip.id))
      selectAudioClip(clip);
    const index = page.audioTracks.findIndex((track) => track.id === clip.trackId);
    if (page.audioTracks[index]?.locked) {
      setNotice(audioTrackLabel(index) + ' 已锁定，先解锁再调整淡入淡出');
      return;
    }
    playback.pause();
    const inputWindow = event.currentTarget.ownerDocument.defaultView ?? window;
    const startX = event.clientX;
    const initial = fadeDurationOf(clip, side);
    let duration = initial;
    let moved = false;
    const update = (clientX: number) => {
      const delta = (side === 'in' ? clientX - startX : startX - clientX) / cssPx;
      duration = fadeDurationFromDrag(initial, delta, clip.duration);
      setFadeDraft({ clipId: clip.id, side, duration });
    };
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== event.pointerId) return;
      if (!moved && Math.abs(moveEvent.clientX - startX) < 1) return;
      moved = true;
      update(moveEvent.clientX);
    };
    const end = (endEvent: Event) => {
      if ('pointerId' in endEvent && (endEvent as PointerEvent).pointerId !== event.pointerId)
        return;
      inputWindow.removeEventListener('pointermove', move);
      inputWindow.removeEventListener('pointerup', end);
      inputWindow.removeEventListener('pointercancel', end);
      inputWindow.removeEventListener('blur', end);
      setFadeDraft(null);
      if (endEvent.type !== 'pointerup' || !moved) return;
      if (Math.abs(duration - initial) < 0.001) return;
      if (patchAudioFade(clip, side, roundMilliseconds(duration)))
        setNotice('淡' + (side === 'in' ? '入' : '出') + ' ' + duration.toFixed(2) + ' 秒');
    };
    inputWindow.addEventListener('pointermove', move);
    inputWindow.addEventListener('pointerup', end);
    inputWindow.addEventListener('pointercancel', end);
    inputWindow.addEventListener('blur', end);
  }

  function animationPhaseLabel(phase: LayerAnimationPhase) {
    return phase === 'enter' ? '进场动画' : '出场动画';
  }

  function commitLayerAnimation(layer: Layer, phase: LayerAnimationPhase, duration: number) {
    const patch = layerAnimationPatch(layer, phase, duration);
    if (!patch) return;
    onCommand({ type: 'layer.patch', pageId: page.id, layerId: layer.id, patch });
    setNotice(animationPhaseLabel(phase) + ' ' + duration.toFixed(2) + ' 秒');
  }

  /** One arrow-key step; the same commit path as a released pointer. */
  function adjustLayerAnimation(layer: Layer, phase: LayerAnimationPhase, delta: number) {
    if (clipLocked(page, { kind: 'layer', id: layer.id })) {
      setNotice('图层或所在轨道已锁定，先解锁再调整' + animationPhaseLabel(phase) + '时长');
      return;
    }
    const next = layerAnimationDurationFromDrag(layer, pageDuration, phase, delta);
    if (next === null) return;
    commitLayerAnimation(layer, phase, next);
  }

  /**
   * M3.2-D: the inner edge of an enter/exit segment drags like an audio fade
   * corner. Only a local draft follows the pointer; one `layer.patch` carrying
   * just that side's duration is committed on release so the whole adjustment
   * is a single undo step. Escape, window blur, pointercancel and a lost capture
   * drop the draft without writing.
   */
  function beginAnimationDurationDrag(
    event: ReactPointerEvent<HTMLElement>,
    layer: Layer,
    phase: LayerAnimationPhase,
  ) {
    if (event.button !== 0) return;
    if (forwardTool) {
      onClipPointerDown(event, 'layer', layer.id, 'move');
      return;
    }
    if (activeTool === 'razor' || activeTool === 'slip') return;
    event.preventDefault();
    event.stopPropagation();
    if (!selectedRefs.some((ref) => ref.kind === 'layer' && ref.id === layer.id))
      selectLayerClip(layer);
    if (clipLocked(page, { kind: 'layer', id: layer.id })) {
      setNotice('图层或所在轨道已锁定，先解锁再调整' + animationPhaseLabel(phase) + '时长');
      return;
    }
    if (!getLayerAnimationWindows(layer, pageDuration)[phase]) return;
    playback.pause();
    cancelAnimationGesture.current?.();
    const target = event.currentTarget;
    const doc = target.ownerDocument;
    const inputWindow = doc.defaultView ?? window;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    let moved = false;
    let done = false;
    target.focus?.({ preventScroll: true });
    const durationAt = (clientX: number) => {
      const delta = (phase === 'enter' ? clientX - startX : startX - clientX) / cssPx;
      return layerAnimationDurationFromDrag(layer, pageDuration, phase, delta);
    };
    function cleanup() {
      if (done) return;
      done = true;
      inputWindow.removeEventListener('pointermove', move);
      inputWindow.removeEventListener('pointerup', end);
      inputWindow.removeEventListener('pointercancel', cancel);
      inputWindow.removeEventListener('blur', cancel);
      doc.removeEventListener('keydown', keydown, true);
      target.removeEventListener('lostpointercapture', cancel);
      if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
      if (cancelAnimationGesture.current === cleanup) cancelAnimationGesture.current = null;
      setAnimationDraft(null);
    }
    function cancel() {
      cleanup();
    }
    function move(moveEvent: PointerEvent) {
      if (moveEvent.pointerId !== pointerId) return;
      if (!moved && Math.abs(moveEvent.clientX - startX) < 1) return;
      moved = true;
      const duration = durationAt(moveEvent.clientX);
      setAnimationDraft(duration === null ? null : { layerId: layer.id, phase, duration });
    }
    function end(endEvent: PointerEvent) {
      if (endEvent.pointerId !== pointerId) return;
      const commit =
        moved || Math.abs(endEvent.clientX - startX) >= 1 ? durationAt(endEvent.clientX) : null;
      cleanup();
      if (commit === null) return;
      commitLayerAnimation(layer, phase, commit);
    }
    function keydown(keyEvent: KeyboardEvent) {
      if (keyEvent.key !== 'Escape') return;
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      cancel();
    }
    cancelAnimationGesture.current = cleanup;
    inputWindow.addEventListener('pointermove', move);
    inputWindow.addEventListener('pointerup', end);
    inputWindow.addEventListener('pointercancel', cancel);
    inputWindow.addEventListener('blur', cancel);
    doc.addEventListener('keydown', keydown, true);
    target.addEventListener('lostpointercapture', cancel);
    try {
      target.setPointerCapture(pointerId);
    } catch {
      // Synthetic or detached pointer events still finish via window listeners.
    }
  }

  function selectTrack(trackId: string) {
    setSelection(null);
    setSelectedRefs([]);
    onSelectTrack(trackId);
    reportLayer('');
  }

  function patchTrack(
    group: TrackFamily,
    trackId: string,
    patch: {
      locked?: boolean;
      visible?: boolean;
      muted?: boolean;
      solo?: boolean;
      gainDb?: number;
      name?: string;
    },
  ) {
    return onCommand({ type: 'track.patch', pageId: page.id, group, trackId, patch });
  }

  function addTrack(group: TrackFamily) {
    onCommand({ type: 'track.add', pageId: page.id, group });
    setNotice(group === 'object' ? '已在最上方新增对象轨' : '已在最下方新增音频轨');
  }

  function reorderTrack(group: TrackFamily, trackId: string, toIndex: number) {
    const tracks = group === 'object' ? page.objectTracks : page.audioTracks;
    const index = tracks.findIndex((track) => track.id === trackId);
    if (
      index < 0 ||
      tracks[index].locked ||
      index === toIndex ||
      toIndex < 0 ||
      toIndex >= tracks.length
    )
      return;
    onCommand({ type: 'track.reorder', pageId: page.id, group, trackId, toIndex });
  }

  function lockReasonForRef(ref: ClipRef): string {
    if (ref.kind === 'layer') {
      const layer = page.layers.find((item) => item.id === ref.id);
      if (layer?.locked) return '图层已锁定：' + layer.name;
    }
    return '所在轨道已锁定：' + trackLabelOf(ref);
  }

  function deleteSelection(refs = expandGroups(selectedRefs), cut = false) {
    if (!refs.length) return;
    const locked = refs.find((ref) => clipLocked(page, ref));
    if (locked) {
      setNotice(lockReasonForRef(locked));
      return;
    }
    if (cut) {
      const payload = captureClipboard(page, project.id, refs);
      if (!payload) return;
      setClipboard(payload);
    }
    onCommand({ type: 'clips.delete', pageId: page.id, clips: refs });
    setSelectedRefs([]);
    setSelection(null);
    reportLayer('');
  }

  /**
   * Paste is checked against the model plan first so a refusal keeps both the
   * project and the clipboard intact and explains itself in the panel.
   */
  function pasteAt(at: number) {
    if (!clipboard) {
      setNotice('剪贴板为空');
      return;
    }
    if (clipboard.projectId !== project.id) {
      setNotice('剪贴板来自另一个工程，本轮暂不支持跨工程粘贴');
      return;
    }
    if (clipboard.pageId !== page.id) {
      setNotice('剪贴板来自另一页，本轮暂不支持跨页粘贴');
      return;
    }
    const plan = planClipboardPaste(page, clipboard, at);
    if (!plan.ok) {
      setNotice(pasteRefusalMessage(plan));
      return;
    }
    onCommand({ type: 'clips.paste', pageId: page.id, at: roundMilliseconds(at), clipboard });
  }

  function clipStartOf(ref: ClipRef) {
    const clip = findClip(page, ref);
    if (!clip) return null;
    return ref.kind === 'layer' ? (clip as Layer).appearAt : (clip as AudioClip).startAt;
  }

  /** `对象 2` / `音频 1`: the label refusals point at, matching the track heads. */
  function trackLabelOf(ref: ClipRef) {
    const clip = findClip(page, ref);
    if (!clip) return '';
    const trackId = (clip as Layer | AudioClip).trackId;
    const objectIndex = page.objectTracks.findIndex((track) => track.id === trackId);
    if (objectIndex >= 0) return trackLabel(page.objectTracks.length, objectIndex);
    const audioIndex = page.audioTracks.findIndex((track) => track.id === trackId);
    return audioIndex >= 0 ? audioTrackLabel(audioIndex) : '';
  }

  /**
   * One uniform delta for a multi-clip move, clamped once against the deepest
   * member so a group never loses its internal spacing at 0 s or the page end.
   */
  function groupDelta(refs: ClipRef[], requested: number) {
    const starts = refs
      .map((ref) => clipStartOf(ref))
      .filter((value): value is number => value !== null);
    return uniformShift(starts, requested, PAGE_TIME_LIMIT);
  }

  function nudgeSelection(delta: number) {
    const refs = expandGroups(selectedRefs);
    if (refs.length > 1) {
      const locked = refs.find((ref) => clipLocked(page, ref));
      if (locked) {
        setNotice('所选内容包含锁定轨道（' + trackLabelOf(locked) + '），无法整体移动');
        return;
      }
      const limit = groupShiftLimits(page, refs, duration);
      const boundedDelta = clamp(delta, limit.min, limit.max);
      const shift = groupDelta(refs, boundedDelta);
      if (shift === 0) return;
      const moves = refs.map((ref) => ({
        clip: ref,
        start: roundMilliseconds((clipStartOf(ref) ?? 0) + shift),
      }));
      onCommand({ type: 'clips.move', pageId: page.id, moves });
      return;
    }
    if (selection?.kind === 'layer') {
      const layer = page.layers.find((item) => item.id === selection.id);
      if (!layer) return;
      if (layer.locked) {
        setNotice('图层「' + layer.name + '」已锁定');
        return;
      }
      const objectIndex = page.objectTracks.findIndex((track) => track.id === layer.trackId);
      if (page.objectTracks[objectIndex]?.locked) {
        setNotice(trackLabel(page.objectTracks.length, objectIndex) + ' 已锁定');
        return;
      }
      onCommand({
        type: 'layer.patch',
        pageId: page.id,
        layerId: layer.id,
        patch: {
          appearAt: clamp(roundMilliseconds(layer.appearAt + delta), 0, PAGE_TIME_LIMIT),
        },
      });
    } else if (selection?.kind === 'audio') {
      const clip = page.audioClips.find((item) => item.id === selection.id);
      if (!clip) return;
      const audioIndex = page.audioTracks.findIndex((track) => track.id === clip.trackId);
      if (page.audioTracks[audioIndex]?.locked) {
        setNotice(audioTrackLabel(audioIndex) + ' 已锁定');
        return;
      }
      onCommand({
        type: 'audio.patch',
        pageId: page.id,
        clipId: clip.id,
        patch: {
          startAt: clamp(roundMilliseconds(clip.startAt + delta), 0, PAGE_TIME_LIMIT),
        },
      });
    }
  }

  function onTimelineKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (isTyping(event.target)) return;
    // The native track dialog and the marker editor own the keyboard while
    // they are open; the mode-level transport must not answer underneath.
    if (hasWorkbenchModal(event.currentTarget.ownerDocument)) return;
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    const step = event.shiftKey ? 1 : 0.1;
    runShortcutSteps(event, [
      {
        id: 'timeline.copy',
        run: () => {
          const payload = captureClipboard(page, project.id, expandGroups(selectedRefs));
          if (!payload) return false;
          setClipboard(payload);
          return true;
        },
      },
      {
        id: 'timeline.cut',
        run: () => {
          if (!selectedRefs.length) return false;
          deleteSelection(expandGroups(selectedRefs), true);
          return true;
        },
      },
      {
        id: 'timeline.paste',
        run: () => {
          pasteAt(time);
          return true;
        },
      },
      {
        id: 'timeline.marker',
        run: () => {
          onCommand({ type: 'marker.add', pageId: page.id, at: time });
          return true;
        },
      },
      {
        id: 'timeline.nudge',
        run: () => {
          nudgeSelection(direction * step);
          return true;
        },
      },
      {
        id: 'timeline.step',
        run: () => {
          seek(time + direction * step);
          return true;
        },
      },
      {
        id: 'timeline.home',
        run: () => {
          seek(0);
          return true;
        },
      },
      {
        id: 'timeline.end',
        run: () => {
          seek(duration);
          return true;
        },
      },
      {
        id: 'timeline.splitAudio',
        run: () => {
          if (!splitReady || !splitTarget) return false;
          splitAudioClipAt(splitTarget);
          return true;
        },
      },
      {
        id: 'timeline.delete',
        run: () => {
          deleteSelection();
          return true;
        },
      },
    ]);
  }

  function beginDivider(event: ReactPointerEvent<HTMLDivElement>) {
    const inputWindow = event.currentTarget.ownerDocument.defaultView ?? window;
    if (event.button !== 0) return;
    event.preventDefault();
    const host = mainRef.current;
    const startY = event.clientY;
    const original = split;
    const available = host
      ? Math.max(120, host.clientHeight - RANGE_BAR_HEIGHT - RULER_HEIGHT - DIVIDER_HEIGHT)
      : 240;
    const move = (moveEvent: PointerEvent) => {
      setSplit(clamp(original + (moveEvent.clientY - startY) / available, 0.18, 0.82));
    };
    const end = () => {
      inputWindow.removeEventListener('pointermove', move);
      inputWindow.removeEventListener('pointerup', end);
      inputWindow.removeEventListener('pointercancel', end);
    };
    inputWindow.addEventListener('pointermove', move);
    inputWindow.addEventListener('pointerup', end);
    inputWindow.addEventListener('pointercancel', end);
  }

  function trackAtPointer(kind: TrackFamily, clientY: number): string | null {
    const group = kind === 'object' ? objectGroupRef.current : audioGroupRef.current;
    if (!group) return null;
    const rect = group.querySelector('.timeline-rows')?.getBoundingClientRect();
    if (!rect) return null;
    const rowHeight = kind === 'object' ? objectRowHeight : audioRowHeight;
    // The audio scroller leads with the global BGM/ambience rows; they are not
    // local tracks, so a pointer hovering them must never resolve to one.
    const globalRows = kind === 'audio' ? audioRowCount - page.audioTracks.length : 0;
    const index = Math.floor((clientY - rect.top) / rowHeight) - globalRows;
    const tracks = kind === 'object' ? page.objectTracks : page.audioTracks;
    if (index < 0) return null;
    return tracks[index]?.id ?? null;
  }

  function updateGesture(event: PointerEvent, gesture: Gesture) {
    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;
    if (!gesture.moved && Math.hypot(dx, dy) > 3) gesture.moved = true;
    const hoveredTrackId =
      gesture.mode === 'move' && !gesture.lockTrack
        ? trackAtPointer(gesture.kind === 'layer' ? 'object' : 'audio', event.clientY)
        : null;
    const computed = computeClipGesturePreview({
      page,
      duration,
      time,
      snapEnabled,
      cssPx,
      gesture,
      clientX: event.clientX,
      hoveredTrackId,
    });
    if (!computed) return;
    setSnapGuide(computed.guide);
    gesture.preview = computed.preview;
    setDraft(computed.preview);
  }

  function commitGesture(gesture: Gesture) {
    const preview = gesture.preview;
    const refs = gesture.refs;
    if (gesture.mode === 'move' && refs.length > 1) {
      const locked = refs.find((ref) => clipLocked(page, ref));
      if (locked) {
        const lockedLayer =
          locked.kind === 'layer' ? page.layers.find((item) => item.id === locked.id) : undefined;
        setNotice(
          lockedLayer?.locked
            ? '所选内容包含锁定图层（' + lockedLayer.name + '），无法整体移动'
            : '所选内容包含锁定轨道（' + trackLabelOf(locked) + '），无法整体移动',
        );
        return;
      }
      const sourceTracks = gesture.kind === 'layer' ? page.objectTracks : page.audioTracks;
      const sourceIndex = sourceTracks.findIndex((track) => track.id === gesture.originalTrackId);
      const destinationIndex = sourceTracks.findIndex((track) => track.id === preview.trackId);
      const trackDelta =
        sourceIndex >= 0 && destinationIndex >= 0 ? destinationIndex - sourceIndex : 0;
      // The dragged clip's preview delta applies to every member, clamped once so
      // no member is shifted on its own (which the model rejects as GROUP_MOVE).
      const shift = groupDelta(refs, preview.start - gesture.originalStart);
      if (shift === 0 && trackDelta === 0) return;
      const moves = [];
      for (const ref of refs) {
        const clip = findClip(page, ref);
        if (!clip) continue;
        const originalTrackId =
          ref.kind === 'layer' ? (clip as Layer).trackId : (clip as AudioClip).trackId;
        let nextTrack = originalTrackId;
        if (ref.kind === gesture.kind && trackDelta !== 0) {
          const family = ref.kind === 'layer' ? page.objectTracks : page.audioTracks;
          const index = family.findIndex((track) => track.id === originalTrackId);
          const shifted = family[index + trackDelta];
          if (!shifted) {
            setNotice('轨道空间不足，无法整体换轨');
            return;
          }
          nextTrack = shifted.id;
        }
        const start = ref.kind === 'layer' ? (clip as Layer).appearAt : (clip as AudioClip).startAt;
        moves.push({
          clip: ref,
          start: roundMilliseconds(start + shift),
          ...(nextTrack !== originalTrackId ? { trackId: nextTrack } : {}),
        });
      }
      onCommand({ type: 'clips.move', pageId: page.id, moves });
      return;
    }
    const start = clamp(roundTime(preview.start, 0.001), 0, PAGE_TIME_LIMIT);
    const minimum = gesture.kind === 'audio' ? MIN_AUDIO_SPLIT_SECONDS : MIN_CLIP_SECONDS;
    const end = clamp(roundTime(preview.end, 0.001), start + minimum, PAGE_TIME_LIMIT);
    if (gesture.kind === 'layer') {
      const patch: LayerPatch = { appearAt: start, trackId: preview.trackId };
      const openEndedMove = gesture.mode === 'move' && gesture.openEnded;
      if (!openEndedMove) patch.duration = Math.max(MIN_CLIP_SECONDS, end - start);
      const sameTrack = preview.trackId === gesture.originalTrackId;
      const sameStart = Math.abs(start - gesture.originalStart) < 0.001;
      const sameLength =
        openEndedMove ||
        Math.abs(end - start - (gesture.originalEnd - gesture.originalStart)) < 0.001;
      if (sameTrack && sameStart && sameLength) return;
      onCommand({ type: 'layer.patch', pageId: page.id, layerId: gesture.id, patch });
      return;
    }
    const patch: Partial<AudioClip> = {
      trackId: preview.trackId,
      startAt: start,
    };
    if (gesture.mode !== 'move') {
      patch.duration = Math.max(MIN_AUDIO_SPLIT_SECONDS, end - start);
      patch.offset = Math.max(0, roundTime(preview.offset ?? gesture.offset, 0.001));
    }
    const sameTrack = preview.trackId === gesture.originalTrackId;
    const sameStart = Math.abs(start - gesture.originalStart) < 0.001;
    const sameLength =
      Math.abs(end - start - (gesture.originalEnd - gesture.originalStart)) < 0.001;
    const sameOffset = Math.abs((patch.offset ?? gesture.offset) - gesture.offset) < 0.001;
    if (sameTrack && sameStart && sameLength && sameOffset) return;
    onCommand({ type: 'audio.patch', pageId: page.id, clipId: gesture.id, patch });
  }

  function beginGesture(
    event: ReactPointerEvent<HTMLElement>,
    kind: 'layer' | 'audio',
    id: string,
    mode: GestureMode,
    additive = false,
    refsOverride?: ClipRef[],
  ) {
    const inputWindow = event.currentTarget.ownerDocument.defaultView ?? window;
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    playback.pause();
    function locked(message: string) {
      const el = event.currentTarget;
      held.current = true;
      el.setPointerCapture(event.pointerId);
      const release = () => {
        held.current = false;
        showNotice(null);
        el.removeEventListener('lostpointercapture', release);
        inputWindow.removeEventListener('blur', release);
      };
      el.addEventListener('lostpointercapture', release);
      inputWindow.addEventListener('blur', release);
      setNotice(message);
    }
    if (kind === 'layer') {
      const layer = page.layers.find((item) => item.id === id);
      if (!layer) return;
      if (layer.locked) {
        locked('图层「' + layer.name + '」已锁定，先解锁再移动或裁剪');
        return;
      }
      const track = page.objectTracks.find((item) => item.id === layer.trackId);
      if (track?.locked) {
        const index = page.objectTracks.findIndex((item) => item.id === layer.trackId);
        locked(trackLabel(page.objectTracks.length, index) + ' 已锁定，先解锁再移动或裁剪');
        return;
      }
      // Shift toggles the clip in the selection; a plain press on an already
      // selected clip keeps the whole set so the drag moves all of it. A tool
      // may pass the set it already selected to avoid recomputing it here.
      let refs = refsOverride ?? expandGroups(selectedRefs);
      if (!refsOverride) {
        if (additive || !refs.some((ref) => ref.kind === kind && ref.id === id))
          refs = selectRef({ kind, id }, additive);
        else {
          setSelection({ kind: 'layer', id: layer.id });
          onSelectTrack(layer.trackId);
          reportLayer(layer.id);
        }
      }
      const originalEnd = layerClipEnd(page, layer, duration);
      if (!refs.some((ref) => ref.kind === kind && ref.id === id)) return;
      const gesture: Gesture = {
        refs,
        kind,
        id,
        mode,
        startX: event.clientX,
        startY: event.clientY,
        pps: cssPx,
        originalStart: layer.appearAt,
        originalEnd,
        originalTrackId: layer.trackId,
        offset: 0,
        loop: false,
        assetDuration: 0,
        openEnded: layer.duration === null,
        moved: false,
        ...(refsOverride
          ? {
              movingRefs: refs,
              lockTrack: true,
              shiftLimit: groupShiftLimits(page, refs, duration),
            }
          : {}),
        preview: {
          kind,
          id,
          trackId: layer.trackId,
          start: layer.appearAt,
          end: originalEnd,
        },
      };
      followClip(gesture);
      return;
    }
    const clip = page.audioClips.find((item) => item.id === id);
    if (!clip) return;
    const audioTrack = page.audioTracks.find((item) => item.id === clip.trackId);
    if (audioTrack?.locked) {
      const index = page.audioTracks.findIndex((item) => item.id === clip.trackId);
      locked(audioTrackLabel(index) + ' 已锁定，先解锁再移动或裁剪');
      return;
    }
    let refs = refsOverride ?? expandGroups(selectedRefs);
    if (!refsOverride) {
      if (additive || !refs.some((ref) => ref.kind === kind && ref.id === id))
        refs = selectRef({ kind, id }, additive);
      else {
        setSelection({ kind: 'audio', id: clip.id });
        onSelectTrack(clip.trackId);
        reportLayer('');
      }
    }
    const asset = project.assets.find((item) => item.id === clip.assetId);
    if (!refs.some((ref) => ref.kind === kind && ref.id === id)) return;
    const gesture: Gesture = {
      refs,
      kind,
      id,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      pps: cssPx,
      originalStart: clip.startAt,
      originalEnd: clip.startAt + clip.duration,
      originalTrackId: clip.trackId,
      offset: clip.offset,
      loop: clip.loop,
      assetDuration: asset?.duration ?? 0,
      openEnded: false,
      moved: false,
      ...(refsOverride
        ? {
            movingRefs: refs,
            lockTrack: true,
            shiftLimit: groupShiftLimits(page, refs, duration),
          }
        : {}),
      preview: {
        kind,
        id,
        trackId: clip.trackId,
        start: clip.startAt,
        end: clip.startAt + clip.duration,
        offset: clip.offset,
      },
    };
    followClip(gesture);

    function followClip(activeGesture: Gesture) {
      gestureRef.current = activeGesture;
      setDraft(activeGesture.preview);
      let last: PointerEvent | null = null;
      let frame = 0;
      let previous = 0;
      let start = view.start;
      const rect = rightRef.current!.getBoundingClientRect();
      const originalX = activeGesture.startX;
      function tick(now: number) {
        if (!last) return;
        const direction =
          last.clientX >= rect.right - 16 ? 1 : last.clientX <= rect.left + 12 ? -1 : 0;
        start = clamp(
          start + (direction * span * Math.min(now - previous, 80)) / 1500,
          0,
          PAGE_TIME_LIMIT - span,
        );
        previous = now;
        setView({ start, end: start + span });
        activeGesture.startX = originalX - (start - view.start) * activeGesture.pps;
        updateGesture(last, activeGesture);
        frame = direction ? inputWindow.requestAnimationFrame(tick) : 0;
      }
      function move(e: PointerEvent) {
        if (e.pointerId !== event.pointerId) return;
        last = e;
        updateGesture(e, activeGesture);
        if (
          !frame &&
          activeGesture.moved &&
          (e.clientX >= rect.right - 16 || e.clientX <= rect.left + 12)
        ) {
          previous = inputWindow.performance.now();
          frame = inputWindow.requestAnimationFrame(tick);
        }
      }
      function cleanup() {
        inputWindow.cancelAnimationFrame(frame);
        inputWindow.removeEventListener('pointermove', move);
        inputWindow.removeEventListener('pointerup', end);
        inputWindow.removeEventListener('pointercancel', end);
        inputWindow.removeEventListener('blur', end);
        gestureRef.current = null;
        setDraft(null);
        setSnapGuide(null);
        if (activeGesture.lockTrack) cancelToolGesture.current = null;
      }
      function end(e: Event) {
        if ('pointerId' in e && e.pointerId !== event.pointerId) return;
        const commit = activeGesture.moved && e.type === 'pointerup';
        cleanup();
        if (commit) commitGesture(activeGesture);
      }
      // A track-select drag is tool state: switching mode/page/window cancels it
      // without writing, while the legacy select drag keeps its old contract.
      if (activeGesture.lockTrack) cancelToolGesture.current = cleanup;
      inputWindow.addEventListener('pointermove', move);
      inputWindow.addEventListener('pointerup', end);
      inputWindow.addEventListener('pointercancel', end);
      inputWindow.addEventListener('blur', end);
    }
  }

  function dragTypes(event: ReactDragEvent<HTMLDivElement>) {
    return new Set(Array.from(event.dataTransfer.types));
  }

  function allowAudioDrop(event: ReactDragEvent<HTMLDivElement>, trackId: string) {
    const types = dragTypes(event);
    const single = types.has(ASSET_MIME) || types.has('text/plain');
    const typedAudio = types.has(AUDIO_MIME);
    const typedImage = types.has(IMAGE_MIME);
    if (!single && !typedAudio) return;
    // A typed image never belongs on an audio track; let the browser show no-drop.
    if (typedImage && !typedAudio) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
    setDropTrack(trackId);
  }

  function dropAudio(event: ReactDragEvent<HTMLDivElement>, trackId: string) {
    event.preventDefault();
    event.stopPropagation();
    setDropTrack(null);
    const asset = project.assets.find((item) => item.id === dragAssetId(event.dataTransfer));
    if (!asset || asset.kind !== 'audio') {
      setNotice(
        asset?.kind === 'image' ? '图片素材只能拖到画布或对象轨' : '只能把音频素材拖到音频轨',
      );
      return;
    }
    if (missing.includes(asset.id)) {
      setNotice('素材文件缺失，无法放入时间线');
      return;
    }
    const target = page.audioTracks.find((track) => track.id === trackId);
    if (target?.locked) {
      setNotice('音频轨已锁定，先解锁再插入');
      return;
    }
    const rect = rightRef.current?.getBoundingClientRect();
    const at = rect
      ? clamp(view.start + (event.clientX - rect.left) / cssPx, 0, PAGE_TIME_LIMIT)
      : time;
    onCommand({
      type: 'audio.add',
      pageId: page.id,
      assetId: asset.id,
      at: roundTime(at, 0.001),
      trackId,
    });
    setNotice('已放入「' + asset.name + '」');
  }

  /** Image assets drop onto an object-track row at the pointer time. */
  function allowObjectDrop(event: ReactDragEvent<HTMLDivElement>, trackId: string) {
    const types = dragTypes(event);
    const single = types.has(ASSET_MIME);
    const typedImage = types.has(IMAGE_MIME);
    const typedAudio = types.has(AUDIO_MIME);
    if (!single && !typedImage && !typedAudio) return;
    event.preventDefault();
    event.stopPropagation();
    if (typedAudio && !typedImage) {
      event.dataTransfer.dropEffect = 'none';
      if (notice?.text !== '只能把音频素材拖到音频轨') setNotice('只能把音频素材拖到音频轨');
      return;
    }
    event.dataTransfer.dropEffect = 'copy';
    setObjectDropTrack(trackId);
  }

  function dropObject(event: ReactDragEvent<HTMLDivElement>, trackId: string) {
    if (!isAssetDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    setObjectDropTrack(null);
    const asset = project.assets.find((item) => item.id === dragAssetId(event.dataTransfer));
    if (!asset) {
      setNotice('未找到素材，无法放入时间线');
      return;
    }
    if (asset.kind !== 'image') {
      setNotice('只能把音频素材拖到音频轨');
      return;
    }
    if (missing.includes(asset.id)) {
      setNotice('素材文件缺失，无法放入时间线');
      return;
    }
    const target = page.objectTracks.find((track) => track.id === trackId);
    if (target?.locked) {
      setNotice('对象轨已锁定，先解锁再插入');
      return;
    }
    const rect = rightRef.current?.getBoundingClientRect();
    const at = rect
      ? clamp(view.start + (event.clientX - rect.left) / cssPx, 0, PAGE_TIME_LIMIT)
      : time;
    if (
      findFreeObjectTrack(page, roundTime(at, 0.001), DEFAULT_CLIP_SECONDS, trackId)?.id !== trackId
    ) {
      setNotice('此时段已有对象，请选择空闲时段或其他对象轨');
      return;
    }
    onCommand({
      type: 'layer.add',
      pageId: page.id,
      kind: 'image',
      assetId: asset.id,
      at: roundTime(at, 0.001),
      trackId,
    });
    setNotice('已放入「' + asset.name + '」');
  }

  function openMenu(event: ReactMouseEvent<HTMLElement>) {
    const target = event.target as HTMLElement;
    const markerId = target.closest<HTMLElement>('[data-marker-id]')?.dataset.markerId;
    if (markerId) {
      event.preventDefault();
      const doc = event.currentTarget.ownerDocument;
      setMenu({
        doc,
        x: event.clientX,
        y: event.clientY,
        actions: [
          {
            label: '删除标记',
            run: () => onCommand({ type: 'marker.delete', pageId: page.id, markerId }),
          },
        ],
      });
      return;
    }
    const region = target.closest('.timeline-group, .timeline-heads');
    if (!region) return;
    event.preventDefault();
    const group: TrackFamily = region.classList.contains('object') ? 'object' : 'audio';
    const tracks = group === 'object' ? page.objectTracks : page.audioTracks;
    const trackId = target.closest<HTMLElement>('[data-track-id]')?.dataset.trackId;
    const track = tracks.find((item) => item.id === trackId);
    const audioId = target.closest<HTMLElement>('[data-clip-id]')?.dataset.clipId;
    const layerId = target.closest<HTMLElement>('[data-layer-id]')?.dataset.layerId;
    const clicked: ClipRef | null = layerId
      ? { kind: 'layer', id: layerId }
      : audioId
        ? { kind: 'audio', id: audioId }
        : null;
    let refs: ClipRef[] = [];
    if (clicked) {
      const current = selectedRefs.some((ref) => clipRefKey(ref) === clipRefKey(clicked))
        ? selectedRefs
        : [clicked];
      refs = expandGroups(current);
      if (!selectedRefs.some((ref) => clipRefKey(ref) === clipRefKey(clicked))) selectRef(clicked);
    }
    const actions: MenuAction[] = [];
    const canPaste = Boolean(
      clipboard?.entries.length &&
      clipboard.pageId === page.id &&
      clipboard.projectId === project.id,
    );
    if (clicked && refs.length) {
      const lock = refs.some((ref) => clipLocked(page, ref));
      const layerLockedInSelection = refs.some(
        (ref) =>
          ref.kind === 'layer' && Boolean(page.layers.find((item) => item.id === ref.id)?.locked),
      );
      const selectedGroupIds = new Set(
        refs.map((ref) => clipGroupId(page, ref)).filter((id): id is string => Boolean(id)),
      );
      const groupHasLayerLock =
        layerLockedInSelection ||
        page.layers.some((item) =>
          Boolean(item.groupId && selectedGroupIds.has(item.groupId) && item.locked),
        );
      const grouped = selectedGroupIds.size > 0;
      const enabled = refs.some((ref) => findClip(page, ref)?.enabled === false);
      actions.push({
        label: '剪切',
        disabled: lock,
        run: () => deleteSelection(refs, true),
      });
      actions.push({
        label: '复制',
        run: () => {
          const next = captureClipboard(page, project.id, refs);
          if (next) setClipboard(next);
        },
      });
      actions.push({
        label: '删除',
        disabled: lock,
        run: () => {
          onCommand({ type: 'clips.delete', pageId: page.id, clips: refs });
          setSelectedRefs([]);
          setSelection(null);
          reportLayer('');
        },
      });
      actions.push({
        label: enabled ? '启用' : '停用',
        disabled: layerLockedInSelection,
        run: () => onCommand({ type: 'clips.setEnabled', pageId: page.id, clips: refs, enabled }),
      });
      if (refs.length >= 2 && !grouped)
        actions.push({
          label: '编组',
          disabled: layerLockedInSelection,
          run: () => onCommand({ type: 'clips.group', pageId: page.id, clips: refs }),
        });
      if (grouped)
        actions.push({
          label: '取消编组',
          disabled: groupHasLayerLock,
          run: () => onCommand({ type: 'clips.ungroup', pageId: page.id, clips: refs }),
        });
      const singleLayer =
        refs.length === 1 && refs[0].kind === 'layer'
          ? page.layers.find((item) => item.id === refs[0].id)
          : undefined;
      if (singleLayer && onOpenEffects)
        actions.push({
          label: '在效果控件中编辑',
          run: () => {
            selectLayerClip(singleLayer);
            onOpenEffects();
          },
        });
      const audio =
        refs.length === 1 && refs[0].kind === 'audio'
          ? page.audioClips.find((item) => item.id === refs[0].id)
          : undefined;
      if (audio && onOpenEffects)
        actions.push({
          label: '在效果控件中编辑',
          run: () => {
            selectAudioClip(audio);
            onOpenEffects();
          },
        });
      if (audio)
        actions.push({
          label: '在播放头处剪开',
          disabled:
            !canSplitAudioClip(audio, time) ||
            Boolean(page.audioTracks.find((track) => track.id === audio.trackId)?.locked),
          run: () => splitAudioClipAt(audio),
        });
      if (audio)
        actions.push({
          label: audio.loop ? '关闭片段循环' : '循环播放片段',
          run: () =>
            onCommand({
              type: 'audio.patch',
              pageId: page.id,
              clipId: audio.id,
              patch: { loop: !audio.loop },
            }),
        });
    } else {
      actions.push({
        label: group === 'object' ? '添加对象轨' : '添加音频轨',
        run: () => addTrack(group),
      });
      if (track) {
        if (target.closest('.timeline-head-row')) {
          actions.push({ label: '重命名轨道', run: () => setRenaming(track.id) });
          const index = tracks.findIndex((item) => item.id === track.id);
          for (const step of [-1, 1])
            actions.push({
              label: step < 0 ? '上移一层' : '下移一层',
              disabled: track.locked || index + step < 0 || index + step >= tracks.length,
              run: () => reorderTrack(group, track.id, index + step),
            });
        }
        actions.push({
          label: track.locked ? '解锁轨道' : '锁定轨道',
          run: () => patchTrack(group, track.id, { locked: !track.locked }),
        });
        actions.push({
          label: '删除轨道',
          disabled: !canDeleteTimelineTrack(page, group, track.id),
          run: () => {
            const clips = group === 'object' ? page.layers : page.audioClips;
            const count = clips.filter((clip) => clip.trackId === track.id).length;
            if (count) {
              const index = tracks.findIndex((item) => item.id === track.id);
              setPendingDelete({
                pageId: page.id,
                group,
                trackId: track.id,
                count,
                label:
                  group === 'object' ? trackLabel(tracks.length, index) : audioTrackLabel(index),
              });
              return;
            }
            onCommand({ type: 'track.delete', pageId: page.id, group, trackId: track.id });
          },
        });
      }
      if (canPaste) actions.push({ label: '粘贴', run: () => pasteAt(time) });
    }
    const doc = event.currentTarget.ownerDocument;
    setMenu({
      doc,
      x: Math.max(0, Math.min(event.clientX, doc.documentElement.clientWidth - 156)),
      y: Math.max(
        0,
        Math.min(event.clientY, doc.documentElement.clientHeight - 12 - actions.length * 32),
      ),
      actions,
    });
  }

  return (
    <section
      ref={rootRef}
      className={'page-timeline' + (playing ? ' previewing' : '')}
      aria-label="时间线"
      data-testid="page-timeline"
      data-active-tool={activeTool}
      onPointerDownCapture={(event) => {
        pointerAnchor.current = { x: event.clientX, y: event.clientY };
      }}
      onDropCapture={(event) => {
        pointerAnchor.current = { x: event.clientX, y: event.clientY };
      }}
      onKeyDownCapture={() => {
        pointerAnchor.current = null;
      }}
      onKeyDown={onTimelineKeyDown}
      onContextMenu={openMenu}
    >
      {notice && <FloatingNotice message={notice} />}

      <div className="timeline-workarea">
        <div className="timeline-main" ref={mainRef}>
          <div className="timeline-left">
            <div className="timeline-left-tools">
              <div className="timeline-clock-row">
                <input
                  aria-label="当前时间"
                  data-testid="timeline-timecode"
                  title="单击输入精确时间，横拖浏览"
                  value={clockDraft}
                  onChange={(event) => setClockDraft(event.currentTarget.value)}
                  onPointerDown={beginClockScrub}
                  onFocus={(event) => event.currentTarget.select()}
                  onBlur={() => setClockDraft(formatTimecode(time))}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      const parsed = parseTimecode(clockDraft);
                      if (parsed !== null) seek(parsed);
                      else setClockDraft(formatTimecode(time));
                      event.currentTarget.blur();
                    } else if (event.key === 'Escape') {
                      setClockDraft(formatTimecode(time));
                      event.currentTarget.blur();
                    }
                  }}
                />
              </div>
              <div className="timeline-tools" role="toolbar" aria-label="时间线工具">
                <button
                  type="button"
                  className="timeline-play"
                  aria-label={playing ? '暂停' : '播放'}
                  aria-pressed={playing}
                  {...hints.button('page.play', playing ? '暂停' : '播放')}
                  data-testid="timeline-play"
                  onClick={togglePlay}
                >
                  <span aria-hidden="true">{playing ? '❚❚' : '▶'}</span>
                </button>
                <button
                  type="button"
                  aria-label="适应整页"
                  title="适应整页"
                  data-testid="timeline-fit"
                  onClick={fitTimeline}
                >
                  <span aria-hidden="true">⤢</span>
                </button>
                <button
                  type="button"
                  aria-label={snapEnabled ? '关闭吸附' : '开启吸附'}
                  aria-pressed={snapEnabled}
                  onClick={() => setSnapEnabled((value) => !value)}
                  title="吸附"
                >
                  <span aria-hidden="true">⌖</span>
                </button>
                <button
                  type="button"
                  aria-label="添加页面标记"
                  {...hints.button('timeline.marker', '标记')}
                  data-testid="timeline-add-marker"
                  onClick={() => onCommand({ type: 'marker.add', pageId: page.id, at: time })}
                >
                  <span aria-hidden="true">◆</span>
                </button>
                <button
                  type="button"
                  aria-label="在播放头处剪开音频"
                  title={
                    splitReady
                      ? '在播放头处剪开选中的音频片段（距两端至少 0.05 秒）'
                      : '选中一个音频片段，并让播放头位于片段内部'
                  }
                  data-testid="timeline-split-audio"
                  disabled={!splitReady}
                  onClick={() => splitTarget && splitAudioClipAt(splitTarget)}
                >
                  <span aria-hidden="true">✂</span>
                </button>
                <button
                  type="button"
                  aria-label="时间线显示设置"
                  aria-expanded={Boolean(settingsMenu)}
                  data-testid="timeline-settings"
                  title="时间线显示设置"
                  onClick={(event) => {
                    if (settingsMenu) {
                      setSettingsMenu(null);
                      return;
                    }
                    const rect = event.currentTarget.getBoundingClientRect();
                    setSettingsMenu({
                      doc: event.currentTarget.ownerDocument,
                      left: rect.left,
                      top: rect.bottom + 2,
                    });
                  }}
                >
                  <span aria-hidden="true">⚙</span>
                </button>
                <TimelineWindowControls />
              </div>
            </div>
            <TimelineTrackHeads
              project={project}
              page={page}
              onCommand={onCommand}
              globalAudioPreview={globalAudioPreview}
              onToggleGlobalAudioPreview={toggleChannelPreview}
              globalAudioExpanded={globalAudioExpanded}
              onToggleGlobalAudioExpanded={() => setGlobalAudioExpanded((value) => !value)}
              onGainPreview={playback.setTrackGainPreview}
              onFocusAudioCue={focusAudioCue}
              split={split}
              objectRowHeight={objectRowHeight}
              audioRowHeight={audioRowHeight}
              objectBottomOffset={objectBottomOffset}
              audioScroll={audioScroll}
              activeTrackId={activeTrackId}
              renaming={renaming}
              insertLine={insertLine}
              skipHeadClick={skipHeadClick}
              setRenaming={setRenaming}
              setInsertLine={setInsertLine}
              selectTrack={selectTrack}
              patchTrack={patchTrack}
              reorderTrack={reorderTrack}
            />
          </div>

          <div className="timeline-right" ref={rightRef}>
            <TimelineRuler
              page={page}
              duration={duration}
              time={time}
              view={view}
              editingEnd={editingEnd}
              span={span}
              cssPx={cssPx}
              tickStep={tickStep}
              ticks={ticks}
              minorTicks={minorTicks}
              withinView={withinView}
              currentX={currentX}
              rangeRef={rangeRef}
              setView={setView}
              setRangeExtent={setRangeExtent}
              setPlaying={(next) => {
                if (!next) playback.pause();
                else if (!playback.playing) playback.togglePlay();
              }}
              onTime={onTime}
            />

            <div className="timeline-markers" aria-label="页面标记">
              {showMarkers &&
                page.markers.map((marker) => (
                  <button
                    key={marker.id}
                    type="button"
                    className="timeline-page-marker"
                    data-marker-id={marker.id}
                    style={
                      {
                        left: (marker.at - view.start) * cssPx,
                        '--marker-color': marker.color,
                      } as CSSProperties
                    }
                    aria-label={'页面标记 ' + marker.label + ' ' + formatSeconds(marker.at)}
                    title={marker.label + ' · ' + formatSeconds(marker.at)}
                    onClick={() => seek(marker.at)}
                    onDoubleClick={() => setEditingMarker({ ...marker })}
                  />
                ))}
            </div>
            {snapGuide !== null && (
              <span
                className="timeline-snap-guide"
                style={{ left: (snapGuide - view.start) * cssPx }}
                aria-hidden="true"
              />
            )}
            {razorHover && (
              <span
                className="timeline-razor-guide"
                data-testid="timeline-razor-guide"
                data-razor-at={razorHover.at.toFixed(3)}
                style={{ left: (razorHover.at - view.start) * cssPx }}
                aria-hidden="true"
              >
                <span className="timeline-razor-time" style={{ top: razorHover.y }}>
                  {formatTimecode(razorHover.at)}
                </span>
              </span>
            )}
            <div
              className="timeline-group object"
              data-testid="timeline-object-group"
              ref={objectGroupRef}
              style={{ flexGrow: split, flexBasis: 0 }}
              onWheel={(event) => {
                setObjectScroll((value) => clampScroll('object', value - event.deltaY));
              }}
            >
              <div
                className="timeline-rows"
                style={{
                  top: 'auto',
                  bottom: -objectBottomOffset,
                }}
              >
                {page.objectTracks.map((track) => (
                  <div
                    className={
                      'timeline-row' +
                      (track.locked ? ' locked' : '') +
                      (objectDropTrack === track.id ? ' drop-target' : '')
                    }
                    style={{ height: objectRowHeight }}
                    key={track.id}
                    data-testid="timeline-object-track"
                    data-track-id={track.id}
                    onPointerDown={(event) => beginForwardLaneSelect(event, 'object', track.id)}
                    onDragOver={(event) => allowObjectDrop(event, track.id)}
                    onDragLeave={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                        setObjectDropTrack(null);
                    }}
                    onDrop={(event) => dropObject(event, track.id)}
                  >
                    {layersOnTrack(page, track.id).map((layer) => {
                      const active =
                        draft?.kind === 'layer' && draft.id === layer.id ? draft : null;
                      const start = active ? active.start : layer.appearAt;
                      const baseEnd = active ? active.end : layerClipEnd(page, layer, duration);
                      const baseAnimationLayer = active
                        ? {
                            ...layer,
                            appearAt: start,
                            duration:
                              layer.duration === null ? null : Math.max(0.05, baseEnd - start),
                          }
                        : layer;
                      const animationLayer =
                        animationDraft?.layerId === layer.id
                          ? layerWithAnimationDuration(
                              baseAnimationLayer,
                              animationDraft.phase,
                              animationDraft.duration,
                            )
                          : baseAnimationLayer;
                      const draftedPage =
                        animationDraft?.layerId === layer.id && layer.duration === null
                          ? {
                              ...page,
                              layers: page.layers.map((item) =>
                                item.id === layer.id ? animationLayer : item,
                              ),
                            }
                          : null;
                      const effectivePageDuration = draftedPage
                        ? pagePlaybackDuration(project, draftedPage)
                        : pageDuration;
                      const end = draftedPage
                        ? layerClipEnd(
                            draftedPage,
                            animationLayer,
                            timelineExtent(project, draftedPage),
                          )
                        : baseEnd;
                      const left = (start - view.start) * cssPx;
                      const clipWidth = Math.max(12, (end - start) * cssPx);
                      const selected = selectedRefs.some(
                        (ref) => ref.kind === 'layer' && ref.id === layer.id,
                      );
                      const keyframeTimes = listLayerKeyframeTimes(layer);
                      const animationMarks = layerAnimationSegments({
                        layer: animationLayer,
                        pageDuration: effectivePageDuration,
                        clipStart: start,
                        clipWidth,
                        pxPerSecond: cssPx,
                      });
                      const animationLocked = clipLocked(page, { kind: 'layer', id: layer.id });
                      return (
                        <Fragment key={layer.id}>
                          <div
                            role="button"
                            tabIndex={0}
                            className={
                              'timeline-clip object-clip' +
                              (selected ? ' selected' : '') +
                              (track.visible ? '' : ' muted') +
                              (layer.enabled === false ? ' disabled' : '') +
                              (animationLocked ? ' locked' : '')
                            }
                            data-testid="timeline-object-clip"
                            data-layer-id={layer.id}
                            aria-label={
                              '图层 ' +
                              layer.name +
                              '，从 ' +
                              formatSeconds(start) +
                              ' 到 ' +
                              formatSeconds(end)
                            }
                            style={{ left, width: clipWidth }}
                            onPointerDown={(event) =>
                              onClipPointerDown(event, 'layer', layer.id, 'move', event.shiftKey)
                            }
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') {
                                event.preventDefault();
                                selectLayerClip(layer);
                              }
                            }}
                          >
                            <span
                              className="timeline-clip-handle start"
                              aria-hidden="true"
                              onPointerDown={(event) =>
                                onClipPointerDown(event, 'layer', layer.id, 'trim-start')
                              }
                            />
                            <span
                              className="timeline-clip-handle end"
                              aria-hidden="true"
                              onPointerDown={(event) =>
                                onClipPointerDown(event, 'layer', layer.id, 'trim-end')
                              }
                            />
                            {animationMarks.enter && (
                              <span
                                className="timeline-object-animation enter"
                                data-testid="timeline-object-animation-enter"
                                data-phase="enter"
                                data-duration={animationMarks.enter.window.duration.toFixed(3)}
                                data-start={animationMarks.enter.window.start.toFixed(3)}
                                data-end={animationMarks.enter.window.end.toFixed(3)}
                                style={{
                                  left: animationMarks.enter.left,
                                  width: animationMarks.enter.width,
                                }}
                                aria-hidden="true"
                              />
                            )}
                            {animationMarks.exit && (
                              <span
                                className="timeline-object-animation exit"
                                data-testid="timeline-object-animation-exit"
                                data-phase="exit"
                                data-duration={animationMarks.exit.window.duration.toFixed(3)}
                                data-start={animationMarks.exit.window.start.toFixed(3)}
                                data-end={animationMarks.exit.window.end.toFixed(3)}
                                style={{
                                  left: animationMarks.exit.left,
                                  width: animationMarks.exit.width,
                                }}
                                aria-hidden="true"
                              />
                            )}
                            {animationMarks.enter && (
                              <span
                                data-testid="timeline-object-animation-enter-handle"
                                role="slider"
                                tabIndex={0}
                                className="timeline-object-animation-handle enter"
                                data-animation-handle="enter"
                                aria-label={
                                  '进场动画时长 ' +
                                  animationMarks.enter.window.duration.toFixed(2) +
                                  ' 秒'
                                }
                                aria-valuemin={LAYER_ANIMATION_MIN_DURATION}
                                aria-valuemax={Number(animationMarks.enter.max.toFixed(3))}
                                aria-valuenow={Number(
                                  animationMarks.enter.window.duration.toFixed(3),
                                )}
                                aria-valuetext={
                                  animationMarks.enter.window.duration.toFixed(2) + ' 秒'
                                }
                                title="拖动调整进场动画时长"
                                aria-disabled={animationLocked || undefined}
                                style={{ left: animationMarks.enter.handleLeft }}
                                onPointerDown={(event) =>
                                  beginAnimationDurationDrag(event, layer, 'enter')
                                }
                                onKeyDown={(event) => {
                                  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')
                                    return;
                                  event.preventDefault();
                                  event.stopPropagation();
                                  adjustLayerAnimation(
                                    layer,
                                    'enter',
                                    (event.shiftKey ? 0.1 : 0.05) *
                                      (event.key === 'ArrowRight' ? 1 : -1),
                                  );
                                }}
                              />
                            )}
                            {animationMarks.exit && (
                              <span
                                data-testid="timeline-object-animation-exit-handle"
                                role="slider"
                                tabIndex={0}
                                className="timeline-object-animation-handle exit"
                                data-animation-handle="exit"
                                aria-label={
                                  '出场动画时长 ' +
                                  animationMarks.exit.window.duration.toFixed(2) +
                                  ' 秒'
                                }
                                aria-valuemin={LAYER_ANIMATION_MIN_DURATION}
                                aria-valuemax={Number(animationMarks.exit.max.toFixed(3))}
                                aria-valuenow={Number(
                                  animationMarks.exit.window.duration.toFixed(3),
                                )}
                                aria-valuetext={
                                  animationMarks.exit.window.duration.toFixed(2) + ' 秒'
                                }
                                title="拖动调整出场动画时长"
                                aria-disabled={animationLocked || undefined}
                                style={{ left: animationMarks.exit.handleLeft }}
                                onPointerDown={(event) =>
                                  beginAnimationDurationDrag(event, layer, 'exit')
                                }
                                onKeyDown={(event) => {
                                  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')
                                    return;
                                  event.preventDefault();
                                  event.stopPropagation();
                                  adjustLayerAnimation(
                                    layer,
                                    'exit',
                                    -(event.shiftKey ? 0.1 : 0.05) *
                                      (event.key === 'ArrowRight' ? 1 : -1),
                                  );
                                }}
                              />
                            )}
                            {showThumbnails && layer.type === 'image' && layer.assetId && (
                              <img
                                className="timeline-clip-thumbnail"
                                src={assetURL(project, layer.assetId)}
                                alt=""
                                aria-hidden="true"
                              />
                            )}
                            {showNames && <span className="timeline-clip-label">{layer.name}</span>}
                            <span className="timeline-clip-time">
                              {formatSeconds(start)} – {formatSeconds(end)}
                            </span>
                            {layer.duration === null && (
                              <span className="timeline-clip-badge">直到页尾</span>
                            )}
                          </div>
                          {keyframeTimes.map((at) => (
                            <button
                              key={'kf-' + at}
                              type="button"
                              className="timeline-keyframe effect"
                              data-testid="timeline-keyframe"
                              data-keyframe-at={at}
                              aria-label={'效果关键帧 ' + formatSeconds(at)}
                              title={'关键帧 @ ' + formatSeconds(at) + '（双击打开效果控件）'}
                              style={{ left: (at - view.start) * cssPx }}
                              onPointerDown={(event) => event.stopPropagation()}
                              onClick={() => {
                                selectLayerClip(layer);
                                seek(at);
                              }}
                              onDoubleClick={() => {
                                selectLayerClip(layer);
                                seek(at);
                                onOpenEffects?.();
                              }}
                            />
                          ))}
                        </Fragment>
                      );
                    })}
                  </div>
                ))}
              </div>
              <VerticalRange
                label="对象轨范围"
                testId="timeline-vbar-object"
                rows={page.objectTracks.length}
                rowHeight={objectRowHeight}
                scroll={objectOverflow - objectBottomOffset}
                onScroll={(value) => setObjectScroll(objectOverflow - clampScroll('object', value))}
                onRowHeight={setObjectRowHeight}
              />
            </div>
            <div
              className="timeline-divider"
              role="separator"
              aria-orientation="horizontal"
              aria-label="对象与音频轨组高度分界"
              data-testid="timeline-divider"
              tabIndex={0}
              style={{ height: DIVIDER_HEIGHT }}
              onPointerDown={beginDivider}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                event.preventDefault();
                setSplit((value) =>
                  clamp(value + (event.key === 'ArrowDown' ? 0.02 : -0.02), 0.18, 0.82),
                );
              }}
            />
            <div
              className="timeline-group audio"
              data-testid="timeline-audio-group"
              style={{ flexGrow: 1 - split, flexBasis: 0 }}
              onWheel={(event) => {
                setAudioScroll((value) => clampScroll('audio', value + event.deltaY));
              }}
            >
              <div className="timeline-audio-lanes" ref={audioGroupRef}>
                <div className="timeline-rows" style={{ top: -audioScroll }}>
                  <TimelineGlobalAudioLanes
                    project={project}
                    page={page}
                    onFocusCue={focusAudioCue}
                    expanded={globalAudioExpanded}
                    rowHeight={audioRowHeight}
                  />
                  {page.audioTracks.map((track, trackIndex) => (
                    <div
                      className={
                        'timeline-row audio' +
                        (track.muted ? ' muted' : '') +
                        (track.locked ? ' locked' : '') +
                        (dropTrack === track.id ? ' drop-target' : '')
                      }
                      style={{ height: audioRowHeight }}
                      key={track.id}
                      data-testid="timeline-audio-track"
                      data-track-id={track.id}
                      onPointerDown={(event) => beginForwardLaneSelect(event, 'audio', track.id)}
                      onDragOver={(event) => allowAudioDrop(event, track.id)}
                      onDragLeave={(event) => {
                        if (!event.currentTarget.contains(event.relatedTarget as Node))
                          setDropTrack(null);
                      }}
                      onDrop={(event) => dropAudio(event, track.id)}
                    >
                      {page.audioClips
                        .filter((clip) => clip.trackId === track.id)
                        .map((clip) => {
                          const asset = project.assets.find((item) => item.id === clip.assetId);
                          const active =
                            draft?.kind === 'audio' && draft.id === clip.id ? draft : null;
                          const start = active ? active.start : clip.startAt;
                          const end = active ? active.end : clip.startAt + clip.duration;
                          const selected = selectedRefs.some(
                            (ref) => ref.kind === 'audio' && ref.id === clip.id,
                          );
                          const visibleDuration = Math.max(0.001, end - start);
                          const fadeIn = fadeDurationOf(clip, 'in');
                          const fadeOut = fadeDurationOf(clip, 'out');
                          const fadeInPercent = Math.min(100, (fadeIn / visibleDuration) * 100);
                          const fadeOutPercent = Math.min(100, (fadeOut / visibleDuration) * 100);
                          return (
                            <div
                              role="button"
                              tabIndex={0}
                              className={
                                'timeline-clip audio-clip' +
                                (selected ? ' selected' : '') +
                                (clip.enabled === false ? ' disabled' : '') +
                                (track.muted ? ' muted' : '')
                              }
                              key={clip.id}
                              data-testid="timeline-audio-clip"
                              data-track-id={track.id}
                              data-clip-id={clip.id}
                              aria-label={
                                audioTrackLabel(trackIndex) +
                                ' ' +
                                (asset?.name ?? '缺失素材') +
                                '，从 ' +
                                formatSeconds(start)
                              }
                              style={{
                                left: (start - view.start) * cssPx,
                                width: Math.max(14, (end - start) * cssPx),
                              }}
                              onPointerDown={(event) =>
                                onClipPointerDown(event, 'audio', clip.id, 'move', event.shiftKey)
                              }
                              onPointerMove={(event) => updateRazorHover(event, clip)}
                              onPointerLeave={() => clearRazorHover(clip.id)}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') {
                                  event.preventDefault();
                                  selectAudioClip(clip);
                                }
                              }}
                            >
                              <span
                                className="timeline-clip-handle start"
                                aria-hidden="true"
                                onPointerDown={(event) =>
                                  onClipPointerDown(event, 'audio', clip.id, 'trim-start')
                                }
                              />
                              <span
                                className="timeline-clip-handle end"
                                aria-hidden="true"
                                onPointerDown={(event) =>
                                  onClipPointerDown(event, 'audio', clip.id, 'trim-end')
                                }
                              />
                              {showWaveforms && asset && (
                                <TimelineWaveform
                                  project={project}
                                  assetId={asset.id}
                                  offset={active?.offset ?? clip.offset}
                                  duration={clip.duration}
                                  assetDuration={asset.duration}
                                />
                              )}
                              {fadeIn > 0 && (
                                <span
                                  className="timeline-audio-fade in"
                                  data-testid="timeline-audio-fade"
                                  data-fade="in"
                                  data-duration={fadeIn.toFixed(3)}
                                  style={{ width: fadeInPercent + '%' }}
                                  aria-hidden="true"
                                />
                              )}
                              {fadeOut > 0 && (
                                <span
                                  className="timeline-audio-fade out"
                                  data-testid="timeline-audio-fade"
                                  data-fade="out"
                                  data-duration={fadeOut.toFixed(3)}
                                  style={{ width: fadeOutPercent + '%' }}
                                  aria-hidden="true"
                                />
                              )}
                              <span
                                role="slider"
                                tabIndex={0}
                                className="timeline-fade-handle in"
                                aria-label={'淡入 ' + fadeIn.toFixed(2) + ' 秒'}
                                aria-valuemin={0}
                                aria-valuemax={clip.duration}
                                aria-valuenow={Number(fadeIn.toFixed(3))}
                                aria-valuetext={fadeIn.toFixed(2) + ' 秒'}
                                title="拖动调整淡入"
                                data-fade-handle="in"
                                onPointerDown={(event) => beginFadeDrag(event, clip, 'in')}
                                onKeyDown={(event) => {
                                  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')
                                    return;
                                  event.preventDefault();
                                  event.stopPropagation();
                                  adjustAudioFade(
                                    clip,
                                    'in',
                                    (event.key === 'ArrowRight' ? 1 : -1) *
                                      (event.shiftKey ? 0.1 : 0.05),
                                  );
                                }}
                              />
                              <span
                                role="slider"
                                tabIndex={0}
                                className="timeline-fade-handle out"
                                aria-label={'淡出 ' + fadeOut.toFixed(2) + ' 秒'}
                                aria-valuemin={0}
                                aria-valuemax={clip.duration}
                                aria-valuenow={Number(fadeOut.toFixed(3))}
                                aria-valuetext={fadeOut.toFixed(2) + ' 秒'}
                                title="拖动调整淡出"
                                data-fade-handle="out"
                                onPointerDown={(event) => beginFadeDrag(event, clip, 'out')}
                                onKeyDown={(event) => {
                                  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')
                                    return;
                                  event.preventDefault();
                                  event.stopPropagation();
                                  adjustAudioFade(
                                    clip,
                                    'out',
                                    (event.key === 'ArrowRight' ? 1 : -1) *
                                      (event.shiftKey ? 0.1 : 0.05),
                                  );
                                }}
                              />
                              {showNames && (
                                <span className="timeline-clip-label">
                                  {asset ? asset.name : '⚠ 素材缺失'}
                                  {clip.loop ? ' ↻' : ''}
                                  {clip.untilPageExit ? ' · 到页尾' : ''}
                                </span>
                              )}
                              <span className="timeline-clip-time">
                                {formatSeconds(start)} – {formatSeconds(end)}
                              </span>
                            </div>
                          );
                        })}
                      {!page.audioClips.some((clip) => clip.trackId === track.id) && (
                        <span className="timeline-lane-empty">拖入音频</span>
                      )}
                    </div>
                  ))}
                </div>
                <VerticalRange
                  label="音频轨范围"
                  testId="timeline-vbar-audio"
                  rows={audioRowCount}
                  rowHeight={audioRowHeight}
                  scroll={audioScroll}
                  onScroll={(value) => setAudioScroll(clampScroll('audio', value))}
                  onRowHeight={setAudioRowHeight}
                />
              </div>
            </div>
            {withinView && (
              <span
                className="timeline-playhead"
                data-testid="timeline-playhead"
                style={{ left: currentX }}
                aria-hidden="true"
              />
            )}
          </div>
        </div>
      </div>

      <TimelineDialogs
        page={page}
        pendingDelete={pendingDelete}
        deleteDialog={deleteDialog}
        editingMarker={editingMarker}
        settingsMenu={settingsMenu}
        settingsRef={settingsRef}
        showNames={showNames}
        showThumbnails={showThumbnails}
        showWaveforms={showWaveforms}
        showMarkers={showMarkers}
        menu={menu}
        menuRef={menuRef}
        setPendingDelete={setPendingDelete}
        setEditingMarker={setEditingMarker}
        setShowNames={setShowNames}
        setShowThumbnails={setShowThumbnails}
        setShowWaveforms={setShowWaveforms}
        setShowMarkers={setShowMarkers}
        setMenu={setMenu}
        onCommand={onCommand}
      />
    </section>
  );
}
