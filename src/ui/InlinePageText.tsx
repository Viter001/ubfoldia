import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, MutableRefObject } from 'react';
import type { Layer, LayerPatch } from '../core/project';
import type { Point2D } from '../core/canvas-geometry';
import { MAX_PAGE_TEXT_LENGTH } from '../core/text-style';
import { measureLiveText, withLiveTextHeight, type TextMeasure } from '../player/LiveTextRenderer';

/** Logical page-space rectangle shared by the drag ghost and `layer.add`. */
export type TextBoxRect = { x: number; y: number; width: number; height: number };

/** Screen-space movement below this is treated as a T click, not a drag box. */
export const TEXT_DRAG_SLOP_PX = 4;

/** Narrow handles are unstable: a drag smaller than this falls back to a point box. */
export const TEXT_BOX_MIN_EXTENT = 8;

function roundCoordinate(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Clamp a page-space point to the stage so an over-drag box never leaves the page. */
export function clampTextPoint(point: Point2D, pageWidth: number, pageHeight: number): Point2D {
  return {
    x: Math.min(Math.max(0, point.x), Math.max(0, pageWidth)),
    y: Math.min(Math.max(0, point.y), Math.max(0, pageHeight)),
  };
}

/**
 * Normalise a drag in any direction into a positive page-space frame. The
 * moving corner is already snapped by the caller; this only orders the edges.
 */
export function normalizeTextBoxFrame(
  start: Point2D,
  end: Point2D,
  pageWidth: number,
  pageHeight: number,
): TextBoxRect | null {
  const a = clampTextPoint(start, pageWidth, pageHeight);
  const b = clampTextPoint(end, pageWidth, pageHeight);
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const width = Math.abs(b.x - a.x);
  const height = Math.abs(b.y - a.y);
  if (!(width > 0) || !(height > 0)) return null;
  return {
    x: roundCoordinate(x),
    y: roundCoordinate(y),
    width: roundCoordinate(width),
    height: roundCoordinate(height),
  };
}

/** Tiny drags stay a point box instead of creating a degenerate area. */
export function isMeaningfulTextBox(frame: TextBoxRect | null): frame is TextBoxRect {
  return Boolean(
    frame && frame.width >= TEXT_BOX_MIN_EXTENT && frame.height >= TEXT_BOX_MIN_EXTENT,
  );
}

/**
 * One `layer.patch` payload for the inline editor. Unchanged text returns null
 * so Escape/blur without edits never adds a revision; point text merges the
 * measured natural height through B's shared `withLiveTextHeight`.
 */
export function inlineTextPatch(
  layer: Layer,
  draft: string,
  measure?: TextMeasure | null,
): LayerPatch | null {
  if (layer.type !== 'text') return null;
  const text = draft.replace(/\r\n?/g, '\n');
  if (text === (layer.text ?? '').replace(/\r\n?/g, '\n')) return null;
  const patch = withLiveTextHeight(layer, { text }, measure ?? null);
  return Object.keys(patch).length ? patch : null;
}

/**
 * Textarea styling follows the same resolved font/direction/padding as the
 * shared SVG, so the transparent editor sits exactly over the authored layer.
 */
export function inlineTextareaStyle(
  layer: Layer,
  draft: string,
  measure?: TextMeasure | null,
): CSSProperties {
  const measured = measureLiveText(layer, draft, measure ?? null);
  const { layout, style, mode } = measured;
  const color = style.gradient?.stops[0]?.color ?? style.color;
  const height =
    mode === 'point'
      ? Math.max(1, style.fontSize, measured.height)
      : Math.max(1, measured.frameHeight);
  const box = style.box;
  const strokeContrast =
    !box?.fill && style.strokeColor && style.strokeWidth > 0
      ? '0 0 2px ' + style.strokeColor + ', 0 0 4px ' + style.strokeColor
      : undefined;
  return {
    position: 'absolute',
    top: 0,
    left: 0,
    width: Math.max(1, measured.width),
    height,
    boxSizing: 'border-box',
    margin: 0,
    padding: layout.padding.y + 'px ' + layout.padding.x + 'px',
    border: box?.stroke && box.strokeWidth > 0 ? box.strokeWidth + 'px solid ' + box.stroke : 0,
    borderRadius: box ? box.radius + 'px' : undefined,
    background: box?.fill ?? 'transparent',
    color,
    caretColor: color,
    textShadow: strokeContrast,
    fontFamily: style.fontFamily,
    fontSize: style.fontSize,
    fontStyle: style.fontStyle,
    fontWeight: style.fontWeight === 'bold' ? 700 : 400,
    lineHeight: layout.lineHeight + 'px',
    letterSpacing: layout.letterSpacing + 'px',
    textAlign: style.align,
    writingMode: style.writingMode === 'vertical' ? 'vertical-rl' : 'horizontal-tb',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    wordBreak: 'break-word',
    overflow: mode === 'area' ? 'auto' : 'hidden',
    resize: 'none',
    display: 'block',
    zIndex: 2,
  };
}

export type InlinePageTextProps = {
  layer: Layer;
  value: string;
  onChange: (value: string) => void;
  /** Escape, Ctrl/Command+Enter and blur all funnel into the one commit latch. */
  onCommit: (source: 'keyboard' | 'blur') => void;
  inputRef?: MutableRefObject<HTMLTextAreaElement | null>;
  measure?: TextMeasure | null;
};

/**
 * In-place transparent textarea used by `Scene.textEditor`. The SVG is replaced
 * inside the same layer transform, so rotation/mirror/scale and the page zoom
 * stay correct while typing and IME composition.
 */
export function InlinePageText({
  layer,
  value,
  onChange,
  onCommit,
  inputRef,
  measure,
}: InlinePageTextProps) {
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const composingRef = useRef(false);
  const justEndedCompositionRef = useRef(false);
  const style = useMemo(() => inlineTextareaStyle(layer, value, measure), [layer, value, measure]);

  const assignRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      localRef.current = node;
      if (inputRef) inputRef.current = node;
    },
    [inputRef],
  );

  // Focus once per target layer; later controlled re-renders must never reset
  // the caret or the text selection the author is working with.
  useEffect(() => {
    const node = localRef.current;
    if (!node) return;
    node.focus({ preventScroll: true });
    const end = node.value.length;
    try {
      node.setSelectionRange(end, end);
    } catch {
      // Some detached/host windows do not expose a selection API.
    }
  }, [layer.id]);

  function composing(event: ReactKeyboardEvent<HTMLTextAreaElement>): boolean {
    const native = event.nativeEvent;
    if (composingRef.current || native.isComposing || native.keyCode === 229) return true;
    // Some IMEs fire compositionend in the exact same turn right before the Escape keydown.
    if (event.key === 'Escape' && justEndedCompositionRef.current) return true;
    return false;
  }

  return (
    <textarea
      ref={assignRef}
      className="inline-page-text"
      data-testid="canvas-inline-text-editor"
      aria-label="画布文字编辑"
      value={value}
      maxLength={MAX_PAGE_TEXT_LENGTH}
      spellCheck={false}
      autoCorrect="off"
      autoCapitalize="off"
      style={style}
      onChange={(event) => {
        justEndedCompositionRef.current = false;
        onChange(event.currentTarget.value);
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onCompositionStart={() => {
        composingRef.current = true;
        justEndedCompositionRef.current = false;
      }}
      onCompositionEnd={() => {
        composingRef.current = false;
        justEndedCompositionRef.current = true;
        setTimeout(() => {
          justEndedCompositionRef.current = false;
        }, 0);
      }}
      onKeyDown={(event) => {
        // Let the IME own keys while a candidate window is open, including the
        // Escape that dismisses it, instead of committing half-composed text.
        if (composing(event)) return;
        // The shared input guard already silences single-key page shortcuts;
        // not stopping propagation keeps Ctrl+S (allowInInput) and native text
        // undo working exactly as they do in other fields.
        if (event.key === 'Escape') {
          event.preventDefault();
          onCommit('keyboard');
          return;
        }
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          onCommit('keyboard');
        }
      }}
      onBlur={() => onCommit('blur')}
    />
  );
}
