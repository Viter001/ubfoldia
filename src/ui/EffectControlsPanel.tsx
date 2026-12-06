import { createPortal } from 'react-dom';
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  WheelEvent as ReactWheelEvent,
} from 'react';
import type { Command, KeyframeEasing, Layer, Page, Project } from '../core/project';
import { PAGE_TIME_LIMIT } from '../core/project';
import {
  cropToEdges,
  deleteKeyframes,
  edgesToCrop,
  findAdjacentKeyframe,
  listLayerKeyframeTimes,
  moveKeyframes,
  normalizeLegacyMotionDelay,
  resetEffectGroup,
  resetEffectProperty,
  sampleLayerEffects,
  setKeyframesEasing,
  setPropertyValueAt,
  toggleKeyframeAt,
  togglePropertyAnimation,
  type AnimatableProperty,
  type CropEdges,
  type CurveGraphMode,
  type EffectGroupId,
  type KeyframeSelectionItem,
} from '../core/effects';
import { EffectCurveEditor } from './EffectCurveEditor';
import { runShortcutSteps } from './shortcut-routing';
import { layerClipEnd, roundMilliseconds, sameMillisecond } from '../core/timeline-model';
import { DEFAULT_PIVOT } from '../core/timeline';
import { imageMissing } from './media';
import {
  buildTimelineTicks,
  clamp,
  finite,
  formatSeconds,
  formatTimecode,
  parseTimecode,
  timelineExtent,
} from './timeline-scale';

const LEFT_WIDTH_KEY = 'ubfoldia.effects.leftWidth.v1';
const DEFAULT_LEFT_WIDTH = 368;
const MIN_LEFT_WIDTH = 240;
const MIN_RIGHT_WIDTH = 220;
const NARROW_THRESHOLD = 460;
const SNAP_THRESHOLD_PX = 6;
const MIN_VIEW_SPAN = 0.25;
const LANE_INSET = 12;

type LaneKeyframe = {
  property: AnimatableProperty;
  pageAt: number;
  localAt: number;
  easing: KeyframeEasing;
  summary: string;
};

type ContextMenuState = {
  x: number;
  y: number;
  target: KeyframeSelectionItem;
};

type DragKeyState = {
  items: KeyframeSelectionItem[];
  anchorPageAt: number;
  startX: number;
  moved: boolean;
};

type MarqueeState = {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  additive: boolean;
  initial: KeyframeSelectionItem[];
};

const EASING_OPTIONS: Array<{ value: KeyframeEasing; label: string }> = [
  { value: 'linear', label: '线性 (Linear)' },
  { value: 'ease-in', label: '缓入 (Ease In)' },
  { value: 'ease-out', label: '缓出 (Ease Out)' },
  { value: 'ease-in-out', label: '缓入缓出 (Ease In Out)' },
  { value: 'hold', label: '定格 (Hold)' },
];

const PROPERTY_LABELS: Record<AnimatableProperty, string> = {
  position: '位置',
  scale: '缩放',
  rotation: '旋转',
  opacity: '不透明度',
};

function loadLeftWidth(): number {
  try {
    const raw = localStorage.getItem(LEFT_WIDTH_KEY);
    if (!raw) return DEFAULT_LEFT_WIDTH;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= MIN_LEFT_WIDTH ? parsed : DEFAULT_LEFT_WIDTH;
  } catch {
    return DEFAULT_LEFT_WIDTH;
  }
}

function saveLeftWidth(width: number): void {
  try {
    localStorage.setItem(LEFT_WIDTH_KEY, String(Math.round(width)));
  } catch {
    /* Ignore storage errors in restricted environments. */
  }
}

function selectionKey(item: KeyframeSelectionItem): string {
  return `${item.property}:${Math.round(item.at * 1000)}`;
}

function formatNumber(value: number, decimals: number): string {
  const fixed = finite(value).toFixed(decimals);
  return decimals > 0 ? fixed.replace(/\.0+$/, '').replace(/(\.\d*?[1-9])0+$/, '$1') : fixed;
}

function defaultClipView(clipStart: number, clipEnd: number): { start: number; end: number } {
  const length = Math.max(1, clipEnd - clipStart);
  const pad = Math.max(0.25, length * 0.08);
  return {
    start: Math.max(0, roundMilliseconds(clipStart - pad)),
    end: Math.min(PAGE_TIME_LIMIT, roundMilliseconds(clipEnd + pad)),
  };
}

function laneKeyframesFor(layer: Layer, property: AnimatableProperty): LaneKeyframe[] {
  if (property === 'opacity') {
    const opacity = layer.opacity;
    if (!opacity || opacity.enabled === false) return [];
    return (opacity.keyframes ?? []).map((key) => ({
      property,
      pageAt: roundMilliseconds(layer.appearAt + key.at),
      localAt: key.at,
      easing: key.easing ?? 'linear',
      summary: `${Math.round(key.value * 100)}%`,
    }));
  }
  const motion = layer.motion;
  if (!motion || motion.enabled === false) return [];
  const offset = layer.appearAt + motion.delay;
  if (property === 'position') {
    return motion.translate.map((key) => ({
      property,
      pageAt: roundMilliseconds(offset + key.at),
      localAt: key.at,
      easing: key.easing ?? 'linear',
      summary: `${formatNumber(layer.x + key.x, 1)}, ${formatNumber(layer.y + key.y, 1)}`,
    }));
  }
  if (property === 'rotation') {
    return motion.rotation.map((key) => ({
      property,
      pageAt: roundMilliseconds(offset + key.at),
      localAt: key.at,
      easing: key.easing ?? 'linear',
      summary: `${formatNumber(key.angle, 1)}°`,
    }));
  }
  return motion.scale.map((key) => ({
    property,
    pageAt: roundMilliseconds(offset + key.at),
    localAt: key.at,
    easing: key.easing ?? 'linear',
    summary:
      motion.uniformScale === false
        ? `${formatNumber(key.value * 100, 1)}% × ${formatNumber((key.valueY ?? key.value) * 100, 1)}%`
        : `${formatNumber(key.value * 100, 1)}%`,
  }));
}

function KeyframeIcon({ easing }: { easing: KeyframeEasing }) {
  if (easing === 'hold') {
    return (
      <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
        <rect x="2.2" y="2.2" width="7.6" height="7.6" rx="0.8" />
      </svg>
    );
  }
  if (easing === 'bezier') {
    return (
      <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
        <circle cx="6" cy="6" r="4.2" />
      </svg>
    );
  }
  if (easing === 'ease-in-out') {
    return (
      <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
        <path d="M2 1.8 L10 1.8 L7.5 6 L10 10.2 L2 10.2 L4.5 6 Z" />
      </svg>
    );
  }
  if (easing === 'ease-in') {
    return (
      <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
        <path d="M6 1.5 L10.5 6 L6 10.5 L3.8 8.3 Q5.6 6 3.8 3.7 Z" />
      </svg>
    );
  }
  if (easing === 'ease-out') {
    return (
      <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
        <path d="M6 1.5 L8.2 3.7 Q6.4 6 8.2 8.3 L6 10.5 L1.5 6 Z" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
      <polygon points="6,1.4 10.6,6 6,10.6 1.4,6" />
    </svg>
  );
}

function ScrubNumber({
  value,
  label,
  unit,
  prefix,
  min,
  max,
  step = 1,
  decimals = 1,
  disabled = false,
  testId,
  onCommit,
}: {
  value: number;
  label: string;
  unit?: string;
  prefix?: string;
  min?: number;
  max?: number;
  step?: number;
  decimals?: number;
  disabled?: boolean;
  testId?: string;
  onCommit: (next: number) => void;
}) {
  const formatted = formatNumber(value, decimals);
  const [draft, setDraft] = useState(formatted);
  const [editing, setEditing] = useState(false);
  const [scrubValue, setScrubValue] = useState<number | null>(null);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (!editing) {
      setDraft(formatted);
      dirtyRef.current = false;
    }
  }, [formatted, editing]);

  const clampValue = useCallback(
    (next: number) => {
      const low = min ?? Number.NEGATIVE_INFINITY;
      const high = max ?? Number.POSITIVE_INFINITY;
      const factor = 10 ** Math.max(0, decimals);
      return Math.round(clamp(finite(next, value), low, high) * factor) / factor;
    },
    [decimals, max, min, value],
  );

  function commitText(raw: string) {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed)) {
      const clamped = clampValue(parsed);
      if (Math.abs(clamped - value) > 1e-6 || dirtyRef.current) onCommit(clamped);
    }
    setEditing(false);
    dirtyRef.current = false;
  }

  function beginScrub(event: ReactPointerEvent<HTMLInputElement>) {
    if (disabled || event.button !== 0 || editing) return;
    const input = event.currentTarget;
    const win = input.ownerDocument.defaultView ?? window;
    event.preventDefault();
    const startX = event.clientX;
    const origin = value;
    let scrubbed = false;
    let latest = origin;

    const move = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      if (!scrubbed && Math.abs(dx) < 3) return;
      scrubbed = true;
      const multiplier = moveEvent.shiftKey ? 10 : moveEvent.altKey ? 0.1 : 1;
      latest = clampValue(origin + dx * step * 0.5 * multiplier);
      setScrubValue(latest);
    };

    const end = () => {
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerup', end);
      win.removeEventListener('pointercancel', end);
      setScrubValue(null);
      if (scrubbed) {
        if (Math.abs(latest - origin) > 1e-6) onCommit(latest);
      } else {
        setEditing(true);
        input.focus();
        input.select();
      }
    };

    win.addEventListener('pointermove', move);
    win.addEventListener('pointerup', end);
    win.addEventListener('pointercancel', end);
  }

  const shown =
    scrubValue !== null ? formatNumber(scrubValue, decimals) : editing ? draft : formatted;

  return (
    <span className={'effects-scrub' + (scrubValue !== null ? ' scrubbing' : '')}>
      {prefix && <span className="effects-scrub-prefix">{prefix}</span>}
      <input
        type="text"
        inputMode="decimal"
        className="effects-scrub-input"
        aria-label={label}
        title={`${label}（左右拖滑调节，单击输入；Shift 10× / Alt 0.1×）`}
        data-testid={testId}
        disabled={disabled}
        value={shown}
        onPointerDown={beginScrub}
        onFocus={(event) => {
          setEditing(true);
          event.currentTarget.select();
        }}
        onChange={(event) => {
          setEditing(true);
          dirtyRef.current = true;
          setDraft(event.currentTarget.value);
        }}
        onBlur={(event) => {
          if (dirtyRef.current) commitText(event.currentTarget.value);
          else setEditing(false);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commitText(event.currentTarget.value);
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            dirtyRef.current = false;
            setDraft(formatted);
            setEditing(false);
            event.currentTarget.blur();
          }
        }}
      />
      {unit && <span className="effects-scrub-unit">{unit}</span>}
    </span>
  );
}

export type EffectControlsPanelProps = {
  project: Project;
  page: Page;
  layer: Layer | undefined;
  missing: string[];
  time: number;
  onTime: (time: number) => void;
  onCommand: (command: Command) => void;
  /** Number of selected page layers; the panel stays focused on the primary. */
  selectedCount?: number;
  /** Cross-panel jump target from a layer-list ⚡ badge. */
  focusProperty?: AnimatableProperty;
  /** Bumped for every jump so re-clicking the same badge still refocuses. */
  focusEpoch?: number;
};

/**
 * Premiere Pro–style two-column Effect Controls panel:
 * left synchronized property tree + right clip-scoped keyframe mini-timeline.
 */
export function EffectControlsPanel({
  project,
  page,
  layer,
  missing,
  time,
  onTime,
  onCommand,
  selectedCount = 0,
  focusProperty,
  focusEpoch = 0,
}: EffectControlsPanelProps) {
  const rootRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const rightRulerRef = useRef<HTMLDivElement>(null);
  const rangeBarRef = useRef<HTMLDivElement>(null);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);

  const [panelWidth, setPanelWidth] = useState(860);
  const [leftWidth, setLeftWidth] = useState(loadLeftWidth);
  const [collapsed, setCollapsed] = useState<Record<EffectGroupId, boolean>>({
    motion: false,
    crop: false,
    opacity: false,
    fade: false,
  });
  const [expandedGraphs, setExpandedGraphs] = useState<Record<AnimatableProperty, boolean>>({
    position: false,
    scale: false,
    rotation: false,
    opacity: false,
  });
  const [graphModes, setGraphModes] = useState<Record<AnimatableProperty, CurveGraphMode>>({
    position: 'speed',
    scale: 'value',
    rotation: 'value',
    opacity: 'value',
  });
  const [graphHeights, setGraphHeights] = useState<Record<AnimatableProperty, number>>({
    position: 116,
    scale: 116,
    rotation: 116,
    opacity: 116,
  });
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [confirmOff, setConfirmOff] = useState<{
    property: AnimatableProperty;
    count: number;
  } | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<KeyframeSelectionItem[]>([]);
  const [dragKey, setDragKey] = useState<DragKeyState | null>(null);
  const [dragDelta, setDragDelta] = useState(0);
  const [snapGuide, setSnapGuide] = useState<number | null>(null);
  const [marquee, setMarquee] = useState<MarqueeState | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [clockDraft, setClockDraft] = useState(formatTimecode(time));

  const extent = useMemo(() => timelineExtent(project, page), [project, page]);
  const clipStart = layer?.appearAt ?? 0;
  const clipEnd = layer ? layerClipEnd(page, layer, extent) : extent;
  const [view, setView] = useState<{ start: number; end: number }>(() =>
    defaultClipView(clipStart, clipEnd),
  );

  // Sync default zoom window whenever selected layer or page changes.
  const viewKey = `${page.id}:${layer?.id ?? ''}`;
  const prevViewKey = useRef(viewKey);
  useEffect(() => {
    if (prevViewKey.current !== viewKey) {
      prevViewKey.current = viewKey;
      setView(defaultClipView(clipStart, clipEnd));
      setSelectedKeys([]);
      setContextMenu(null);
      setConfirmOff(null);
    }
  }, [viewKey, clipStart, clipEnd]);

  useEffect(() => {
    setClockDraft(formatTimecode(time));
  }, [time]);

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const next = el.clientWidth;
      if (next > 0) setPanelWidth(next);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Close add-effect menu & context menu on outside pointerdown / Escape.
  useEffect(() => {
    if (!addMenuOpen) return;
    const onDown = (event: PointerEvent) => {
      if (!addMenuRef.current?.contains(event.target as Node)) setAddMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAddMenuOpen(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [addMenuOpen]);

  useEffect(() => {
    if (!contextMenu) return;
    const onDown = (event: PointerEvent) => {
      if (!contextMenuRef.current?.contains(event.target as Node)) setContextMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [contextMenu]);

  const isNarrow = panelWidth > 0 && panelWidth < NARROW_THRESHOLD;
  const maxLeftWidth = Math.max(
    MIN_LEFT_WIDTH,
    Math.min(Math.floor(panelWidth * 0.55), panelWidth - MIN_RIGHT_WIDTH),
  );
  const effectiveLeftWidth = isNarrow ? panelWidth : clamp(leftWidth, MIN_LEFT_WIDTH, maxLeftWidth);
  const rightWidth = isNarrow ? 0 : Math.max(MIN_RIGHT_WIDTH, panelWidth - effectiveLeftWidth);

  const rangeMin = 0;
  const rangeMax = Math.max(extent, clipEnd + 1, view.end, time + 0.5, 4);
  const viewSpan = Math.max(MIN_VIEW_SPAN, view.end - view.start);
  const usableRightWidth = Math.max(120, rightWidth - LANE_INSET * 2);
  const pxPerSecond = rightWidth > 0 ? usableRightWidth / viewSpan : 100;
  const { ticks, minorTicks } = useMemo(
    () => buildTimelineTicks(view.start, view.end, pxPerSecond),
    [view.start, view.end, pxPerSecond],
  );

  const timeToX = useCallback(
    (seconds: number) => LANE_INSET + (seconds - view.start) * pxPerSecond,
    [view.start, pxPerSecond],
  );
  const xToTime = useCallback(
    (x: number) =>
      clamp(roundMilliseconds(view.start + (x - LANE_INSET) / pxPerSecond), 0, PAGE_TIME_LIMIT),
    [view.start, pxPerSecond],
  );

  const patchLayer = useCallback(
    (patch: Partial<Layer>) => {
      // A layer-level lock is strict in the command service (LOCKED_LAYER), so
      // the panel never asks for a write it knows will be rejected.
      if (!layer || layer.locked || Object.keys(patch).length === 0) return;
      onCommand({ type: 'layer.patch', pageId: page.id, layerId: layer.id, patch });
    },
    [layer, onCommand, page.id],
  );

  const seek = useCallback(
    (next: number) => {
      onTime(clamp(roundMilliseconds(next), 0, PAGE_TIME_LIMIT));
    },
    [onTime],
  );

  const allLaneKeys = useMemo<Record<AnimatableProperty, LaneKeyframe[]>>(() => {
    if (!layer) return { position: [], scale: [], rotation: [], opacity: [] };
    return {
      position: laneKeyframesFor(layer, 'position'),
      scale: laneKeyframesFor(layer, 'scale'),
      rotation: laneKeyframesFor(layer, 'rotation'),
      opacity: laneKeyframesFor(layer, 'opacity'),
    };
  }, [layer]);

  const selectedSet = useMemo(
    () => new Set(selectedKeys.map((item) => selectionKey(item))),
    [selectedKeys],
  );

  // Drop stale selected keys when layer keyframes change.
  useEffect(() => {
    if (!layer || selectedKeys.length === 0) return;
    const valid = new Set<string>();
    for (const property of ['position', 'scale', 'rotation', 'opacity'] as const) {
      for (const key of allLaneKeys[property]) {
        valid.add(selectionKey({ property, at: key.pageAt }));
      }
    }
    const kept = selectedKeys.filter((item) => valid.has(selectionKey(item)));
    if (kept.length !== selectedKeys.length) setSelectedKeys(kept);
  }, [layer, allLaneKeys, selectedKeys]);

  // Layer-list ⚡ badges jump here: expand the owning group first, then reveal
  // and focus the matching property row so the author lands on the controls.
  useEffect(() => {
    if (!focusProperty) return;
    const group: EffectGroupId = focusProperty === 'opacity' ? 'opacity' : 'motion';
    setCollapsed((current) => (current[group] ? { ...current, [group]: false } : current));
  }, [focusProperty, focusEpoch]);

  useEffect(() => {
    if (!focusProperty) return;
    const row = rootRef.current?.querySelector<HTMLElement>(
      `[data-effect-prop="${focusProperty}"]`,
    );
    if (!row) return;
    row.scrollIntoView?.({ block: 'nearest' });
    row.focus({ preventScroll: true });
  }, [focusProperty, focusEpoch, collapsed.motion, collapsed.opacity]);

  // Empty state when no layer is selected.
  if (!layer) {
    return (
      <section
        ref={rootRef}
        className="effects-panel effects-panel-empty"
        aria-label="效果控件"
        data-testid="effects-panel"
      >
        <div className="effects-empty" data-testid="effects-empty">
          <strong>未选中图层</strong>
          <small>
            在画布、图层列表或时间线中点击任意图层，即可在此编辑运动、裁剪、不透明度与关键帧。
            <br />
            音频片段属性请在右侧「音频」面板查看与调整。
          </small>
        </div>
      </section>
    );
  }

  const sampled = sampleLayerEffects(layer, time);
  const pivot = layer.pivot ?? DEFAULT_PIVOT;
  const track = page.objectTracks.find((item) => item.id === layer.trackId);
  const trackLocked = Boolean(track?.locked);
  const layerLocked = layer.locked === true;
  const locked = trackLocked || layerLocked;
  const mediaLost = layer.type === 'image' && imageMissing(project, layer, missing);
  const hasAnyAnimation =
    sampled.hasPositionAnimation ||
    sampled.hasScaleAnimation ||
    sampled.hasRotationAnimation ||
    sampled.hasOpacityAnimation;
  const uniformScale = layer.motion?.uniformScale !== false;
  const motionChecked = layer.motion ? layer.motion.enabled !== false : true;
  const opacityChecked = layer.opacity ? layer.opacity.enabled !== false : true;
  const cropChecked = layer.crop ? layer.crop.enabled !== false : false;
  const fadeChecked = layer.effect.type === 'fade' && layer.effect.enabled !== false;
  const cropEdges: CropEdges = cropToEdges(layer.crop);
  const canAddCrop = layer.type === 'image' && !layer.crop;
  const canAddFade = layer.effect.type !== 'fade';
  const playheadX = timeToX(time);
  const playheadVisible = !isNarrow && playheadX >= -1 && playheadX <= rightWidth + 1;
  const allKeyframeTimes = listLayerKeyframeTimes(layer);

  function toggleGroup(group: EffectGroupId) {
    setCollapsed((prev) => ({ ...prev, [group]: !prev[group] }));
  }

  function toggleCurveGraph(property: AnimatableProperty) {
    if (isNarrow) return;
    setExpandedGraphs((prev) => ({ ...prev, [property]: !prev[property] }));
  }

  function openCurveKeyframeMenu(event: ReactMouseEvent<Element>, item: KeyframeSelectionItem) {
    event.preventDefault();
    event.stopPropagation();
    if (!selectedSet.has(selectionKey(item))) {
      setSelectedKeys([item]);
    }
    const doc = event.currentTarget.ownerDocument;
    setContextMenu({
      x: Math.max(4, Math.min(event.clientX, doc.documentElement.clientWidth - 180)),
      y: Math.max(4, Math.min(event.clientY, doc.documentElement.clientHeight - 260)),
      target: item,
    });
  }

  function renderCurveChevron(property: AnimatableProperty) {
    const expanded = !isNarrow && expandedGraphs[property];
    return (
      <button
        type="button"
        className={'effects-curve-chevron' + (expanded ? ' expanded' : '')}
        disabled={isNarrow}
        aria-label={`${expanded ? '折叠' : '展开'}${PROPERTY_LABELS[property]}曲线图`}
        aria-expanded={expanded}
        data-testid={`curve-toggle-${property}`}
        title={
          isNarrow
            ? '拖宽面板或移至中下区以使用曲线编辑器'
            : expanded
              ? `折叠${PROPERTY_LABELS[property]}速率／数值曲线`
              : `展开${PROPERTY_LABELS[property]}速率／数值曲线`
        }
        onClick={() => toggleCurveGraph(property)}
      >
        {expanded ? '▾' : '▸'}
      </button>
    );
  }

  const snapTimesForGraph = [time, clipStart, clipEnd, ...allKeyframeTimes];

  function renderCurveRow(property: AnimatableProperty, bypassed: boolean) {
    if (!layer || isNarrow || !expandedGraphs[property]) return null;
    return (
      <EffectCurveEditor
        layer={layer}
        property={property}
        mode={graphModes[property]}
        height={graphHeights[property]}
        time={time}
        rightWidth={rightWidth}
        pxPerSecond={pxPerSecond}
        bypassed={bypassed}
        selectedKeys={selectedKeys}
        allSnapTimes={snapTimesForGraph}
        timeToX={timeToX}
        xToTime={xToTime}
        onModeChange={(nextMode) => setGraphModes((prev) => ({ ...prev, [property]: nextMode }))}
        onHeightChange={(nextHeight) =>
          setGraphHeights((prev) => ({ ...prev, [property]: nextHeight }))
        }
        onPatch={patchLayer}
        onSeek={seek}
        onSelectKeys={setSelectedKeys}
        onSnapGuide={setSnapGuide}
        onWheel={handleRightWheel}
        onOpenContextMenu={openCurveKeyframeMenu}
      />
    );
  }

  function handleStopwatch(property: AnimatableProperty) {
    if (!layer || layer.locked) return;
    const keys = allLaneKeys[property];
    const isAnimated =
      property === 'position'
        ? sampled.hasPositionAnimation
        : property === 'scale'
          ? sampled.hasScaleAnimation
          : property === 'rotation'
            ? sampled.hasRotationAnimation
            : sampled.hasOpacityAnimation;
    if (isAnimated && keys.length >= 2) {
      setConfirmOff({ property, count: keys.length });
      return;
    }
    patchLayer(togglePropertyAnimation(layer, property, time));
  }

  function confirmTurnOffAnimation() {
    if (!layer || !confirmOff) return;
    patchLayer(togglePropertyAnimation(layer, confirmOff.property, time));
    setConfirmOff(null);
  }

  function beginSplitterDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (isNarrow || event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const originWidth = effectiveLeftWidth;
    const win = event.currentTarget.ownerDocument.defaultView ?? window;
    let latest = originWidth;
    const move = (moveEvent: PointerEvent) => {
      latest = clamp(originWidth + (moveEvent.clientX - startX), MIN_LEFT_WIDTH, maxLeftWidth);
      setLeftWidth(latest);
    };
    const end = () => {
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerup', end);
      win.removeEventListener('pointercancel', end);
      saveLeftWidth(latest);
    };
    win.addEventListener('pointermove', move);
    win.addEventListener('pointerup', end);
    win.addEventListener('pointercancel', end);
  }

  function beginRulerScrub(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const ruler = rightRulerRef.current;
    if (!ruler) return;
    event.preventDefault();
    const win = ruler.ownerDocument.defaultView ?? window;
    const updateAt = (clientX: number) => {
      const rect = ruler.getBoundingClientRect();
      seek(xToTime(clientX - rect.left));
    };
    updateAt(event.clientX);
    const move = (moveEvent: PointerEvent) => updateAt(moveEvent.clientX);
    const end = () => {
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerup', end);
      win.removeEventListener('pointercancel', end);
    };
    win.addEventListener('pointermove', move);
    win.addEventListener('pointerup', end);
    win.addEventListener('pointercancel', end);
  }

  function beginClockScrub(event: ReactPointerEvent<HTMLInputElement>) {
    if (event.button !== 0) return;
    const input = event.currentTarget;
    const win = input.ownerDocument.defaultView ?? window;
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
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerup', end);
      win.removeEventListener('pointercancel', end);
      if (!scrubbed) {
        input.focus();
        input.select();
      }
    };
    win.addEventListener('pointermove', move);
    win.addEventListener('pointerup', end);
    win.addEventListener('pointercancel', end);
  }

  function handleRightWheel(event: ReactWheelEvent<HTMLDivElement>) {
    if (isNarrow || rightWidth <= 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const localX = clamp(event.clientX - rect.left, 0, rightWidth);
    if (event.shiftKey && !event.ctrlKey) {
      // Horizontal pan
      event.preventDefault();
      const shiftSeconds = (event.deltaY / pxPerSecond) * 0.5;
      const nextStart = clamp(
        view.start + shiftSeconds,
        rangeMin,
        Math.max(0, rangeMax - viewSpan),
      );
      setView({
        start: roundMilliseconds(nextStart),
        end: roundMilliseconds(nextStart + viewSpan),
      });
      return;
    }
    if (
      event.ctrlKey ||
      (Math.abs(event.deltaY) > 0 && event.currentTarget === rightRulerRef.current)
    ) {
      event.preventDefault();
      const anchorRatio = clamp((localX - LANE_INSET) / usableRightWidth, 0, 1);
      const anchorTime = view.start + anchorRatio * viewSpan;
      const factor = event.deltaY > 0 ? 1.2 : 1 / 1.2;
      const nextSpan = clamp(viewSpan * factor, MIN_VIEW_SPAN, Math.max(rangeMax, MIN_VIEW_SPAN));
      const nextStart = clamp(
        anchorTime - anchorRatio * nextSpan,
        rangeMin,
        Math.max(0, rangeMax - nextSpan),
      );
      setView({
        start: roundMilliseconds(nextStart),
        end: roundMilliseconds(nextStart + nextSpan),
      });
    }
  }

  function beginRangeDrag(event: ReactPointerEvent<HTMLElement>, mode: 'pan' | 'left' | 'right') {
    if (event.button !== 0) return;
    const bar = rangeBarRef.current;
    if (!bar) return;
    event.preventDefault();
    event.stopPropagation();
    const win = bar.ownerDocument.defaultView ?? window;
    const startX = event.clientX;
    const barWidth = Math.max(40, bar.clientWidth);
    const origin = { ...view };
    const totalRange = Math.max(MIN_VIEW_SPAN, rangeMax - rangeMin);

    const move = (moveEvent: PointerEvent) => {
      const deltaSeconds = ((moveEvent.clientX - startX) / barWidth) * totalRange;
      if (mode === 'pan') {
        const span = origin.end - origin.start;
        const start = clamp(
          origin.start + deltaSeconds,
          rangeMin,
          Math.max(rangeMin, rangeMax - span),
        );
        setView({ start: roundMilliseconds(start), end: roundMilliseconds(start + span) });
      } else if (mode === 'left') {
        const start = clamp(origin.start + deltaSeconds, rangeMin, origin.end - MIN_VIEW_SPAN);
        setView({ start: roundMilliseconds(start), end: origin.end });
      } else {
        const end = clamp(origin.end + deltaSeconds, origin.start + MIN_VIEW_SPAN, rangeMax);
        setView({ start: origin.start, end: roundMilliseconds(end) });
      }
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

  function beginKeyframePointerDown(event: ReactPointerEvent<HTMLButtonElement>, kf: LaneKeyframe) {
    if (event.button !== 0 || !layer) return;
    event.stopPropagation();
    event.preventDefault();
    rootRef.current?.focus({ preventScroll: true });

    const clickedItem: KeyframeSelectionItem = { property: kf.property, at: kf.pageAt };
    const clickedKey = selectionKey(clickedItem);
    const alreadySelected = selectedSet.has(clickedKey);

    let nextItems: KeyframeSelectionItem[];
    if (event.shiftKey) {
      nextItems = alreadySelected
        ? selectedKeys.filter((item) => selectionKey(item) !== clickedKey)
        : [...selectedKeys, clickedItem];
      setSelectedKeys(nextItems);
      return;
    }

    nextItems = alreadySelected ? selectedKeys : [clickedItem];
    if (!alreadySelected) setSelectedKeys(nextItems);
    if (layer.locked) return;

    const win = event.currentTarget.ownerDocument.defaultView ?? window;
    const startX = event.clientX;
    const movingSet = new Set(nextItems.map(selectionKey));
    const snapTargets = new Set<number>([time, clipStart, clipEnd]);
    for (const property of ['position', 'scale', 'rotation', 'opacity'] as const) {
      for (const candidate of allLaneKeys[property]) {
        if (!movingSet.has(selectionKey({ property, at: candidate.pageAt }))) {
          snapTargets.add(candidate.pageAt);
        }
      }
    }

    const state: DragKeyState = {
      items: nextItems,
      anchorPageAt: kf.pageAt,
      startX,
      moved: false,
    };
    setDragKey(state);
    setDragDelta(0);

    let latestDelta = 0;
    const snapSecondsThreshold = SNAP_THRESHOLD_PX / Math.max(1, pxPerSecond);

    const move = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      if (!state.moved && Math.abs(dx) < 3) return;
      state.moved = true;
      let delta = roundMilliseconds(dx / Math.max(1, pxPerSecond));
      let snappedTo: number | null = null;
      if (!moveEvent.altKey) {
        const candidatePageAt = kf.pageAt + delta;
        let bestDiff = snapSecondsThreshold;
        for (const target of snapTargets) {
          const diff = Math.abs(target - candidatePageAt);
          if (diff <= bestDiff) {
            bestDiff = diff;
            snappedTo = target;
          }
        }
        if (snappedTo !== null) delta = roundMilliseconds(snappedTo - kf.pageAt);
      }
      latestDelta = delta;
      setDragDelta(delta);
      setSnapGuide(snappedTo);
    };

    const finish = () => {
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerup', finish);
      win.removeEventListener('pointercancel', finish);
      setDragKey(null);
      setDragDelta(0);
      setSnapGuide(null);
      if (state.moved && Math.abs(latestDelta) >= 0.001) {
        const patch = moveKeyframes(layer, state.items, latestDelta);
        if (Object.keys(patch).length > 0) {
          patchLayer(patch);
          setSelectedKeys(
            state.items.map((item) => ({
              property: item.property,
              at: roundMilliseconds(
                clamp(
                  item.at + latestDelta,
                  layer.appearAt + (item.property === 'opacity' ? 0 : (layer.motion?.delay ?? 0)),
                  layer.duration === null ? PAGE_TIME_LIMIT : layer.appearAt + layer.duration,
                ),
              ),
            })),
          );
        }
      }
    };

    win.addEventListener('pointermove', move);
    win.addEventListener('pointerup', finish);
    win.addEventListener('pointercancel', finish);
  }

  function beginLaneMarquee(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || isNarrow) return;
    if ((event.target as HTMLElement).closest('[data-testid="effects-keyframe"]')) return;
    const body = bodyRef.current;
    if (!body) return;
    event.preventDefault();
    rootRef.current?.focus({ preventScroll: true });

    const win = body.ownerDocument.defaultView ?? window;
    const bodyRect = body.getBoundingClientRect();
    const startX = event.clientX - bodyRect.left;
    const startY = event.clientY - bodyRect.top + body.scrollTop;
    const additive = event.shiftKey;
    const initial = additive ? selectedKeys : [];
    if (!additive) setSelectedKeys([]);

    let active = false;
    const move = (moveEvent: PointerEvent) => {
      const currentX = moveEvent.clientX - bodyRect.left;
      const currentY = moveEvent.clientY - bodyRect.top + body.scrollTop;
      if (!active && Math.hypot(currentX - startX, currentY - startY) < 4) return;
      active = true;
      setMarquee({ startX, startY, currentX, currentY, additive, initial });

      const minX = Math.min(startX, currentX);
      const maxX = Math.max(startX, currentX);
      const minY = Math.min(startY, currentY);
      const maxY = Math.max(startY, currentY);
      const picked = new Map<string, KeyframeSelectionItem>();
      for (const item of initial) picked.set(selectionKey(item), item);

      const buttons = body.querySelectorAll<HTMLElement>('[data-testid="effects-keyframe"]');
      buttons.forEach((button) => {
        const rect = button.getBoundingClientRect();
        const cx = rect.left + rect.width / 2 - bodyRect.left;
        const cy = rect.top + rect.height / 2 - bodyRect.top + body.scrollTop;
        if (cx >= minX && cx <= maxX && cy >= minY && cy <= maxY) {
          const property = button.dataset.property as AnimatableProperty | undefined;
          const at = Number(button.dataset.at);
          if (property && Number.isFinite(at)) {
            const item = { property, at };
            picked.set(selectionKey(item), item);
          }
        }
      });
      setSelectedKeys([...picked.values()]);
    };

    const end = () => {
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerup', end);
      win.removeEventListener('pointercancel', end);
      setMarquee(null);
    };

    win.addEventListener('pointermove', move);
    win.addEventListener('pointerup', end);
    win.addEventListener('pointercancel', end);
  }

  function openKeyframeMenu(event: ReactMouseEvent<HTMLButtonElement>, kf: LaneKeyframe) {
    event.preventDefault();
    event.stopPropagation();
    const target: KeyframeSelectionItem = { property: kf.property, at: kf.pageAt };
    if (!selectedSet.has(selectionKey(target))) {
      setSelectedKeys([target]);
    }
    const doc = event.currentTarget.ownerDocument;
    setContextMenu({
      x: Math.max(4, Math.min(event.clientX, doc.documentElement.clientWidth - 180)),
      y: Math.max(4, Math.min(event.clientY, doc.documentElement.clientHeight - 260)),
      target,
    });
  }

  function onPanelKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    // Local cancel (menu → confirm → keyframe selection) is mutually exclusive
    // with the mode-level page.stop; it declines when nothing is open/selected.
    runShortcutSteps(event, [
      {
        id: 'effects.cancel',
        run: () => {
          if (contextMenu) {
            setContextMenu(null);
            return true;
          }
          if (confirmOff) {
            setConfirmOff(null);
            return true;
          }
          if (selectedKeys.length) {
            setSelectedKeys([]);
            return true;
          }
          return false;
        },
      },
      {
        id: 'effects.delete',
        run: () => {
          if (!layer || !selectedKeys.length) return false;
          patchLayer(deleteKeyframes(layer, selectedKeys));
          setSelectedKeys([]);
          return true;
        },
      },
      {
        id: 'effects.move',
        run: () => {
          if (!layer || !selectedKeys.length) return false;
          const step = event.shiftKey ? 0.1 : 0.01;
          const delta = event.key === 'ArrowRight' ? step : -step;
          const patch = moveKeyframes(layer, selectedKeys, delta);
          if (Object.keys(patch).length > 0) {
            patchLayer(patch);
            setSelectedKeys(
              selectedKeys.map((item) => ({
                property: item.property,
                at: roundMilliseconds(
                  clamp(
                    item.at + delta,
                    layer.appearAt + (item.property === 'opacity' ? 0 : (layer.motion?.delay ?? 0)),
                    layer.duration === null ? PAGE_TIME_LIMIT : layer.appearAt + layer.duration,
                  ),
                ),
              })),
            );
          }
          return true;
        },
      },
    ]);
  }

  function renderLane(property: AnimatableProperty) {
    if (isNarrow) return null;
    const keys = allLaneKeys[property];
    const dragMovingSet = dragKey ? new Set(dragKey.items.map(selectionKey)) : null;
    return (
      <div
        className="effects-lane"
        data-lane={property}
        onPointerDown={beginLaneMarquee}
        onWheel={handleRightWheel}
      >
        {keys.map((kf) => {
          const itemKey = selectionKey({ property: kf.property, at: kf.pageAt });
          const isSelected = selectedSet.has(itemKey);
          const isMoving = Boolean(dragMovingSet?.has(itemKey));
          const displayAt = isMoving ? kf.pageAt + dragDelta : kf.pageAt;
          const x = timeToX(displayAt);
          if (x < -16 || x > rightWidth + 16) return null;
          return (
            <button
              key={itemKey}
              type="button"
              className={
                'effects-kf' +
                (isSelected ? ' selected' : '') +
                (isMoving ? ' dragging' : '') +
                ` easing-${kf.easing}`
              }
              data-testid="effects-keyframe"
              data-property={property}
              data-at={kf.pageAt}
              data-easing={kf.easing}
              data-selected={isSelected ? 'true' : 'false'}
              style={{ left: x }}
              aria-label={`${PROPERTY_LABELS[property]}关键帧 ${formatSeconds(kf.pageAt)}（${kf.summary}）`}
              title={`${PROPERTY_LABELS[property]} · ${formatSeconds(kf.pageAt)} · ${kf.summary}（${kf.easing === 'bezier' ? '自定义贝塞尔 (Bezier)' : (EASING_OPTIONS.find((o) => o.value === kf.easing)?.label ?? kf.easing)}）`}
              onPointerDown={(event) => beginKeyframePointerDown(event, kf)}
              onDoubleClick={(event) => {
                event.stopPropagation();
                seek(kf.pageAt);
              }}
              onContextMenu={(event) => openKeyframeMenu(event, kf)}
            >
              <KeyframeIcon easing={kf.easing} />
            </button>
          );
        })}
      </div>
    );
  }

  function renderNavAndReset(property: AnimatableProperty) {
    if (!layer) return null;
    const prevAt = findAdjacentKeyframe(layer, property, time, 'prev');
    const nextAt = findAdjacentKeyframe(layer, property, time, 'next');
    const atCurrent = allLaneKeys[property].some((kf) => sameMillisecond(kf.pageAt, time));
    return (
      <div className="effects-row-actions">
        <button
          type="button"
          className="effects-icon-btn"
          disabled={prevAt === null}
          aria-label={`上一个${PROPERTY_LABELS[property]}关键帧`}
          title="上一个关键帧"
          onClick={() => prevAt !== null && seek(prevAt)}
        >
          ◀
        </button>
        <button
          type="button"
          className={'effects-icon-btn effects-kf-toggle' + (atCurrent ? ' active' : '')}
          aria-label={`添加或移除${PROPERTY_LABELS[property]}关键帧`}
          aria-pressed={atCurrent}
          data-testid={`kf-toggle-${property}`}
          title={atCurrent ? '移除播放头处关键帧' : '在播放头处添加关键帧'}
          onClick={() => patchLayer(toggleKeyframeAt(layer, property, time))}
        >
          {atCurrent ? '◆' : '◇'}
        </button>
        <button
          type="button"
          className="effects-icon-btn"
          disabled={nextAt === null}
          aria-label={`下一个${PROPERTY_LABELS[property]}关键帧`}
          title="下一个关键帧"
          onClick={() => nextAt !== null && seek(nextAt)}
        >
          ▶
        </button>
        <button
          type="button"
          className="effects-icon-btn"
          aria-label={`重置${PROPERTY_LABELS[property]}`}
          title={`重置${PROPERTY_LABELS[property]}`}
          onClick={() => patchLayer(resetEffectProperty(layer, property))}
        >
          ↩
        </button>
      </div>
    );
  }

  function renderStopwatch(property: AnimatableProperty, active: boolean) {
    return (
      <button
        type="button"
        className={'effects-stopwatch' + (active ? ' active' : '')}
        aria-label={`${PROPERTY_LABELS[property]}关键帧动画`}
        aria-pressed={active}
        data-testid={`stopwatch-${property}`}
        title={active ? '已开启关键帧动画（点击关闭并清除关键帧）' : '开启关键帧动画'}
        onClick={() => handleStopwatch(property)}
      >
        <svg viewBox="0 0 14 14" width="12" height="12" aria-hidden="true">
          <circle cx="7" cy="8" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
          <line
            x1="7"
            y1="8"
            x2="7"
            y2="5.2"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
          <line
            x1="5.2"
            y1="1.6"
            x2="8.8"
            y2="1.6"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      </button>
    );
  }

  function renderGroupCollapsedDots(properties: AnimatableProperty[]) {
    if (isNarrow) return null;
    const times = new Map<number, number>();
    for (const property of properties) {
      for (const kf of allLaneKeys[property]) {
        times.set(Math.round(kf.pageAt * 1000), kf.pageAt);
      }
    }
    return (
      <div className="effects-lane effects-group-lane" onWheel={handleRightWheel}>
        {[...times.values()].map((pageAt) => {
          const x = timeToX(pageAt);
          if (x < -8 || x > rightWidth + 8) return null;
          return (
            <span
              key={pageAt}
              className="effects-group-dot"
              style={{ left: x }}
              aria-hidden="true"
            />
          );
        })}
      </div>
    );
  }

  const totalRange = Math.max(MIN_VIEW_SPAN, rangeMax - rangeMin);
  const thumbLeftPct = ((view.start - rangeMin) / totalRange) * 100;
  const thumbWidthPct = Math.max(4, ((view.end - view.start) / totalRange) * 100);

  const contextItems = contextMenu
    ? selectedKeys.length > 0
      ? selectedKeys
      : [contextMenu.target]
    : [];
  const contextCurrentEasing: KeyframeEasing | null = contextMenu
    ? (allLaneKeys[contextMenu.target.property].find((kf) =>
        sameMillisecond(kf.pageAt, contextMenu.target.at),
      )?.easing ?? 'linear')
    : null;

  return (
    <section
      ref={rootRef}
      className={'effects-panel' + (isNarrow ? ' is-narrow' : '')}
      aria-label="效果控件"
      data-testid="effects-panel"
      data-narrow={isNarrow ? 'true' : 'false'}
      tabIndex={0}
      style={{ '--effects-left-width': `${effectiveLeftWidth}px` } as React.CSSProperties}
      onKeyDown={onPanelKeyDown}
    >
      {/* Top Header Bar */}
      <header className="effects-header">
        <div className="effects-header-left">
          <span className="effects-layer-kind">{layer.type === 'image' ? '图片' : '文字'}</span>
          <strong className="effects-layer-name" title={layer.name}>
            {layer.name}
          </strong>
          {track && (
            <span className="effects-track-tag">
              {track.name}
              {locked ? ' · 已锁定' : ''}
            </span>
          )}
          {selectedCount > 1 && (
            <span
              className="effects-mode-badge effects-multi-badge"
              style={{ color: 'var(--accent)', borderColor: 'var(--accent-border)' }}
              data-testid="effects-multi-count"
              title="多选时本面板以主活动图层为准，其余为同页多选成员"
            >
              已选 {selectedCount} 个 · 主项
            </span>
          )}
          <span
            className={'effects-mode-badge' + (hasAnyAnimation ? ' animated' : '')}
            data-testid="effects-write-mode"
            title={
              hasAnyAnimation
                ? '已开启关键帧的属性在当前播放头处自动写帧；画布拖动位置同样写入关键帧'
                : '所有属性处于静态模式，改动直接修改图层基础值'
            }
          >
            {hasAnyAnimation ? '动画写帧' : '静态编辑'}
          </span>
          {mediaLost && (
            <span className="effects-warn-badge" title="图层引用的图片素材缺失">
              ⚠ 素材缺失
            </span>
          )}
          {sampled.motionDelay > 0 && (
            <span className="effects-delay-badge" data-testid="effects-legacy-delay">
              <span>旧延迟 {formatSeconds(sampled.motionDelay)}</span>
              <button
                type="button"
                data-testid="effects-normalize-delay"
                onClick={() => patchLayer(normalizeLegacyMotionDelay(layer))}
              >
                归零延迟
              </button>
            </span>
          )}
        </div>
        <div className="effects-header-right" ref={addMenuRef}>
          <button
            type="button"
            className="effects-add-btn"
            aria-label="添加效果"
            aria-expanded={addMenuOpen}
            data-testid="effects-add-effect"
            onClick={() => setAddMenuOpen((open) => !open)}
          >
            ＋ 添加效果
          </button>
          {addMenuOpen && (
            <div className="effects-add-menu" role="menu" aria-label="添加可选效果">
              {canAddCrop && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAddMenuOpen(false);
                    patchLayer({ crop: { enabled: true, x: 0, y: 0, width: 1, height: 1 } });
                  }}
                >
                  <span>裁剪</span>
                  <small>四边非破坏裁剪</small>
                </button>
              )}
              {canAddFade && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAddMenuOpen(false);
                    patchLayer({
                      effect: {
                        type: 'fade',
                        enabled: true,
                        duration: layer.effect.duration > 0 ? layer.effect.duration : 0.5,
                      },
                    });
                  }}
                >
                  <span>进场淡入</span>
                  <small>片段起点渐变显现</small>
                </button>
              )}
              {!canAddCrop && !canAddFade && (
                <div className="effects-add-empty">当前图层已添加全部可选效果</div>
              )}
              <div className="effects-add-divider" />
              <button type="button" role="menuitem" disabled>
                <span>时间重映射</span>
                <small>后续版本</small>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Column Subheader + Clip Ruler */}
      <div className="effects-subhead">
        <div className="effects-subhead-left">
          <span>图层效果</span>
          <small>
            {isNarrow
              ? '拖宽面板查看关键帧时间线'
              : `${formatSeconds(clipStart)} – ${layer.duration === null ? '页尾' : formatSeconds(clipEnd)}`}
          </small>
        </div>
        {!isNarrow && (
          <div
            ref={rightRulerRef}
            className="effects-ruler"
            data-testid="effects-ruler"
            onPointerDown={beginRulerScrub}
            onWheel={handleRightWheel}
          >
            {minorTicks.map((t) => (
              <span
                key={`m-${t}`}
                className="effects-tick minor"
                style={{ left: timeToX(t) }}
                aria-hidden="true"
              />
            ))}
            {ticks.map((t) => (
              <Fragment key={`M-${t}`}>
                <span
                  className="effects-tick major"
                  style={{ left: timeToX(t) }}
                  aria-hidden="true"
                />
                <span className="effects-tick-label" style={{ left: timeToX(t) }}>
                  {formatSeconds(t)}
                </span>
              </Fragment>
            ))}
            {playheadVisible && (
              <span
                className="effects-playhead-cap"
                data-testid="effects-playhead-cap"
                style={{ left: playheadX }}
                aria-hidden="true"
              />
            )}
          </div>
        )}
      </div>

      {/* Main Single-Scroll Two-Column Synchronized Body */}
      <div className="effects-body" ref={bodyRef}>
        {/* Clip Span Row */}
        <div className="effects-row effects-clip-row">
          <div className="effects-cell-left">
            <span className="effects-clip-meta">片段时间范围</span>
            <small>{layer.duration === null ? '直到页尾' : formatSeconds(layer.duration)}</small>
          </div>
          {!isNarrow && (
            <div className="effects-lane effects-clip-lane" onWheel={handleRightWheel}>
              <div
                className="effects-clip-bar"
                data-testid="effects-clip-bar"
                style={{
                  left: timeToX(clipStart),
                  width: Math.max(8, (clipEnd - clipStart) * pxPerSecond),
                }}
                title={`${layer.name}：${formatSeconds(clipStart)} – ${formatSeconds(clipEnd)}`}
              >
                <span>{layer.name}</span>
              </div>
              {sampled.motionDelay > 0 && (
                <div
                  className="effects-delay-zone"
                  style={{
                    left: timeToX(clipStart),
                    width: Math.max(2, sampled.motionDelay * pxPerSecond),
                  }}
                  title={`旧版运动延迟区间：${formatSeconds(sampled.motionDelay)}`}
                />
              )}
            </div>
          )}
        </div>

        {/* Group 1: fx 运动 (Built-in) */}
        <div className="effects-row effects-group-row" data-effect-group="motion">
          <div className="effects-cell-left">
            <button
              type="button"
              className="effects-chevron"
              aria-label={collapsed.motion ? '展开运动' : '折叠运动'}
              aria-expanded={!collapsed.motion}
              onClick={() => toggleGroup('motion')}
            >
              {collapsed.motion ? '▸' : '▾'}
            </button>
            <input
              type="checkbox"
              className="effects-bypass"
              aria-label="启用运动"
              checked={motionChecked}
              onChange={(event) => {
                const enabled = event.target.checked;
                const base = layer.motion ?? {
                  delay: 0,
                  duration: 0.1,
                  rotation: [],
                  translate: [],
                  scale: [],
                };
                patchLayer({ motion: { ...base, enabled } });
              }}
            />
            <span className="effects-fx-tag">fx</span>
            <strong className="effects-group-title">运动</strong>
            <div className="effects-group-actions">
              <button
                type="button"
                className="effects-icon-btn"
                aria-label="重置运动"
                title="重置全部运动参数"
                onClick={() => patchLayer(resetEffectGroup(layer, 'motion'))}
              >
                ↩
              </button>
            </div>
          </div>
          {collapsed.motion
            ? renderGroupCollapsedDots(['position', 'scale', 'rotation'])
            : !isNarrow && <div className="effects-lane effects-group-lane" />}
        </div>

        {!collapsed.motion && (
          <>
            {/* Position */}
            <div
              className={'effects-row effects-prop-row' + (!motionChecked ? ' bypassed' : '')}
              tabIndex={-1}
              data-effect-prop="position"
            >
              <div className="effects-cell-left">
                {renderCurveChevron('position')}
                {renderStopwatch('position', sampled.hasPositionAnimation)}
                <span className="effects-prop-label">位置</span>
                <div className="effects-prop-values">
                  <ScrubNumber
                    label="位置 X"
                    prefix="X"
                    value={layer.x + sampled.x}
                    step={1}
                    decimals={1}
                    testId="effect-position-x"
                    onCommit={(nextX) =>
                      patchLayer(
                        setPropertyValueAt(
                          layer,
                          'position',
                          { x: nextX, y: layer.y + sampled.y },
                          time,
                        ),
                      )
                    }
                  />
                  <ScrubNumber
                    label="位置 Y"
                    prefix="Y"
                    value={layer.y + sampled.y}
                    step={1}
                    decimals={1}
                    testId="effect-position-y"
                    onCommit={(nextY) =>
                      patchLayer(
                        setPropertyValueAt(
                          layer,
                          'position',
                          { x: layer.x + sampled.x, y: nextY },
                          time,
                        ),
                      )
                    }
                  />
                </div>
                {renderNavAndReset('position')}
              </div>
              {renderLane('position')}
            </div>
            {renderCurveRow('position', !motionChecked)}

            {/* Scale */}
            <div
              className={'effects-row effects-prop-row' + (!motionChecked ? ' bypassed' : '')}
              tabIndex={-1}
              data-effect-prop="scale"
            >
              <div className="effects-cell-left">
                {renderCurveChevron('scale')}
                {renderStopwatch('scale', sampled.hasScaleAnimation)}
                <span className="effects-prop-label">缩放</span>
                <div className="effects-prop-values">
                  {uniformScale ? (
                    <ScrubNumber
                      label="缩放百分比"
                      value={sampled.scaleX * 100}
                      unit="%"
                      min={1}
                      max={10000}
                      step={1}
                      decimals={1}
                      testId="effect-scale"
                      onCommit={(nextPct) =>
                        patchLayer(setPropertyValueAt(layer, 'scale', { x: nextPct / 100 }, time))
                      }
                    />
                  ) : (
                    <>
                      <ScrubNumber
                        label="缩放宽度百分比"
                        prefix="宽"
                        value={sampled.scaleX * 100}
                        unit="%"
                        min={1}
                        max={10000}
                        step={1}
                        decimals={1}
                        testId="effect-scale-x"
                        onCommit={(nextPct) =>
                          patchLayer(
                            setPropertyValueAt(
                              layer,
                              'scale',
                              { x: nextPct / 100, y: sampled.scaleY },
                              time,
                            ),
                          )
                        }
                      />
                      <ScrubNumber
                        label="缩放高度百分比"
                        prefix="高"
                        value={sampled.scaleY * 100}
                        unit="%"
                        min={1}
                        max={10000}
                        step={1}
                        decimals={1}
                        testId="effect-scale-y"
                        onCommit={(nextPct) =>
                          patchLayer(
                            setPropertyValueAt(
                              layer,
                              'scale',
                              { x: sampled.scaleX, y: nextPct / 100 },
                              time,
                            ),
                          )
                        }
                      />
                    </>
                  )}
                </div>
                {renderNavAndReset('scale')}
              </div>
              {renderLane('scale')}
            </div>
            {renderCurveRow('scale', !motionChecked)}

            {/* Uniform Scale Sub-row */}
            <div
              className={'effects-row effects-sub-row' + (!motionChecked ? ' bypassed' : '')}
              data-effect-prop="uniform-scale"
            >
              <div className="effects-cell-left">
                <label className="effects-uniform-toggle">
                  <input
                    type="checkbox"
                    data-testid="effects-uniform-scale"
                    checked={uniformScale}
                    onChange={(event) => {
                      const nextUniform = event.target.checked;
                      const base = layer.motion ?? {
                        delay: 0,
                        duration: 0.1,
                        rotation: [],
                        translate: [],
                        scale: [],
                      };
                      patchLayer({
                        motion: {
                          ...base,
                          uniformScale: nextUniform,
                          ...(!nextUniform && base.staticScaleY === undefined
                            ? { staticScaleY: sampled.scaleX }
                            : {}),
                        },
                      });
                    }}
                  />
                  <span>等比缩放</span>
                </label>
              </div>
              {!isNarrow && <div className="effects-lane effects-empty-lane" />}
            </div>

            {/* Rotation */}
            <div
              className={'effects-row effects-prop-row' + (!motionChecked ? ' bypassed' : '')}
              tabIndex={-1}
              data-effect-prop="rotation"
            >
              <div className="effects-cell-left">
                {renderCurveChevron('rotation')}
                {renderStopwatch('rotation', sampled.hasRotationAnimation)}
                <span className="effects-prop-label">旋转</span>
                <div className="effects-prop-values">
                  <ScrubNumber
                    label="旋转角度"
                    value={sampled.angle}
                    unit="°"
                    min={-3600}
                    max={3600}
                    step={1}
                    decimals={1}
                    testId="effect-rotation"
                    onCommit={(nextAngle) =>
                      patchLayer(setPropertyValueAt(layer, 'rotation', nextAngle, time))
                    }
                  />
                </div>
                {renderNavAndReset('rotation')}
              </div>
              {renderLane('rotation')}
            </div>
            {renderCurveRow('rotation', !motionChecked)}

            {/* Pivot / Anchor Point */}
            <div
              className={'effects-row effects-prop-row' + (!motionChecked ? ' bypassed' : '')}
              data-effect-prop="pivot"
            >
              <div className="effects-cell-left">
                <span className="effects-prop-spacer" aria-hidden="true" />
                <span className="effects-prop-label">锚点</span>
                <div className="effects-prop-values">
                  <ScrubNumber
                    label="锚点 X 百分比"
                    prefix="X"
                    value={pivot.x * 100}
                    unit="%"
                    min={0}
                    max={100}
                    step={1}
                    decimals={1}
                    testId="effect-pivot-x"
                    onCommit={(nextPct) =>
                      patchLayer({ pivot: { x: clamp(nextPct / 100, 0, 1), y: pivot.y } })
                    }
                  />
                  <ScrubNumber
                    label="锚点 Y 百分比"
                    prefix="Y"
                    value={pivot.y * 100}
                    unit="%"
                    min={0}
                    max={100}
                    step={1}
                    decimals={1}
                    testId="effect-pivot-y"
                    onCommit={(nextPct) =>
                      patchLayer({ pivot: { x: pivot.x, y: clamp(nextPct / 100, 0, 1) } })
                    }
                  />
                </div>
                <div className="effects-row-actions">
                  <button
                    type="button"
                    className="effects-icon-btn"
                    aria-label="重置锚点"
                    title="重置锚点为 50%, 50%"
                    onClick={() => patchLayer(resetEffectProperty(layer, 'pivot'))}
                  >
                    ↩
                  </button>
                </div>
              </div>
              {!isNarrow && <div className="effects-lane effects-empty-lane" />}
            </div>
          </>
        )}

        {/* Group 2: fx 裁剪 (Optional, Image only) */}
        {layer.type === 'image' && layer.crop && (
          <>
            <div className="effects-row effects-group-row" data-effect-group="crop">
              <div className="effects-cell-left">
                <button
                  type="button"
                  className="effects-chevron"
                  aria-label={collapsed.crop ? '展开裁剪' : '折叠裁剪'}
                  aria-expanded={!collapsed.crop}
                  onClick={() => toggleGroup('crop')}
                >
                  {collapsed.crop ? '▸' : '▾'}
                </button>
                <input
                  type="checkbox"
                  className="effects-bypass"
                  aria-label="启用裁剪"
                  checked={cropChecked}
                  onChange={(event) =>
                    patchLayer({ crop: { ...layer.crop!, enabled: event.target.checked } })
                  }
                />
                <span className="effects-fx-tag">fx</span>
                <strong className="effects-group-title">裁剪</strong>
                <div className="effects-group-actions">
                  <button
                    type="button"
                    className="effects-icon-btn"
                    aria-label="重置裁剪"
                    title="重置四边裁剪为 0%"
                    onClick={() => patchLayer(resetEffectGroup(layer, 'crop'))}
                  >
                    ↩
                  </button>
                  <button
                    type="button"
                    className="effects-icon-btn danger"
                    aria-label="移除裁剪"
                    title="移除裁剪效果"
                    onClick={() => patchLayer({ crop: null })}
                  >
                    ×
                  </button>
                </div>
              </div>
              {!isNarrow && <div className="effects-lane effects-group-lane" />}
            </div>

            {!collapsed.crop &&
              (
                [
                  ['left', '左侧'],
                  ['top', '顶部'],
                  ['right', '右侧'],
                  ['bottom', '底部'],
                ] as const
              ).map(([edge, title]) => (
                <div
                  key={edge}
                  className={'effects-row effects-prop-row' + (!cropChecked ? ' bypassed' : '')}
                  data-effect-prop={`crop-${edge}`}
                >
                  <div className="effects-cell-left">
                    <span className="effects-prop-spacer" aria-hidden="true" />
                    <span className="effects-prop-label">{title}</span>
                    <div className="effects-prop-values">
                      <ScrubNumber
                        label={`裁剪${title}`}
                        value={cropEdges[edge]}
                        unit="%"
                        min={0}
                        max={99.9}
                        step={0.5}
                        decimals={1}
                        testId={`effect-crop-${edge}`}
                        onCommit={(nextVal) =>
                          patchLayer({
                            crop: edgesToCrop(
                              { ...cropEdges, [edge]: nextVal },
                              layer.crop?.enabled ?? true,
                            ),
                          })
                        }
                      />
                    </div>
                  </div>
                  {!isNarrow && <div className="effects-lane effects-empty-lane" />}
                </div>
              ))}
          </>
        )}

        {/* Group 3: fx 不透明度 (Built-in) */}
        <div className="effects-row effects-group-row" data-effect-group="opacity">
          <div className="effects-cell-left">
            <button
              type="button"
              className="effects-chevron"
              aria-label={collapsed.opacity ? '展开不透明度' : '折叠不透明度'}
              aria-expanded={!collapsed.opacity}
              onClick={() => toggleGroup('opacity')}
            >
              {collapsed.opacity ? '▸' : '▾'}
            </button>
            <input
              type="checkbox"
              className="effects-bypass"
              aria-label="启用不透明度"
              checked={opacityChecked}
              onChange={(event) => {
                const enabled = event.target.checked;
                const base = layer.opacity ?? { value: 1 };
                patchLayer({ opacity: { ...base, enabled } });
              }}
            />
            <span className="effects-fx-tag">fx</span>
            <strong className="effects-group-title">不透明度</strong>
            <div className="effects-group-actions">
              <button
                type="button"
                className="effects-icon-btn"
                aria-label="重置不透明度"
                title="重置不透明度为 100%"
                onClick={() => patchLayer(resetEffectGroup(layer, 'opacity'))}
              >
                ↩
              </button>
            </div>
          </div>
          {collapsed.opacity
            ? renderGroupCollapsedDots(['opacity'])
            : !isNarrow && <div className="effects-lane effects-group-lane" />}
        </div>

        {!collapsed.opacity && (
          <>
            <div
              className={'effects-row effects-prop-row' + (!opacityChecked ? ' bypassed' : '')}
              tabIndex={-1}
              data-effect-prop="opacity"
            >
              <div className="effects-cell-left">
                {renderCurveChevron('opacity')}
                {renderStopwatch('opacity', sampled.hasOpacityAnimation)}
                <span className="effects-prop-label">不透明度</span>
                <div className="effects-prop-values">
                  <ScrubNumber
                    label="不透明度百分比"
                    value={sampled.opacity * 100}
                    unit="%"
                    min={0}
                    max={100}
                    step={1}
                    decimals={1}
                    testId="effect-opacity"
                    onCommit={(nextPct) =>
                      patchLayer(setPropertyValueAt(layer, 'opacity', nextPct / 100, time))
                    }
                  />
                </div>
                {renderNavAndReset('opacity')}
              </div>
              {renderLane('opacity')}
            </div>
            {renderCurveRow('opacity', !opacityChecked)}
          </>
        )}

        {/* Group 4: fx 进场淡入 (Optional) */}
        {layer.effect.type === 'fade' && (
          <>
            <div className="effects-row effects-group-row" data-effect-group="fade">
              <div className="effects-cell-left">
                <button
                  type="button"
                  className="effects-chevron"
                  aria-label={collapsed.fade ? '展开进场淡入' : '折叠进场淡入'}
                  aria-expanded={!collapsed.fade}
                  onClick={() => toggleGroup('fade')}
                >
                  {collapsed.fade ? '▸' : '▾'}
                </button>
                <input
                  type="checkbox"
                  className="effects-bypass"
                  aria-label="启用进场淡入"
                  checked={fadeChecked}
                  onChange={(event) =>
                    patchLayer({
                      effect: { ...layer.effect, enabled: event.target.checked },
                    })
                  }
                />
                <span className="effects-fx-tag">fx</span>
                <strong className="effects-group-title">进场淡入</strong>
                <div className="effects-group-actions">
                  <button
                    type="button"
                    className="effects-icon-btn"
                    aria-label="重置进场淡入"
                    title="重置淡入时长为 0.5s"
                    onClick={() => patchLayer(resetEffectGroup(layer, 'fade'))}
                  >
                    ↩
                  </button>
                  <button
                    type="button"
                    className="effects-icon-btn danger"
                    aria-label="移除进场淡入"
                    title="移除进场淡入效果"
                    onClick={() => patchLayer({ effect: { ...layer.effect, type: 'none' } })}
                  >
                    ×
                  </button>
                </div>
              </div>
              {!isNarrow && <div className="effects-lane effects-group-lane" />}
            </div>

            {!collapsed.fade && (
              <div
                className={'effects-row effects-prop-row' + (!fadeChecked ? ' bypassed' : '')}
                data-effect-prop="fade"
              >
                <div className="effects-cell-left">
                  <span className="effects-prop-spacer" aria-hidden="true" />
                  <span className="effects-prop-label">时长</span>
                  <div className="effects-prop-values">
                    <ScrubNumber
                      label="进场淡入时长"
                      value={layer.effect.duration}
                      unit="s"
                      min={0.1}
                      max={3}
                      step={0.05}
                      decimals={2}
                      testId="effect-fade-duration"
                      onCommit={(duration) =>
                        patchLayer({
                          effect: {
                            ...layer.effect,
                            duration: clamp(duration, 0.1, 3),
                          },
                        })
                      }
                    />
                  </div>
                  <div className="effects-row-actions">
                    <button
                      type="button"
                      className="effects-icon-btn"
                      aria-label="重置进场淡入时长"
                      title="重置为 0.5s"
                      onClick={() => patchLayer(resetEffectProperty(layer, 'fade'))}
                    >
                      ↩
                    </button>
                  </div>
                </div>
                {!isNarrow && (
                  <div className="effects-lane effects-empty-lane">
                    {fadeChecked && (
                      <div
                        className="effects-fade-bar"
                        style={{
                          left: timeToX(clipStart),
                          width: Math.max(4, layer.effect.duration * pxPerSecond),
                        }}
                        title={`进场淡入：${formatSeconds(layer.effect.duration)}`}
                      />
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {/* Synchronized Playhead Needle Overlay */}
        {playheadVisible && (
          <span
            className="effects-playhead-line"
            data-testid="effects-playhead-line"
            style={{ left: effectiveLeftWidth + playheadX }}
            aria-hidden="true"
          />
        )}

        {/* Snap Guide Overlay */}
        {!isNarrow && snapGuide !== null && (
          <span
            className="effects-snap-guide"
            style={{ left: effectiveLeftWidth + timeToX(snapGuide) }}
            aria-hidden="true"
          />
        )}

        {/* Marquee Selection Overlay */}
        {marquee && (
          <div
            className="effects-marquee"
            style={{
              left: Math.min(marquee.startX, marquee.currentX),
              top: Math.min(marquee.startY, marquee.currentY),
              width: Math.abs(marquee.currentX - marquee.startX),
              height: Math.abs(marquee.currentY - marquee.startY),
            }}
            aria-hidden="true"
          />
        )}
      </div>

      {/* Resizable Two-Column Splitter */}
      {!isNarrow && (
        <div
          className="effects-splitter"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整效果参数与关键帧区宽度"
          aria-valuenow={Math.round(effectiveLeftWidth)}
          aria-valuemin={MIN_LEFT_WIDTH}
          aria-valuemax={Math.round(maxLeftWidth)}
          data-testid="effects-splitter"
          tabIndex={0}
          style={{ left: effectiveLeftWidth }}
          onPointerDown={beginSplitterDrag}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const step = event.shiftKey ? 24 : 8;
            const next = clamp(
              effectiveLeftWidth + (event.key === 'ArrowRight' ? step : -step),
              MIN_LEFT_WIDTH,
              maxLeftWidth,
            );
            setLeftWidth(next);
            saveLeftWidth(next);
          }}
        />
      )}

      {/* Bottom Footer: Synchronized Page Timecode + Zoom/Pan Range Bar */}
      <footer className="effects-footer">
        <div className="effects-footer-left">
          <input
            className="effects-timecode"
            aria-label="效果控件时间码"
            data-testid="effects-timecode"
            title="单击输入页面时间码，左右拖动浏览播放头"
            value={clockDraft}
            onPointerDown={beginClockScrub}
            onChange={(event) => setClockDraft(event.currentTarget.value)}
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
          <span className="effects-kf-summary" title="当前图层已启用的关键帧总数">
            ◆ {allKeyframeTimes.length}
          </span>
          {!isNarrow && (
            <button
              type="button"
              className="effects-fit-btn"
              data-testid="effects-fit-clip"
              title="缩放时间标尺以适应当前片段"
              onClick={() => setView(defaultClipView(clipStart, clipEnd))}
            >
              适应片段
            </button>
          )}
        </div>
        {!isNarrow && (
          <div className="effects-footer-right">
            <div ref={rangeBarRef} className="effects-range-bar" data-testid="effects-range-bar">
              <div
                className="effects-range-thumb"
                style={{ left: `${thumbLeftPct}%`, width: `${thumbWidthPct}%` }}
                onPointerDown={(event) => beginRangeDrag(event, 'pan')}
              >
                <span
                  className="effects-range-handle left"
                  onPointerDown={(event) => beginRangeDrag(event, 'left')}
                />
                <span
                  className="effects-range-handle right"
                  onPointerDown={(event) => beginRangeDrag(event, 'right')}
                />
              </div>
            </div>
          </div>
        )}
      </footer>

      {/* Confirm Stopwatch Off Dialog */}
      {confirmOff && (
        <div
          className="effects-confirm-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="确认关闭关键帧动画"
          data-testid="effects-confirm-off"
        >
          <div className="effects-confirm-card">
            <strong>关闭「{PROPERTY_LABELS[confirmOff.property]}」关键帧动画？</strong>
            <p>
              关闭动画将移除该属性全部 {confirmOff.count}{' '}
              个关键帧，并把当前播放头处的数值保留为静态值。
            </p>
            <div className="effects-confirm-actions">
              <button type="button" onClick={() => setConfirmOff(null)}>
                取消
              </button>
              <button
                type="button"
                className="danger"
                data-testid="effects-confirm-off-accept"
                onClick={confirmTurnOffAnimation}
              >
                确认关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Keyframe Context Menu */}
      {contextMenu &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={contextMenuRef}
            className="timeline-menu effects-kf-menu"
            role="menu"
            aria-label="关键帧操作"
            data-testid="effects-kf-menu"
            style={{ left: contextMenu.x, top: contextMenu.y }}
          >
            {EASING_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                role="menuitem"
                data-easing-action={option.value}
                onClick={() => {
                  patchLayer(setKeyframesEasing(layer, contextItems, option.value));
                  setContextMenu(null);
                }}
              >
                <span>
                  {contextCurrentEasing === option.value ? '✓ ' : '　'}
                  {option.label}
                </span>
              </button>
            ))}
            <div className="effects-menu-sep" />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                seek(contextMenu.target.at);
                setContextMenu(null);
              }}
            >
              跳转播放头到此帧
            </button>
            <button
              type="button"
              role="menuitem"
              className="danger"
              onClick={() => {
                patchLayer(deleteKeyframes(layer, contextItems));
                setSelectedKeys([]);
                setContextMenu(null);
              }}
            >
              删除关键帧{contextItems.length > 1 ? ` (${contextItems.length})` : ''}
            </button>
          </div>,
          document.body,
        )}
    </section>
  );
}
