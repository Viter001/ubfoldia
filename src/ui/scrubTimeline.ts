import type { PointerEvent as ReactPointerEvent } from 'react';
import { PAGE_TIME_LIMIT } from '../core/timeline-model';

/** Keep the current zoom while a held playhead approaches either viewport edge. */
export function scrubTimeline(
  event: ReactPointerEvent<HTMLDivElement>,
  view: { start: number; end: number },
  seek: (time: number) => void,
  contentEnd: number,
  pan: (view: { start: number; end: number }) => void,
) {
  if (event.button !== 0) return;
  event.preventDefault();
  const ruler = event.currentTarget;
  const win = ruler.ownerDocument.defaultView!;
  ruler.focus();
  const rect = ruler.getBoundingClientRect();
  if (!rect.width) return;
  const span = view.end - view.start;
  let start = view.start;
  let x = event.clientX;
  let dragging = false;
  let frame = 0;
  let previous = win.performance.now();
  function position() {
    seek(start + Math.max(0, Math.min(1, (x - rect.left) / rect.width)) * span);
  }
  function tick(now: number) {
    const direction = x >= rect.right - 12 ? 1 : x <= rect.left + 12 ? -1 : 0;
    const next = Math.max(
      0,
      Math.min(
        direction > 0
          ? Math.max(start, Math.min(PAGE_TIME_LIMIT, contentEnd + 60) - span)
          : PAGE_TIME_LIMIT - span,
        start + (direction * span * Math.min(now - previous, 80)) / 1500,
      ),
    );
    previous = now;
    if (dragging && next !== start) {
      start = next;
      pan({ start, end: start + span });
      position();
    }
    frame = win.requestAnimationFrame(tick);
  }
  function move(e: PointerEvent) {
    if (e.pointerId !== event.pointerId) return;
    dragging = true;
    x = e.clientX;
    position();
  }
  function stop() {
    win.cancelAnimationFrame(frame);
    win.removeEventListener('pointermove', move);
    win.removeEventListener('pointerup', stop);
    win.removeEventListener('pointercancel', stop);
    win.removeEventListener('blur', stop);
  }
  position();
  frame = win.requestAnimationFrame(tick);
  win.addEventListener('pointermove', move);
  win.addEventListener('pointerup', stop);
  win.addEventListener('pointercancel', stop);
  win.addEventListener('blur', stop);
}
