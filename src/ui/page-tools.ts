/**
 * Page-editing tool ids shared by the tool panel, canvas and timeline (M1.2,
 * extended by M3.3 pen/shape motion paths).
 *
 * The value is session state only: it never enters the project file, the undo
 * stack or the dirty flag. PageWorkspace owns the single copy and passes it to
 * every surface, including the detached timeline portal.
 */
export type PageMotionPathTool =
  | 'pen'
  | 'pen-convert'
  | 'path-shape'
  | 'path-rectangle'
  | 'path-arc';

export type PageTool =
  | 'select'
  | 'track-select'
  | 'track-select-current'
  | 'razor'
  | 'slip'
  | 'crop'
  | 'pivot'
  | 'hand'
  | 'zoom'
  | 'text'
  | PageMotionPathTool;

/** Pen and shape options share their respective group buttons. */
export const PAGE_MOTION_PATH_TOOL_IDS: readonly PageMotionPathTool[] = [
  'pen',
  'pen-convert',
  'path-shape',
  'path-rectangle',
  'path-arc',
];

/** Stable list of the page workspace session tools. */
export const PAGE_TOOL_IDS: readonly PageTool[] = [
  'select',
  'track-select',
  'track-select-current',
  'razor',
  'slip',
  'crop',
  'pivot',
  'hand',
  'zoom',
  'text',
  ...PAGE_MOTION_PATH_TOOL_IDS,
];

/** Narrows persisted or incoming values without trusting the caller. */
export function isPageTool(value: unknown): value is PageTool {
  return typeof value === 'string' && (PAGE_TOOL_IDS as readonly string[]).includes(value);
}

/** Narrows the M3.3 pen/shape tool values for the canvas consumer. */
export function isMotionPathTool(value: unknown): value is PageMotionPathTool {
  return (
    typeof value === 'string' && (PAGE_MOTION_PATH_TOOL_IDS as readonly string[]).includes(value)
  );
}

/** The shape template a `U` sub-tool draws, or null for non-shape tools. */
export function pathShapeKindForTool(tool: PageTool): 'ellipse' | 'rectangle' | 'arc' | null {
  if (tool === 'path-shape') return 'ellipse';
  if (tool === 'path-rectangle') return 'rectangle';
  if (tool === 'path-arc') return 'arc';
  return null;
}
