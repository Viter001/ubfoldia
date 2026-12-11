import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

/**
 * Reusable PS-style layer list shell (docs/design/workspaces/page/layers-and-guides.md section 2.2).
 *
 * The shell only understands plain descriptors and callbacks: it never imports
 * the page or studio models, so the page editor can pass page layers and the
 * asset studio can pass StudioLayer without touching this file. All host state
 * (selection, visibility, names) is written through callbacks so one gesture is
 * one command and one undo step.
 */

export const PS_LAYER_THUMB_SIZE = 28;

export type PsLayerBadgeTone = 'muted' | 'accent' | 'danger';
export type PsLayerBadge = {
  /** Short visible label, e.g. the object track name, a track lock or a mask. */
  label: string;
  title?: string;
  tone?: PsLayerBadgeTone;
};

/** Normalized source rectangle (0..1) the thumbnail should show. */
export type PsLayerCrop = { x: number; y: number; width: number; height: number };

export type PsLayerItem = {
  id: string;
  name: string;
  /** 'image' | 'text' | 'paint' | 'shape' | ...; the shell only styles known kinds. */
  kind: string;
  /** Versioned media URL for an image row; other rows fall back to a kind glyph. */
  thumbnailUrl?: string | null;
  /** Crop rect of the source thumbnail; respected by the 28px thumb. */
  thumbnailCrop?: PsLayerCrop | null;
  visible: boolean;
  locked: boolean;
  badges?: readonly PsLayerBadge[];
  /** Text layers render their first line under the name. */
  textPreview?: string | null;
  /** Track-level lock: the row is read-only but can still be selected. */
  readOnly?: boolean;
  /** Dimmed because the owning track is hidden. */
  muted?: boolean;
};

export type PsLayerSelectionMode = 'single' | 'toggle' | 'range';

/**
 * Next selection for one click. Order is front-first; the clicked row is always
 * the last entry (the active item). Shift replaces the selection with the range
 * between the anchor and the clicked row, keeping the clicked row active.
 */
export function nextSelection(
  order: readonly string[],
  selected: readonly string[],
  anchor: string | null,
  id: string,
  mode: PsLayerSelectionMode,
): string[] {
  if (mode === 'single') return [id];
  if (mode === 'toggle') {
    if (!selected.includes(id)) return [...selected, id];
    return selected.filter((item) => item !== id);
  }
  const to = order.indexOf(id);
  if (to < 0) return [id];
  const from = anchor === null ? -1 : order.indexOf(anchor);
  if (from < 0) return [id];
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  const range = order.slice(start, end + 1).filter((item) => item !== id);
  return [...range, id];
}

/**
 * Final visual index (0 = front-most) for a pointer reorder, or null when the
 * drop is a no-op. `before` drops above the hovered row in the visual order.
 */
export function planReorder(
  order: readonly string[],
  movingId: string,
  overId: string,
  before: boolean,
): number | null {
  const from = order.indexOf(movingId);
  const over = order.indexOf(overId);
  if (from < 0 || over < 0 || movingId === overId) return null;
  const insertAt = over + (before ? 0 : 1);
  const rest = order.filter((item) => item !== movingId);
  const index = Math.min(rest.length, Math.max(0, from < insertAt ? insertAt - 1 : insertAt));
  return index === from ? null : index;
}

/** CSS box for a crop-aware 28px thumbnail; null keeps a plain fit. */
export function psThumbnailStyle(crop: PsLayerCrop | null | undefined) {
  const size = PS_LAYER_THUMB_SIZE;
  if (!crop || crop.width <= 0 || crop.height <= 0) return null;
  const width = round(size / crop.width);
  const height = round(size / crop.height);
  return {
    width: width + 'px',
    height: height + 'px',
    left: round(-crop.x * width) + 'px',
    top: round(-crop.y * height) + 'px',
  };
}

function round(value: number) {
  return Math.round(value * 1000) / 1000;
}

function firstLine(text: string | null | undefined) {
  if (!text) return '';
  const line = text
    .split('\n')
    .map((part) => part.trim())
    .find(Boolean);
  return line ?? '';
}

function kindGlyph(kind: string) {
  if (kind === 'text') return 'T';
  if (kind === 'paint') return 'P';
  if (kind === 'shape') return 'S';
  return 'I';
}

function rowAtPoint(scope: HTMLElement | null, x: number, y: number): HTMLElement | null {
  const row = scope?.ownerDocument
    .elementFromPoint(x, y)
    ?.closest<HTMLElement>('[data-testid=ps-layer-row]');
  return row && scope?.contains(row) ? row : null;
}

/**
 * Rows a visibility write may touch: never track-locked, and never layer-locked
 * when the host treats a layer lock as read-only (the page default). The asset
 * studio keeps its historical "hide a locked layer" behaviour by opting out.
 */
export function visibilityTargets(
  items: readonly PsLayerItem[],
  ids: readonly string[],
  lockBlocksVisibility = true,
): { ids: string[]; skipped: number } {
  const wanted = ids.filter((id) => {
    const item = items.find((entry) => entry.id === id);
    if (!item || item.readOnly) return false;
    return lockBlocksVisibility ? !item.locked : true;
  });
  return { ids: wanted, skipped: ids.length - wanted.length };
}

/**
 * Rows a lock write may touch. Locking skips rows that cannot change (already
 * locked, track-locked) but a batch unlock only ever targets layer-level locks.
 */
export function lockTargets(
  items: readonly PsLayerItem[],
  ids: readonly string[],
  locked: boolean,
): { ids: string[]; trackBlocked: number } {
  const wanted = ids.filter((id) => {
    const item = items.find((entry) => entry.id === id);
    if (!item) return false;
    return locked ? !item.locked && !item.readOnly : item.locked;
  });
  const trackBlocked = locked
    ? ids.filter((id) => {
        const item = items.find((entry) => entry.id === id);
        return Boolean(item) && !item!.locked && Boolean(item!.readOnly);
      }).length
    : 0;
  return { ids: wanted, trackBlocked };
}

export type PsLayersListProps = {
  /** Visual front-first order: the first item is the front-most layer. */
  items: readonly PsLayerItem[];
  /** Controlled selection when provided. */
  selectedIds?: readonly string[];
  /** Legacy single-selection callback, always called with the active item. */
  onSelect?: (id: string) => void;
  /** Full selection callback: ids plus the clicked/active item. */
  onSelectionChange?: (ids: readonly string[], activeId: string) => void;
  /** Called when the empty list background drops the selection. */
  onClearSelection?: () => void;
  /** Batch visibility request; already filtered to writable rows. */
  onToggleVisibility?: (ids: readonly string[], visible: boolean) => void;
  /** Batch lock request; already filtered to rows the request can change. */
  onToggleLock?: (ids: readonly string[], locked: boolean) => void;
  onRename?: (id: string, name: string) => void;
  /** Commits the final visual index (0 = front-most) of a pointer reorder. */
  onReorder?: (id: string, visualIndex: number) => void;
  /** Concise, human-readable hint for skipped locked members. */
  onNotice?: (message: string) => void;
  className?: string;
  /** Row classes such as 'layer-row' (page) or 'studio-row' (studio). */
  rowClassName?: string;
  ariaLabel?: string;
  testId?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  /** Extra top-bar content (opacity, lock). */
  toolbar?: ReactNode;
  /** PS-style compact bottom bar. */
  footer?: ReactNode;
  emptyText?: ReactNode;
  renderThumbnail?: (item: PsLayerItem) => ReactNode;
  /** End-of-row slot (mask, relink). Clicks never change the selection. */
  renderTrailing?: (item: PsLayerItem) => ReactNode;
  /** Defaults to true; the asset studio keeps its historical single selection. */
  multiSelect?: boolean;
  /** Defaults to true (a layer lock disables the eye); false keeps studio semantics. */
  lockBlocksVisibility?: boolean;
};

function PsEyeIcon({ visible }: { visible: boolean }) {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {visible ? (
        <>
          <path d="M1.5 8s2.4-4 6.5-4 6.5 4 6.5 4-2.4 4-6.5 4-6.5-4-6.5-4Z" />
          <circle cx="8" cy="8" r="2" fill="currentColor" stroke="none" />
        </>
      ) : (
        <>
          <path d="M2 8s2.4-3.5 6-3.5c1.1 0 2.1.3 3 .8M14 8s-2.4 3.5-6 3.5c-1.1 0-2.1-.3-3-.8" />
          <path d="M2.5 2.5 13.5 13.5" />
        </>
      )}
    </svg>
  );
}

function PsLockIcon({ locked }: { locked: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="7" width="9" height="7" rx="1.5" />
      <path d={locked ? 'M5 7V5a3 3 0 0 1 6 0v2' : 'M5 7V5a3 3 0 0 1 5.8-1'} />
    </svg>
  );
}

export function PsLayersList({
  items,
  selectedIds,
  onSelect,
  onSelectionChange,
  onClearSelection,
  onToggleVisibility,
  onToggleLock,
  onRename,
  onReorder,
  onNotice,
  className,
  rowClassName,
  ariaLabel = '图层',
  testId = 'ps-layers-list',
  searchable = true,
  searchPlaceholder = '搜索图层',
  toolbar,
  footer,
  emptyText,
  renderThumbnail,
  renderTrailing,
  multiSelect = true,
  lockBlocksVisibility = true,
}: PsLayersListProps) {
  const controlled = selectedIds !== undefined;
  const [ownSelection, setOwnSelection] = useState<string[]>([]);
  const selection = useMemo(
    () => (controlled ? [...(selectedIds ?? [])] : ownSelection),
    [controlled, selectedIds, ownSelection],
  );
  const [anchor, setAnchor] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [painting, setPainting] = useState<string[]>([]);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; before: boolean } | null>(null);
  const renameDone = useRef(false);
  const editingRef = useRef<string | null>(null);
  const activeGesture = useRef<AbortController | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const order = useMemo(() => items.map((item) => item.id), [items]);
  const visibleItems = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return items;
    return items.filter((item) => item.name.toLowerCase().includes(needle));
  }, [items, query]);
  // Escape from a rename box never reaches the editor shortcuts: the input
  // stops propagation and the global handlers already ignore editing hosts.
  // An external (canvas) single selection becomes the new Shift anchor.
  useEffect(() => {
    if (selection.length === 1 && anchor !== selection[0]) setAnchor(selection[0]);
  }, [selection, anchor]);
  useEffect(() => {
    if (editingId && !items.some((item) => item.id === editingId)) {
      editingRef.current = null;
      setEditingId(null);
    }
  }, [editingId, items]);
  useEffect(() => () => activeGesture.current?.abort(), []);

  function commitSelection(next: string[], activeId: string) {
    if (!controlled) setOwnSelection(next);
    const active = activeId || '';
    setAnchor(active || null);
    onSelect?.(active);
    onSelectionChange?.(next, active);
  }

  function selectionMode(event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) {
    if (!multiSelect) return 'single' as const;
    if (event.shiftKey) return 'range' as const;
    if (event.ctrlKey || event.metaKey) return 'toggle' as const;
    return 'single' as const;
  }

  function selectRow(event: React.MouseEvent, id: string) {
    if (editingRef.current) return;
    const next = nextSelection(order, selection, anchor, id, selectionMode(event));
    // Toggling the active row off keeps the last surviving row active.
    const active = next.includes(id) ? id : (next[next.length - 1] ?? '');
    commitSelection(next, active);
  }

  function clearSelection() {
    if (!selection.length && !anchor) return;
    if (!controlled) setOwnSelection([]);
    setAnchor(null);
    onSelect?.('');
    onSelectionChange?.([], '');
    onClearSelection?.();
  }

  function toggleVisibility(requested: readonly string[], visible: boolean) {
    const { ids: targets, skipped } = visibilityTargets(
      itemsRef.current,
      requested,
      lockBlocksVisibility,
    );
    if (!targets.length) {
      onNotice?.('图层已锁定，无法更改显隐');
      return;
    }
    if (skipped) onNotice?.('已跳过 ' + skipped + ' 个锁定图层');
    onToggleVisibility?.(targets, visible);
  }

  function toggleLock(requested: readonly string[], locked: boolean) {
    // Already-locked rows stay untouched and silent; only an unchangeable
    // track lock deserves a hint.
    const { ids: targets, trackBlocked } = lockTargets(itemsRef.current, requested, locked);
    if (!targets.length) {
      onNotice?.(locked ? '所选图层已锁定' : '所选图层没有可解除的图层锁');
      return;
    }
    if (trackBlocked) onNotice?.('已跳过 ' + trackBlocked + ' 个轨锁图层');
    onToggleLock?.(targets, locked);
  }

  /** One eye click inside a multi-selection acts on the whole selection. */
  function rowVisibilityTarget(item: PsLayerItem) {
    return selection.includes(item.id) ? selection : [item.id];
  }

  function listenForGesture(
    event: React.PointerEvent<HTMLButtonElement>,
    move: (next: PointerEvent) => void,
    end: (next: PointerEvent | null) => void,
  ) {
    const owner = event.currentTarget.ownerDocument.defaultView;
    if (!owner) return;
    const controller = new AbortController();
    activeGesture.current = controller;
    const { pointerId } = event;
    const finish = (next: PointerEvent | null) => {
      controller.abort();
      activeGesture.current = null;
      end(next);
    };
    const options = { signal: controller.signal };
    owner.addEventListener(
      'pointermove',
      (next) => {
        if (next.pointerId === pointerId) move(next);
      },
      options,
    );
    owner.addEventListener(
      'pointerup',
      (next) => {
        if (next.pointerId === pointerId) finish(next);
      },
      options,
    );
    owner.addEventListener(
      'pointercancel',
      (next) => {
        if (next.pointerId === pointerId) finish(null);
      },
      options,
    );
    owner.addEventListener('blur', () => finish(null), options);
    owner.addEventListener(
      'keydown',
      (next) => {
        if (next.key !== 'Escape') return;
        next.preventDefault();
        next.stopPropagation();
        finish(null);
      },
      { ...options, capture: true },
    );
  }

  function startPaint(event: React.PointerEvent<HTMLButtonElement>, item: PsLayerItem) {
    if (
      event.button !== 0 ||
      activeGesture.current ||
      item.readOnly ||
      (lockBlocksVisibility && item.locked)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    const scope = event.currentTarget.closest<HTMLElement>('.ps-layers-scroll');
    const state = {
      visible: !item.visible,
      ids: [item.id] as string[],
      skipped: 0,
      seen: new Set<string>([item.id]),
    };
    const { clientX, clientY } = event;
    let dragged = false;
    setPainting([item.id]);
    const onMove = (move: PointerEvent) => {
      if (!dragged && Math.hypot(move.clientX - clientX, move.clientY - clientY) < 3) return;
      dragged = true;
      const id = rowAtPoint(scope, move.clientX, move.clientY)?.dataset.itemId;
      if (!id || state.seen.has(id)) return;
      state.seen.add(id);
      const target = itemsRef.current.find((entry) => entry.id === id);
      if (!target) return;
      if (target.readOnly || (lockBlocksVisibility && target.locked)) {
        state.skipped += 1;
        return;
      }
      if (target.visible === state.visible) return;
      state.ids.push(id);
      setPainting([...state.ids]);
    };
    listenForGesture(event, onMove, (up) => {
      setPainting([]);
      if (!up) return;
      toggleVisibility(dragged ? state.ids : rowVisibilityTarget(item), state.visible);
      if (state.skipped) onNotice?.('已跳过 ' + state.skipped + ' 个锁定图层');
    });
  }

  function startReorder(event: React.PointerEvent<HTMLButtonElement>, item: PsLayerItem) {
    if (
      event.button !== 0 ||
      activeGesture.current ||
      !onReorder ||
      item.locked ||
      item.readOnly ||
      query.trim() !== ''
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    const scope = event.currentTarget.closest<HTMLElement>('.ps-layers-scroll');
    setDragging(item.id);
    const state: { id: string; overId: string; before: boolean } = {
      id: item.id,
      overId: '',
      before: true,
    };
    const track = (x: number, y: number) => {
      const element = rowAtPoint(scope, x, y);
      const overId = element?.dataset.itemId;
      if (!element || !overId || overId === state.id) {
        state.overId = '';
        setDrop(null);
        return;
      }
      const rect = element.getBoundingClientRect();
      state.overId = overId;
      state.before = y < rect.top + rect.height / 2;
      setDrop({ id: overId, before: state.before });
    };
    listenForGesture(
      event,
      (move) => track(move.clientX, move.clientY),
      (up) => {
        if (up) track(up.clientX, up.clientY);
        setDragging(null);
        setDrop(null);
        if (!up || !state.overId) return;
        const index = planReorder(order, state.id, state.overId, state.before);
        if (index !== null) onReorder?.(state.id, index);
      },
    );
  }

  function beginRename(item: PsLayerItem) {
    if (!onRename || item.locked || item.readOnly) return;
    renameDone.current = false;
    editingRef.current = item.id;
    setDraftName(item.name);
    setEditingId(item.id);
  }

  function commitRename(item: PsLayerItem) {
    if (renameDone.current) return;
    renameDone.current = true;
    editingRef.current = null;
    setEditingId(null);
    const name = draftName.trim();
    if (name && name !== item.name) onRename?.(item.id, name);
  }

  function cancelRename() {
    renameDone.current = true;
    editingRef.current = null;
    setEditingId(null);
  }

  const rowClass = (item: PsLayerItem, selected: boolean) =>
    [
      rowClassName || '',
      selected ? 'active' : '',
      item.muted ? 'muted' : '',
      item.readOnly ? 'locked' : '',
    ]
      .filter(Boolean)
      .join(' ');
  return (
    <section
      className={['ps-layers-list', className || ''].filter(Boolean).join(' ')}
      data-testid={testId}
      aria-label={ariaLabel}
    >
      <div className="ps-layers-toolbar">
        {searchable ? (
          <input
            className="ps-layers-search"
            type="search"
            value={query}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
          />
        ) : null}
        {toolbar}
      </div>
      <div
        className="ps-layers-scroll"
        onClick={(event) => {
          if ((event.target as Element).closest('[data-testid=ps-layer-row]')) return;
          clearSelection();
        }}
      >
        {visibleItems.map((item) => {
          const selected = selection.includes(item.id);
          const isEditing = editingId === item.id;
          const preview = firstLine(item.textPreview);
          const blocked = item.locked || item.readOnly;
          const eyeBlocked = item.readOnly || (lockBlocksVisibility && item.locked);
          return (
            <div
              className={rowClass(item, selected)}
              key={item.id}
              data-testid="ps-layer-row"
              data-item-id={item.id}
              data-selected={selected ? 'true' : 'false'}
              data-kind={item.kind}
              data-visible={item.visible ? 'true' : 'false'}
              data-locked={item.locked ? 'true' : 'false'}
              data-read-only={item.readOnly ? 'true' : 'false'}
              data-dragging={dragging === item.id ? 'true' : undefined}
              data-drop-before={drop?.id === item.id && drop.before ? 'true' : undefined}
              data-drop-after={drop?.id === item.id && !drop.before ? 'true' : undefined}
              data-painting={painting.includes(item.id) ? 'true' : undefined}
              onClick={(event) => selectRow(event, item.id)}
            >
              <span className="ps-layer-thumb" aria-hidden="true">
                {renderThumbnail ? (
                  renderThumbnail(item)
                ) : item.thumbnailUrl ? (
                  <img
                    src={item.thumbnailUrl}
                    alt=""
                    draggable={false}
                    style={
                      psThumbnailStyle(item.thumbnailCrop) ?? {
                        width: '100%',
                        height: '100%',
                        objectFit: 'contain',
                      }
                    }
                  />
                ) : (
                  <span className="ps-layer-glyph">{kindGlyph(item.kind)}</span>
                )}
              </span>
              <span className="ps-layer-main">
                {isEditing ? (
                  <input
                    className="ps-layer-rename"
                    aria-label={'重命名 ' + item.name}
                    autoFocus
                    value={draftName}
                    onChange={(event) => setDraftName(event.target.value)}
                    onClick={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    onKeyDown={(event) => {
                      event.stopPropagation();
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        commitRename(item);
                      } else if (event.key === 'Escape') {
                        event.preventDefault();
                        cancelRename();
                      }
                    }}
                    onBlur={() => commitRename(item)}
                  />
                ) : (
                  <button
                    type="button"
                    className="layer-name"
                    data-testid="ps-layer-name"
                    aria-pressed={selected}
                    title={item.name}
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      beginRename(item);
                    }}
                  >
                    {item.name}
                  </button>
                )}
                {preview || (item.badges && item.badges.length > 0) || renderTrailing ? (
                  <span className="ps-layer-meta">
                    {preview ? <span className="ps-layer-preview">{preview}</span> : null}
                    {(item.badges ?? []).map((badge, index) => (
                      <span
                        className={'ps-layer-badge' + (badge.tone ? ' ' + badge.tone : '')}
                        key={badge.label + index}
                        title={badge.title ?? badge.label}
                      >
                        {badge.label}
                      </span>
                    ))}
                    {renderTrailing ? (
                      <span
                        className="ps-layer-trailing"
                        onClick={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                      >
                        {renderTrailing(item)}
                      </span>
                    ) : null}
                  </span>
                ) : null}
              </span>
              <span className="ps-layer-controls">
                {onReorder ? (
                  <button
                    type="button"
                    className="ps-layer-drag"
                    data-testid="ps-layer-reorder-handle"
                    aria-label={'拖动排序 ' + item.name}
                    title={
                      blocked
                        ? '锁定图层不可拖拽'
                        : query.trim()
                          ? '清除搜索后可拖拽排序'
                          : '拖动调整堆叠顺序'
                    }
                    disabled={blocked || query.trim() !== ''}
                    onPointerDown={(event) => startReorder(event, item)}
                    onClick={(event) => event.stopPropagation()}
                  >
                    {'\u283f'}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="ps-layer-eye"
                  data-testid="ps-layer-visibility"
                  aria-label={(item.visible ? '隐藏 ' : '显示 ') + item.name}
                  aria-pressed={item.visible}
                  title={
                    item.readOnly
                      ? '所在对象轨已锁定'
                      : item.locked
                        ? '图层已锁定，先解锁再更改显隐'
                        : item.visible
                          ? '隐藏图层（可拖过连续行批量显隐）'
                          : '显示图层（可拖过连续行批量显隐）'
                  }
                  disabled={eyeBlocked}
                  onPointerDown={(event) => startPaint(event, item)}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (event.detail === 0)
                      toggleVisibility(rowVisibilityTarget(item), !item.visible);
                  }}
                >
                  <PsEyeIcon visible={item.visible} />
                </button>
                <button
                  type="button"
                  className="ps-layer-lock"
                  data-testid="ps-layer-lock"
                  aria-label={'锁定 ' + item.name}
                  aria-pressed={item.locked}
                  disabled={Boolean(item.readOnly && !item.locked)}
                  title={
                    item.locked ? '解除图层锁' : item.readOnly ? '所在对象轨已锁定' : '锁定图层'
                  }
                  onClick={(event) => {
                    event.stopPropagation();
                    const targets = selection.includes(item.id) ? selection : [item.id];
                    const actionable = targets.filter((id) => {
                      const entry = itemsRef.current.find((candidate) => candidate.id === id);
                      return Boolean(entry && (!entry.readOnly || entry.locked));
                    });
                    const shouldLock =
                      actionable.length > 0
                        ? actionable.some(
                            (id) => !itemsRef.current.find((entry) => entry.id === id)?.locked,
                          )
                        : true;
                    toggleLock(targets, shouldLock);
                  }}
                >
                  <PsLockIcon locked={item.locked} />
                </button>
              </span>
            </div>
          );
        })}
        {!items.length ? <p className="ps-layers-empty empty-note">{emptyText}</p> : null}
        {items.length > 0 && !visibleItems.length ? (
          <p className="ps-layers-empty empty-note">没有匹配的图层</p>
        ) : null}
      </div>
      {footer ? <div className="ps-layers-footer">{footer}</div> : null}
    </section>
  );
}
