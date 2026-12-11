/**
 * Canvas guides: editing-only ruler, guide lines, grid and composition helpers.
 *
 * Pure data + `localStorage` persistence. Nothing here may touch `project.json`,
 * the undo stack or the project dirty flag: guides, grid, ruler and composition
 * overlays are editor aids only and never render in the preview or export.
 */
export type GuideAxis = 'x' | 'y';

/**
 * A persisted guide. `axis: 'x'` is a vertical line at logical page x,
 * `axis: 'y'` is a horizontal line at logical page y. Positions are canvas
 * logical pixels and may be negative (pasteboard) within a bounded range.
 */
export type CanvasGuide = {
  id: string;
  axis: GuideAxis;
  position: number;
};

/** Composition overlay mode; `off` hides every composition helper. */
export type CompositionMode = 'off' | 'thirds' | 'safe';

/** Global, cross-project canvas guide preferences (per author, not per page). */
export type CanvasGuidePreferences = {
  rulerVisible: boolean;
  guidesVisible: boolean;
  guidesLocked: boolean;
  gridVisible: boolean;
  gridSize: number;
  gridSnap: boolean;
  compositionMode: CompositionMode;
};

export const MAX_GUIDES_PER_PAGE = 64;
/** Bounded logical coordinate range that still allows pasteboard guides. */
export const GUIDE_POSITION_LIMIT = 100000;
export const MIN_GRID_SIZE = 4;
export const MAX_GRID_SIZE = 400;
export const DEFAULT_GRID_SIZE = 40;
/** 4096 logical pixels at the minimum grid step, including both ends. */
export const MAX_GRID_LINES = 1025;
/** Ruler tier steps in logical pixels; the overlay picks the first visible one. */
export const RULER_STEPS = [10, 25, 50, 100, 200] as const;
/** Minimum on-screen gap between two numbered ruler ticks. */
export const RULER_MIN_SPACING_SCREEN_PX = 40;

/** Stable localStorage keys shared with the canvas overlay (B). */
export const CANVAS_GUIDE_PREFERENCES_KEY = 'ubfoldia.canvasGuides.preferences.v1';
export const CANVAS_GUIDE_PAGE_KEY_PREFIX = 'ubfoldia.canvasGuides.page.v1';

/** Initial state: ruler/grid/composition off, guides visible and unlocked. */
export const DEFAULT_CANVAS_GUIDE_PREFERENCES: CanvasGuidePreferences = Object.freeze({
  rulerVisible: false,
  guidesVisible: true,
  guidesLocked: false,
  gridVisible: false,
  gridSize: DEFAULT_GRID_SIZE,
  gridSnap: false,
  compositionMode: 'off' as CompositionMode,
});

export type CanvasGuideStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
};

function defaultCanvasGuideStorage(): CanvasGuideStorage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Stable, collision-free key for one project page's guides. */
export function canvasGuidePageKey(projectId: string, pageId: string): string {
  const project = encodeURIComponent(String(projectId ?? '').trim());
  const page = encodeURIComponent(String(pageId ?? '').trim());
  return `${CANVAS_GUIDE_PAGE_KEY_PREFIX}:${project}:${page}`;
}

/**
 * Rebuild a valid preference object, replacing invalid or missing fields with
 * defaults so a corrupted store can never break the canvas.
 */
export function sanitizeCanvasGuidePreferences(value: unknown): CanvasGuidePreferences {
  const record = isPlainRecord(value) ? value : null;
  const bool = (key: keyof CanvasGuidePreferences): boolean =>
    record && typeof record[key] === 'boolean'
      ? (record[key] as boolean)
      : (DEFAULT_CANVAS_GUIDE_PREFERENCES[key] as boolean);
  const rawSize = record ? finiteNumber(record.gridSize) : null;
  const gridSize =
    rawSize === null ? DEFAULT_GRID_SIZE : Math.round(clamp(rawSize, MIN_GRID_SIZE, MAX_GRID_SIZE));
  const rawMode = record?.compositionMode;
  const compositionMode: CompositionMode =
    rawMode === 'thirds' || rawMode === 'safe' ? rawMode : 'off';
  return {
    rulerVisible: bool('rulerVisible'),
    guidesVisible: bool('guidesVisible'),
    guidesLocked: bool('guidesLocked'),
    gridVisible: bool('gridVisible'),
    gridSize,
    gridSnap: bool('gridSnap'),
    compositionMode,
  };
}

/** Read global preferences; any storage/JSON failure silently degrades to defaults. */
export function loadCanvasGuidePreferences(
  storage: CanvasGuideStorage | null = defaultCanvasGuideStorage(),
): CanvasGuidePreferences {
  try {
    const raw = storage?.getItem(CANVAS_GUIDE_PREFERENCES_KEY);
    if (!raw) return { ...DEFAULT_CANVAS_GUIDE_PREFERENCES };
    return sanitizeCanvasGuidePreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_CANVAS_GUIDE_PREFERENCES };
  }
}

/** Persist global preferences; a blocked or full store is a silent no-op. */
export function saveCanvasGuidePreferences(
  preferences: unknown,
  storage: CanvasGuideStorage | null = defaultCanvasGuideStorage(),
): CanvasGuidePreferences {
  const clean = sanitizeCanvasGuidePreferences(preferences);
  try {
    storage?.setItem(CANVAS_GUIDE_PREFERENCES_KEY, JSON.stringify(clean));
  } catch {
    // A blocked or full localStorage must never break the canvas.
  }
  return clean;
}

/**
 * Drop invalid entries (bad axis/id/non-finite position), repeated ids,
 * repeated axis/position pairs, and cap the list at `limit` lines.
 */
export function sanitizeCanvasGuides(
  value: unknown,
  limit: number = MAX_GUIDES_PER_PAGE,
): CanvasGuide[] {
  const max = clamp(Math.floor(finiteNumber(limit) ?? MAX_GUIDES_PER_PAGE), 0, MAX_GUIDES_PER_PAGE);
  if (!Array.isArray(value) || max === 0) return [];
  const guides: CanvasGuide[] = [];
  const ids = new Set<string>();
  const positions = new Set<string>();
  for (const item of value) {
    if (guides.length >= max) break;
    if (!isPlainRecord(item)) continue;
    const axis = item.axis;
    if (axis !== 'x' && axis !== 'y') continue;
    const rawPosition = finiteNumber(item.position);
    if (rawPosition === null) continue;
    const id = typeof item.id === 'string' ? item.id.trim().slice(0, 120) : '';
    if (!id || ids.has(id)) continue;
    const position = round2(clamp(rawPosition, -GUIDE_POSITION_LIMIT, GUIDE_POSITION_LIMIT));
    const positionKey = `${axis}:${position}`;
    if (positions.has(positionKey)) continue;
    ids.add(id);
    positions.add(positionKey);
    guides.push({ id, axis, position });
  }
  return guides;
}

/** Load one page's guides; corrupted or missing storage yields an empty list. */
export function loadCanvasGuides(
  projectId: string,
  pageId: string,
  storage: CanvasGuideStorage | null = defaultCanvasGuideStorage(),
): CanvasGuide[] {
  try {
    const raw = storage?.getItem(canvasGuidePageKey(projectId, pageId));
    if (!raw) return [];
    return sanitizeCanvasGuides(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** Persist one page's guides (sanitized, at most 64 lines); empty removes the key. */
export function saveCanvasGuides(
  projectId: string,
  pageId: string,
  guides: unknown,
  storage: CanvasGuideStorage | null = defaultCanvasGuideStorage(),
): CanvasGuide[] {
  const clean = sanitizeCanvasGuides(guides);
  const key = canvasGuidePageKey(projectId, pageId);
  try {
    if (clean.length === 0 && storage?.removeItem) storage.removeItem(key);
    else storage?.setItem(key, JSON.stringify(clean));
  } catch {
    // A blocked or full localStorage must never break the canvas.
  }
  return clean;
}

/** Deterministic free id, e.g. `guide-1`, `guide-2`; never collides. */
export function nextGuideId(existing: readonly CanvasGuide[], prefix: string = 'guide'): string {
  const ids = new Set(existing.map((guide) => guide.id));
  const base = prefix.trim() || 'guide';
  let index = 1;
  while (ids.has(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}

/**
 * Add one guide to a page list: ignores invalid positions and duplicate
 * axis/position pairs, and stops at `MAX_GUIDES_PER_PAGE`.
 */
export function addCanvasGuide(
  guides: readonly CanvasGuide[],
  axis: GuideAxis,
  position: number,
  id?: string,
): CanvasGuide[] {
  const clean = sanitizeCanvasGuides(guides);
  const raw = finiteNumber(position);
  if (raw === null || clean.length >= MAX_GUIDES_PER_PAGE) return clean;
  const next = round2(clamp(raw, -GUIDE_POSITION_LIMIT, GUIDE_POSITION_LIMIT));
  if (clean.some((guide) => guide.axis === axis && guide.position === next)) return clean;
  const nextId =
    id?.trim() && !clean.some((guide) => guide.id === id.trim())
      ? id.trim().slice(0, 120)
      : nextGuideId(clean);
  return [...clean, { id: nextId, axis, position: next }];
}

/**
 * Merge incoming guides into a page list, keeping the first line per position.
 * If an incoming guide has a new position whose preset id was already reused by
 * a moved guide, allocate a fresh id so presets can always be re-added.
 */
export function mergeCanvasGuides(
  base: readonly CanvasGuide[],
  incoming: readonly CanvasGuide[],
  limit: number = MAX_GUIDES_PER_PAGE,
): CanvasGuide[] {
  const max = clamp(Math.floor(finiteNumber(limit) ?? MAX_GUIDES_PER_PAGE), 0, MAX_GUIDES_PER_PAGE);
  const result = sanitizeCanvasGuides(base, max);
  const ids = new Set(result.map((guide) => guide.id));
  const positions = new Set(result.map((guide) => `${guide.axis}:${guide.position}`));
  for (const item of sanitizeCanvasGuides(incoming, max)) {
    if (result.length >= max) break;
    const positionKey = `${item.axis}:${item.position}`;
    if (positions.has(positionKey)) continue;
    const id = ids.has(item.id) ? nextGuideId(result, item.id) : item.id;
    ids.add(id);
    positions.add(positionKey);
    result.push({ id, axis: item.axis, position: item.position });
  }
  return result;
}

function guideSpan(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Center cross preset: one vertical and one horizontal guide. */
export function centerCanvasGuides(pageWidth: number, pageHeight: number): CanvasGuide[] {
  const width = guideSpan(pageWidth, 1280);
  const height = guideSpan(pageHeight, 720);
  return [
    { id: 'center-x', axis: 'x', position: round2(width / 2) },
    { id: 'center-y', axis: 'y', position: round2(height / 2) },
  ];
}

/** Thirds preset: vertical thirds plus horizontal thirds (four guides). */
export function thirdsCanvasGuides(pageWidth: number, pageHeight: number): CanvasGuide[] {
  const width = guideSpan(pageWidth, 1280);
  const height = guideSpan(pageHeight, 720);
  return [
    { id: 'third-x-1', axis: 'x', position: round2(width / 3) },
    { id: 'third-x-2', axis: 'x', position: round2((width * 2) / 3) },
    { id: 'third-y-1', axis: 'y', position: round2(height / 3) },
    { id: 'third-y-2', axis: 'y', position: round2((height * 2) / 3) },
  ];
}

/** Composition helper positions (not persisted guides). */
export function compositionGuideLines(
  mode: CompositionMode,
  pageWidth: number,
  pageHeight: number,
): { vertical: number[]; horizontal: number[] } {
  const width = guideSpan(pageWidth, 1280);
  const height = guideSpan(pageHeight, 720);
  if (mode === 'thirds') {
    return {
      vertical: [round2(width / 3), round2((width * 2) / 3)],
      horizontal: [round2(height / 3), round2((height * 2) / 3)],
    };
  }
  if (mode === 'safe') {
    return {
      vertical: [round2(width * 0.05), round2(width * 0.95)],
      horizontal: [round2(height * 0.05), round2(height * 0.95)],
    };
  }
  return { vertical: [], horizontal: [] };
}

/**
 * Grid line positions along one axis, including both page edges and every
 * `size` step. Returns `[]` for an invalid size or a grid denser than
 * `MAX_GRID_LINES` so snapping can never explode.
 */
export function gridLinePositions(
  span: number,
  size: number,
  limit: number = MAX_GRID_LINES,
): number[] {
  const length = guideSpan(span, 0);
  const step = finiteNumber(size);
  const max = clamp(Math.floor(finiteNumber(limit) ?? MAX_GRID_LINES), 2, MAX_GRID_LINES);
  if (length <= 0 || step === null || step < MIN_GRID_SIZE) return [];
  const count = Math.floor(length / step);
  const includesFarEdge = round2(count * step) === round2(length);
  if (count + (includesFarEdge ? 1 : 2) > max) return [];
  const lines: number[] = [];
  for (let index = 0; index <= count; index += 1) {
    lines.push(round2(index * step));
  }
  if (!includesFarEdge) lines.push(round2(length));
  return lines;
}

/**
 * Effective grid spacing shared by both the rendered overlay and grid snapping:
 * at low zoom, double by powers of 2 until adjacent lines stay >= 6 screen px
 * apart so layers only ever snap to visible grid lines.
 */
export function effectiveGridStep(
  size: number,
  effectiveScale: number,
  pageWidth: number,
  pageHeight: number,
): number {
  const rawSize = finiteNumber(size);
  if (rawSize === null || rawSize <= 0) return 0;
  const base = Math.round(clamp(rawSize, MIN_GRID_SIZE, MAX_GRID_SIZE));
  const scale = finiteNumber(effectiveScale);
  if (scale === null || scale <= 0) return base;
  const limit = Math.max(guideSpan(pageWidth, 0), guideSpan(pageHeight, 0));
  let step = base;
  while (step > 0 && step * scale < 6 && step < limit) {
    step *= 2;
  }
  return step;
}

/**
 * Pick the ruler tier (10/25/50/100/200) whose logical step still leaves at
 * least `minScreenPx` between numbered ticks at the given zoom.
 */
export function rulerTickStep(
  effectiveScale: number,
  minScreenPx: number = RULER_MIN_SPACING_SCREEN_PX,
): number {
  const scale = finiteNumber(effectiveScale);
  const spacing = Math.max(1, finiteNumber(minScreenPx) ?? RULER_MIN_SPACING_SCREEN_PX);
  if (scale === null || scale <= 0) return RULER_STEPS[RULER_STEPS.length - 1];
  for (const step of RULER_STEPS) {
    if (step * scale >= spacing) return step;
  }
  return RULER_STEPS[RULER_STEPS.length - 1];
}

/** Tick positions `0, step, 2*step...` up to `span` (bounded). */
export function rulerTickPositions(span: number, step: number, limit = 4096): number[] {
  const length = guideSpan(span, 0);
  const rawStep = finiteNumber(step);
  const max = Math.max(1, Math.floor(finiteNumber(limit) ?? 4096));
  if (length <= 0 || rawStep === null || rawStep <= 0) return [];
  const count = Math.floor(length / rawStep);
  if (count + 1 > max) return [];
  const ticks: number[] = [];
  for (let index = 0; index <= count; index += 1) {
    ticks.push(round2(index * rawStep));
  }
  return ticks;
}

/**
 * Snap a dragged guide position when Shift is held: nearest of the integer
 * 10 px step, the page center, or a third line; without Shift the raw
 * (finite) position is returned unchanged for free dragging.
 */
export function snapGuidePosition(input: {
  position: number;
  axis: GuideAxis;
  pageWidth: number;
  pageHeight: number;
  shift: boolean;
  step?: number;
}): number {
  const raw = finiteNumber(input.position);
  if (raw === null) return 0;
  if (!input.shift) return round2(raw);
  const axis = input.axis === 'y' ? 'y' : 'x';
  const span = guideSpan(
    axis === 'x' ? input.pageWidth : input.pageHeight,
    axis === 'x' ? 1280 : 720,
  );
  const step = Math.max(1, finiteNumber(input.step) ?? 10);
  const candidates = [
    Math.round(raw / step) * step,
    Math.round(span / 2),
    Math.round(span / 3),
    Math.round((span * 2) / 3),
  ];
  let best = candidates[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const distance = Math.abs(candidate - raw);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return round2(best);
}
