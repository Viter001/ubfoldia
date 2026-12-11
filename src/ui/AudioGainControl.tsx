import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { MAX_AUDIO_GAIN_DB, MIN_AUDIO_GAIN_DB, clampAudioDb } from '../core/audio-effects';

/**
 * Shared mixer gain primitives used by the compact timeline head chip and the
 * PR-style channel strips. Keeping the scale, the text contract and the two
 * interactive surfaces in one module stops the head and the mixer from drifting
 * apart (same dB value, same undo step, same -∞ handling).
 */

/** Printed fader stops, top to bottom. The last stop is the silent -∞ end. */
export const GAIN_STOPS: readonly number[] = [15, 6, 0, -6, -12, -24, -48, -60];

/** Duck fader stops for the page-local -40 .. 0 dB override. */
export const DUCK_STOPS: readonly number[] = [0, -6, -12, -24, -40];

type GainPreview = (db: number | null, completed?: { expected: number; keepGain: boolean }) => void;
type CommitGain = (db: number) => void | Promise<unknown>;

function finishGainDrag(
  db: number,
  commit: CommitGain,
  preview?: GainPreview,
  onRevert?: () => void,
) {
  const receipt = commit(db);
  const finish = (keepGain: boolean) => {
    preview?.(null, { expected: db, keepGain });
    if (!keepGain) onRevert?.();
  };
  if (receipt && typeof (receipt as Promise<unknown>).then === 'function')
    void (receipt as Promise<unknown>).then(
      (result) => finish(Boolean(result)),
      () => finish(false),
    );
  else finish(true);
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

/** One decimal place is the schema-level precision shared by every gain control. */
export function roundGainDb(db: number): number {
  return Math.round(clampAudioDb(db) * 10) / 10;
}

/** Human dB label without the unit; -60 dB reads as -∞. */
export function formatGainDb(db: number): string {
  const value = Number.isFinite(db) ? db : 0;
  if (value <= MIN_AUDIO_GAIN_DB) return '-∞';
  const rounded = value.toFixed(1);
  return value > 0 ? '+' + rounded : rounded;
}

/** dB label with its unit, used by aria-valuetext and the chip tooltip. */
export function gainTextWithUnit(db: number): string {
  return formatGainDb(db) + ' dB';
}

/**
 * Parses an exact dB draft. Enter/blur commit through this: -∞ (also the
 * Unicode minus, -inf) is -60 dB, blank/lone-minus/garbage keep the previous
 * value instead of collapsing to 0 mid-typing, and the result is clamped.
 */
export function parseGainDbDraft(draft: string, fallback: number): number {
  const text = draft.trim().replace(/[−–]/g, '-');
  if (!text) return fallback;
  if (/^-?\s*(∞|inf(inity)?)$/i.test(text))
    return text.startsWith('-') ? MIN_AUDIO_GAIN_DB : MAX_AUDIO_GAIN_DB;
  const parsed = Number(text);
  if (!Number.isFinite(parsed)) return fallback;
  return roundGainDb(parsed);
}

/** Fader position 0 (top, +15 dB) .. 1 (bottom, -∞), linear between stops. */
export function gainDbToPosition(db: number, stops: readonly number[] = GAIN_STOPS): number {
  const value = clampAudioDb(db);
  const span = Math.max(1, stops.length - 1);
  if (value >= stops[0]) return 0;
  if (value <= stops[stops.length - 1]) return 1;
  for (let index = 1; index < stops.length; index += 1) {
    const high = stops[index - 1];
    const low = stops[index];
    if (value >= low) {
      const within = (high - value) / (high - low);
      return (index - 1 + clamp(within, 0, 1)) / span;
    }
  }
  return 1;
}

/** Inverse of {@link gainDbToPosition}, rounded to the shared 0.1 dB precision. */
export function positionToGainDb(position: number, stops: readonly number[] = GAIN_STOPS): number {
  const span = Math.max(1, stops.length - 1);
  const scaled = clamp(position, 0, 1) * span;
  const index = Math.min(stops.length - 1, Math.floor(scaled));
  const within = scaled - index;
  const high = stops[index];
  const low = stops[Math.min(stops.length - 1, index + 1)];
  return roundGainDb(high + (low - high) * within);
}

/**
 * Exact dB text field shared by the mixer strip footer and the track-head
 * editor. One Enter/blur commits once; Escape restores the stored value.
 */
export function GainValueInput({
  value,
  label,
  testId,
  className,
  disabled = false,
  autoFocus = false,
  minDb = MIN_AUDIO_GAIN_DB,
  maxDb = MAX_AUDIO_GAIN_DB,
  title,
  onCommit,
  onClose,
}: {
  value: number;
  label: string;
  testId?: string;
  className?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  minDb?: number;
  maxDb?: number;
  title?: string;
  onCommit: (db: number) => void;
  onClose?: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const committed = useRef(false);
  const shown = draft ?? formatGainDb(value);
  function commit(input: HTMLInputElement) {
    if (committed.current) return;
    committed.current = true;
    const parsed = parseGainDbDraft(input.value, value);
    const next = Math.round(clamp(parsed, minDb, maxDb) * 10) / 10;
    setDraft(null);
    if (Math.abs(next - value) >= 0.05) onCommit(next);
  }
  return (
    <input
      type="text"
      inputMode="decimal"
      className={className}
      data-testid={testId}
      aria-label={label}
      title={title ?? label + '（-60 ～ +15 dB，-∞ 为静音）'}
      value={shown}
      disabled={disabled}
      autoFocus={autoFocus}
      onFocus={(event) => {
        committed.current = false;
        event.currentTarget.select();
      }}
      onChange={(event) => {
        committed.current = false;
        setDraft(event.currentTarget.value);
      }}
      onBlur={(event) => {
        commit(event.currentTarget);
        onClose?.();
      }}
      onKeyDown={(event) => {
        // Timeline letters (V/A/C/Y...) must never fire while typing a value.
        event.stopPropagation();
        if (event.key === 'Enter') {
          commit(event.currentTarget);
          event.currentTarget.blur();
        } else if (event.key === 'Escape') {
          committed.current = true;
          setDraft(null);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

/**
 * Compact track-head dB chip: horizontal drag previews live, release commits one
 * track.patch, double click opens the exact editor.
 */
export function CompactGainChip({
  value,
  label,
  testId = 'timeline-track-gain',
  disabled = false,
  onPreview,
  onCommit,
}: {
  value: number;
  label: string;
  testId?: string;
  disabled?: boolean;
  onPreview?: GainPreview;
  onCommit: CommitGain;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const latest = useRef(value);
  useEffect(() => {
    setDraft(value);
    latest.current = value;
  }, [value]);
  const pointer = useRef<{
    id: number;
    startX: number;
    startDb: number;
    moved: boolean;
    next: number;
    stop: () => void;
    abort: () => void;
  } | null>(null);
  useEffect(
    () => () => {
      // Closing the panel mid-drag must drop the temporary preview.
      if (!pointer.current) return;
      pointer.current.stop();
      onPreview?.(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  if (editing)
    return (
      <GainValueInput
        autoFocus
        className="timeline-gain-input"
        value={value}
        label={label}
        disabled={disabled}
        onClose={() => setEditing(false)}
        onCommit={(db) => {
          setEditing(false);
          onCommit(db);
        }}
      />
    );
  function begin(event: ReactPointerEvent<HTMLSpanElement>) {
    if (disabled || event.button !== 0) return;
    const span = event.currentTarget;
    const ownerWindow = span.ownerDocument.defaultView;
    pointer.current?.abort();
    span.focus({ preventScroll: true });
    const session = {
      id: event.pointerId,
      startX: event.clientX,
      startDb: latest.current,
      moved: false,
      next: latest.current,
      stop: () => {
        span.removeEventListener('pointermove', move);
        span.removeEventListener('pointerup', finish);
        span.removeEventListener('pointercancel', cancel);
        span.removeEventListener('lostpointercapture', cancel);
        ownerWindow?.removeEventListener('blur', abort);
        if (span.hasPointerCapture(event.pointerId)) span.releasePointerCapture(event.pointerId);
        pointer.current = null;
      },
      abort,
    };
    function move(pointerEvent: PointerEvent) {
      if (pointerEvent.pointerId !== session.id) return;
      const dx = pointerEvent.clientX - session.startX;
      if (!session.moved && Math.abs(dx) < 3) return;
      session.moved = true;
      session.next = roundGainDb(session.startDb + dx * 0.25);
      latest.current = session.next;
      setDraft(session.next);
      onPreview?.(session.next);
    }
    function finish(pointerEvent: PointerEvent) {
      if (pointerEvent.pointerId !== session.id) return;
      session.stop();
      if (session.moved && Math.abs(session.next - session.startDb) >= 0.05) {
        finishGainDrag(session.next, onCommit, onPreview, () => {
          latest.current = value;
          setDraft(value);
        });
      } else {
        if (session.moved) onPreview?.(null);
        latest.current = value;
        setDraft(value);
      }
    }
    function cancel(pointerEvent: PointerEvent) {
      if (pointerEvent.pointerId !== session.id) return;
      abort();
    }
    function abort() {
      session.stop();
      onPreview?.(null);
      latest.current = value;
      setDraft(value);
    }
    pointer.current = session;
    span.setPointerCapture(event.pointerId);
    span.addEventListener('pointermove', move);
    span.addEventListener('pointerup', finish);
    span.addEventListener('pointercancel', cancel);
    span.addEventListener('lostpointercapture', cancel);
    ownerWindow?.addEventListener('blur', abort);
  }
  return (
    <span
      role="slider"
      tabIndex={disabled ? -1 : 0}
      className={'timeline-gain-chip' + (disabled ? ' disabled' : '')}
      data-testid={testId}
      data-gain-db={roundGainDb(draft)}
      aria-label={label}
      aria-valuemin={MIN_AUDIO_GAIN_DB}
      aria-valuemax={MAX_AUDIO_GAIN_DB}
      aria-valuenow={roundGainDb(draft)}
      aria-valuetext={gainTextWithUnit(draft)}
      aria-disabled={disabled ? 'true' : undefined}
      title={label + '：' + gainTextWithUnit(draft) + '（拖动微调，双击精确输入）'}
      onPointerDown={begin}
      onDoubleClick={() => {
        if (!disabled) setEditing(true);
      }}
      onKeyDown={(event) => {
        if (disabled) return;
        if (event.key === 'Escape' && pointer.current) {
          event.preventDefault();
          event.stopPropagation();
          pointer.current.abort();
          return;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          setEditing(true);
          return;
        }
        const step = event.shiftKey ? 2 : 0.5;
        const delta = event.key === 'ArrowUp' ? step : event.key === 'ArrowDown' ? -step : 0;
        if (!delta) return;
        event.preventDefault();
        event.stopPropagation();
        onCommit(roundGainDb(value + delta));
      }}
    >
      {formatGainDb(draft)}
    </span>
  );
}

/**
 * Vertical PR fader for the mixer. The whole element is the hit area, so the
 * tested bounding box is the real travel; drag previews live and one pointer
 * release commits a single patch.
 */
export function VerticalGainFader({
  value,
  label,
  testId,
  disabled = false,
  disabledReason = '轨道已锁定',
  stops = GAIN_STOPS,
  step = 0.5,
  coarseStep = 2,
  onPreview,
  onCommit,
}: {
  value: number;
  label: string;
  testId: string;
  disabled?: boolean;
  disabledReason?: string;
  stops?: readonly number[];
  step?: number;
  coarseStep?: number;
  onPreview?: GainPreview;
  onCommit: CommitGain;
}) {
  const [draft, setDraft] = useState(value);
  const latest = useRef(value);
  const origin = useRef(value);
  const trackRef = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ stop: () => void; abort: () => void } | null>(null);
  useEffect(() => {
    setDraft(value);
    latest.current = value;
  }, [value]);
  useEffect(
    () => () => {
      // Closing the panel mid-drag must drop the temporary preview.
      if (!pointer.current) return;
      pointer.current.stop();
      onPreview?.(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  function dbAt(clientY: number): number {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.height <= 0) return latest.current;
    return positionToGainDb((clientY - rect.top) / rect.height, stops);
  }
  function begin(event: ReactPointerEvent<HTMLDivElement>) {
    if (disabled || event.button !== 0) return;
    const element = event.currentTarget;
    const cap = (event.target as Element).closest<HTMLElement>('.mixer-fader-cap');
    const target = cap ?? element;
    const ownerWindow = element.ownerDocument.defaultView;
    pointer.current?.abort();
    element.focus({ preventScroll: true });
    origin.current = latest.current;
    const rect = trackRef.current?.getBoundingClientRect();
    const offset =
      cap && rect
        ? event.clientY - (rect.top + gainDbToPosition(origin.current, stops) * rect.height)
        : 0;
    let moved = !cap;
    function apply(clientY: number) {
      const next = dbAt(clientY - offset);
      latest.current = next;
      setDraft(next);
      onPreview?.(next);
    }
    function move(pointerEvent: PointerEvent) {
      if (pointerEvent.pointerId !== event.pointerId) return;
      if (!moved && Math.abs(pointerEvent.clientY - event.clientY) < 2) return;
      moved = true;
      apply(pointerEvent.clientY);
    }
    function finish(pointerEvent: PointerEvent) {
      if (pointerEvent.pointerId !== event.pointerId) return;
      stop();
      const changed = moved && Math.abs(latest.current - origin.current) >= 0.05;
      if (changed)
        finishGainDrag(latest.current, onCommit, onPreview, () => {
          latest.current = origin.current;
          setDraft(origin.current);
        });
      else {
        if (moved) onPreview?.(null);
        latest.current = origin.current;
        setDraft(origin.current);
      }
    }
    function stop() {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', finish);
      target.removeEventListener('pointercancel', cancel);
      target.removeEventListener('lostpointercapture', cancel);
      ownerWindow?.removeEventListener('blur', abort);
      if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
      pointer.current = null;
    }
    function cancel(pointerEvent: PointerEvent) {
      if (pointerEvent.pointerId !== event.pointerId) return;
      abort();
    }
    function abort() {
      stop();
      if (moved) onPreview?.(null);
      latest.current = origin.current;
      setDraft(origin.current);
    }
    pointer.current = { stop, abort };
    target.setPointerCapture(event.pointerId);
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', finish);
    target.addEventListener('pointercancel', cancel);
    target.addEventListener('lostpointercapture', cancel);
    ownerWindow?.addEventListener('blur', abort);
    if (moved) apply(event.clientY);
  }
  function reset() {
    if (disabled) return;
    onPreview?.(null);
    if (Math.abs(latest.current) >= 0.05) onCommit(0);
    latest.current = 0;
    setDraft(0);
  }
  const position = gainDbToPosition(draft, stops);
  return (
    <div
      className="mixer-fader"
      data-testid={testId}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={stops[stops.length - 1]}
      aria-valuemax={stops[0]}
      aria-valuenow={roundGainDb(draft)}
      aria-valuetext={gainTextWithUnit(draft)}
      aria-disabled={disabled ? 'true' : undefined}
      title={
        disabled
          ? label + '（' + disabledReason + '）'
          : gainTextWithUnit(draft) + ' · 双击复位 0 dB'
      }
      onPointerDown={begin}
      onKeyDown={(event) => {
        if (disabled) return;
        if (event.key === 'Escape' && pointer.current) {
          event.preventDefault();
          event.stopPropagation();
          pointer.current.abort();
          return;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          reset();
          return;
        }
        const minStop = stops[stops.length - 1] ?? MIN_AUDIO_GAIN_DB;
        const maxStop = stops[0] ?? MAX_AUDIO_GAIN_DB;
        const deltaStep = event.shiftKey ? coarseStep : step;
        const delta =
          event.key === 'ArrowUp' ? deltaStep : event.key === 'ArrowDown' ? -deltaStep : 0;
        if (!delta) return;
        event.preventDefault();
        const next = Math.round(clamp(value + delta, minStop, maxStop) * 10) / 10;
        if (Math.abs(next - value) >= 0.05) onCommit(next);
      }}
    >
      <div className="mixer-fader-track" ref={trackRef} aria-hidden="true">
        <span className="mixer-fader-fill" style={{ height: (1 - position) * 100 + '%' }} />
        {stops.map((stop) => (
          <span
            key={stop}
            className="mixer-fader-tick"
            data-db={stop}
            style={{ top: gainDbToPosition(stop, stops) * 100 + '%' }}
          >
            <span>{stop === MIN_AUDIO_GAIN_DB ? '-∞' : stop > 0 ? '+' + stop : stop}</span>
          </span>
        ))}
      </div>
      <span
        className="mixer-fader-cap"
        style={{ top: position * 100 + '%' }}
        onDoubleClick={(event) => {
          event.stopPropagation();
          reset();
        }}
        aria-hidden="true"
      />
    </div>
  );
}
