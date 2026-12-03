import { createPortal } from 'react-dom';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react';
import type { Command, Page, Project } from '../core/project';
import { pageExtent } from '../core/timeline-model';
import { TimelineGlobalAudioHeads } from './TimelineGlobalAudio';
import { roundMilliseconds } from '../core/timeline-model';
import { scrubTimeline } from './scrubTimeline';
import type { TrackFamily } from './timeline-gestures';
import {
  audioTrackLabel,
  clamp,
  DIVIDER_HEIGHT,
  formatSeconds,
  formatTimecode,
  trackLabel,
} from './timeline-scale';

export type NoticePoint = { x: number; y: number };
export type TimelineMessage = NoticePoint & { doc: Document; text: string };
export type MenuAction = { label: string; disabled?: boolean; run: () => void };
export type TimelineMenu = { doc: Document; x: number; y: number; actions: MenuAction[] };

export function FloatingNotice({ message }: { message: TimelineMessage }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const viewport = message.doc.documentElement;
    const left = clamp(message.x + 12, 4, viewport.clientWidth - el.offsetWidth - 4);
    const below = message.y + 16;
    const top =
      below + el.offsetHeight + 4 <= viewport.clientHeight
        ? below
        : Math.max(4, message.y - el.offsetHeight - 8);
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }, [message]);
  return createPortal(
    <div className="timeline-notice" ref={ref} role="status">
      {message.text}
    </div>,
    message.doc.body,
  );
}

function TrackArrows({
  label,
  index,
  count,
  locked,
  move,
}: {
  label: string;
  index: number;
  count: number;
  locked: boolean;
  move: (index: number) => void;
}) {
  return (
    <span className="timeline-track-arrows">
      {([-1, 1] as const).map((step) => {
        const action = step === -1 ? '上移一层' : '下移一层';
        return (
          <button
            type="button"
            key={step}
            title={action}
            aria-label={label + ' ' + action}
            disabled={locked || index + step < 0 || index + step >= count}
            onClick={() => move(index + step)}
          >
            <svg width="10" height="8" viewBox="0 0 10 8" aria-hidden="true">
              <path
                d={step === -1 ? 'M1.5 6 5 2.5 8.5 6' : 'M1.5 2 5 5.5 8.5 2'}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              />
            </svg>
          </button>
        );
      })}
    </span>
  );
}

function TrackLock({ locked }: { locked: boolean }) {
  return (
    <svg
      width="14"
      height="14"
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

/**
 * Compact dB fader for an audio track head. Dragging updates only local state;
 * a single track.patch is committed on pointer release / blur / arrow key so
 * one gesture stays one undo step.
 */
function AudioFader({
  value,
  label,
  disabled,
  onCommit,
}: {
  value: number;
  label: string;
  disabled: boolean;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  const latest = useRef(value);
  useEffect(() => {
    setDraft(value);
    latest.current = value;
  }, [value]);
  function commit() {
    const next = Math.round(latest.current * 10) / 10;
    if (Math.abs(next - value) >= 0.05) onCommit(next);
  }
  return (
    <span className="timeline-fader">
      <input
        type="range"
        className="timeline-track-fader"
        min={-60}
        max={6}
        step={0.5}
        value={draft}
        disabled={disabled}
        aria-label={label}
        aria-valuetext={draft.toFixed(1) + ' dB'}
        title={label + '：' + draft.toFixed(1) + ' dB'}
        onChange={(event) => {
          const next = Number(event.currentTarget.value);
          latest.current = next;
          setDraft(next);
        }}
        onPointerUp={commit}
        onBlur={commit}
        onKeyUp={(event) => {
          if (
            event.key === 'ArrowLeft' ||
            event.key === 'ArrowRight' ||
            event.key === 'Home' ||
            event.key === 'End' ||
            event.key === 'PageUp' ||
            event.key === 'PageDown'
          )
            commit();
        }}
      />
      <span className="timeline-fader-value" aria-hidden="true">
        {draft.toFixed(1)} dB
      </span>
    </span>
  );
}

export function VerticalRange({
  label,
  testId,
  rows,
  rowHeight,
  scroll,
  onScroll,
  onRowHeight,
}: {
  label: string;
  testId: string;
  rows: number;
  rowHeight: number;
  scroll: number;
  onScroll: (value: number) => void;
  onRowHeight: (value: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(120);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) =>
      setHeight(Math.max(20, entry.contentRect.height)),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const total = Math.max(1, rows * rowHeight);
  const maxScroll = Math.max(0, total - height);
  const thumbHeight = clamp((height * height) / Math.max(total, height), 16, height);
  const thumbTop = maxScroll > 0 ? (scroll / maxScroll) * (height - thumbHeight) : 0;

  function begin(event: ReactPointerEvent<HTMLElement>, mode: 'pan' | 'top' | 'bottom') {
    const inputWindow = event.currentTarget.ownerDocument.defaultView ?? window;
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const startY = event.clientY;
    const startScroll = scroll;
    const startRow = rowHeight;
    const move = (moveEvent: PointerEvent) => {
      const dy = moveEvent.clientY - startY;
      if (mode === 'pan') {
        const delta = height - thumbHeight > 0 ? (dy / (height - thumbHeight)) * maxScroll : 0;
        onScroll(clamp(startScroll + delta, 0, maxScroll));
      } else {
        onRowHeight(clamp(startRow + (mode === 'top' ? dy : -dy) * 0.35, 24, 84));
      }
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

  return (
    <div
      ref={ref}
      className="timeline-vrange"
      data-testid={testId}
      role="scrollbar"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={Math.round(maxScroll)}
      aria-valuenow={Math.round(scroll)}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === '+' || event.key === '=' || event.key === '-') {
          event.preventDefault();
          onRowHeight(clamp(rowHeight + (event.key === '-' ? -4 : 4), 24, 84));
          return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const step = event.shiftKey ? rowHeight : 24;
          onScroll(clamp(scroll + (event.key === 'ArrowDown' ? step : -step), 0, maxScroll));
        }
      }}
    >
      <div
        className="timeline-vthumb"
        style={{ top: thumbTop, height: thumbHeight }}
        onPointerDown={(event) => begin(event, 'pan')}
      >
        <span
          className="timeline-vhandle top"
          role="button"
          aria-label={label + ' 上端'}
          tabIndex={-1}
          onPointerDown={(event) => begin(event, 'top')}
        />
        <span
          className="timeline-vhandle bottom"
          role="button"
          aria-label={label + ' 下端'}
          tabIndex={-1}
          onPointerDown={(event) => begin(event, 'bottom')}
        />
      </div>
    </div>
  );
}

export function TimelineRuler({
  page,
  duration,
  time,
  view,
  editingEnd,
  span,
  cssPx,
  tickStep,
  ticks,
  minorTicks,
  withinView,
  currentX,
  rangeRef,
  setView,
  setRangeExtent,
  setPlaying,
  onTime,
}: {
  page: Page;
  duration: number;
  time: number;
  view: { start: number; end: number };
  editingEnd: number;
  span: number;
  cssPx: number;
  tickStep: number;
  ticks: number[];
  minorTicks: number[];
  withinView: boolean;
  currentX: number;
  rangeRef: RefObject<HTMLDivElement | null>;
  setView: (
    next:
      | { start: number; end: number }
      | ((c: { start: number; end: number }) => { start: number; end: number }),
  ) => void;
  setRangeExtent: (value: number) => void;
  setPlaying: (value: boolean) => void;
  onTime: (time: number) => void;
}) {
  function beginRangeDrag(event: ReactPointerEvent<HTMLElement>, mode: 'pan' | 'left' | 'right') {
    const inputWindow = event.currentTarget.ownerDocument.defaultView ?? window;
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = rangeRef.current?.querySelector('.timeline-range-track')?.getBoundingClientRect();
    if (!rect) return;
    const startX = event.clientX;
    const original = { ...view };
    setRangeExtent(editingEnd);
    const minimum = Math.min(editingEnd, 0.5);
    const move = (moveEvent: PointerEvent) => {
      const delta = ((moveEvent.clientX - startX) / rect.width) * editingEnd;
      if (mode === 'pan') {
        const shift = clamp(delta, -original.start, editingEnd - original.end);
        setView({ start: original.start + shift, end: original.end + shift });
      } else if (mode === 'left') {
        setView({
          start: clamp(original.start + delta, 0, original.end - minimum),
          end: original.end,
        });
      } else {
        const nextEnd = clamp(original.end + delta, original.start + minimum, editingEnd);
        setView({ start: original.start, end: nextEnd });
      }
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

  return (
    <>
      <div className="timeline-range-row">
        <div
          className="timeline-range"
          ref={rangeRef}
          data-testid="timeline-range-horizontal"
          role="slider"
          tabIndex={0}
          aria-label="时间范围"
          aria-valuemin={0}
          aria-valuemax={editingEnd}
          aria-valuenow={Number(view.start.toFixed(2))}
          aria-valuetext={formatSeconds(view.start) + ' 至 ' + formatSeconds(view.end)}
          onWheel={(event) => {
            if (!event.deltaY) return;
            event.stopPropagation();
            setRangeExtent(editingEnd);
            setView((current) => {
              const width = current.end - current.start;
              const next = clamp(width * (event.deltaY > 0 ? 1.25 : 0.8), 0.5, editingEnd);
              const anchor = clamp(time, current.start, current.end);
              const start = clamp(
                anchor - ((anchor - current.start) * next) / width,
                0,
                editingEnd - next,
              );
              return { start, end: start + next };
            });
          }}
          onKeyDown={(event) => {
            const step = (view.end - view.start) * (event.shiftKey ? 0.5 : 0.1);
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.preventDefault();
              const direction = event.key === 'ArrowRight' ? 1 : -1;
              const start = clamp(view.start + direction * step, 0, editingEnd - span);
              setView({ start, end: start + span });
            } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault();
              const delta = event.key === 'ArrowDown' ? step : -step;
              setView({
                start: view.start,
                end: clamp(view.end + delta, view.start + 0.5, editingEnd),
              });
            }
          }}
        >
          <div className="timeline-range-track">
            <div
              className="timeline-range-thumb"
              style={{
                left: (view.start / editingEnd) * 100 + '%',
                width: ((view.end - view.start) / editingEnd) * 100 + '%',
              }}
              onPointerDown={(event) => beginRangeDrag(event, 'pan')}
            >
              <span
                className="timeline-range-handle start"
                role="button"
                aria-label="时间范围起点"
                onPointerDown={(event) => beginRangeDrag(event, 'left')}
              />
              <span
                className="timeline-range-handle end"
                role="button"
                aria-label="时间范围终点"
                onPointerDown={(event) => beginRangeDrag(event, 'right')}
              />
            </div>
            <span
              className="timeline-range-playhead"
              style={{ left: (time / editingEnd) * 100 + '%' }}
            />
          </div>
        </div>
      </div>
      <div
        className="timeline-ruler"
        data-testid="timeline-ruler"
        role="slider"
        tabIndex={0}
        aria-label="播放头"
        aria-valuemin={0}
        aria-valuemax={editingEnd}
        aria-valuenow={Number(time.toFixed(3))}
        aria-valuetext={formatTimecode(time)}
        onPointerDown={(event) =>
          scrubTimeline(
            event,
            view,
            (value) => {
              setPlaying(false);
              onTime(roundMilliseconds(value));
            },
            page.layers.some((layer) => layer.duration === null)
              ? duration
              : pageExtent({ ...page, minimumDuration: undefined }),
            setView,
          )
        }
      >
        {minorTicks.map((tick) => (
          <span
            key={'minor-' + tick}
            className="timeline-subtick"
            style={{ left: (tick - view.start) * cssPx }}
            aria-hidden="true"
          />
        ))}
        {ticks.map((tick) => (
          <span key={tick} className="timeline-tick" style={{ left: (tick - view.start) * cssPx }}>
            {tickStep < 1 ? formatTimecode(tick) : formatTimecode(tick).slice(0, 8)}
          </span>
        ))}
        {withinView && (
          <span
            className="timeline-playhead-handle"
            style={{ left: currentX }}
            aria-hidden="true"
          />
        )}
      </div>
    </>
  );
}

export function TimelineTrackHeads({
  project,
  page,
  onCommand,
  globalAudioPreviewEnabled,
  onGlobalAudioPreviewEnabled,
  onFocusAudioCue,
  split,
  objectRowHeight,
  audioRowHeight,
  objectBottomOffset,
  audioScroll,
  activeTrackId,
  renaming,
  insertLine,
  skipHeadClick,
  setRenaming,
  setInsertLine,
  selectTrack,
  patchTrack,
  reorderTrack,
}: {
  project: Project;
  page: Page;
  onCommand: (command: Command) => void;
  globalAudioPreviewEnabled: boolean;
  onGlobalAudioPreviewEnabled: (enabled: boolean) => void;
  onFocusAudioCue: (cueId: string) => void;
  split: number;
  objectRowHeight: number;
  audioRowHeight: number;
  objectBottomOffset: number;
  audioScroll: number;
  activeTrackId: string | undefined;
  renaming: string | null;
  insertLine: { id: string; after: boolean } | null;
  skipHeadClick: RefObject<boolean>;
  setRenaming: (id: string | null) => void;
  setInsertLine: (line: { id: string; after: boolean } | null) => void;
  selectTrack: (trackId: string) => void;
  patchTrack: (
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
  ) => void;
  reorderTrack: (group: TrackFamily, trackId: string, toIndex: number) => void;
}) {
  function renameField(group: TrackFamily, track: { id: string; name: string }) {
    return (
      <input
        autoFocus
        aria-label="轨道名称"
        style={{ flex: 1, minWidth: 0, width: 0 }}
        defaultValue={track.name}
        maxLength={300}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            e.currentTarget.value = track.name;
            e.currentTarget.blur();
          }
        }}
        onBlur={(e) => {
          const name = e.currentTarget.value.trim();
          setRenaming(null);
          if (name && name !== track.name) patchTrack(group, track.id, { name });
        }}
      />
    );
  }

  function dragHead(group: TrackFamily, id: string, locked: boolean) {
    return {
      draggable: false,
      onClick() {
        if (!skipHeadClick.current) selectTrack(id);
      },
      onPointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
        if (event.button !== 0) return;
        skipHeadClick.current = false;
        if (locked) return;
        const button = event.currentTarget;
        const doc = button.ownerDocument;
        const pointer = event.pointerId;
        const start = event.clientY;
        const tracks = group === 'object' ? page.objectTracks : page.audioTracks;
        const from = tracks.findIndex((t) => t.id === id);
        const groupHeads = button.closest('.timeline-heads');
        function targetAt(e: PointerEvent) {
          const row = doc
            .elementFromPoint(e.clientX, e.clientY)
            ?.closest<HTMLElement>('.timeline-head-row');
          if (!row || !groupHeads?.contains(row)) return null;
          const index = tracks.findIndex((t) => t.id === row.dataset.trackId);
          if (index < 0 || index === from) return null;
          const rect = row.getBoundingClientRect();
          const offset = e.clientY - rect.top - rect.height / 2;
          const after = Math.abs(offset) <= 3 ? index > from : offset > 0;
          return { id: tracks[index].id, after, to: index + Number(after) - Number(index > from) };
        }
        function move(e: PointerEvent) {
          if (e.pointerId !== pointer) return;
          if (!skipHeadClick.current && Math.abs(e.clientY - start) < 4) return;
          skipHeadClick.current = true;
          setInsertLine(targetAt(e));
        }
        function finish(e: PointerEvent) {
          if (e.pointerId !== pointer) return;
          const target = e.type === 'pointerup' && skipHeadClick.current ? targetAt(e) : null;
          button.removeEventListener('pointermove', move);
          button.removeEventListener('pointerup', finish);
          button.removeEventListener('lostpointercapture', finish);
          setInsertLine(null);
          if (target) reorderTrack(group, id, target.to);
        }
        button.setPointerCapture(pointer);
        button.addEventListener('pointermove', move);
        button.addEventListener('pointerup', finish);
        button.addEventListener('lostpointercapture', finish);
      },
    };
  }

  return (
    <>
      <div className="timeline-heads object" style={{ flexGrow: split, flexBasis: 0 }}>
        <div
          className="timeline-heads-inner"
          style={{
            top: 'auto',
            bottom: -objectBottomOffset,
          }}
        >
          {page.objectTracks.map((track, index) => {
            const number = page.objectTracks.length - index;
            return (
              <div
                className={
                  'timeline-head-row' +
                  (activeTrackId === track.id ? ' active' : '') +
                  (track.visible ? '' : ' muted') +
                  (track.locked ? ' locked' : '')
                }
                style={{ height: objectRowHeight }}
                key={track.id}
                data-testid="timeline-object-track-head"
                data-track-id={track.id}
                data-insert={
                  insertLine?.id === track.id ? (insertLine.after ? 'after' : 'before') : undefined
                }
              >
                {renaming === track.id ? (
                  renameField('object', track)
                ) : (
                  <button
                    type="button"
                    className="timeline-track-select"
                    onDoubleClick={() => setRenaming(track.id)}
                    title={track.name + ' · 对象 ' + number}
                    {...dragHead('object', track.id, track.locked)}
                  >
                    <span className="timeline-track-index">对象 {number}</span>
                    <strong>{track.name}</strong>
                  </button>
                )}
                <TrackArrows
                  label={trackLabel(page.objectTracks.length, index)}
                  index={index}
                  count={page.objectTracks.length}
                  locked={track.locked}
                  move={(to) => reorderTrack('object', track.id, to)}
                />
                <button
                  type="button"
                  className="timeline-track-toggle"
                  aria-label={(track.visible ? '隐藏' : '显示') + '对象轨 ' + number}
                  title={track.visible ? '隐藏整轨对象' : '显示整轨对象'}
                  onClick={() => patchTrack('object', track.id, { visible: !track.visible })}
                >
                  {track.visible ? '◉' : '○'}
                </button>
                <button
                  type="button"
                  className="timeline-track-toggle"
                  aria-label={(track.locked ? '解锁' : '锁定') + '对象轨 ' + number}
                  title={track.locked ? '解锁轨道' : '锁定轨道'}
                  onClick={() => patchTrack('object', track.id, { locked: !track.locked })}
                >
                  <TrackLock locked={track.locked} />
                </button>
              </div>
            );
          })}
        </div>
      </div>
      <div className="timeline-divider-spacer" style={{ height: DIVIDER_HEIGHT }} />
      <div className="timeline-heads audio" style={{ flexGrow: 1 - split, flexBasis: 0 }}>
        <TimelineGlobalAudioHeads
          project={project}
          page={page}
          onCommand={onCommand}
          previewEnabled={globalAudioPreviewEnabled}
          onPreviewEnabled={onGlobalAudioPreviewEnabled}
          onFocusCue={onFocusAudioCue}
        />
        <div className="timeline-heads-scroll">
          <div className="timeline-heads-inner" style={{ top: -audioScroll }}>
            {page.audioTracks.map((track, index) => (
              <div
                className={
                  'timeline-head-row audio' +
                  (activeTrackId === track.id ? ' active' : '') +
                  (track.muted ? ' muted' : '') +
                  (track.locked ? ' locked' : '')
                }
                style={{ height: audioRowHeight }}
                key={track.id}
                data-testid="timeline-audio-track-head"
                data-track-id={track.id}
                data-insert={
                  insertLine?.id === track.id ? (insertLine.after ? 'after' : 'before') : undefined
                }
              >
                {renaming === track.id ? (
                  renameField('audio', track)
                ) : (
                  <button
                    type="button"
                    className="timeline-track-select"
                    onDoubleClick={() => setRenaming(track.id)}
                    title={audioTrackLabel(index)}
                    {...dragHead('audio', track.id, track.locked)}
                  >
                    <span className="timeline-track-index">{audioTrackLabel(index)}</span>
                    <strong>{track.name}</strong>
                  </button>
                )}
                <TrackArrows
                  label={audioTrackLabel(index)}
                  index={index}
                  count={page.audioTracks.length}
                  locked={track.locked}
                  move={(to) => reorderTrack('audio', track.id, to)}
                />
                <button
                  type="button"
                  className="timeline-track-toggle"
                  aria-label={(track.muted ? '取消静音' : '静音') + '音频轨 ' + (index + 1)}
                  title={track.muted ? '取消静音' : '静音整轨'}
                  onClick={() => patchTrack('audio', track.id, { muted: !track.muted })}
                >
                  {track.muted ? '×' : '♫'}
                </button>
                <button
                  type="button"
                  className="timeline-track-toggle solo"
                  aria-label={(track.solo ? '关闭独奏' : '独奏') + '音频轨 ' + (index + 1)}
                  aria-pressed={track.solo === true}
                  title={track.solo ? '关闭独奏（仅该轨发声）' : '独奏该音频轨'}
                  onClick={() => patchTrack('audio', track.id, { solo: !track.solo })}
                >
                  S
                </button>
                <AudioFader
                  value={track.gainDb ?? 0}
                  label={'音频轨 ' + (index + 1) + ' 增益'}
                  disabled={track.locked}
                  onCommit={(gainDb) => patchTrack('audio', track.id, { gainDb })}
                />
                <button
                  type="button"
                  className="timeline-track-toggle"
                  aria-label={(track.locked ? '解锁' : '锁定') + '音频轨 ' + (index + 1)}
                  title={track.locked ? '解锁音频轨' : '锁定音频轨'}
                  onClick={() => patchTrack('audio', track.id, { locked: !track.locked })}
                >
                  <TrackLock locked={track.locked} />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}

export function TimelineDialogs({
  page,
  pendingDelete,
  deleteDialog,
  editingMarker,
  settingsMenu,
  settingsRef,
  showNames,
  showThumbnails,
  showWaveforms,
  showMarkers,
  menu,
  menuRef,
  setPendingDelete,
  setEditingMarker,
  setShowNames,
  setShowThumbnails,
  setShowWaveforms,
  setShowMarkers,
  setMenu,
  onCommand,
}: {
  page: Page;
  pendingDelete: {
    pageId: string;
    group: TrackFamily;
    trackId: string;
    label: string;
    count: number;
  } | null;
  deleteDialog: RefObject<HTMLDialogElement | null>;
  editingMarker: { id: string; label: string; color: string; note: string } | null;
  settingsMenu: { doc: Document; left: number; top: number } | null;
  settingsRef: RefObject<HTMLDivElement | null>;
  showNames: boolean;
  showThumbnails: boolean;
  showWaveforms: boolean;
  showMarkers: boolean;
  menu: TimelineMenu | null;
  menuRef: RefObject<HTMLDivElement | null>;
  setPendingDelete: (value: null) => void;
  setEditingMarker: (
    value: { id: string; label: string; color: string; note: string } | null,
  ) => void;
  setShowNames: (value: boolean) => void;
  setShowThumbnails: (value: boolean) => void;
  setShowWaveforms: (value: boolean) => void;
  setShowMarkers: (value: boolean) => void;
  setMenu: (value: TimelineMenu | null) => void;
  onCommand: (command: Command) => void;
}) {
  return (
    <>
      {pendingDelete && pendingDelete.pageId === page.id && (
        <dialog
          className="timeline-delete-dialog"
          ref={deleteDialog}
          aria-label="删除轨道"
          onCancel={() => setPendingDelete(null)}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <p>
            删除{pendingDelete.label}及其中的 {pendingDelete.count} 个片段？
          </p>
          <div>
            <button type="button" autoFocus onClick={() => setPendingDelete(null)}>
              取消
            </button>
            <button
              type="button"
              onClick={() => {
                onCommand({
                  type: 'track.delete',
                  pageId: page.id,
                  group: pendingDelete.group,
                  trackId: pendingDelete.trackId,
                });
                setPendingDelete(null);
              }}
            >
              删除
            </button>
          </div>
        </dialog>
      )}
      {editingMarker && (
        <form
          className="timeline-marker-editor"
          role="dialog"
          aria-modal="true"
          aria-label="编辑页面标记"
          onSubmit={(event) => {
            event.preventDefault();
            onCommand({
              type: 'marker.patch',
              pageId: page.id,
              markerId: editingMarker.id,
              patch: {
                label: editingMarker.label,
                color: editingMarker.color,
                note: editingMarker.note,
              },
            });
            setEditingMarker(null);
          }}
        >
          <label>
            名称
            <input
              autoFocus
              value={editingMarker.label}
              onChange={(event) =>
                setEditingMarker({ ...editingMarker, label: event.currentTarget.value })
              }
            />
          </label>
          <label>
            颜色
            <input
              type="color"
              value={editingMarker.color}
              onChange={(event) =>
                setEditingMarker({ ...editingMarker, color: event.currentTarget.value })
              }
            />
          </label>
          <label>
            备注
            <textarea
              value={editingMarker.note}
              onChange={(event) =>
                setEditingMarker({ ...editingMarker, note: event.currentTarget.value })
              }
            />
          </label>
          <div>
            <button type="button" onClick={() => setEditingMarker(null)}>
              取消
            </button>
            <button type="submit">保存标记</button>
          </div>
        </form>
      )}
      {settingsMenu &&
        createPortal(
          <div
            ref={settingsRef}
            className="timeline-display-menu"
            role="group"
            aria-label="时间线显示设置"
            style={{ left: settingsMenu.left, top: settingsMenu.top }}
          >
            <label>
              <input
                type="checkbox"
                checked={showNames}
                onChange={(event) => setShowNames(event.target.checked)}
              />
              片段名称
            </label>
            <label>
              <input
                type="checkbox"
                checked={showThumbnails}
                onChange={(event) => setShowThumbnails(event.target.checked)}
              />
              对象缩略图
            </label>
            <label>
              <input
                type="checkbox"
                checked={showWaveforms}
                onChange={(event) => setShowWaveforms(event.target.checked)}
              />
              音频波形
            </label>
            <label>
              <input
                type="checkbox"
                checked={showMarkers}
                onChange={(event) => setShowMarkers(event.target.checked)}
              />
              页面标记
            </label>
          </div>,
          settingsMenu.doc.body,
        )}
      {menu &&
        createPortal(
          <div
            className="timeline-context-menu"
            ref={menuRef}
            tabIndex={-1}
            role="menu"
            aria-label="时间线操作"
            style={{ left: menu.x, top: menu.y }}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setMenu(null);
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Escape') setMenu(null);
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const items = Array.from(
                  event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'),
                );
                if (!items.length) return;
                items[
                  (items.indexOf(event.target as HTMLButtonElement) +
                    (event.key === 'ArrowDown' ? 1 : -1) +
                    items.length) %
                    items.length
                ]?.focus();
              }
            }}
          >
            {menu.actions.map((action) => (
              <button
                type="button"
                role="menuitem"
                key={action.label}
                disabled={action.disabled}
                onClick={() => {
                  setMenu(null);
                  action.run();
                }}
              >
                {action.label}
              </button>
            ))}
          </div>,
          menu.doc.body,
        )}
    </>
  );
}
