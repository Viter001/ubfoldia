import type { Command, Page } from './project';

/** Deep structural equality for plain JSON-compatible project records, ignoring key order. */
export function sameJsonValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => sameJsonValue(item, b[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined);
  const rightKeys = Object.keys(right).filter((key) => right[key] !== undefined);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(right, key) && sameJsonValue(left[key], right[key]),
  );
}

/** A legacy background write clears the advanced style. Solid styles mirror their color. */
export function applyPagePresentation(
  page: Page,
  patch: {
    background?: string;
    backgroundStyle?: Page['backgroundStyle'] | null;
    endBehavior?: Page['endBehavior'] | null;
  },
): void {
  if (patch.background !== undefined) page.background = patch.background;
  if (patch.backgroundStyle !== undefined) {
    page.backgroundStyle = structuredClone(patch.backgroundStyle);
    if (page.backgroundStyle?.kind === 'solid') page.background = page.backgroundStyle.color;
  } else if (patch.background !== undefined && page.backgroundStyle !== undefined) {
    page.backgroundStyle = null;
  }
  if (patch.endBehavior !== undefined) {
    if (patch.endBehavior === null) delete page.endBehavior;
    else page.endBehavior = structuredClone(patch.endBehavior);
  }
}

type PagesPatchCommand = Extract<Command, { type: 'pages.patch' }>;

/**
 * Applies a pages.patch batch to the working copies handed out by `getPage`.
 * The whole batch is validated before any page is touched, so a bad page id
 * never leaves a partially patched batch behind. Returns whether any page
 * actually changed.
 */
export function applyPageBatchPatch(
  command: PagesPatchCommand,
  getPage: (id: string) => Page,
): boolean {
  const seen = new Set<string>();
  const targets = command.pageIds.map((pageId) => {
    if (seen.has(pageId)) throw Error('DUPLICATE_PAGE');
    seen.add(pageId);
    return getPage(pageId);
  });
  const before = targets.map((pg) => structuredClone(pg));
  const { transition, background, backgroundStyle, endBehavior } = command.patch;
  for (const pg of targets) {
    if (transition !== undefined) pg.transition = structuredClone(transition);
    applyPagePresentation(pg, { background, backgroundStyle, endBehavior });
  }
  return !targets.every((pg, index) => sameJsonValue(before[index], pg));
}
