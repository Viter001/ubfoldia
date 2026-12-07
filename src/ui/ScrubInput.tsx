import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { clamp, finite } from './timeline-scale';

/** Shared numeric formatting used by the effect panel summaries and Scrubs. */
export function formatNumber(value: number, decimals: number): string {
  const fixed = finite(value).toFixed(decimals);
  return decimals > 0 ? fixed.replace(/\.0+$/, '').replace(/(\.\d*?[1-9])0+$/, '$1') : fixed;
}

/**
 * Premiere-style scrub field: drag left/right to slide the value, click to
 * type. Extracted verbatim from the effect controls so the static layer area
 * reuses the same business semantics (Shift 10x, Alt 0.1x, Enter commit,
 * Escape cancel) instead of a second implementation.
 */
export function ScrubInput({
  value,
  label,
  unit,
  prefix,
  min,
  max,
  step = 1,
  decimals = 1,
  disabled = false,
  validateOnCommit = false,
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
  validateOnCommit?: boolean;
  testId?: string;
  onCommit: (next: number) => void;
}) {
  const formatted = formatNumber(value, decimals);
  const [draft, setDraft] = useState(formatted);
  const [editing, setEditing] = useState(false);
  const [scrubValue, setScrubValue] = useState<number | null>(null);
  const [submittedDraft, setSubmittedDraft] = useState<{ previous: number; text: string } | null>(
    null,
  );
  const dirtyRef = useRef(false);
  const cancelBlurRef = useRef(false);
  const scrubCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => scrubCleanupRef.current?.(), []);

  useEffect(() => {
    if (!editing) {
      setDraft(formatted);
      dirtyRef.current = false;
    }
  }, [formatted, editing]);

  useEffect(() => {
    setSubmittedDraft((current) => (current?.previous === value ? current : null));
  }, [value]);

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
    const trimmed = raw.trim();
    const parsed = trimmed === '' ? Number.NaN : Number(trimmed);
    if (validateOnCommit) {
      if (trimmed !== '' && parsed === value) {
        setSubmittedDraft(null);
      } else {
        // Keep rejected text in this input while the editor's save barrier reports the error.
        setSubmittedDraft({ previous: value, text: raw });
        onCommit(parsed);
      }
    } else if (trimmed !== '' && Number.isFinite(parsed)) {
      const clamped = clampValue(parsed);
      if (Math.abs(clamped - value) > 1e-6) onCommit(clamped);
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

    const detach = () => {
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerup', end);
      win.removeEventListener('pointercancel', end);
      if (scrubCleanupRef.current === detach) scrubCleanupRef.current = null;
    };

    const end = () => {
      detach();
      setScrubValue(null);
      if (scrubbed) {
        if (Math.abs(latest - origin) > 1e-6) onCommit(latest);
      } else {
        setEditing(true);
        input.focus();
        input.select();
      }
    };

    scrubCleanupRef.current = detach;
    win.addEventListener('pointermove', move);
    win.addEventListener('pointerup', end);
    win.addEventListener('pointercancel', end);
  }

  const shown =
    scrubValue !== null
      ? formatNumber(scrubValue, decimals)
      : editing
        ? draft
        : submittedDraft?.previous === value
          ? submittedDraft.text
          : formatted;

  return (
    <span className={'effects-scrub' + (scrubValue !== null ? ' scrubbing' : '')}>
      {prefix && <span className="effects-scrub-prefix">{prefix}</span>}
      <input
        type={validateOnCommit ? 'number' : 'text'}
        min={validateOnCommit ? min : undefined}
        max={validateOnCommit ? max : undefined}
        step={validateOnCommit ? 'any' : undefined}
        inputMode="decimal"
        className="effects-scrub-input"
        aria-label={label}
        title={`${label}（左右拖滑调节，单击输入；Shift 10× / Alt 0.1×）`}
        data-testid={testId}
        disabled={disabled}
        value={shown}
        onPointerDown={beginScrub}
        onFocus={(event) => {
          setDraft(event.currentTarget.value);
          setEditing(true);
          event.currentTarget.select();
        }}
        onChange={(event) => {
          setEditing(true);
          dirtyRef.current = true;
          setDraft(event.currentTarget.value);
        }}
        onBlur={(event) => {
          if (cancelBlurRef.current) {
            cancelBlurRef.current = false;
            return;
          }
          if (dirtyRef.current || submittedDraft?.previous === value)
            commitText(event.currentTarget.value);
          else setEditing(false);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            if (!validateOnCommit) commitText(event.currentTarget.value);
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            dirtyRef.current = false;
            cancelBlurRef.current = true;
            setSubmittedDraft(null);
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
