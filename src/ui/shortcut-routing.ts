/**
 * Shared keyboard routing for the workbench.
 *
 * The registry (`shortcuts.ts`) owns bindings; this module owns the two rules
 * every panel must follow so real key presses behave the same everywhere:
 *
 * 1. A modal layer (leave confirmation, new project, delete page, asset cleanup,
 *    settings, in-panel confirmations, native track dialog) suspends workbench
 *    shortcuts instead of letting them fall through to the editor below.
 * 2. An event walks ordered tiers — panel-local cancel first, then the mode
 *    layer, then global — and at most one tier answers it. A matched but
 *    inapplicable action stays transparent so the next layer can act (for
 *    example `canvas.cancel` with nothing to cancel leaves Escape to
 *    `page.stop`).
 */
import type { ShortcutEventLike } from './shortcuts';
import { matchesShortcut } from './shortcuts';

/** Markers used by the workbench modal layers and the in-panel confirmations. */
const MODAL_SELECTOR = '.modal-backdrop, .settings-backdrop, [aria-modal="true"], dialog[open]';

export type ShortcutHostEvent = ShortcutEventLike & {
  preventDefault?: () => void;
  stopPropagation?: () => void;
};

/** True while a dialog owns the keyboard, so editor shortcuts must stay quiet. */
export function hasShortcutModal(doc: Document | null | undefined): boolean {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector(MODAL_SELECTOR) !== null;
  } catch {
    return false;
  }
}

/**
 * Same check across the workbench document and a detached timeline document:
 * a dialog opened in the main window also silences keys typed in the child
 * window (both share this renderer and one React tree).
 */
export function hasWorkbenchModal(doc: Document | null | undefined): boolean {
  if (hasShortcutModal(doc)) return true;
  if (typeof document === 'undefined') return false;
  return doc !== document && hasShortcutModal(document);
}

export type ShortcutStep = {
  /** Registry action id (for example `timeline.marker`). */
  id: string;
  /** Runs the action; return false when its condition is not met right now. */
  run: () => boolean;
};

/**
 * Runs the first applicable step and consumes the event exactly once. Later
 * steps are skipped even when they share the same key, which is what keeps
 * the mutually exclusive `Esc` family to a single action per press.
 */
export function runShortcutSteps(
  event: ShortcutHostEvent,
  steps: readonly ShortcutStep[],
): boolean {
  if (hasWorkbenchModal((event.target as Node | null)?.ownerDocument)) return false;
  for (const step of steps) {
    if (!matchesShortcut(step.id, event)) continue;
    if (!step.run()) continue;
    event.preventDefault?.();
    event.stopPropagation?.();
    return true;
  }
  return false;
}
