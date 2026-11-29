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
import { PAGE_TIME_LIMIT } from '../core/project';
import { listLayerKeyframeTimes } from '../core/effects';
import type { ClipRef } from '../core/timeline-model';
import {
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
import { playTimelineSound } from './timeline-sound';
import { TimelineWaveform } from './TimelineWaveform';
import { uniformShift } from './timeline-move';
import { assetURL } from './api';
import type { LayerPatch } from './TimelineInspectorControls';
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
  isPlaybackSpace,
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

export type PageTimelineProps = {
  project: Project;
  page: Page;
  selectedLayerId: string;
  selectedTrackId: string;
  time: number;
  onTime: (time: number) => void;
  onSelectTrack: (trackId: string) => void;
  onSelectLayer: (layerId: string) => void;
  onCommand: (command: Command) => void;
  missing: string[];
  onPlay?: (assetId: string) => void;
  onStop?: () => void;
  onOpenEffects?: () => void;
};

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
  onOpenEffects,
}: PageTimelineProps) {
  const duration = useMemo(() => timelineExtent(project, page), [project.assets, page]);
  const audioAssets = useMemo(
    () => project.assets.filter((asset) => asset.kind === 'audio'),
    [project.assets],
  );
  const [view, setView] = useState({ start: 0, end: 300 });
  const [rangeExtent, setRangeExtent] = useState(0);
  const editingEnd = Math.max(300, duration, rangeExtent, view.end, time);
  const [width, setWidth] = useState(640);
  const [playing, setPlaying] = useState(false);
  const timelineWindow = useContext(TimelineWindowContext);
  const timelineDetached = Boolean(timelineWindow?.detached);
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
  const [showWaveforms, setShowWaveforms] = useState(false);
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
      if (event.key === 'Escape') setSettingsMenu(null);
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
  const [draft, setDraft] = useState<Draft | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  // Last layer id this panel reported upward; suppresses the parent's echo so a
  // multi-selection survives the round trip through `selectedLayerId`.
  const reportedLayerRef = useRef(selectedLayerId);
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
    setPlaying(false);
    setSelection(null);
    setDraft(null);
    setObjectScroll(0);
    setAudioScroll(0);
  }, [page.id]);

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
  }, [page.layers, page.audioClips, selection]);

  useEffect(() => {
    if (!notice || held.current) return;
    const timer = setTimeout(() => showNotice(null), 2100);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => setClockDraft(formatTimecode(time)), [time]);

  useEffect(() => {
    if (!playing) return;
    const from = time >= duration ? 0 : time;
    const stopSound = playTimelineSound(project, page, from, setNotice);
    const started = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const next = Math.min(duration, from + (now - started) / 1000);
      onTime(next);
      if (next >= duration - 0.0001) {
        setPlaying(false);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      stopSound();
    };
    // The playhead at press time is the clock origin; later moves must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, duration]);

  useEffect(() => {
    if (!playing) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setPlaying(false);
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [playing]);

  function clampScroll(kind: TrackFamily, value: number) {
    const rows = kind === 'object' ? page.objectTracks.length : page.audioTracks.length;
    const rowHeight = kind === 'object' ? objectRowHeight : audioRowHeight;
    const element = kind === 'object' ? objectGroupRef.current : audioGroupRef.current;
    const visible = element ? element.clientHeight : 0;
    return clamp(value, 0, Math.max(0, rows * rowHeight - visible));
  }

  function seek(next: number) {
    setPlaying(false);
    const position = clamp(roundMilliseconds(next), 0, PAGE_TIME_LIMIT);
    onTime(position);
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
    if (playing) {
      setPlaying(false);
      return;
    }
    if (time >= duration) onTime(0);
    setPlaying(true);
  }

  // The panel lives in the main window or in the detached window, and the canvas
  // sits outside it: listen on both documents so one Space press toggles playback
  // wherever focus is. `isPlaybackSpace` keeps Space native elsewhere.
  const togglePlayRef = useRef(togglePlay);
  useEffect(() => {
    togglePlayRef.current = togglePlay;
  });
  useEffect(() => {
    const section = rootRef.current;
    const documents = new Set<Document>();
    if (typeof document !== 'undefined') documents.add(document);
    if (section?.ownerDocument) documents.add(section.ownerDocument);
    const handle = (event: KeyboardEvent) => {
      const doc = event.currentTarget as Document;
      if (!isPlaybackSpace(event, doc)) return;
      // One press, one toggle: holding Space must not strobe playback, and the
      // page must not scroll while it is held.
      event.preventDefault();
      if (event.repeat) return;
      togglePlayRef.current();
    };
    documents.forEach((doc) => doc.addEventListener('keydown', handle));
    return () => documents.forEach((doc) => doc.removeEventListener('keydown', handle));
  }, [timelineDetached]);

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

  function selectTrack(trackId: string) {
    setSelection(null);
    setSelectedRefs([]);
    onSelectTrack(trackId);
    reportLayer('');
  }

  function patchTrack(
    group: TrackFamily,
    trackId: string,
    patch: { locked?: boolean; visible?: boolean; muted?: boolean; name?: string },
  ) {
    onCommand({ type: 'track.patch', pageId: page.id, group, trackId, patch });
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

  function deleteSelection(refs = expandGroups(selectedRefs), cut = false) {
    if (!refs.length) return;
    const locked = refs.find((ref) => clipLocked(page, ref));
    if (locked) {
      setNotice('所在轨道已锁定：' + trackLabelOf(locked));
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
      const shift = groupDelta(refs, delta);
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
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
      const payload = captureClipboard(page, project.id, expandGroups(selectedRefs));
      if (payload) {
        event.preventDefault();
        setClipboard(payload);
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'x') {
      if (selectedRefs.length) {
        event.preventDefault();
        deleteSelection(expandGroups(selectedRefs), true);
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') {
      event.preventDefault();
      pasteAt(time);
      return;
    }
    if (event.key.toLowerCase() === 'm' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      onCommand({ type: 'marker.add', pageId: page.id, at: time });
      return;
    }
    if (isPlaybackSpace(event.nativeEvent, event.currentTarget.ownerDocument)) {
      event.preventDefault();
      if (!event.repeat) togglePlay();
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const direction = event.key === 'ArrowRight' ? 1 : -1;
      if (event.altKey) {
        event.preventDefault();
        nudgeSelection(direction * (event.shiftKey ? 1 : 0.1));
        return;
      }
      event.preventDefault();
      seek(time + direction * (event.shiftKey ? 1 : 0.1));
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      seek(0);
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      seek(duration);
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      deleteSelection();
    }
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
    const index = Math.floor(
      (clientY - rect.top) /
        (rect.height / (kind === 'object' ? page.objectTracks.length : page.audioTracks.length) ||
          rowHeight),
    );
    const tracks = kind === 'object' ? page.objectTracks : page.audioTracks;
    return tracks[index]?.id ?? null;
  }

  function updateGesture(event: PointerEvent, gesture: Gesture) {
    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;
    if (!gesture.moved && Math.hypot(dx, dy) > 3) gesture.moved = true;
    const hoveredTrackId =
      gesture.mode === 'move'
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
        setNotice('所选内容包含锁定轨道（' + trackLabelOf(locked) + '），无法整体移动');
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
    const end = clamp(roundTime(preview.end, 0.001), start + MIN_CLIP_SECONDS, PAGE_TIME_LIMIT);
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
      patch.duration = Math.max(MIN_CLIP_SECONDS, end - start);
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
  ) {
    const inputWindow = event.currentTarget.ownerDocument.defaultView ?? window;
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    setPlaying(false);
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
      const track = page.objectTracks.find((item) => item.id === layer.trackId);
      if (track?.locked) {
        const index = page.objectTracks.findIndex((item) => item.id === layer.trackId);
        locked(trackLabel(page.objectTracks.length, index) + ' 已锁定，先解锁再移动或裁剪');
        return;
      }
      // Shift toggles the clip in the selection; a plain press on an already
      // selected clip keeps the whole set so the drag moves all of it.
      let refs = expandGroups(selectedRefs);
      if (additive || !refs.some((ref) => ref.kind === kind && ref.id === id))
        refs = selectRef({ kind, id }, additive);
      else {
        setSelection({ kind: 'layer', id: layer.id });
        onSelectTrack(layer.trackId);
        reportLayer(layer.id);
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
    let refs = expandGroups(selectedRefs);
    if (additive || !refs.some((ref) => ref.kind === kind && ref.id === id))
      refs = selectRef({ kind, id }, additive);
    else {
      setSelection({ kind: 'audio', id: clip.id });
      onSelectTrack(clip.trackId);
      reportLayer('');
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
      function end(e: Event) {
        if ('pointerId' in e && e.pointerId !== event.pointerId) return;
        inputWindow.cancelAnimationFrame(frame);
        inputWindow.removeEventListener('pointermove', move);
        inputWindow.removeEventListener('pointerup', end);
        inputWindow.removeEventListener('pointercancel', end);
        inputWindow.removeEventListener('blur', end);
        gestureRef.current = null;
        setDraft(null);
        setSnapGuide(null);
        if (activeGesture.moved && e.type === 'pointerup') commitGesture(activeGesture);
      }
      inputWindow.addEventListener('pointermove', move);
      inputWindow.addEventListener('pointerup', end);
      inputWindow.addEventListener('pointercancel', end);
      inputWindow.addEventListener('blur', end);
    }
  }

  function allowAudioDrop(event: ReactDragEvent<HTMLDivElement>, trackId: string) {
    const types = Array.from(event.dataTransfer.types);
    if (!types.includes('application/x-ubfoldia-asset') && !types.includes('text/plain')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropTrack(trackId);
  }

  function dropAudio(event: ReactDragEvent<HTMLDivElement>, trackId: string) {
    event.preventDefault();
    setDropTrack(null);
    const id =
      event.dataTransfer.getData('application/x-ubfoldia-asset') ||
      event.dataTransfer.getData('text/plain');
    const asset = audioAssets.find((item) => item.id === id);
    if (!asset) {
      setNotice('只能把音频素材拖到音频轨');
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
      const grouped = refs.some((ref) => clipGroupId(page, ref));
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
        run: () => onCommand({ type: 'clips.setEnabled', pageId: page.id, clips: refs, enabled }),
      });
      if (refs.length >= 2 && !grouped)
        actions.push({
          label: '编组',
          run: () => onCommand({ type: 'clips.group', pageId: page.id, clips: refs }),
        });
      if (grouped)
        actions.push({
          label: '取消编组',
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
                  title={playing ? '暂停（空格）' : '播放（空格）'}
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
                  title="标记（M）"
                  data-testid="timeline-add-marker"
                  onClick={() => onCommand({ type: 'marker.add', pageId: page.id, at: time })}
                >
                  <span aria-hidden="true">◆</span>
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
                <TimelineWindowControls
                  time={time}
                  duration={duration}
                  playing={playing}
                  toggle={() => setPlaying((value) => !value)}
                  seek={seek}
                />
              </div>
            </div>
            <TimelineTrackHeads
              page={page}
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
              setPlaying={setPlaying}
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
                    className={'timeline-row' + (track.locked ? ' locked' : '')}
                    style={{ height: objectRowHeight }}
                    key={track.id}
                    data-testid="timeline-object-track"
                    data-track-id={track.id}
                  >
                    {layersOnTrack(page, track.id).map((layer) => {
                      const active =
                        draft?.kind === 'layer' && draft.id === layer.id ? draft : null;
                      const start = active ? active.start : layer.appearAt;
                      const end = active ? active.end : layerClipEnd(page, layer, duration);
                      const left = (start - view.start) * cssPx;
                      const clipWidth = Math.max(12, (end - start) * cssPx);
                      const selected = selectedRefs.some(
                        (ref) => ref.kind === 'layer' && ref.id === layer.id,
                      );
                      const keyframeTimes = listLayerKeyframeTimes(layer);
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
                              (track.locked ? ' locked' : '')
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
                              beginGesture(event, 'layer', layer.id, 'move', event.shiftKey)
                            }
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                selectLayerClip(layer);
                              }
                            }}
                          >
                            <span
                              className="timeline-clip-handle start"
                              aria-hidden="true"
                              onPointerDown={(event) =>
                                beginGesture(event, 'layer', layer.id, 'trim-start')
                              }
                            />
                            <span
                              className="timeline-clip-handle end"
                              aria-hidden="true"
                              onPointerDown={(event) =>
                                beginGesture(event, 'layer', layer.id, 'trim-end')
                              }
                            />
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
              ref={audioGroupRef}
              style={{ flexGrow: 1 - split, flexBasis: 0 }}
              onWheel={(event) => {
                setAudioScroll((value) => clampScroll('audio', value + event.deltaY));
              }}
            >
              <div className="timeline-rows" style={{ top: -audioScroll }}>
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
                              beginGesture(event, 'audio', clip.id, 'move', event.shiftKey)
                            }
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                selectAudioClip(clip);
                              }
                            }}
                          >
                            <span
                              className="timeline-clip-handle start"
                              aria-hidden="true"
                              onPointerDown={(event) =>
                                beginGesture(event, 'audio', clip.id, 'trim-start')
                              }
                            />
                            <span
                              className="timeline-clip-handle end"
                              aria-hidden="true"
                              onPointerDown={(event) =>
                                beginGesture(event, 'audio', clip.id, 'trim-end')
                              }
                            />
                            {showWaveforms && asset && (
                              <TimelineWaveform project={project} assetId={asset.id} />
                            )}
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
                rows={page.audioTracks.length}
                rowHeight={audioRowHeight}
                scroll={audioScroll}
                onScroll={(value) => setAudioScroll(clampScroll('audio', value))}
                onRowHeight={setAudioRowHeight}
              />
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
